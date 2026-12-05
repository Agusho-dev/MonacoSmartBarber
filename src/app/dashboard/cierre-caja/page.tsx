import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentOrgId } from '@/lib/actions/org'
import { getScopedBranchIds } from '@/lib/actions/branch-access'
import { obtenerCajaEfectivo } from '@/lib/actions/cierre-caja'
import { exigirAccesoARuta } from '@/lib/guardia-de-pagina'
import { CierreCajaClient } from './cierre-caja-client'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Cierre de caja | BarberOS',
}

/**
 * El arqueo del efectivo de una sucursal (mig 243). Va aparte de /dashboard/caja:
 * quien cierra la caja (permiso `caja.cierre`) ve sólo el efectivo de sus
 * sucursales, no transferencias, tarjetas ni cuentas.
 */
export default async function CierreCajaPage({
  searchParams,
}: {
  searchParams: Promise<{ sucursal?: string }>
}) {
  await exigirAccesoARuta('/dashboard/cierre-caja')
  const orgId = await getCurrentOrgId()
  if (!orgId) redirect('/login')

  const branchIds = await getScopedBranchIds()
  const supabase = createAdminClient()
  const { data } = branchIds.length > 0
    ? await supabase
        .from('branches')
        .select('id, name')
        .eq('organization_id', orgId)
        .in('id', branchIds)
        .eq('is_active', true)
        .order('name')
    : { data: [] as { id: string; name: string }[] }
  const sucursales = (data ?? []) as { id: string; name: string }[]

  const { sucursal } = await searchParams
  const elegida = sucursales.find((s) => s.id === sucursal)?.id ?? sucursales[0]?.id ?? null
  const inicial = elegida ? await obtenerCajaEfectivo(elegida) : null

  return <CierreCajaClient sucursales={sucursales} sucursalInicial={elegida} inicial={inicial} />
}
