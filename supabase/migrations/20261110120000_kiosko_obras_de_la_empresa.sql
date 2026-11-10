-- Kiosco: el trabajador puede marcar en cualquier obra activa de su empresa,
-- no solo en las asignadas (antes, con una sola obra asignada, el kiosco la
-- elegía solo y el turno quedaba en una obra donde no estaba).
--
-- "Obra activa" = no finalizada y no cotizada (mismo criterio que
-- obrasReasignables en ControlAsistencia). Las asignadas se mantienen aunque
-- estén cotizadas, para no cambiarle el kiosco a nadie; las finalizadas nunca.

-- Cambia el tipo de retorno (agrega lat, lng, asignada) → drop + create.
drop function if exists public.kiosko_get_obras(uuid, uuid);

create function public.kiosko_get_obras(p_worker_id uuid, p_token uuid)
returns table(id uuid, nombre text, direccion text, lat numeric, lng numeric, asignada boolean)
language plpgsql stable security definer
set search_path to 'public'
as $$
begin
  if not public._kiosko_valido(p_worker_id, p_token) then
    raise exception 'Sesión de kiosco inválida o expirada' using errcode = '28000';
  end if;

  return query
    select p.id, p.nombre, p.direccion, p.lat, p.lng, (wp.worker_id is not null) as asignada
    from public.projects p
    join public.workers w on w.id = p_worker_id
    left join public.worker_projects wp on wp.project_id = p.id and wp.worker_id = p_worker_id
    where coalesce(p.estado, '') <> 'finalizada'
      and (
        wp.worker_id is not null
        or (p.empresa_id = w.empresa_id and coalesce(p.estado, '') <> 'cotizada')
      )
    order by (wp.worker_id is not null) desc, p.nombre;
end;
$$;

grant execute on function public.kiosko_get_obras(uuid, uuid) to anon;

-- Antes no se validaba la obra: con el token de un trabajador se podía
-- marcar en cualquier project_id (incluso de otra empresa o finalizado).
-- Ahora solo se acepta una obra de las que devuelve kiosko_get_obras.
create or replace function public.kiosko_registrar_entrada(
  p_worker_id uuid, p_token uuid, p_project_id uuid, p_fecha date,
  p_lat numeric default null, p_lng numeric default null
)
returns public.attendance
language plpgsql security definer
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

  return v_row;
end;
$$;
