'use server'

/**
 * Cartelera de la app de clientes (`billboard_items`): los banners del Inicio.
 *
 * Desde la mig 240 se escribe SÓLO por acá, con service role: la tabla no tiene
 * policies de escritura (antes cualquier admin de cualquier org podía tocar los
 * banners de otra, y el editor escribía desde el browser). Cada acción exige:
 *   - sesión con org (`getCurrentOrgId`),
 *   - el permiso `rewards.manage` (el mismo de premios y puntos: APP Móvil se
 *     ve con `rewards.view`),
 *   - el módulo de la app en el plan (`mobile_app.enabled`): la lectura de la
 *     cartelera es pública y la app de Monaco muestra lo que haya, así que una
 *     org sin app no tiene por qué poder publicar banners,
 *   - y que el banner sea de esa org.
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentOrgId } from './org'
import { currentUserCan } from './permissions-gate'
import { requireFeature } from './entitlements'
import { EntitlementError } from '@/lib/billing/types'
import { getOrgLocaleContext } from '@/lib/i18n'
import { isValidUUID } from '@/lib/validation'
import { subirImagenBranding } from '@/lib/imagenes-branding'
import {
  COLUMNAS_BANNER,
  LIMITE_SUBTITULO,
  LIMITE_TITULO,
  TIPOS_DE_DESTINO,
  comienzoDelDia,
  esFechaValida,
  esSucursalVisibleEnLaApp,
  esUrlDeImagen,
  finDelDia,
  problemaDelDestino,
  type BannerCartelera,
  type BannerInput,
} from '@/lib/app-movil/cartelera'

const RUTA = '/dashboard/app-movil'
/** Más que esto no entra en el carrusel de nadie: es un tope de cordura. */
const MAX_BANNERS = 50

type Err = { error: string }
type Ok<T = object> = { success: true } & T

async function requireManage(): Promise<{ orgId: string } | Err> {
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Sesión vencida. Volvé a iniciar sesión.' }
  if (!(await currentUserCan('rewards.manage'))) return { error: 'No tenés permiso para modificar la app de clientes.' }
  try {
    await requireFeature('mobile_app.enabled')
  } catch (e) {
    if (e instanceof EntitlementError) return { error: 'Tu plan no incluye la app de clientes.' }
    throw e
  }
  return { orgId }
}

const uuid = z.string().refine(isValidUUID, 'Identificador inválido')
const fecha = z
  .string()
  .nullable()
  .transform(v => (v && v.trim() ? v.trim() : null))
  .refine(v => v === null || esFechaValida(v), 'La fecha no es válida.')

const esquemaBanner = z.object({
  id: uuid.optional(),
  titulo: z
    .string()
    .trim()
    .min(1, 'El banner necesita un título.')
    .max(LIMITE_TITULO, `El título puede tener hasta ${LIMITE_TITULO} caracteres.`),
  subtitulo: z
    .string()
    .trim()
    .max(LIMITE_SUBTITULO, `El subtítulo puede tener hasta ${LIMITE_SUBTITULO} caracteres.`),
  imagenUrl: z
    .string()
    .trim()
    .max(1000, 'La dirección de la imagen es demasiado larga.')
    .nullable()
    .transform(v => (v ? v : null))
    .refine(v => v === null || esUrlDeImagen(v), 'La imagen tiene que ser una dirección https.'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'El color tiene que ser #RRGGBB.')
    .nullable(),
  activo: z.boolean(),
  desde: fecha,
  hasta: fecha,
  destino: z
    .object({
      tipo: z.enum(TIPOS_DE_DESTINO),
      valor: z.string().trim().min(1, 'Elegí a dónde lleva el banner.').max(500, 'El destino es demasiado largo.'),
    })
    .nullable(),
})

function primerError(e: z.ZodError): string {
  return e.issues[0]?.message ?? 'Revisá los datos del banner.'
}

