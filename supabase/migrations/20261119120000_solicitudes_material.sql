-- =====================================================================
-- Pedidos de materiales por obra (solicitado → comprado → recibido).
-- Fase A de la feature "Por comprar". Rollback en
-- supabase/rollback/20261119120000_down.sql
--
-- RLS: patrón del cotizador vía tiene_acceso_empresa(empresa_id)
-- (dueño o administrativo de ESA empresa, ver 20260830224155_fase1_rls_fix).
-- Sin delete: las solicitudes se cancelan, no se borran.
-- providers es global (sin empresa_id) — provider_id apunta a esa tabla tal cual.
-- =====================================================================
begin;

-- Trigger genérico updated_at (el repo no tenía uno).
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create table public.solicitudes_material (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.companies(id),
  project_id uuid references public.projects(id),
  estado text not null default 'solicitado'
    check (estado in ('por_revisar','solicitado','comprado','recibido_parcial','recibido','cancelado')),
  canal text not null default 'app' check (canal in ('whatsapp','app','externo')),
  texto_original text,
  fecha_necesaria date,
  nota text,
  solicitado_por uuid not null references public.users(id),
  provider_id uuid references public.providers(id),
  comprado_por uuid references public.users(id),
  comprado_at timestamptz,
  fecha_estimada_llegada date,
  recibido_por uuid references public.users(id),
  recibido_at timestamptz,
  cancelado_por uuid references public.users(id),
  cancelado_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (estado = 'por_revisar' or project_id is not null)
);

create table public.solicitud_material_items (
  id uuid primary key default gen_random_uuid(),
  solicitud_id uuid not null references public.solicitudes_material(id) on delete cascade,
  empresa_id uuid not null references public.companies(id),
  material text not null,
  cantidad numeric not null check (cantidad > 0),
  unidad text,
  cantidad_recibida numeric not null default 0 check (cantidad_recibida >= 0)
);

-- archivo_url: mismo mecanismo que documents (bucket privado 'documents',
-- se guarda la URL con formato público y se ve con URL firmada).
create table public.solicitud_material_adjuntos (
  id uuid primary key default gen_random_uuid(),
  solicitud_id uuid not null references public.solicitudes_material(id) on delete cascade,
  empresa_id uuid not null references public.companies(id),
  archivo_url text not null,
  subido_por uuid references public.users(id),
  created_at timestamptz not null default now()
);

alter table public.expenses add column solicitud_id uuid references public.solicitudes_material(id);

create index solicitudes_material_empresa_estado_fecha_idx
  on public.solicitudes_material (empresa_id, estado, fecha_necesaria);
create index solicitudes_material_project_idx on public.solicitudes_material (project_id);
create index solicitud_material_items_solicitud_idx on public.solicitud_material_items (solicitud_id);
create index solicitud_material_adjuntos_solicitud_idx on public.solicitud_material_adjuntos (solicitud_id);

create trigger solicitudes_material_updated_at
  before update on public.solicitudes_material
  for each row execute function public.set_updated_at();

-- ── RLS ──────────────────────────────────────────────────────────
alter table public.solicitudes_material enable row level security;
alter table public.solicitud_material_items enable row level security;
alter table public.solicitud_material_adjuntos enable row level security;

-- solicitudes: además de la empresa, la obra (si hay) debe ser de la misma empresa.
create policy solicitudes_material_select on public.solicitudes_material
  for select to authenticated
  using (public.tiene_acceso_empresa(empresa_id));

create policy solicitudes_material_insert on public.solicitudes_material
  for insert to authenticated
  with check (
    public.tiene_acceso_empresa(empresa_id)
    and (project_id is null or exists (
      select 1 from public.projects p
      where p.id = solicitudes_material.project_id and p.empresa_id = solicitudes_material.empresa_id))
  );

create policy solicitudes_material_update on public.solicitudes_material
  for update to authenticated
  using (public.tiene_acceso_empresa(empresa_id))
  with check (
    public.tiene_acceso_empresa(empresa_id)
    and (project_id is null or exists (
      select 1 from public.projects p
      where p.id = solicitudes_material.project_id and p.empresa_id = solicitudes_material.empresa_id))
  );

-- ítems y adjuntos: empresa propia y misma empresa que la solicitud padre.
create policy solicitud_material_items_select on public.solicitud_material_items
  for select to authenticated
  using (public.tiene_acceso_empresa(empresa_id));

create policy solicitud_material_items_insert on public.solicitud_material_items
  for insert to authenticated
  with check (
    public.tiene_acceso_empresa(empresa_id)
    and exists (select 1 from public.solicitudes_material s
                where s.id = solicitud_material_items.solicitud_id
                  and s.empresa_id = solicitud_material_items.empresa_id)
  );

create policy solicitud_material_items_update on public.solicitud_material_items
  for update to authenticated
  using (public.tiene_acceso_empresa(empresa_id))
  with check (
    public.tiene_acceso_empresa(empresa_id)
    and exists (select 1 from public.solicitudes_material s
                where s.id = solicitud_material_items.solicitud_id
                  and s.empresa_id = solicitud_material_items.empresa_id)
  );

create policy solicitud_material_adjuntos_select on public.solicitud_material_adjuntos
  for select to authenticated
  using (public.tiene_acceso_empresa(empresa_id));

create policy solicitud_material_adjuntos_insert on public.solicitud_material_adjuntos
  for insert to authenticated
  with check (
    public.tiene_acceso_empresa(empresa_id)
    and exists (select 1 from public.solicitudes_material s
                where s.id = solicitud_material_adjuntos.solicitud_id
                  and s.empresa_id = solicitud_material_adjuntos.empresa_id)
  );

