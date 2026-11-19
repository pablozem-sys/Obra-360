-- =====================================================================
-- Pedidos de materiales por WhatsApp (Fase B). Rollback en
-- supabase/rollback/20261119150000_down.sql
--
-- 1. whatsapp_sesiones.estado admite 'esperando_confirmacion_material'.
-- 2. RPC solo para service_role (whatsapp-agente): crear solicitud + ítems y
--    registrar llegada en UNA transacción. No hay JWT de usuario en el bot,
--    así que reciben empresa_id y user_id ya resueltos server-side por la
--    función (resolverAcceso, a partir del teléfono) — nunca del mensaje.
--    Igual validan que el usuario pertenezca a esa empresa y que la obra/solicitud
--    sea de esa empresa.
-- =====================================================================
begin;

alter table public.whatsapp_sesiones drop constraint if exists whatsapp_sesiones_estado_check;
alter table public.whatsapp_sesiones
  add constraint whatsapp_sesiones_estado_check
  check (estado in ('idle', 'esperando_confirmacion_tarea', 'esperando_confirmacion_material'));

create or replace function public.wa_crear_solicitud_material(
  p_empresa_id uuid,
  p_user_id uuid,
  p_project_id uuid,
  p_items jsonb,                 -- [{material, cantidad, unidad}] (puede venir vacío si por_revisar)
  p_fecha_necesaria date,
  p_texto_original text,
  p_por_revisar boolean default false
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from user_companies
                 where user_id = p_user_id and empresa_id = p_empresa_id
                   and rol in ('dueno','administrativo')) then
    raise exception 'usuario sin acceso a la empresa' using errcode = '42501';
  end if;
  if p_project_id is not null and not exists (
       select 1 from projects where id = p_project_id and empresa_id = p_empresa_id) then
    raise exception 'obra de otra empresa' using errcode = '42501';
  end if;
  if not p_por_revisar and (p_project_id is null or p_items is null or jsonb_array_length(p_items) = 0) then
    raise exception 'faltan obra o ítems' using errcode = '22023';
  end if;

  insert into solicitudes_material (empresa_id, project_id, estado, canal, fecha_necesaria, texto_original, solicitado_por)
  values (p_empresa_id, p_project_id,
          case when p_por_revisar then 'por_revisar' else 'solicitado' end,
          'whatsapp', p_fecha_necesaria, p_texto_original, p_user_id)
  returning id into v_id;

  if p_items is not null and jsonb_array_length(p_items) > 0 then
    insert into solicitud_material_items (solicitud_id, empresa_id, material, cantidad, unidad)
    select v_id, p_empresa_id, trim(i->>'material'), (i->>'cantidad')::numeric, nullif(trim(i->>'unidad'), '')
    from jsonb_array_elements(p_items) i
    where coalesce(trim(i->>'material'), '') <> '' and (i->>'cantidad')::numeric > 0;
  end if;

  return v_id;
end;
$$;

create or replace function public.wa_registrar_llegada_material(
  p_empresa_id uuid,
  p_user_id uuid,
  p_id uuid,
  p_recibidos jsonb default null   -- null = llegó todo; [{id, cantidad_recibida}] total por ítem
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_estado text;
  v_nuevo text;
begin
  if not exists (select 1 from user_companies
                 where user_id = p_user_id and empresa_id = p_empresa_id
                   and rol in ('dueno','administrativo')) then
    raise exception 'usuario sin acceso a la empresa' using errcode = '42501';
  end if;
  select estado into v_estado from solicitudes_material where id = p_id and empresa_id = p_empresa_id;
  if v_estado is null then raise exception 'solicitud no encontrada' using errcode = 'P0002'; end if;
  if v_estado not in ('solicitado','comprado','recibido_parcial') then
    raise exception 'la solicitud está %', v_estado using errcode = '22023';
  end if;

  if p_recibidos is null then
    update solicitud_material_items set cantidad_recibida = cantidad where solicitud_id = p_id;
  else
    update solicitud_material_items it
       set cantidad_recibida = least(greatest((r->>'cantidad_recibida')::numeric, 0), it.cantidad)
      from jsonb_array_elements(p_recibidos) r
     where it.solicitud_id = p_id and it.id = (r->>'id')::uuid;
  end if;

  v_nuevo := case when exists (
    select 1 from solicitud_material_items where solicitud_id = p_id and cantidad_recibida < cantidad)
    then 'recibido_parcial' else 'recibido' end;

  update solicitudes_material
     set estado = v_nuevo, recibido_por = p_user_id, recibido_at = now()
   where id = p_id and empresa_id = p_empresa_id;
  return v_nuevo;
end;
$$;

revoke all on function public.wa_crear_solicitud_material(uuid, uuid, uuid, jsonb, date, text, boolean) from public, anon, authenticated;
revoke all on function public.wa_registrar_llegada_material(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.wa_crear_solicitud_material(uuid, uuid, uuid, jsonb, date, text, boolean) to service_role;
grant execute on function public.wa_registrar_llegada_material(uuid, uuid, uuid, jsonb) to service_role;

commit;
