-- =============================================================================
-- 242_monitoreo.sql — Monitoreo: las cámaras de cada sucursal (2/dic/2026)
--
-- Pedido de Nacho: una sección «Monitoreo» donde conectar las 8 cámaras que se
-- compraron (Mercusys MC210, 2 por sucursal) y ver todas las barberías, divididas
-- por sucursal. Más adelante, visión por computadora: cuánto trabaja cada
-- barbero, cuándo entra un cliente, avisos.
--
-- CÓMO FUNCIONA
-- La MC210 no tiene API en la nube: entrega su video (RTSP) y su giro (ONVIF)
-- sólo adentro del wifi del local. Por eso en cada sucursal corre un PUENTE (la
-- carpeta puente/), un programa en una compu que queda prendida: se conecta a las
-- cámaras y le manda el video directo al navegador por WebRTC. El video NUNCA
-- pasa por Vercel ni por Supabase y no se guarda en ningún lado: acá sólo viven
-- la configuración y el estado.
--
-- TABLAS (todas con RLS prendida y CERO policies: sólo el servidor, como las de
-- la 237 y la 238). Guardan credenciales de cámaras que filman gente.
--   1. monitoreo_puentes: una por sucursal. El código de vinculación va como
--      hash y vence; el secreto del puente, cifrado (src/lib/crypto/secretos.ts).
--   2. monitoreo_camaras: la dirección en la red del local, la cuenta de la
--      cámara (la clave cifrada) y su último estado, que escribe el latido.
--   3. monitoreo_eventos: hoy, los cortes de señal de cámaras y puentes. Es
--      también donde van a caer los eventos de la IA: un tipo, cuándo empezó,
--      cuándo terminó y los datos.
--   4. monitoreo_ajustes: por organización, las credenciales del intermediario
--      (TURN) para las redes que no dejan pasar el video directo.
--
-- DECISIONES
--   - Sin FK a staff (Known Risk #15): `creado_por` es una referencia blanda a
--     auth.users.
--   - Ninguna clave compuesta con dos FKs: PostgREST las toma como tabla puente
--     y vuelve ambiguos los embeds que ya existen entre esas dos tablas.
--   - `identidad` es el identificador propio de la cámara (ONVIF). El router le
--     puede cambiar la IP: el puente la reencuentra por ahí y la actualiza.
--
-- EL MÓDULO: `monitoring`, escondido (status hidden), con un grant para Monaco,
-- igual que mobile_app el 27/nov. Las demás organizaciones no ven la sección.
--
-- Aditiva e idempotente: no toca ninguna tabla ni función existente.
--
-- ROLLBACK:
--   drop table if exists public.monitoreo_eventos, public.monitoreo_camaras,
--     public.monitoreo_puentes, public.monitoreo_ajustes;
--   delete from public.modules where id = 'monitoring';  -- arrastra el grant
-- =============================================================================

-- ── 1. El puente de cada sucursal ────────────────────────────────────────────

create table if not exists public.monitoreo_puentes (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  -- Una compu por sucursal. Vincular otra reemplaza a la anterior.
  branch_id        uuid not null unique references public.branches(id) on delete cascade,
  -- sha256 del código que se escribe una sola vez en la compu del local. NULL = no hay ninguno vivo.
  codigo_hash      text unique,
  codigo_vence_at  timestamptz,
  -- El secreto con que el puente se identifica y verifica lo que le llega, cifrado.
  secreto_cifrado  text,
  vinculado_at     timestamptz,
  ultimo_latido_at timestamptz,
  version          text,
  -- {nombre, so, plataforma, node, ip}: para reconocer la compu.
  equipo           jsonb not null default '{}'::jsonb,
  creado_por       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists monitoreo_puentes_org_idx on public.monitoreo_puentes (organization_id);

comment on table public.monitoreo_puentes is
  'Monitoreo (mig 242): la compu de cada sucursal que conecta sus cámaras (programa en puente/). Vinculada = secreto_cifrado not null; en línea = latido de menos de 2,5 min. Sólo service_role.';

alter table public.monitoreo_puentes enable row level security;
revoke all on public.monitoreo_puentes from anon, authenticated;

-- ── 2. Las cámaras ───────────────────────────────────────────────────────────

create table if not exists public.monitoreo_camaras (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id       uuid not null references public.branches(id) on delete cascade,
  nombre          text not null check (char_length(btrim(nombre)) between 1 and 40),
  orden           smallint not null default 0,

  -- Cómo se llega, desde la red del local.
  host            text not null check (host ~ '^[A-Za-z0-9.-]{1,253}$'),
  puerto_rtsp     integer not null default 554 check (puerto_rtsp between 1 and 65535),
  puerto_onvif    integer not null default 2020 check (puerto_onvif between 1 and 65535),
  ruta_nitida     text not null default '/stream1' check (ruta_nitida ~ '^/[^\s]{0,200}$'),
  ruta_fluida     text not null default '/stream2' check (ruta_fluida ~ '^/[^\s]{0,200}$'),
  -- La «cuenta de la cámara» que se crea en la app de Mercusys (no es la cuenta de Mercusys).
  usuario         text not null check (char_length(usuario) between 1 and 64),
  clave_cifrada   text not null,

  -- Quién es.
  identidad       text,
  marca           text,
  modelo          text,
  firmware        text,

  -- Cómo se usa.
  con_sonido      boolean not null default false,
  invertir_x      boolean not null default false,
  invertir_y      boolean not null default false,
  -- La última vez que cambió algo de lo de arriba: el puente baja la configuración sólo si cambió.
  config_at       timestamptz not null default now(),

  -- Cómo está (lo escribe el latido del puente).
  estado          text not null default 'conectando' check (estado in ('en_vivo', 'conectando', 'sin_senal')),
  motivo          text,
  detalle         text,
  estado_at       timestamptz not null default now(),
  ultimo_vivo_at  timestamptz,
  -- {ancho, alto, cps, kbps, giro, conexiones}
  medicion        jsonb not null default '{}'::jsonb,

  creada_por      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists monitoreo_camaras_org_idx on public.monitoreo_camaras (organization_id, branch_id, orden);
-- La misma cámara no se carga dos veces en un local.
create unique index if not exists monitoreo_camaras_identidad_idx
  on public.monitoreo_camaras (branch_id, identidad) where identidad is not null;

comment on table public.monitoreo_camaras is
  'Monitoreo (mig 242): las cámaras IP de cada sucursal. La clave va cifrada con cifrarSecreto y sólo la recibe, por HTTPS, el puente de esa sucursal. Sólo service_role.';

alter table public.monitoreo_camaras enable row level security;
revoke all on public.monitoreo_camaras from anon, authenticated;

-- ── 3. Lo que pasó ───────────────────────────────────────────────────────────

create table if not exists public.monitoreo_eventos (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  branch_id       uuid not null references public.branches(id) on delete cascade,
  -- NULL = es del puente (de la compu del local), no de una cámara.
  camara_id       uuid references public.monitoreo_camaras(id) on delete cascade,
  -- Hoy: 'camara_sin_senal' y 'puente_desconectado'.
  tipo            text not null check (tipo ~ '^[a-z_]{3,40}$'),
  empezo_at       timestamptz not null default now(),
  -- NULL = sigue pasando.
  termino_at      timestamptz,
  datos           jsonb not null default '{}'::jsonb
);

create index if not exists monitoreo_eventos_camara_idx on public.monitoreo_eventos (camara_id, empezo_at desc);
create index if not exists monitoreo_eventos_sucursal_idx on public.monitoreo_eventos (branch_id, empezo_at desc);
-- Un solo corte abierto por cámara, aunque dos latidos se pisen.
create unique index if not exists monitoreo_eventos_abierto_idx
  on public.monitoreo_eventos (camara_id, tipo) where termino_at is null and camara_id is not null;

comment on table public.monitoreo_eventos is
  'Monitoreo (mig 242): cortes de señal y, más adelante, lo que detecte la IA sobre las cámaras. termino_at null = sigue pasando. Sólo service_role.';

alter table public.monitoreo_eventos enable row level security;
revoke all on public.monitoreo_eventos from anon, authenticated;

-- ── 4. El intermediario para las redes difíciles ─────────────────────────────

create table if not exists public.monitoreo_ajustes (
  organization_id     uuid primary key references public.organizations(id) on delete cascade,
  -- Cloudflare Realtime TURN: «Turn Token ID» y «API Token» (éste, cifrado).
  turn_key_id         text,
  turn_token_cifrado  text,
  actualizado_por     uuid,
  updated_at          timestamptz not null default now()
);

comment on table public.monitoreo_ajustes is
  'Monitoreo (mig 242): credenciales de TURN (Cloudflare Realtime) de la organización, para ver desde redes que no dejan pasar el video directo. Sólo service_role.';

alter table public.monitoreo_ajustes enable row level security;
revoke all on public.monitoreo_ajustes from anon, authenticated;

-- ── 5. El módulo y el permiso de Monaco para usarlo ──────────────────────────

insert into public.modules (id, name, description, icon, category, status, feature_key, included_in_plans, sort_order)
values (
  'monitoring',
  'Monitoreo con cámaras',
  'Las cámaras de cada sucursal en vivo, junto con lo que pasa en la fila.',
  'Cctv',
  'core',
  'hidden',
  'monitoring.enabled',
  array[]::text[],
  900
)
on conflict (id) do nothing;

insert into public.organization_modules (organization_id, module_id, source, notes)
select o.id, 'monitoring', 'grant', 'Activado el 2/12/2026 a pedido de Nacho: cámaras Mercusys MC210, 2 por sucursal.'
from public.organizations o
where o.slug = 'monaco'
on conflict (organization_id, module_id) do nothing;
