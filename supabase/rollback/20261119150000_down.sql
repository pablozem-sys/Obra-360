-- ROLLBACK de 20261119150000_whatsapp_materiales.sql — NO se ejecuta solo.
-- Antes de correrlo, pasar a 'idle' las sesiones en 'esperando_confirmacion_material'.
begin;
update public.whatsapp_sesiones set estado = 'idle', contexto = '{}'::jsonb where estado = 'esperando_confirmacion_material';
drop function if exists public.wa_registrar_llegada_material(uuid, uuid, uuid, jsonb);
drop function if exists public.wa_crear_solicitud_material(uuid, uuid, uuid, jsonb, date, text, boolean);
alter table public.whatsapp_sesiones drop constraint if exists whatsapp_sesiones_estado_check;
alter table public.whatsapp_sesiones
  add constraint whatsapp_sesiones_estado_check check (estado in ('idle', 'esperando_confirmacion_tarea'));
commit;
