-- =============================================================================
-- 244b_cron_monitoreo_grabaciones.sql — el mantenimiento de las grabaciones
--
-- APLICADA en prod el 10/dic/2026, después del deploy f68c117 (curl a la ruta:
-- 200 {"ok":true,"organizaciones":0,…}). Job 30. Por la MCP, sin el bloque
-- ROLLBACK de este comentario (Known Risk #40).
--
-- Cada hora pg_cron le pega a /api/cron/monitoreo-grabaciones (mig 244): por cada
-- organización con el Drive conectado, borra lo que pasó los días elegidos, mide
-- el espacio (y si está casi lleno borra lo más viejo antes de tiempo), cierra lo
-- que quedó «subiendo» y borra las carpetas de días vacíos. Sin Drive conectado
-- la ruta contesta enseguida y no hace nada.
--
-- GATE: aplicarla DESPUÉS del deploy que trae /api/cron/monitoreo-grabaciones.
-- Antes, verificar que la ruta existe en producción (un 404 acá es el incidente
-- del Known Risk #26):
--
--   curl -s -w '\n%{http_code}\n' https://monacobarber.vercel.app/api/cron/monitoreo-grabaciones
--
-- (200 con {"ok":true,"organizaciones":…}).
--
-- Known Risk #26: la URL sale del secreto `app_base_url` de Vault, como los
-- demás trigger_*. La ruta NO usa CRON_SECRET (convención del repo): es
-- idempotente; pegarle a mano sólo adelanta lo que iba a hacer.
--
-- VERIFICAR DESPUÉS (net._http_response, NO cron.job_run_details):
--
--   select r.status_code, count(*)
--     from net._http_response r
--    where r.created > now() - interval '3 hours'
--    group by 1;
--
-- ROLLBACK:
--   select cron.unschedule('monitoreo-grabaciones');
--   drop function if exists public.trigger_monitoreo_grabaciones();
-- =============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.trigger_monitoreo_grabaciones()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_url text;
begin
    select decrypted_secret into v_url
      from vault.decrypted_secrets
     where name = 'app_base_url';

    if v_url is null then
        raise warning 'trigger_monitoreo_grabaciones: falta el secreto app_base_url';
        return;
    end if;

    perform net.http_get(
        url                  := v_url || '/api/cron/monitoreo-grabaciones',
        timeout_milliseconds := 60000
    );
end $$;

comment on function public.trigger_monitoreo_grabaciones() is
  'Llamado por pg_cron cada hora (minuto 17). GET a /api/cron/monitoreo-grabaciones (grabaciones de las cámaras en Google Drive, mig 244).';

revoke all on function public.trigger_monitoreo_grabaciones() from public, anon, authenticated;

select cron.schedule('monitoreo-grabaciones', '17 * * * *', $$select public.trigger_monitoreo_grabaciones()$$)
where not exists (select 1 from cron.job where jobname = 'monitoreo-grabaciones');
