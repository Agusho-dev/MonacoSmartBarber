import { getCurrentOrgId } from '@/lib/actions/org'
import { listOrgPartners } from '@/lib/actions/partners'
import { redirect } from 'next/navigation'
import { PartnersClient } from '@/components/dashboard/agreements/partners-client'
import { exigirAccesoARuta } from '@/lib/guardia-de-pagina'

export default async function PartnersPage() {
  await exigirAccesoARuta('/dashboard/convenios')
  const orgId = await getCurrentOrgId()
  if (!orgId) redirect('/login')

  const partners = await listOrgPartners()

  return <PartnersClient partners={partners as never} />
}
