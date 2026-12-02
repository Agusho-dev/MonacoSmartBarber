import 'server-only'
import { getScopedBranchIds } from '@/lib/actions/branch-access'
import { hasFeature } from '@/lib/actions/entitlements'
import { getCurrentOrgId } from '@/lib/actions/org'
import { getCurrentUserPermissions } from '@/lib/actions/permissions-gate'
import { getCachedAuthUser } from '@/lib/auth-cache'
import type { PermisosMonitoreo } from './tipos'

export interface AccesoMonitoreo {
  usuario: string
  orgId: string
  /** Las sucursales que esta persona puede ver (un encargado ve la suya). */
  sucursales: string[]
  permisos: PermisosMonitoreo
}

/**
 * ¿Quién pide, y qué puede? Null = no puede entrar a Monitoreo. La única puerta:
 * la usan la página, las acciones y la ruta de la sesión.
 */
export async function accesoMonitoreo(): Promise<AccesoMonitoreo | null> {
  const [usuario, orgId] = await Promise.all([getCachedAuthUser(), getCurrentOrgId()])
  if (!usuario || !orgId) return null
  const [permisos, habilitado, sucursales] = await Promise.all([getCurrentUserPermissions(), hasFeature('monitoring.enabled', orgId), getScopedBranchIds()])
  if (permisos['monitoreo.view'] !== true || !habilitado) return null
  return {
    usuario: usuario.id,
    orgId,
    sucursales,
    permisos: { mover: permisos['monitoreo.control'] === true, gestionar: permisos['monitoreo.manage'] === true },
  }
}
