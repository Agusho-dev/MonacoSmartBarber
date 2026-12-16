import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentOrgId } from '@/lib/actions/org'
import { getScopedBranchIds } from '@/lib/actions/branch-access'
import { getCurrentUserPermissions } from '@/lib/actions/permissions-gate'
import { getOrgLocaleContext } from '@/lib/i18n'
import {
  getPushOverview,
  listPushCampaigns,
  getPushSettings,
} from '@/lib/actions/push-notifications'
import { COLUMNAS_BANNER, esSucursalVisibleEnLaApp, type BannerCartelera } from '@/lib/app-movil/cartelera'
import { redirect } from 'next/navigation'
import { AppMovilClient } from './app-movil-client'

export const dynamic = 'force-dynamic'

interface AppMovilPageProps {
  searchParams: Promise<{ tab?: string }>
}

/**
 * /dashboard/app-movil — lo que la app de clientes muestra y manda que no es el
 * programa de fidelización: la Cartelera (banners del Inicio) y las
 * Notificaciones push. Los puntos, los premios y las categorías se cargan en
 * /dashboard/fidelizacion, y la pantalla lo dice arriba de todo.
 *
 * Hasta el 27/nov/2026 la primera pestaña era «Puntos», que escribía
 * `rewards_config`: el sistema de puntos viejo, que nunca acreditó un punto y
 * que ningún código lee desde la mig 204. Se fue, y `?tab=puntos` /
 * `?tab=catalogo` caen en la Cartelera.
 *
 * Permisos: la Cartelera va por `rewards.view` (lo que pide el menú) y la
 * edición por `rewards.manage`; Notificaciones, por `notifications.view`. El
 * menú sólo filtra: sin ninguno de los dos permisos la página no se abre.
 */
export default async function AppMovilPage({ searchParams }: AppMovilPageProps) {
  const orgId = await getCurrentOrgId()
  if (!orgId) redirect('/login')

  const perms = await getCurrentUserPermissions()
  const verCartelera = perms['rewards.view'] === true
  const verNotificaciones = perms['notifications.view'] === true
  if (!verCartelera && !verNotificaciones) redirect('/dashboard')

  const { tab } = await searchParams

  const [cartelera, notificaciones] = await Promise.all([
    verCartelera ? cargarCartelera(orgId, perms['rewards.manage'] === true) : Promise.resolve(null),
    verNotificaciones ? cargarNotificaciones(orgId, perms['notifications.manage'] === true) : Promise.resolve(null),
  ])

  return (
    <AppMovilClient
      initialTab={tab}
      cartelera={cartelera}
      notificaciones={notificaciones}
    />
  )
}

async function cargarCartelera(orgId: string, puedeEditar: boolean) {
  const supabase = createAdminClient()
  const [locale, bannersRes, sucursalesRes] = await Promise.all([
    getOrgLocaleContext(),
    supabase
      .from('billboard_items')
      .select(COLUMNAS_BANNER)
      .eq('organization_id', orgId)
      .order('sort_order')
      .order('created_at')
      .limit(100),
    supabase
      .from('branches')
      .select('id, name, slug')
      .eq('organization_id', orgId)
      .eq('is_active', true)
      .order('name'),
  ])

  if (bannersRes.error) console.error('[app-movil] cartelera:', bannersRes.error.message)

  return {
    // Un fallo de lectura NO es una cartelera vacía (Known Risk #15d): la
    // pantalla lo dice en vez de invitar a cargar el primer banner.
    banners: bannersRes.error ? null : ((bannersRes.data ?? []) as BannerCartelera[]),
    sucursales: ((sucursalesRes.data ?? []) as { id: string; name: string; slug: string | null }[])
      .filter(s => esSucursalVisibleEnLaApp(s.slug))
      .map(s => ({ id: s.id, name: s.name })),
    timezone: locale.timezone,
    puedeEditar,
  }
}

/** Mismos datos que cargaba `/dashboard/notificaciones/page.tsx`. */
async function cargarNotificaciones(orgId: string, canManage: boolean) {
  const supabase = createAdminClient()
  const branchIds = await getScopedBranchIds()
  const [locale, org, branchesRes, tagsRes, overview, campaigns, settings] = await Promise.all([
    getOrgLocaleContext(),
    supabase.from('organizations').select('name, logo_url').eq('id', orgId).maybeSingle(),
    branchIds.length
      ? supabase.from('branches').select('id, name').eq('organization_id', orgId).in('id', branchIds).eq('is_active', true).order('name')
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    supabase.from('conversation_tags').select('id, name, color').eq('organization_id', orgId).order('name'),
    getPushOverview(),
    listPushCampaigns(),
    getPushSettings(),
  ])

  return {
    canManage,
    timezone: locale.timezone,
    org: { name: org.data?.name ?? 'Tu barbería', logoUrl: org.data?.logo_url ?? null },
    branches: (branchesRes.data ?? []) as { id: string; name: string }[],
    tags: (tagsRes.data ?? []) as { id: string; name: string; color: string }[],
    initialCampaigns: campaigns.data,
    campaignsError: campaigns.error,
    initialOverview: overview,
    initialSettings: settings.data,
    settingsError: settings.error,
  }
}
