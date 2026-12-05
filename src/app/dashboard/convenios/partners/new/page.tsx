import { getCurrentOrgId } from '@/lib/actions/org'
import { redirect } from 'next/navigation'
import { InvitePartnerClient } from '@/components/dashboard/agreements/invite-partner-client'
import { exigirAccesoARuta } from '@/lib/guardia-de-pagina'

export default async function NewPartnerPage() {
  await exigirAccesoARuta('/dashboard/convenios')
  const orgId = await getCurrentOrgId()
  if (!orgId) redirect('/login')

  return <InvitePartnerClient />
}
