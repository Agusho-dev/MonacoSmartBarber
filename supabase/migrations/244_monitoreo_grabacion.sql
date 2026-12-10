-- =============================================================================
-- 244_monitoreo_grabacion.sql — Las cámaras se graban en Google Drive (10/dic/2026)
--
-- APLICADA en prod el 10/dic/2026, ANTES del deploy (el código nuevo lee estas
-- columnas en el latido de los puentes: sin ellas, el latido daría 503). Se
-- aplicó por la MCP sin el bloque ROLLBACK de este comentario (la MCP pide
-- confirmación por cualquier DROP, aunque esté en un comentario: Known Risk #40).
--
-- Pedido de Nacho: que las grabaciones de las cámaras queden guardadas en un
-- Google Drive de 2 TB, «para que quede registro», y que conectarlo sea simple.
--
-- CÓMO FUNCIONA (detalle en .claude/rules/monitoreo.md y puente/README.md)
-- El puente de cada local (la tablet de la entrada) ya recibe todo el tiempo la
-- imagen liviana de cada cámara (1280×720, ~450 kbps). La guarda en archivos de
-- 15 minutos (14.00, 14.15…) y, apenas cierra uno, lo sube DIRECTO a Google
-- Drive: el video no pasa por Vercel ni por Supabase. Para cada archivo el panel
-- abre una «subida» en Drive (una dirección que sirve sólo para ESE archivo) y
-- se la da al puente: el puente nunca tiene acceso al resto del Drive.
-- Un cron (244b) borra lo que pasó los días elegidos (30 por defecto).
--
-- Con las 8 cámaras: ~39 GB por día, ~1,2 TB en 30 días.
--
-- QUÉ AGREGA (todo con RLS prendida y CERO policies, como el resto de monitoreo_*):
--   1. monitoreo_ajustes: la conexión con Drive de la organización (la cuenta, los
--      permisos de Google cifrados con cifrarSecreto, la carpeta raíz, el espacio)
--      y la grabación (prendida o no, cuántos días se guarda).
--   2. monitoreo_camaras.grabar: se puede dejar una cámara sin grabar.
--   3. monitoreo_puentes.grabacion: lo que cuenta el puente en cada latido
--      (qué graba, cuánto tiene por subir, la última subida, el último error).
--   4. monitoreo_grabaciones: un renglón por archivo, para saber qué hay en Drive
--      y borrarlo a tiempo. camara_id queda en NULL si se quita la cámara: sus
--      archivos se siguen borrando cuando vencen.
--   5. monitoreo_drive_estados: el `state` del OAuth de Google (un uso, 10 min,
--      con el verificador de PKCE).
--   6. monitoreo_drive_carpetas: las carpetas que ya se crearon en Drive
--      (raíz, sucursal, día), para no buscarlas en cada archivo.
--
-- DECISIONES
--   - Sin FK a staff (Known Risk #15): `*_por` son referencias blandas a auth.users.
--   - Ninguna clave compuesta con dos FKs (PostgREST las tomaría como tabla puente):
--     monitoreo_grabaciones tiene su propio id (lo inventa el puente) y
--     monitoreo_drive_carpetas una sola FK.
--   - Aditiva e idempotente: el código que ya está en producción no lee nada de
--     esto, así que se puede aplicar antes del deploy.
--
-- ROLLBACK (a mano):
--   drop table if exists public.monitoreo_grabaciones, public.monitoreo_drive_estados,
--     public.monitoreo_drive_carpetas;
--   alter table public.monitoreo_camaras drop column if exists grabar;
--   alter table public.monitoreo_puentes drop column if exists grabacion;
--   alter table public.monitoreo_ajustes drop column if exists grabacion_activa, …
--     (las columnas grabacion_* y drive_* de la sección 1).
-- =============================================================================

-- ── 1. La conexión con Drive y la grabación, por organización ───────────────

alter table public.monitoreo_ajustes
  add column if not exists grabacion_activa      boolean not null default false,
  add column if not exists grabacion_dias        smallint not null default 30,
  -- La cuenta de Google donde se guarda (su mail, para mostrarla).
  add column if not exists drive_cuenta          text,
  add column if not exists drive_nombre          text,
  -- El permiso duradero (refresh token) y el de una hora (access token), cifrados.
  add column if not exists drive_refresh_cifrado text,
  add column if not exists drive_acceso_cifrado  text,
  add column if not exists drive_acceso_vence_at timestamptz,
  -- La carpeta «Cámaras de …» en ese Drive.
  add column if not exists drive_carpeta_id      text,
  -- conectado | error | revocado. NULL = nunca se conectó (o se desconectó).
  add column if not exists drive_estado          text,
  add column if not exists drive_error           text,
  add column if not exists drive_error_at        timestamptz,
  add column if not exists drive_conectado_at    timestamptz,
  add column if not exists drive_conectado_por   uuid,
  -- NULL = se conectó sin la sesión de quien lo pidió (p. ej. desde la app
  -- instalada en el iPhone) y falta que alguien confirme que es la cuenta correcta.
  add column if not exists drive_confirmado_at   timestamptz,
  -- {limite, usado, at}: lo que dice Google del espacio (bytes).
  add column if not exists drive_espacio         jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'monitoreo_ajustes_grabacion_dias_rango') then
    alter table public.monitoreo_ajustes
      add constraint monitoreo_ajustes_grabacion_dias_rango check (grabacion_dias between 1 and 365);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'monitoreo_ajustes_drive_estado_valido') then
    alter table public.monitoreo_ajustes
      add constraint monitoreo_ajustes_drive_estado_valido check (drive_estado is null or drive_estado in ('conectado', 'error', 'revocado'));
  end if;
