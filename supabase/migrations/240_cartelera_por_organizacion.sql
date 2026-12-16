-- 240 — La cartelera de la app pasa a ser de una organización (27/nov/2026)
--
-- `billboard_items` nació en la 034 sin `organization_id`: sólo tenía
-- `branch_id`, con NULL = "todas las sucursales". Eso traía tres problemas,
-- y se arreglan ahora porque la tabla está VACÍA en prod (0 filas): la sección
-- APP Móvil recién se prendió para Monaco y nadie cargó un banner todavía.
--
--   1. El dashboard la listaba con `.in('branch_id', sucursales)`: un banner
--      "para todas las sucursales" (branch_id NULL) se guardaba y desaparecía
--      de la lista, sin forma de editarlo ni de apagarlo. Es el mismo error que
--      rompió las reseñas con los canales org-wide (mig 103).
--   2. La policy `staff_manage_billboard` (ALL, `is_admin_or_owner()`) no
--      miraba de qué organización era la fila: el admin de CUALQUIER org podía
--      editar o borrar los banners de otra.
--   3. La app lee todos los banners activos sin filtrar (`public_read_billboard`
--      es pública porque el modo invitado los muestra sin sesión). Con la
--      columna, la app filtra por su organización (Monaco-mobile, home_screen
--      y billboard_screen).
--
-- Desde este cambio la cartelera se escribe SOLO por server actions con
-- service role (`src/lib/actions/cartelera.ts`: permiso `rewards.manage`, el
-- módulo de la app en el plan y la org de la sesión). No queda ningún camino
-- legítimo que escriba desde el browser, así que la policy de staff se va, como
-- las de escritura de `point_transactions`/`client_rewards` (mig 204) y las del
-- bucket `branding` (mig 205). La de lectura pública queda igual.
--
-- `branch_id` queda en la tabla y en NULL: la app no tiene sucursal desde el
-- 24/ago/2026 y muestra todos los banners a todos, así que "a qué sucursal va"
-- no significaba nada. Lo que sí sirve, llevar a una sucursal, es el destino
-- del banner (`link_type = 'branch'`).
--
-- Orden con el deploy: esta migración va ANTES. El código nuevo escribe
-- `organization_id`; el viejo no la mira al leer, y su escritura desde el
-- browser deja de andar (la cartelera vieja no subía imágenes: no se pierde
-- nada que se usara).

ALTER TABLE public.billboard_items
  ADD COLUMN IF NOT EXISTS organization_id uuid
    REFERENCES public.organizations(id) ON DELETE CASCADE;

COMMENT ON COLUMN public.billboard_items.organization_id IS
  'Organización dueña del banner. La app filtra por esta columna; la escribe sólo el servidor (mig 240).';
COMMENT ON COLUMN public.billboard_items.branch_id IS
  'Sin uso desde la mig 240: la app no tiene sucursal y muestra todos los banners. Para llevar a una sucursal, link_type = ''branch''.';

-- Autosuficiente: si hubiera filas viejas con sucursal, toman la org de la sucursal.
UPDATE public.billboard_items b
   SET organization_id = br.organization_id
  FROM public.branches br
 WHERE b.organization_id IS NULL
   AND br.id = b.branch_id;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.billboard_items WHERE organization_id IS NULL) THEN
    RAISE EXCEPTION 'billboard_items tiene banners sin organización atribuible (branch_id NULL): resolverlos a mano antes de aplicar la 240';
  END IF;
END $$;

ALTER TABLE public.billboard_items ALTER COLUMN organization_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_billboard_items_org_orden
  ON public.billboard_items (organization_id, sort_order);

-- Escritura sólo por el servidor (ver arriba).
DROP POLICY IF EXISTS staff_manage_billboard ON public.billboard_items;
