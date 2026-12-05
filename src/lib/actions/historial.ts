'use server'

// =============================================================================
// Lectura del historial de acciones (mig 243) para /dashboard/historial.
// Permiso `historial.view`; sólo las sucursales del rol. El registro lo escriben
// las acciones (src/lib/historial/registrar.ts) y no se edita ni se borra.
// =============================================================================

import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentOrgId } from './org'
import { getScopedBranchIds } from './branch-access'
import { getCurrentUserAccess } from './permissions-gate'
import { getActiveTimezone } from '@/lib/i18n'
import { getDayBounds } from '@/lib/time-utils'
import { isValidUUID } from '@/lib/validation'
import { accionesDelGrupo, type DetalleHistorial, type GrupoHistorial } from '@/lib/historial/acciones'

export interface FilaHistorial {
  id: string
  creadoAt: string
  accion: string
  origen: 'dashboard' | 'panel'
  actorNombre: string
  actorStaffId: string | null
  branchId: string | null
  detalle: DetalleHistorial
}

export interface FiltrosHistorial {
  branchId?: string | null
  actorStaffId?: string | null
  grupo?: GrupoHistorial | null
  /** YYYY-MM-DD en la zona de la organización. */
  dia?: string | null
}

export interface CursorHistorial {
  creadoAt: string
  id: string
}

const TAMANO_PAGINA = 60
const GRUPOS_VALIDOS: readonly GrupoHistorial[] = ['fila', 'descansos', 'caja', 'equipo']

export async function obtenerHistorial(input: {
  filtros?: FiltrosHistorial
  cursor?: CursorHistorial | null
}): Promise<{ ok: true; filas: FilaHistorial[]; siguiente: CursorHistorial | null } | { ok: false; error: string }> {
  const acceso = await getCurrentUserAccess()
  if (acceso.permisos['historial.view'] !== true) return { ok: false, error: 'No tenés permiso para ver el historial.' }

  const orgId = await getCurrentOrgId()
  if (!orgId) return { ok: false, error: 'No autorizado.' }

  const filtros = input.filtros ?? {}
  const permitidas = await getScopedBranchIds()
  if (filtros.branchId && !permitidas.includes(filtros.branchId)) {
    return { ok: false, error: 'No tenés acceso a esa sucursal.' }
  }

  const supabase = createAdminClient()
  let consulta = supabase
    .from('historial_acciones')
    .select('id, creado_at, accion, origen, actor_nombre, actor_staff_id, branch_id, detalle')
    .eq('organization_id', orgId)

  if (filtros.branchId) {
    consulta = consulta.eq('branch_id', filtros.branchId)
  } else if (!acceso.esDuenoOAdmin) {
    // Dueños y admins ven también lo que no es de una sucursal (un cambio al
    // usuario de un dueño, por ejemplo); el resto, sólo lo de sus sucursales.
    if (permitidas.length === 0) return { ok: true, filas: [], siguiente: null }
    consulta = consulta.in('branch_id', permitidas)
  }

  if (filtros.actorStaffId && isValidUUID(filtros.actorStaffId)) {
    consulta = consulta.eq('actor_staff_id', filtros.actorStaffId)
  }
  if (filtros.grupo && GRUPOS_VALIDOS.includes(filtros.grupo)) {
    consulta = consulta.in('accion', accionesDelGrupo(filtros.grupo))
  }
  if (filtros.dia && /^\d{4}-\d{2}-\d{2}$/.test(filtros.dia)) {
    const tz = await getActiveTimezone()
    const { start, end } = getDayBounds(filtros.dia, tz)
    consulta = consulta.gte('creado_at', start).lte('creado_at', end)
  }

  const cursor = input.cursor
  if (cursor && isValidUUID(cursor.id) && !Number.isNaN(Date.parse(cursor.creadoAt))) {
    // Keyset: con offset, las filas nuevas que entran arriba correrían las páginas.
    consulta = consulta.or(`creado_at.lt.${cursor.creadoAt},and(creado_at.eq.${cursor.creadoAt},id.lt.${cursor.id})`)
  }

  const { data, error } = await consulta
    .order('creado_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(TAMANO_PAGINA + 1)

  if (error) {
    console.error('[historial] leer:', error.message)
    return { ok: false, error: 'No pudimos leer el historial. Probá de nuevo.' }
  }

  const todas = data ?? []
  const hayMas = todas.length > TAMANO_PAGINA
  const filas: FilaHistorial[] = todas.slice(0, TAMANO_PAGINA).map((f) => ({
    id: f.id as string,
    creadoAt: f.creado_at as string,
    accion: f.accion as string,
    origen: f.origen === 'panel' ? 'panel' : 'dashboard',
    actorNombre: (f.actor_nombre as string) ?? '',
    actorStaffId: (f.actor_staff_id as string | null) ?? null,
    branchId: (f.branch_id as string | null) ?? null,
    detalle: (f.detalle ?? {}) as DetalleHistorial,
  }))
  const ultima = filas[filas.length - 1]
  return {
    ok: true,
    filas,
    siguiente: hayMas && ultima ? { creadoAt: ultima.creadoAt, id: ultima.id } : null,
  }
}
