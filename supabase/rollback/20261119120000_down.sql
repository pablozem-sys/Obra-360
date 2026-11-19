-- ROLLBACK de 20261119120000_solicitudes_material.sql — NO se ejecuta solo.
-- Borra los pedidos de materiales (datos incluidos). Correr a mano solo si
-- hay que revertir la feature completa.
begin;
drop function if exists public.registrar_llegada_material(uuid, jsonb);
drop function if exists public.completar_solicitud_material(uuid, uuid, jsonb, date, text);
drop function if exists public.crear_solicitud_material(uuid, uuid, jsonb, date, text, boolean, uuid, date);
alter table public.expenses drop column if exists solicitud_id;
drop table if exists public.solicitud_material_adjuntos;
drop table if exists public.solicitud_material_items;
drop table if exists public.solicitudes_material;
drop function if exists public.set_updated_at();
commit;