end $$;

comment on column public.monitoreo_ajustes.grabacion_activa is
  'Monitoreo (mig 244): las cámaras se graban en Google Drive. Sólo graba si además drive_estado = conectado y drive_confirmado_at no es NULL.';
comment on column public.monitoreo_ajustes.drive_refresh_cifrado is
  'Monitoreo (mig 244): el refresh token de Google (alcance drive.file), cifrado con cifrarSecreto. Nunca sale del servidor.';

-- ── 2. Cada cámara se puede dejar sin grabar ─────────────────────────────────

alter table public.monitoreo_camaras
  add column if not exists grabar boolean not null default true;

comment on column public.monitoreo_camaras.grabar is
  'Monitoreo (mig 244): false = esta cámara no se graba aunque la grabación esté prendida. Cambiarlo toca config_at para que el puente se entere.';

-- ── 3. Lo que cuenta el puente de su grabación ───────────────────────────────

alter table public.monitoreo_puentes
  add column if not exists grabacion jsonb not null default '{}'::jsonb;

comment on column public.monitoreo_puentes.grabacion is
  'Monitoreo (mig 244): lo que contó el puente en su último latido: {grabando[], pendientes, pendientesMB, ultimaSubida, error, perdidos, libreMB}.';

-- ── 4. Un renglón por archivo de video ───────────────────────────────────────

create table if not exists public.monitoreo_grabaciones (
  -- Lo inventa el puente al empezar el archivo: así un reintento no duplica nada.
  id               uuid primary key,
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  branch_id        uuid not null references public.branches(id) on delete cascade,
  camara_id        uuid references public.monitoreo_camaras(id) on delete set null,
  camara_nombre    text not null,
  empezo_at        timestamptz not null,
  termino_at       timestamptz not null,
  bytes            bigint not null check (bytes > 0),
  cuadros          integer not null default 0,
  ancho            smallint,
  alto             smallint,
  -- subiendo: el panel abrió la subida y el puente está mandando los bytes.
  -- subida: está en Drive (drive_archivo_id).
  estado           text not null default 'subiendo' check (estado in ('subiendo', 'subida')),
  -- A qué cuenta se subió: si después se conecta otra, éstos ya no se pueden borrar desde acá.
  drive_cuenta     text not null,
  drive_archivo_id text,
  subida_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists monitoreo_grabaciones_vencen_idx on public.monitoreo_grabaciones (organization_id, estado, termino_at);
create index if not exists monitoreo_grabaciones_camara_idx on public.monitoreo_grabaciones (camara_id, termino_at desc);
create index if not exists monitoreo_grabaciones_sucursal_idx on public.monitoreo_grabaciones (branch_id, termino_at desc);

comment on table public.monitoreo_grabaciones is
  'Monitoreo (mig 244): cada archivo de video subido (o subiéndose) a Google Drive. Un renglón se borra cuando se borra su archivo (cron monitoreo-grabaciones). Sólo service_role.';

alter table public.monitoreo_grabaciones enable row level security;
revoke all on public.monitoreo_grabaciones from anon, authenticated;

-- ── 5. El `state` del OAuth de Google ────────────────────────────────────────

create table if not exists public.monitoreo_drive_estados (
  state           text primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  creado_por      uuid,
  code_verifier   text not null,
  expira_at       timestamptz not null,
  usado_at        timestamptz,
  created_at      timestamptz not null default now()
);

comment on table public.monitoreo_drive_estados is
  'Monitoreo (mig 244): el state del OAuth de Google Drive. Un uso, 10 minutos; se quema con un UPDATE condicional antes de canjear el code. Sólo service_role.';

alter table public.monitoreo_drive_estados enable row level security;
revoke all on public.monitoreo_drive_estados from anon, authenticated;

-- ── 6. Las carpetas que ya existen en Drive ──────────────────────────────────

create table if not exists public.monitoreo_drive_carpetas (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- La cuenta de Google: si se conecta otra, sus carpetas son otras.
  cuenta          text not null,
  -- 'raiz' · 'sucursal:<uuid>' · 'dia:<uuid>:2026-12-10'
  clave           text not null check (char_length(clave) between 4 and 80),
  drive_id        text not null,
  -- Sólo las de un día: cuál (para borrarlas cuando vencen).
  fecha           date,
  created_at      timestamptz not null default now(),
  primary key (organization_id, cuenta, clave)
);

create index if not exists monitoreo_drive_carpetas_fecha_idx on public.monitoreo_drive_carpetas (organization_id, fecha) where fecha is not null;

comment on table public.monitoreo_drive_carpetas is
  'Monitoreo (mig 244): las carpetas creadas en Google Drive (raíz, sucursal, día), para no buscarlas en cada archivo. Si alguien la borra en Drive, se vuelve a crear. Sólo service_role.';

alter table public.monitoreo_drive_carpetas enable row level security;
revoke all on public.monitoreo_drive_carpetas from anon, authenticated;
