-- =============================================================================
-- 245_tex_modelo.sql
-- Tex: la organización elige el modelo de Claude (Haiku, Sonnet u Opus).
--
-- Se guarda la FAMILIA, no la versión: 'haiku' | 'sonnet' | 'opus'. Cuál es la
-- última versión de cada familia lo dice el código (`TEX_MODELOS` en
-- src/lib/tex/contrato.ts). Cuando Anthropic saca una versión nueva se cambia
-- ahí, y todas las organizaciones pasan a ella con el deploy, sin tocar la base:
-- ninguna queda atada a una versión vieja.
--
-- No reutiliza `assistant_model` (mig 154): esa columna guarda ids completos del
-- asistente viejo ('claude-sonnet-4-6', 'gpt-4o'…) y su ruta sigue viva para los
-- bundles viejos (Known Risk #38).
--
-- Aditiva, con default 'haiku' (el modelo con el que Tex corre hoy). Se aplica
-- ANTES del deploy que la lee: `COLUMNAS_CONFIG_TEX` la pide y, sin la columna,
-- Tex no arranca. El build deployado no la lee.
-- =============================================================================

ALTER TABLE public.organization_ai_config
  ADD COLUMN IF NOT EXISTS assistant_model_family text NOT NULL DEFAULT 'haiku';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'organization_ai_config_assistant_model_family_check'
  ) THEN
    ALTER TABLE public.organization_ai_config
      ADD CONSTRAINT organization_ai_config_assistant_model_family_check
      CHECK (assistant_model_family IN ('haiku', 'sonnet', 'opus'));
  END IF;
END $$;

COMMENT ON COLUMN public.organization_ai_config.assistant_model_family IS
  'Modelo de Tex: la familia de Claude (haiku | sonnet | opus). La versión, siempre la última de la familia, la resuelve el código (TEX_MODELOS en src/lib/tex/contrato.ts).';
