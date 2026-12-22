-- Kiosco de asistencia: un maestro marcó con el PIN de otro y vio cuánto le pagan.
-- 1) Horas y pago los calcula el servidor (antes los mandaba el teléfono y se
--    guardaban sin revisar). Misma regla que horasBaseJornada/registrarSalida:
--    jornada completa (8 h, sábado 6,5 h) = valor diario; menos = proporcional.
-- 2) El valor diario y el pago ya no se envían al teléfono.
-- 3) Tope de intentos de PIN: 8 fallidos en 10 minutos por conexión, o 60 por
--    empresa, bloquea 10 minutos.
-- 4) kiosko_cerrar_sesion: "Salir" invalida el código de sesión en el servidor.
-- Las firmas no cambian: la app antigua guardada en los teléfonos sigue andando.
-- Rollback: supabase/rollback/20261222120000_down.sql
begin;

create table public.kiosko_intentos_pin (
  id          bigint generated always as identity primary key,
  origen      text not null,
  empresa     text not null,
  created_at  timestamptz not null default now()
);
create index kiosko_intentos_pin_origen_idx on public.kiosko_intentos_pin (origen, created_at desc);
create index kiosko_intentos_pin_empresa_idx on public.kiosko_intentos_pin (empresa, created_at desc);
alter table public.kiosko_intentos_pin enable row level security;
revoke all on public.kiosko_intentos_pin from anon, authenticated;

create or replace function public.verify_worker_pin_only(p_pin text, p_company_slug text)
returns table(id uuid, nombre text, avatar text, valor_hora numeric, session_token uuid)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_headers jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_origen  text;
  v_worker  record;
  v_token   uuid;
begin
  v_origen := coalesce(
    nullif(v_headers ->> 'cf-connecting-ip', ''),
    nullif(trim(split_part(v_headers ->> 'x-forwarded-for', ',', 1)), ''),
    'desconocido');

  if (v_origen <> 'desconocido' and (select count(*) from public.kiosko_intentos_pin
      where origen = v_origen and created_at > now() - interval '10 minutes') >= 8)
     or (select count(*) from public.kiosko_intentos_pin
         where empresa = p_company_slug and created_at > now() - interval '10 minutes') >= 60 then
    raise exception 'Demasiados intentos con PIN incorrecto' using errcode = 'P0001', hint = 'pin_bloqueado';
  end if;

  select w.id, w.nombre, w.avatar into v_worker
  from public.workers w
  join public.companies c on c.id = w.empresa_id
  where w.pin = p_pin and w.activo = true and c.slug = p_company_slug
  limit 1;

  if v_worker.id is null then
    insert into public.kiosko_intentos_pin (origen, empresa) values (v_origen, coalesce(p_company_slug, ''));
    if random() < 0.02 then
      delete from public.kiosko_intentos_pin where created_at < now() - interval '1 day';
    end if;
    return;
  end if;

  insert into public.worker_kiosk_sessions (worker_id)
  values (v_worker.id)
  returning worker_kiosk_sessions.token into v_token;

  -- valor_hora queda en null: el teléfono no necesita saber cuánto se paga.
  return query select v_worker.id, v_worker.nombre, v_worker.avatar, null::numeric, v_token;
end;
$$;

create or replace function public.kiosko_get_estado(p_worker_id uuid, p_token uuid, p_fecha date)
returns table(id uuid, worker_id uuid, project_id uuid, fecha date, entrada timestamptz, salida timestamptz, valor_hora numeric, proyecto_nombre text, proyecto_direccion text)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if not public._kiosko_valido(p_worker_id, p_token) then
    raise exception 'Sesión de kiosco inválida o expirada' using errcode = '28000';
  end if;

  return query
    select a.id, a.worker_id, a.project_id, a.fecha, a.entrada, a.salida, null::numeric,
           p.nombre, p.direccion
    from public.attendance a
    join public.projects p on p.id = a.project_id
    where a.worker_id = p_worker_id
      and a.fecha = p_fecha
      and a.salida is null
    limit 1;
