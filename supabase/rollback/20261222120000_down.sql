-- Vuelve a las versiones anteriores (baseline + 20261110120000). Ojo: vuelve a
-- confiar en las horas y el pago que manda el teléfono.
begin;
drop function if exists public.kiosko_cerrar_sesion(uuid, uuid);
create or replace function public.verify_worker_pin_only(p_pin text, p_company_slug text)
returns table(id uuid, nombre text, avatar text, valor_hora numeric, session_token uuid)
language plpgsql security definer set search_path to 'public' as $$
declare v_worker record; v_token uuid;
begin
  select w.id, w.nombre, w.avatar, w.valor_hora into v_worker from public.workers w
  join public.companies c on c.id = w.empresa_id
  where w.pin = p_pin and w.activo = true and c.slug = p_company_slug limit 1;
  if v_worker.id is null then return; end if;
  insert into public.worker_kiosk_sessions (worker_id) values (v_worker.id) returning worker_kiosk_sessions.token into v_token;
  return query select v_worker.id, v_worker.nombre, v_worker.avatar, v_worker.valor_hora::numeric, v_token;
end; $$;
create or replace function public.kiosko_get_estado(p_worker_id uuid, p_token uuid, p_fecha date)
returns table(id uuid, worker_id uuid, project_id uuid, fecha date, entrada timestamptz, salida timestamptz, valor_hora numeric, proyecto_nombre text, proyecto_direccion text)
language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public._kiosko_valido(p_worker_id, p_token) then
    raise exception 'Sesión de kiosco inválida o expirada' using errcode = '28000';
  end if;
  return query select a.id, a.worker_id, a.project_id, a.fecha, a.entrada, a.salida, a.valor_hora::numeric, p.nombre, p.direccion
    from public.attendance a join public.projects p on p.id = a.project_id
    where a.worker_id = p_worker_id and a.fecha = p_fecha and a.salida is null limit 1;
end; $$;
create or replace function public.kiosko_registrar_salida(p_worker_id uuid, p_token uuid, p_attendance_id uuid, p_horas_trabajadas numeric, p_costo_total numeric, p_lat numeric default null, p_lng numeric default null)
returns public.attendance language plpgsql security definer set search_path to 'public' as $$
declare v_row public.attendance;
begin
  if not public._kiosko_valido(p_worker_id, p_token) then
    raise exception 'Sesión de kiosco inválida o expirada' using errcode = '28000';
  end if;
  update public.attendance set salida = now(), lat_salida = p_lat, lng_salida = p_lng,
    horas_trabajadas = p_horas_trabajadas, costo_total = p_costo_total
  where id = p_attendance_id and worker_id = p_worker_id returning * into v_row;
  if v_row.id is null then raise exception 'Turno no encontrado' using errcode = '28000'; end if;
  return v_row;
end; $$;
-- kiosko_registrar_entrada: volver a aplicar su versión de 20261110120000_kiosko_obras_de_la_empresa.sql
drop table if exists public.kiosko_intentos_pin;
commit;
