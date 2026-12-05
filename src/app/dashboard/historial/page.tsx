import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentOrgId } from '@/lib/actions/org'
import { getScopedBranchIds } from '@/lib/actions/branch-access'
import { obtenerHistorial } from '@/lib/actions/historial'
import { exigirAccesoARuta } from '@/lib/guardia-de-pagina'
import { getActiveTimezone } from '@/lib/i18n'
import { HistorialClient } from './historial-client'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Historial | BarberOS',
}

export default async function HistorialPage() {
  await exigirAccesoARuta('/dashboard/historial')
  const orgId = await getCurrentOrgId()
  if (!orgId) redirect('/login')

  const branchIds = await getScopedBranchIds()
  const supabase = createAdminClient()

  const [{ data: sucursales }, { data: personas }, inicial, timezone] = await Promise.all([
    branchIds.length > 0
      ? supabase.from('branches').select('id, name').eq('organization_id', orgId).in('id', branchIds).order('name')
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    supabase
      .from('staff')
      .select('id, full_name')
      .eq('organization_id', orgId)
      .is('deleted_at', null)
      .order('full_name'),
    obtenerHistorial({}),
    getActiveTimezone(),
  ])

  return (
    <HistorialClient
      sucursales={(sucursales ?? []) as { id: string; name: string }[]}
      personas={((personas ?? []) as { id: string; full_name: string | null }[]).map((p) => ({
        id: p.id,
        nombre: p.full_name ?? 'Sin nombre',
      }))}
      inicial={inicial}
      timezone={timezone}
    />
  )
}