end;
$$;

create or replace function public.kiosko_registrar_entrada(p_worker_id uuid, p_token uuid, p_project_id uuid, p_fecha date, p_lat numeric default null, p_lng numeric default null)
returns public.attendance
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_valor_hora numeric;
  v_row public.attendance;
begin
  if not public._kiosko_valido(p_worker_id, p_token) then
    raise exception 'Sesión de kiosco inválida o expirada' using errcode = '28000';
  end if;

  if not exists (
    select 1
    from public.projects p
    join public.workers w on w.id = p_worker_id
    left join public.worker_projects wp on wp.project_id = p.id and wp.worker_id = p_worker_id
    where p.id = p_project_id
      and coalesce(p.estado, '') <> 'finalizada'
      and (
        wp.worker_id is not null
        or (p.empresa_id = w.empresa_id and coalesce(p.estado, '') <> 'cotizada')
      )
  ) then
    raise exception 'Obra no disponible para marcar' using errcode = 'P0001', hint = 'obra_no_disponible';
  end if;

  select valor_hora into v_valor_hora from public.workers where id = p_worker_id;

  insert into public.attendance (worker_id, project_id, fecha, entrada, lat_entrada, lng_entrada, valor_hora)
  values (p_worker_id, p_project_id, p_fecha, now(), p_lat, p_lng, v_valor_hora)
  returning * into v_row;

  v_row.valor_hora := null;
  return v_row;
end;
$$;

-- p_horas_trabajadas y p_costo_total se ignoran (quedan en la firma por la app antigua).
create or replace function public.kiosko_registrar_salida(p_worker_id uuid, p_token uuid, p_attendance_id uuid, p_horas_trabajadas numeric, p_costo_total numeric, p_lat numeric default null, p_lng numeric default null)
returns public.attendance
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_att   public.attendance;
  v_horas numeric;
  v_base  numeric;
  v_valor numeric;
  v_row   public.attendance;
begin
  if not public._kiosko_valido(p_worker_id, p_token) then
    raise exception 'Sesión de kiosco inválida o expirada' using errcode = '28000';
  end if;

  select * into v_att from public.attendance
  where id = p_attendance_id and worker_id = p_worker_id
  for update;
  if v_att.id is null then
    raise exception 'Turno no encontrado' using errcode = '28000';
  end if;
  if v_att.salida is not null then
    raise exception 'Este turno ya tiene salida' using errcode = 'P0001', hint = 'turno_cerrado';
  end if;

  v_horas := round(extract(epoch from (now() - v_att.entrada)) / 3600.0, 2);
  v_base  := case when extract(dow from v_att.entrada at time zone 'America/Santiago') = 6 then 6.5 else 8 end;
  v_valor := coalesce(v_att.valor_hora, (select valor_hora from public.workers where id = p_worker_id), 0);

  update public.attendance
  set salida = now(),
      lat_salida = p_lat,
      lng_salida = p_lng,
      horas_trabajadas = v_horas,
      costo_total = (case when v_horas >= v_base then v_valor else round(v_horas / v_base * v_valor) end) + coalesce(v_att.bono, 0)
  where id = v_att.id
  returning * into v_row;

  v_row.valor_hora := null;
  v_row.costo_total := null;
  v_row.bono := null;
  return v_row;
end;
$$;

create or replace function public.kiosko_cerrar_sesion(p_worker_id uuid, p_token uuid)
returns void
language sql
security definer
set search_path to 'public'
as $$
  delete from public.worker_kiosk_sessions where token = p_token and worker_id = p_worker_id;
$$;

revoke all on function public.kiosko_cerrar_sesion(uuid, uuid) from public;
grant execute on function public.kiosko_cerrar_sesion(uuid, uuid) to anon, authenticated;

commit;