/** Crea o edita un banner. Uno nuevo va al final de la lista. */
export async function guardarBanner(input: BannerInput): Promise<Ok<{ data: BannerCartelera }> | Err> {
  const g = await requireManage()
  if ('error' in g) return g

  const parsed = esquemaBanner.safeParse(input)
  if (!parsed.success) return { error: primerError(parsed.error) }
  const v = parsed.data
  if (v.desde && v.hasta && v.hasta < v.desde) return { error: 'La fecha de fin es anterior a la de inicio.' }

  const supabase = createAdminClient()

  if (v.destino?.tipo === 'branch') {
    const { data: sucursales, error } = await supabase
      .from('branches')
      .select('id, slug')
      .eq('organization_id', g.orgId)
      .eq('is_active', true)
    if (error) return { error: 'No pudimos validar la sucursal: ' + error.message }
    const visibles = (sucursales ?? []).filter(s => esSucursalVisibleEnLaApp(s.slug as string | null))
    const problema = problemaDelDestino(v.destino, new Set(visibles.map(s => s.id as string)))
    if (problema) return { error: problema }
  } else {
    const problema = problemaDelDestino(v.destino, new Set())
    if (problema) return { error: problema }
  }

  const { timezone } = await getOrgLocaleContext()
  const fila = {
    title: v.titulo,
    subtitle: v.subtitulo || null,
    image_url: v.imagenUrl,
    bg_color: v.color,
    is_active: v.activo,
    starts_at: v.desde ? comienzoDelDia(v.desde, timezone) : null,
    ends_at: v.hasta ? finDelDia(v.hasta, timezone) : null,
    link_type: v.destino?.tipo ?? null,
    link_value: v.destino?.valor ?? null,
    // La app no tiene sucursal y muestra todos los banners (mig 240).
    branch_id: null,
  }

  if (v.id) {
    const { data, error } = await supabase
      .from('billboard_items')
      .update(fila)
      .eq('id', v.id)
      .eq('organization_id', g.orgId)
      .select(COLUMNAS_BANNER)
      .maybeSingle()
    if (error) return { error: 'No pudimos guardar el banner: ' + error.message }
    if (!data) return { error: 'Ese banner ya no existe. Recargá la página.' }
    revalidatePath(RUTA)
    return { success: true, data: data as BannerCartelera }
  }

  const { data: ultimos, error: errOrden } = await supabase
    .from('billboard_items')
    .select('sort_order')
    .eq('organization_id', g.orgId)
    .order('sort_order', { ascending: false })
    .limit(MAX_BANNERS)
  if (errOrden) return { error: 'No pudimos guardar el banner: ' + errOrden.message }
  if ((ultimos ?? []).length >= MAX_BANNERS) {
    return { error: `La cartelera admite hasta ${MAX_BANNERS} banners. Borrá alguno que ya no uses.` }
  }
  const siguiente = ultimos && ultimos.length > 0 ? (ultimos[0].sort_order as number) + 1 : 0

  const { data, error } = await supabase
    .from('billboard_items')
    .insert({ ...fila, organization_id: g.orgId, sort_order: siguiente })
    .select(COLUMNAS_BANNER)
    .single()
  if (error) return { error: 'No pudimos crear el banner: ' + error.message }
  revalidatePath(RUTA)
  return { success: true, data: data as BannerCartelera }
}

/** Publicar o pausar sin tocar nada más. */
export async function publicarBanner(id: string, activo: boolean): Promise<Ok<{ data: BannerCartelera }> | Err> {
  const g = await requireManage()
  if ('error' in g) return g
  if (!isValidUUID(id)) return { error: 'Identificador inválido' }
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('billboard_items')
    .update({ is_active: activo === true })
    .eq('id', id)
    .eq('organization_id', g.orgId)
    .select(COLUMNAS_BANNER)
    .maybeSingle()
  if (error) return { error: 'No pudimos cambiar el banner: ' + error.message }
  if (!data) return { error: 'Ese banner ya no existe. Recargá la página.' }
  revalidatePath(RUTA)
  return { success: true, data: data as BannerCartelera }
}

export async function borrarBanner(id: string): Promise<Ok | Err> {
  const g = await requireManage()
  if ('error' in g) return g
  if (!isValidUUID(id)) return { error: 'Identificador inválido' }
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('billboard_items')
    .delete()
    .eq('id', id)
    .eq('organization_id', g.orgId)
    .select('id')
  if (error) return { error: 'No pudimos borrar el banner: ' + error.message }
  if (!data || data.length === 0) return { error: 'Ese banner ya no existe. Recargá la página.' }
  revalidatePath(RUTA)
  return { success: true }
}

/**
 * Reescribe el orden completo (0, 1, 2…) con la lista que ve la pantalla. Si la
 * lista no coincide con los banners de la org (otra pestaña agregó o borró
 * uno), no toca nada: ordenar a medias deja dos banners con el mismo número.
 */
export async function ordenarBanners(ids: string[]): Promise<Ok | Err> {
  const g = await requireManage()
  if ('error' in g) return g
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BANNERS || !ids.every(isValidUUID)) {
    return { error: 'La lista de banners no es válida.' }
  }
  if (new Set(ids).size !== ids.length) return { error: 'La lista de banners no es válida.' }

  const supabase = createAdminClient()
  const { data: actuales, error } = await supabase
    .from('billboard_items')
    .select('id')
    .eq('organization_id', g.orgId)
    .limit(MAX_BANNERS + 1)
  if (error) return { error: 'No pudimos ordenar la cartelera: ' + error.message }
  const deLaOrg = new Set((actuales ?? []).map(a => a.id as string))
  if (deLaOrg.size !== ids.length || !ids.every(id => deLaOrg.has(id))) {
    return { error: 'La cartelera cambió mientras la ordenabas. Recargá la página.' }
  }

  const resultados = await Promise.all(
    ids.map((id, i) =>
      supabase.from('billboard_items').update({ sort_order: i }).eq('id', id).eq('organization_id', g.orgId),
    ),
  )
  const fallo = resultados.find(r => r.error)
  if (fallo?.error) return { error: 'No pudimos ordenar la cartelera: ' + fallo.error.message }
  revalidatePath(RUTA)
  return { success: true }
}

/** La pantalla la achica antes (`compressToWebP`); acá se valida tipo y peso igual. */
export async function subirImagenBanner(formData: FormData): Promise<{ url: string } | Err> {
  const g = await requireManage()
  if ('error' in g) return g
  return subirImagenBranding(formData, 'cartelera', g.orgId, 'subirImagenBanner')
}
