-- 241 — Los destinos de la cartelera son los que entiende la app (27/nov/2026)
--
-- `billboard_items.link_type` tenía, desde la 034, un CHECK con
-- ('catalog', 'reward', 'external', 'none'). Había TRES vocabularios y ninguno
-- coincidía con otro:
--   - la base aceptaba catalog / reward / external / none;
--   - el editor del dashboard mandaba 'url' o 'screen' (los dos rechazados por
--     el CHECK: guardar un banner con link fallaba);
--   - la app (`_abrirCartelera` en home_screen.dart y billboard_screen.dart)
--     entiende 'route', 'branch' y 'url'.
-- O sea que ningún banner pudo tener nunca un enlace que funcionara. Lo
-- encontró la prueba de la 240 al insertar un banner con `route`.
--
-- Queda el vocabulario de la app, que es la que lo interpreta. La tabla está
-- vacía (0 filas al 27/nov/2026), así que no hay datos que traducir.
--
-- Además: tipo y valor van juntos. Un tipo sin valor (o un valor sin tipo) es
-- un banner que al tocarlo no hace nada sin que nadie sepa por qué.

ALTER TABLE public.billboard_items DROP CONSTRAINT IF EXISTS billboard_items_link_type_check;

ALTER TABLE public.billboard_items
  ADD CONSTRAINT billboard_items_link_type_check
  CHECK (link_type IS NULL OR link_type = ANY (ARRAY['route'::text, 'branch'::text, 'url'::text]));

ALTER TABLE public.billboard_items DROP CONSTRAINT IF EXISTS billboard_items_link_value_check;

ALTER TABLE public.billboard_items
  ADD CONSTRAINT billboard_items_link_value_check
  CHECK (
    (link_type IS NULL AND link_value IS NULL)
    OR (link_type IS NOT NULL AND link_value IS NOT NULL AND btrim(link_value) <> '')
  );

COMMENT ON COLUMN public.billboard_items.link_type IS
  'A dónde lleva el banner, con el vocabulario de la app: route (pantalla de la app, link_value = ruta de la lista blanca), branch (link_value = id de la sucursal) o url (página web). NULL = no lleva a ningún lado (mig 241).';