create policy solicitud_material_adjuntos_update on public.solicitud_material_adjuntos
  for update to authenticated
  using (public.tiene_acceso_empresa(empresa_id))
  with check (public.tiene_acceso_empresa(empresa_id));

-- Ítems: solo se pueden borrar mientras la solicitud está por_revisar
-- (al "Completar" un pedido que la IA no entendió se reemplazan sus ítems).
create policy solicitud_material_items_delete on public.solicitud_material_items
  for delete to authenticated
  using (
    public.tiene_acceso_empresa(empresa_id)
    and exists (select 1 from public.solicitudes_material s
                where s.id = solicitud_material_items.solicitud_id and s.estado = 'por_revisar')
  );

-- ── RPC de la app (SECURITY INVOKER: corren con el JWT del usuario, RLS
-- aplica igual; existen solo para que solicitud + ítems queden en una
-- sola transacción). empresa_id y usuario salen de la sesión, no del cliente
-- (empresa_id se valida con RLS). ───────────────────────────────────
create or replace function public.crear_solicitud_material(
  p_empresa_id uuid,
  p_project_id uuid,
  p_items jsonb,                     -- [{material, cantidad, unidad}]
  p_fecha_necesaria date default null,
  p_nota text default null,
  p_externo boolean default false,   -- "Pedido por fuera": nace comprado
  p_provider_id uuid default null,
  p_fecha_estimada_llegada date default null
)
returns uuid
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'sin sesión' using errcode = '42501'; end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'el pedido no tiene ítems' using errcode = '22023';
  end if;

  insert into solicitudes_material (
    empresa_id, project_id, estado, canal, fecha_necesaria, nota, solicitado_por,
    provider_id, comprado_por, comprado_at, fecha_estimada_llegada)
  values (
    p_empresa_id, p_project_id,
    case when p_externo then 'comprado' else 'solicitado' end,
    case when p_externo then 'externo' else 'app' end,
    p_fecha_necesaria, nullif(trim(p_nota), ''), auth.uid(),
    case when p_externo then p_provider_id end,
    case when p_externo then auth.uid() end,
    case when p_externo then now() end,
    case when p_externo then p_fecha_estimada_llegada end)
  returning id into v_id;

  insert into solicitud_material_items (solicitud_id, empresa_id, material, cantidad, unidad)
  select v_id, p_empresa_id, trim(i->>'material'), (i->>'cantidad')::numeric, nullif(trim(i->>'unidad'), '')
  from jsonb_array_elements(p_items) i;

  return v_id;
end;
$$;

-- "Completar" un pedido por_revisar: obra + ítems definitivos → solicitado.
create or replace function public.completar_solicitud_material(
  p_id uuid,
  p_project_id uuid,
  p_items jsonb,
  p_fecha_necesaria date default null,
  p_nota text default null
)
returns void
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_empresa uuid;
begin
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'el pedido no tiene ítems' using errcode = '22023';
  end if;
  select empresa_id into v_empresa from solicitudes_material where id = p_id and estado = 'por_revisar';
  if v_empresa is null then raise exception 'la solicitud ya no está por revisar' using errcode = 'P0002'; end if;

  delete from solicitud_material_items where solicitud_id = p_id;
  insert into solicitud_material_items (solicitud_id, empresa_id, material, cantidad, unidad)
  select p_id, v_empresa, trim(i->>'material'), (i->>'cantidad')::numeric, nullif(trim(i->>'unidad'), '')
  from jsonb_array_elements(p_items) i;

  update solicitudes_material
     set project_id = p_project_id, estado = 'solicitado',
         fecha_necesaria = p_fecha_necesaria,
         nota = coalesce(nullif(trim(p_nota), ''), nota)
   where id = p_id;
end;
$$;

-- "Marcar llegó". p_recibidos null = llegó todo; si no, [{id, cantidad_recibida}]
-- con el TOTAL recibido de cada ítem. Algún ítem corto → recibido_parcial.
create or replace function public.registrar_llegada_material(
  p_id uuid,
  p_recibidos jsonb default null
)
returns text
language plpgsql
security invoker
set search_path to 'public'
as $$
declare
  v_estado text;
  v_nuevo text;
begin
  if auth.uid() is null then raise exception 'sin sesión' using errcode = '42501'; end if;
  select estado into v_estado from solicitudes_material where id = p_id;
  if v_estado is null then raise exception 'solicitud no encontrada' using errcode = 'P0002'; end if;
  if v_estado not in ('solicitado','comprado','recibido_parcial') then
    raise exception 'la solicitud está %, no se puede marcar llegada', v_estado using errcode = '22023';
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
     set estado = v_nuevo, recibido_por = auth.uid(), recibido_at = now()
   where id = p_id;
  return v_nuevo;
end;
$$;

revoke all on function public.crear_solicitud_material(uuid, uuid, jsonb, date, text, boolean, uuid, date) from public, anon;
revoke all on function public.completar_solicitud_material(uuid, uuid, jsonb, date, text) from public, anon;
revoke all on function public.registrar_llegada_material(uuid, jsonb) from public, anon;
grant execute on function public.crear_solicitud_material(uuid, uuid, jsonb, date, text, boolean, uuid, date) to authenticated;
grant execute on function public.completar_solicitud_material(uuid, uuid, jsonb, date, text) to authenticated;
grant execute on function public.registrar_llegada_material(uuid, jsonb) to authenticated;

-- anon no necesita nada de esto.
revoke all on public.solicitudes_material, public.solicitud_material_items, public.solicitud_material_adjuntos from anon;

commit;
