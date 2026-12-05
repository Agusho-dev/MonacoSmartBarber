-- =============================================================================
-- 243 · Historial de acciones del equipo + cierre de caja en efectivo con arqueo
-- 5/dic/2026
--
-- Pedido: un perfil de encargado para Simón (Rondeau) que vea la fila en vivo,
-- mueva clientes y asigne descansos, con registro de todo lo que hace («en caso
-- de que borre clientes, los descansos que asigna… un historial para que podamos
-- revisar»), y que cierre la caja de efectivo al final del día con arqueo.
--
-- 1. historial_acciones: registro de SÓLO AGREGAR. Lo escribe el servidor
--    (service role) desde las acciones de la fila, los descansos y la caja.
--    Nadie lo edita ni lo borra: un trigger lo impide también al service role.
-- 2. cierres_caja: el arqueo del efectivo de una sucursal. Cuenta desde el
--    cierre anterior, no desde la medianoche: lo cobrado después de un cierre
--    entra en el siguiente y un día sin cierre no se pierde.
-- 3. caja_efectivo_calcular / _cerrar / _anular: las cuentas viven en la base,
--    en una sola función, para que la previa de la pantalla y el cierre guardado
--    den el mismo número.
--
-- Sin FKs a staff (embeds ambiguos, Known Risk #15) ni a queue_entries (el SKIP
-- LOCKED de claim_next_for_barber). Los nombres se guardan como foto: el registro
-- tiene que leerse igual aunque la persona se dé de baja.
-- Autosuficiente e idempotente (Known Risk #23).
-- =============================================================================

-- ── 1. Historial de acciones ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.historial_acciones (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  branch_id       uuid,
  creado_at       timestamptz NOT NULL DEFAULT now(),
  accion          text NOT NULL CHECK (accion ~ '^[a-z_]{3,40}$'),
  origen          text NOT NULL CHECK (origen IN ('dashboard', 'panel')),
  actor_staff_id  uuid,
  actor_user_id   uuid,
  actor_nombre    text NOT NULL,
  queue_entry_id  uuid,
  client_id       uuid,
  barber_id       uuid,
  detalle         jsonb NOT NULL DEFAULT '{}'::jsonb
);

COMMENT ON TABLE public.historial_acciones IS
  'Registro de sólo agregar de lo que hace el equipo en la fila, los descansos y la caja (mig 243). Lo escribe el servidor; nadie lo edita ni lo borra.';

CREATE INDEX IF NOT EXISTS idx_historial_org_fecha
  ON public.historial_acciones (organization_id, creado_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_historial_sucursal_fecha
  ON public.historial_acciones (branch_id, creado_at DESC);
CREATE INDEX IF NOT EXISTS idx_historial_actor_fecha
  ON public.historial_acciones (actor_staff_id, creado_at DESC);

ALTER TABLE public.historial_acciones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.historial_acciones FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.historial_acciones_solo_agregar()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Válvula de mantenimiento (retención), a mano y a conciencia:
  --   SET LOCAL app.historial_permitir_borrar = 'si';  y después el borrado.
  IF TG_OP = 'DELETE' AND current_setting('app.historial_permitir_borrar', true) = 'si' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'El historial de acciones no se modifica ni se borra';
END;
$$;

CREATE OR REPLACE TRIGGER trg_historial_acciones_solo_agregar
  BEFORE UPDATE OR DELETE ON public.historial_acciones
  FOR EACH ROW EXECUTE FUNCTION public.historial_acciones_solo_agregar();

CREATE OR REPLACE TRIGGER trg_historial_acciones_sin_vaciar
  BEFORE TRUNCATE ON public.historial_acciones
  FOR EACH STATEMENT EXECUTE FUNCTION public.historial_acciones_solo_agregar();

-- ── 2. Cierres de caja (efectivo) ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.cierres_caja (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  branch_id            uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  -- Día local (zona de la sucursal) en que se hizo el cierre.
  local_date           date NOT NULL,
  -- La ventana que cuenta: desde el cierre vigente anterior (o el comienzo del
  -- día del primer cierre) hasta el momento de este cierre.
  desde                timestamptz NOT NULL,
  hasta                timestamptz NOT NULL,
  cierre_anterior_id   uuid,
  fondo_inicial        numeric(14,2) NOT NULL,
  fondo_origen         text NOT NULL CHECK (fondo_origen IN ('cierre_anterior', 'sucursal')),
  cobros_efectivo      numeric(14,2) NOT NULL,
  cantidad_cobros      integer NOT NULL,
  propinas_efectivo    numeric(14,2) NOT NULL,
  gastos_efectivo      numeric(14,2) NOT NULL,
  esperado             numeric(14,2) NOT NULL,
  -- {"billetes":[{"valor":20000,"cantidad":3},…],"otros":1500}
  arqueo               jsonb NOT NULL,
  contado              numeric(14,2) NOT NULL CHECK (contado >= 0),
  diferencia           numeric(14,2) NOT NULL,
  -- Lo que queda en el cajón de cambio para el próximo turno; el resto se retira.
  fondo_siguiente      numeric(14,2) NOT NULL CHECK (fondo_siguiente >= 0),
  retiro               numeric(14,2) NOT NULL CHECK (retiro >= 0),
  notas                text,
  cerrado_por_staff_id uuid,
  cerrado_por_user_id  uuid,
  cerrado_por_nombre   text NOT NULL,
  -- Una por apertura del formulario: un doble toque o un reintento no duplica.
  clave                uuid NOT NULL UNIQUE,
  anulado_at           timestamptz,
  anulado_por_staff_id uuid,
  anulado_por_nombre   text,
  motivo_anulacion     text,
  creado_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cierres_caja_fondo_no_supera_contado CHECK (fondo_siguiente <= contado),
  CONSTRAINT cierres_caja_ventana CHECK (hasta >= desde)
);

COMMENT ON TABLE public.cierres_caja IS
  'Cierre de la caja de efectivo de una sucursal con arqueo por billetes (mig 243). No se edita ni se borra: se anula el último y se hace otro.';

CREATE INDEX IF NOT EXISTS idx_cierres_caja_vigentes
  ON public.cierres_caja (branch_id, hasta DESC) WHERE anulado_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cierres_caja_sucursal
  ON public.cierres_caja (branch_id, hasta DESC);
CREATE INDEX IF NOT EXISTS idx_cierres_caja_org_fecha
  ON public.cierres_caja (organization_id, local_date DESC);

ALTER TABLE public.cierres_caja ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cierres_caja FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.cierres_caja_solo_anular()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Sólo la cascada de una sucursal que se borra (deleteBranch borra únicamente
    -- sucursales sin historial).
    IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = OLD.branch_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Un cierre de caja no se borra: se anula';
  END IF;

  IF OLD.anulado_at IS NOT NULL THEN
    RAISE EXCEPTION 'Ese cierre de caja ya estaba anulado';
  END IF;

  IF (to_jsonb(NEW) - ARRAY['anulado_at', 'anulado_por_staff_id', 'anulado_por_nombre', 'motivo_anulacion'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['anulado_at', 'anulado_por_staff_id', 'anulado_por_nombre', 'motivo_anulacion']) THEN
    RAISE EXCEPTION 'Un cierre de caja no se edita: se anula y se hace otro';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_cierres_caja_solo_anular
  BEFORE UPDATE OR DELETE ON public.cierres_caja
  FOR EACH ROW EXECUTE FUNCTION public.cierres_caja_solo_anular();

-- ── 3. Las cuentas del efectivo ──────────────────────────────────────────────

-- Lo que debería haber en el cajón de una sucursal en `p_hasta`:
--   fondo  = lo que dejó de cambio el último cierre vigente (o el fondo de la
--            sucursal, `branches.default_opening_cash`, si nunca se cerró)
--   + cobros en efectivo desde ese cierre, sin la parte señada por Mercado Pago
--     (mismo criterio que close_barber_shift y caja.ts)
--   + propinas en efectivo
--   − gastos pagados en efectivo (expense_tickets sin cuenta, por created_at:
--     es cuando salió la plata, expense_date puede venir atrasada)
-- Sin cierre anterior, la ventana arranca al comienzo del día local de `p_hasta`.
CREATE OR REPLACE FUNCTION public.caja_efectivo_calcular(p_branch_id uuid, p_hasta timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_branch   record;
  v_tz       text;
  v_ultimo   record;
  v_desde    timestamptz;
  v_inicio   timestamptz;
  v_fondo    numeric;
  v_origen   text;
  v_cobros   numeric;
  v_cantidad integer;
  v_propinas numeric;
  v_gastos   numeric;
BEGIN
  SELECT b.id, b.organization_id, b.timezone, b.default_opening_cash
    INTO v_branch
  FROM public.branches b
  WHERE b.id = p_branch_id;

  IF v_branch.id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no encontrada';
  END IF;

  v_tz := COALESCE(v_branch.timezone, 'America/Argentina/Buenos_Aires');

  SELECT c.id, c.hasta, c.fondo_siguiente, c.cerrado_por_nombre, c.contado, c.diferencia
    INTO v_ultimo
  FROM public.cierres_caja c
  WHERE c.branch_id = p_branch_id
    AND c.anulado_at IS NULL
    AND c.hasta <= p_hasta
  ORDER BY c.hasta DESC
  LIMIT 1;

  IF v_ultimo.id IS NOT NULL THEN
    v_desde  := v_ultimo.hasta;
    -- Lo que cayó justo en el instante del cierre anterior ya lo contó ese cierre.
    v_inicio := v_ultimo.hasta + interval '1 microsecond';
    v_fondo  := v_ultimo.fondo_siguiente;
    v_origen := 'cierre_anterior';
  ELSE
    v_desde  := ((p_hasta AT TIME ZONE v_tz)::date)::timestamp AT TIME ZONE v_tz;
    v_inicio := v_desde;
    v_fondo  := COALESCE(v_branch.default_opening_cash, 0);
    v_origen := 'sucursal';
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN v.payment_method = 'cash'
                      THEN GREATEST(v.amount - COALESCE(v.prepaid_amount, 0), 0) ELSE 0 END), 0),
    COUNT(*) FILTER (WHERE v.payment_method = 'cash'),
    COALESCE(SUM(CASE WHEN v.tip_payment_method = 'cash' THEN COALESCE(v.tip_amount, 0) ELSE 0 END), 0)
    INTO v_cobros, v_cantidad, v_propinas
  FROM public.visits v
  WHERE v.branch_id = p_branch_id
    AND v.completed_at >= v_inicio
    AND v.completed_at <= p_hasta;

  SELECT COALESCE(SUM(e.amount), 0)
    INTO v_gastos
  FROM public.expense_tickets e
  WHERE e.branch_id = p_branch_id
    AND e.payment_account_id IS NULL
    AND e.created_at >= v_inicio
    AND e.created_at <= p_hasta;

  RETURN jsonb_build_object(
    'branch_id',          v_branch.id,
    'organization_id',    v_branch.organization_id,
    'timezone',           v_tz,
    'desde',              v_desde,
    'inicio',             v_inicio,
    'hasta',              p_hasta,
    'local_date',         (p_hasta AT TIME ZONE v_tz)::date,
    'cierre_anterior',    CASE WHEN v_ultimo.id IS NULL THEN NULL ELSE jsonb_build_object(
                            'id',                 v_ultimo.id,
                            'hasta',              v_ultimo.hasta,
                            'fondo_siguiente',    v_ultimo.fondo_siguiente,
                            'cerrado_por_nombre', v_ultimo.cerrado_por_nombre,
                            'contado',            v_ultimo.contado,
                            'diferencia',         v_ultimo.diferencia) END,
    'fondo_inicial',      v_fondo,
    'fondo_origen',       v_origen,
    'fondo_sucursal',     COALESCE(v_branch.default_opening_cash, 0),
    'cobros_efectivo',    v_cobros,
    'cantidad_cobros',    v_cantidad,
    'propinas_efectivo',  v_propinas,
    'gastos_efectivo',    v_gastos,
    'esperado',           v_fondo + v_cobros + v_propinas - v_gastos
  );
END;
$$;

-- Cierra la caja: valida el arqueo, recalcula lo esperado EN ESTE momento (no
-- confía en el número que vio la pantalla) y guarda la foto. Idempotente por
-- `p_clave`. Un cierre por vez por sucursal (advisory lock).
CREATE OR REPLACE FUNCTION public.caja_efectivo_cerrar(
  p_branch_id        uuid,
  p_arqueo           jsonb,
  p_fondo_siguiente  numeric,
  p_notas            text,
  p_clave            uuid,
  p_actor_staff_id   uuid,
  p_actor_user_id    uuid,
  p_actor_nombre     text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existente public.cierres_caja%ROWTYPE;
  v_fila      public.cierres_caja%ROWTYPE;
  v_calc      jsonb;
  v_billete   jsonb;
  v_valor     numeric;
  v_cantidad  numeric;
  v_contado   numeric := 0;
  v_otros     numeric;
  v_billetes  jsonb := '[]'::jsonb;
  v_notas     text;
BEGIN
  IF p_clave IS NULL THEN
    RAISE EXCEPTION 'Falta la clave del cierre';
  END IF;
  IF COALESCE(btrim(p_actor_nombre), '') = '' THEN
    RAISE EXCEPTION 'Falta quién cierra la caja';
  END IF;

  -- Un cierre por vez en cada sucursal: dos teléfonos cerrando a la vez no
  -- pueden partir la ventana ni contar dos veces la misma plata.
  PERFORM pg_advisory_xact_lock(hashtextextended('cierre_caja:' || p_branch_id::text, 0));

  SELECT * INTO v_existente FROM public.cierres_caja WHERE clave = p_clave;
  IF v_existente.id IS NOT NULL THEN
    IF v_existente.branch_id <> p_branch_id THEN
      RAISE EXCEPTION 'Clave de cierre repetida';
    END IF;
    RETURN to_jsonb(v_existente) || jsonb_build_object('ya_registrado', true);
  END IF;

  IF p_arqueo IS NULL OR jsonb_typeof(p_arqueo) <> 'object'
     OR jsonb_typeof(COALESCE(p_arqueo -> 'billetes', '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'El arqueo llegó mal';
  END IF;

  FOR v_billete IN SELECT value FROM jsonb_array_elements(COALESCE(p_arqueo -> 'billetes', '[]'::jsonb)) LOOP
    v_valor    := (v_billete ->> 'valor')::numeric;
    v_cantidad := (v_billete ->> 'cantidad')::numeric;
    IF v_valor IS NULL OR v_valor <= 0 OR v_valor > 1000000
       OR v_cantidad IS NULL OR v_cantidad < 0 OR v_cantidad <> trunc(v_cantidad) OR v_cantidad > 100000 THEN
      RAISE EXCEPTION 'El arqueo llegó mal';
    END IF;
    IF v_cantidad > 0 THEN
      v_contado  := v_contado + v_valor * v_cantidad;
      v_billetes := v_billetes || jsonb_build_array(jsonb_build_object('valor', v_valor, 'cantidad', v_cantidad));
    END IF;
  END LOOP;

  v_otros := COALESCE((p_arqueo ->> 'otros')::numeric, 0);
  IF v_otros < 0 OR v_otros > 100000000 THEN
    RAISE EXCEPTION 'El arqueo llegó mal';
  END IF;
  v_contado := round(v_contado + v_otros, 2);

  IF p_fondo_siguiente IS NULL OR p_fondo_siguiente < 0 THEN
    RAISE EXCEPTION 'El cambio que queda no puede ser negativo';
  END IF;
  IF round(p_fondo_siguiente, 2) > v_contado THEN
    RAISE EXCEPTION 'No podés dejar de cambio más de lo que contaste';
  END IF;

  v_calc  := public.caja_efectivo_calcular(p_branch_id, now());
  v_notas := NULLIF(left(btrim(COALESCE(p_notas, '')), 1000), '');

  INSERT INTO public.cierres_caja (
    organization_id, branch_id, local_date, desde, hasta, cierre_anterior_id,
    fondo_inicial, fondo_origen, cobros_efectivo, cantidad_cobros,
    propinas_efectivo, gastos_efectivo, esperado,
    arqueo, contado, diferencia, fondo_siguiente, retiro, notas,
    cerrado_por_staff_id, cerrado_por_user_id, cerrado_por_nombre, clave
  ) VALUES (
    (v_calc ->> 'organization_id')::uuid,
    p_branch_id,
    (v_calc ->> 'local_date')::date,
    (v_calc ->> 'desde')::timestamptz,
    (v_calc ->> 'hasta')::timestamptz,
    (v_calc -> 'cierre_anterior' ->> 'id')::uuid,
    (v_calc ->> 'fondo_inicial')::numeric,
    v_calc ->> 'fondo_origen',
    (v_calc ->> 'cobros_efectivo')::numeric,
    (v_calc ->> 'cantidad_cobros')::integer,
    (v_calc ->> 'propinas_efectivo')::numeric,
    (v_calc ->> 'gastos_efectivo')::numeric,
    (v_calc ->> 'esperado')::numeric,
    jsonb_build_object('billetes', v_billetes, 'otros', v_otros),
    v_contado,
    v_contado - (v_calc ->> 'esperado')::numeric,
    round(p_fondo_siguiente, 2),
    v_contado - round(p_fondo_siguiente, 2),
    v_notas,
    p_actor_staff_id,
    p_actor_user_id,
    left(btrim(p_actor_nombre), 120),
    p_clave
  )
  RETURNING * INTO v_fila;

  RETURN to_jsonb(v_fila) || jsonb_build_object('ya_registrado', false);
END;
$$;

-- Anula el ÚLTIMO cierre vigente de su sucursal (para corregir un arqueo mal
-- cargado). El cierre anulado queda a la vista con quién, cuándo y por qué; el
-- próximo cierre vuelve a contar desde el cierre vigente anterior.
CREATE OR REPLACE FUNCTION public.caja_efectivo_anular(
  p_cierre_id      uuid,
  p_motivo         text,
  p_actor_staff_id uuid,
  p_actor_nombre   text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cierre public.cierres_caja%ROWTYPE;
  v_ultimo uuid;
  v_fila   public.cierres_caja%ROWTYPE;
BEGIN
  IF length(btrim(COALESCE(p_motivo, ''))) < 3 THEN
    RAISE EXCEPTION 'Escribí por qué se anula el cierre';
  END IF;
  IF COALESCE(btrim(p_actor_nombre), '') = '' THEN
    RAISE EXCEPTION 'Falta quién anula el cierre';
  END IF;

  SELECT * INTO v_cierre FROM public.cierres_caja WHERE id = p_cierre_id;
  IF v_cierre.id IS NULL THEN
    RAISE EXCEPTION 'Cierre no encontrado';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cierre_caja:' || v_cierre.branch_id::text, 0));

  SELECT * INTO v_cierre FROM public.cierres_caja WHERE id = p_cierre_id;
  IF v_cierre.anulado_at IS NOT NULL THEN
    RAISE EXCEPTION 'Ese cierre ya estaba anulado';
  END IF;

  SELECT c.id INTO v_ultimo
  FROM public.cierres_caja c
  WHERE c.branch_id = v_cierre.branch_id AND c.anulado_at IS NULL
  ORDER BY c.hasta DESC
  LIMIT 1;

  IF v_ultimo IS DISTINCT FROM v_cierre.id THEN
    RAISE EXCEPTION 'Sólo se puede anular el último cierre de la sucursal';
  END IF;

  UPDATE public.cierres_caja
     SET anulado_at           = now(),
         anulado_por_staff_id = p_actor_staff_id,
         anulado_por_nombre   = left(btrim(p_actor_nombre), 120),
         motivo_anulacion     = left(btrim(p_motivo), 500)
   WHERE id = p_cierre_id
  RETURNING * INTO v_fila;

  RETURN to_jsonb(v_fila);
END;
$$;

-- ── 4. Permisos: sólo el servidor ────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.caja_efectivo_calcular(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.caja_efectivo_cerrar(uuid, jsonb, numeric, text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.caja_efectivo_anular(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.historial_acciones_solo_agregar() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cierres_caja_solo_anular() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.caja_efectivo_calcular(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.caja_efectivo_cerrar(uuid, jsonb, numeric, text, uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.caja_efectivo_anular(uuid, text, uuid, text) TO service_role;
GRANT SELECT, INSERT ON TABLE public.historial_acciones TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.cierres_caja TO service_role;
