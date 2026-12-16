-- =============================================================================
-- 246_rls_initplan_camino_de_la_fila.sql
-- Incidente del 16/dic/2026: «No pudimos leer la fila» en todas las tablets y
-- sin poder cobrar, desde la apertura (10:00, 13:00 UTC).
--
-- QUÉ PASÓ
-- La tablet lee la fila con la anon key:
--   queue_entries?select=*,client:clients(…,loyalty:client_loyalty_state(…)),
--                 barber:staff(…),service:services(…)
-- y esa consulta pasó de ~250 ms (ayer) a 2,5–5 s. El rol anon corta a los 3 s
-- (57014 statement timeout): 490 de 1.218 lecturas de la fila cortadas en una
-- hora, y las que pasaban saturaban la CPU para todos los demás.
--
-- POR QUÉ (medido con EXPLAIN ANALYZE como anon, 5,17 s para 7 filas de Paraná)
-- 1. Las policies pensadas para el staff están `TO public`, así que también las
--    evalúa anon, y llaman a get_user_org_id() SIN envolver en (SELECT …):
--    Postgres la ejecuta UNA VEZ POR FILA (es SECURITY DEFINER con search_path
--    fijo, no se puede inlinear; adentro lee el JWT y consulta staff y
--    organization_members). Para anon siempre da NULL: es trabajo tirado.
-- 2. clients_anon_read y client_loyalty_anon_read hacen
--    `client_id IN (SELECT client_id FROM queue_entries WHERE status IN (…))`,
--    y esa subconsulta también pasa por la RLS de queue_entries: dos recorridos
--    de las 26.849 entradas HISTÓRICAS con get_user_org_id() por fila, más los
--    8.795 clientes y los 8.365 estados de fidelización. ≈68.000 llamadas a la
--    función por cada lectura de la fila.
-- 3. Por qué recorre todo en vez de usar el índice de las ~11 activas: con RLS,
--    el planificador sólo usa las estadísticas de una columna si el operador es
--    LEAKPROOF, y enum_eq no lo es. Sin ellas estima 1/n_distinct por valor. El
--    autoanalyze de las 00:12 UTC corrió con los locales cerrados (0 filas
--    activas en la muestra): n_distinct(status) = 2, así que 'waiting' = 50 % y
--    'in_progress' = 50 %, y cree que el 100 % de la tabla está activa. Desde ese
--    momento la lectura pasó de ~250 a ~700 ms con la noche tranquila; a las
--    10:00, con las tablets de cuatro locales refrescando, la base se ahogó.
--
-- QUÉ CAMBIA
-- Sólo se envuelven get_user_org_id() e is_admin_or_owner() en (SELECT …) en las
-- policies del camino de la fila (queue_entries, clients, client_loyalty_state,
-- staff, services, branches, visits). Así son un InitPlan: se evalúan UNA vez por
-- consulta. Son STABLE y sin argumentos, así que el valor es el mismo para toda
-- la consulta: ninguna regla de acceso cambia (verificado con los mismos conteos
-- como anon y como owner antes y después). Es el lint `auth_rls_initplan` de
-- Supabase. ALTER POLICY, no DROP + CREATE: no hay un instante sin policy.
--
-- QUÉ NO CAMBIA (deuda anotada en el Known Risk #45 del CLAUDE.md raíz)
-- - Las subconsultas de clients_anon_read / client_loyalty_anon_read /
--   visits_anon_read siguen pasando por la RLS de queue_entries (ahora con
--   filtros baratos: después de esta migración el planificador las resuelve con
--   el índice parcial de las activas). Lo de fondo es el Known Risk #41: que el
--   panel lea la fila por una RPC con columnas mínimas.
-- - Quedan otras policies con get_user_org_id() por fila fuera de este camino.
--
-- Cómo corrió: aplicada por la MCP el 16/dic/2026 a las 11:30 (hora de Córdoba),
-- en pleno horario del local, porque el panel ya estaba caído. Medido como anon,
-- la fila de Paraná pasó de 5.170 ms a 23,6 ms; los conteos que ven anon y un
-- owner de Monaco quedaron idénticos antes y después.
--
-- REVERT (las expresiones originales, copiadas de pg_policies ese día):
--   ALTER POLICY queue_entries_manage_by_org ON public.queue_entries
--     USING ((organization_id = get_user_org_id()) OR (( SELECT auth.role() AS role) = 'service_role'::text))
--     WITH CHECK ((organization_id = get_user_org_id()) OR (( SELECT auth.role() AS role) = 'service_role'::text));
--   ALTER POLICY queue_entries_read_by_org ON public.queue_entries
--     USING (branch_id IN ( SELECT branches.id FROM branches WHERE (branches.organization_id = get_user_org_id())));
--   ALTER POLICY clients_read_by_org ON public.clients
--     USING ((organization_id = get_user_org_id()) OR (auth_user_id = ( SELECT auth.uid() AS uid)));
--   ALTER POLICY client_loyalty_state_staff_read ON public.client_loyalty_state
--     USING (organization_id = get_user_org_id());
--   ALTER POLICY staff_read_by_org ON public.staff
--     USING ((organization_id = get_user_org_id()) OR ((is_active = true) AND (hidden_from_checkin = false) AND (get_user_org_id() IS NULL)));
--   ALTER POLICY services_read_by_org ON public.services
--     USING ((branch_id IS NULL) OR (branch_id IN ( SELECT branches.id FROM branches WHERE (branches.organization_id = get_user_org_id()))));
--   ALTER POLICY services_manage_by_org ON public.services
--     USING (is_admin_or_owner() AND ((branch_id IS NULL) OR (branch_id IN ( SELECT branches.id FROM branches WHERE (branches.organization_id = get_user_org_id())))))
--     WITH CHECK (is_admin_or_owner() AND ((branch_id IS NULL) OR (branch_id IN ( SELECT branches.id FROM branches WHERE (branches.organization_id = get_user_org_id())))));
--   ALTER POLICY branches_read_by_org ON public.branches
--     USING ((organization_id = get_user_org_id()) OR ((is_active = true) AND (get_user_org_id() IS NULL)));
--   ALTER POLICY branches_manage_by_org_admin ON public.branches
--     USING (is_admin_or_owner() AND (organization_id = get_user_org_id()))
--     WITH CHECK (is_admin_or_owner() AND (organization_id = get_user_org_id()));
--   ALTER POLICY visits_read_by_org ON public.visits
--     USING ((branch_id IN ( SELECT branches.id FROM branches WHERE (branches.organization_id = get_user_org_id()))) OR (organization_id = get_user_org_id()));
-- =============================================================================

SET LOCAL lock_timeout = '5s';

-- ── queue_entries ────────────────────────────────────────────────────────────
ALTER POLICY queue_entries_manage_by_org ON public.queue_entries
  USING ((organization_id = (SELECT public.get_user_org_id()))
         OR ((SELECT auth.role()) = 'service_role'::text))
  WITH CHECK ((organization_id = (SELECT public.get_user_org_id()))
         OR ((SELECT auth.role()) = 'service_role'::text));

ALTER POLICY queue_entries_read_by_org ON public.queue_entries
  USING (branch_id IN (SELECT branches.id FROM public.branches
                       WHERE branches.organization_id = (SELECT public.get_user_org_id())));

-- ── clients ──────────────────────────────────────────────────────────────────
ALTER POLICY clients_read_by_org ON public.clients
  USING ((organization_id = (SELECT public.get_user_org_id()))
         OR (auth_user_id = (SELECT auth.uid())));

-- ── client_loyalty_state ─────────────────────────────────────────────────────
ALTER POLICY client_loyalty_state_staff_read ON public.client_loyalty_state
  USING (organization_id = (SELECT public.get_user_org_id()));

-- ── staff ────────────────────────────────────────────────────────────────────
ALTER POLICY staff_read_by_org ON public.staff
  USING ((organization_id = (SELECT public.get_user_org_id()))
         OR ((is_active = true) AND (hidden_from_checkin = false)
             AND ((SELECT public.get_user_org_id()) IS NULL)));

-- ── services ─────────────────────────────────────────────────────────────────
ALTER POLICY services_read_by_org ON public.services
  USING ((branch_id IS NULL)
         OR (branch_id IN (SELECT branches.id FROM public.branches
                           WHERE branches.organization_id = (SELECT public.get_user_org_id()))));

ALTER POLICY services_manage_by_org ON public.services
  USING ((SELECT public.is_admin_or_owner())
         AND ((branch_id IS NULL)
              OR (branch_id IN (SELECT branches.id FROM public.branches
                                WHERE branches.organization_id = (SELECT public.get_user_org_id())))))
  WITH CHECK ((SELECT public.is_admin_or_owner())
         AND ((branch_id IS NULL)
              OR (branch_id IN (SELECT branches.id FROM public.branches
                                WHERE branches.organization_id = (SELECT public.get_user_org_id())))));

-- ── branches ─────────────────────────────────────────────────────────────────
ALTER POLICY branches_read_by_org ON public.branches
  USING ((organization_id = (SELECT public.get_user_org_id()))
         OR ((is_active = true) AND ((SELECT public.get_user_org_id()) IS NULL)));

ALTER POLICY branches_manage_by_org_admin ON public.branches
  USING ((SELECT public.is_admin_or_owner())
         AND (organization_id = (SELECT public.get_user_org_id())))
  WITH CHECK ((SELECT public.is_admin_or_owner())
         AND (organization_id = (SELECT public.get_user_org_id())));

-- ── visits ───────────────────────────────────────────────────────────────────
ALTER POLICY visits_read_by_org ON public.visits
  USING ((branch_id IN (SELECT branches.id FROM public.branches
                        WHERE branches.organization_id = (SELECT public.get_user_org_id())))
         OR (organization_id = (SELECT public.get_user_org_id())));
