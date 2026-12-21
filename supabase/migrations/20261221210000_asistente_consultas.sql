-- Registro de consultas al asistente in-app: qué se preguntó, qué respondió,
-- qué datos consultó (pasos) y la evaluación 👍/👎 de quien preguntó.
-- ADITIVA: tabla nueva, no toca nada existente.
-- Rollback: supabase/rollback/20261221210000_down.sql
begin;

create table public.asistente_consultas (
  id          uuid primary key default gen_random_uuid(),
  empresa_id  uuid not null references public.companies(id) on delete cascade,
  user_id     uuid not null default auth.uid() references public.users(id) on delete cascade,
  origen      text not null default 'chat' check (origen in ('chat','prueba')),
  pregunta    text not null check (length(pregunta) <= 2000),
  respuesta   text,
  error       text,
  pasos       jsonb not null default '[]'::jsonb,
  voto        smallint check (voto in (-1, 1)),
  comentario  text check (length(comentario) <= 1000),
  revisada    boolean not null default false,
  created_at  timestamptz not null default now()
);

create index asistente_consultas_revisar_idx
  on public.asistente_consultas (empresa_id, created_at desc) where voto = -1 and not revisada;

alter table public.asistente_consultas enable row level security;

-- Cada uno ve lo suyo; el admin de plataforma (misma allowlist que
-- asistente_uso) ve lo de las empresas a las que tiene acceso.
create policy asistente_consultas_select on public.asistente_consultas
  for select to authenticated
  using (
    user_id = auth.uid()
    or (auth.jwt() ->> 'email' = any (array['pablozem@gmail.com']) and public.tiene_acceso_empresa(empresa_id))
  );

create policy asistente_consultas_insert on public.asistente_consultas
  for insert to authenticated
  with check (user_id = auth.uid() and public.tiene_acceso_empresa(empresa_id));

create policy asistente_consultas_update on public.asistente_consultas
  for update to authenticated
  using (
    user_id = auth.uid()
    or (auth.jwt() ->> 'email' = any (array['pablozem@gmail.com']) and public.tiene_acceso_empresa(empresa_id))
  );

-- Supabase da todos los permisos por defecto: se dejan solo los necesarios.
-- Después de guardada, de una consulta solo se puede cambiar la evaluación.
revoke all on public.asistente_consultas from anon, authenticated;
grant select on public.asistente_consultas to authenticated;
grant insert (empresa_id, origen, pregunta, respuesta, error, pasos) on public.asistente_consultas to authenticated;
grant update (voto, comentario, revisada) on public.asistente_consultas to authenticated;

commit;
