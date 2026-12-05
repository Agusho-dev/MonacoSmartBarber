import 'server-only'

// =============================================================================
// src/lib/historial/registrar.ts
// Escribe en `historial_acciones` (mig 243): quién hizo qué en la fila, los
// descansos y la caja. Lo llaman las server actions DESPUÉS de que la acción
// salió bien.
//
// Reglas:
//  - NUNCA rompe ni demora la acción: el INSERT (y la búsqueda de nombres) corre
//    con `after()`, cuando la respuesta ya salió. Si falla, queda en el log del
//    servidor con el prefijo [historial]; la acción ya está hecha y no se puede
//    deshacer por esto.
//  - Quién: en el dashboard, el usuario de Supabase Auth (y su fila de staff en
//    la org); en el panel del barbero, la cookie FIRMADA `barber_session`. La
//    pantalla de origen sale del Referer: con la cookie del panel y una sesión
//    del dashboard en el mismo navegador, cada acción queda a nombre de quien
//    la hizo desde esa pantalla. Desde el kiosko, la TV o el turnero no se
//    registra nada (no hay una persona del equipo detrás).
// =============================================================================

import { after } from 'next/server'
import { cookies, headers } from 'next/headers'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { leerBarberSession } from '@/lib/barber-cookie'
import { isValidUUID } from '@/lib/validation'
import type { AccionHistorial, DetalleHistorial } from './acciones'

type ClienteAdmin = ReturnType<typeof createAdminClient>

export type OrigenHistorial = 'dashboard' | 'panel'

export interface ActorHistorial {
  staffId: string | null
  userId: string | null
  nombre: string
  origen: OrigenHistorial
}

type Pantalla = 'dashboard' | 'panel' | 'otra' | null

/** La pantalla desde la que se llamó a la acción (por el Referer); null si no vino. */
async function pantallaDeLaLlamada(): Promise<Pantalla> {
  try {
    const referer = (await headers()).get('referer')
    if (!referer) return null
    const ruta = new URL(referer).pathname
    if (ruta === '/dashboard' || ruta.startsWith('/dashboard/')) return 'dashboard'
    if (ruta === '/barbero' || ruta.startsWith('/barbero/')) return 'panel'
    return 'otra'
  } catch {
    return null
  }
}

async function actorDelPanel(supabase: ClienteAdmin, orgId: string): Promise<ActorHistorial | null> {
  const valor = (await cookies()).get('barber_session')?.value
  if (!valor) return null
  const sesion = leerBarberSession(valor)
  if (!sesion || !isValidUUID(sesion.staff_id)) return null
  const { data, error } = await supabase
    .from('staff')
    .select('id, full_name')
    .eq('id', sesion.staff_id)
    .eq('organization_id', orgId)
    .eq('is_active', true)
    .maybeSingle()
  if (error) {
    console.error('[historial] staff del panel:', error.message)
    return null
  }
  if (!data) return null
  return {
    staffId: data.id as string,
    userId: null,
    nombre: ((data.full_name as string | null) ?? '').trim() || 'Barbero',
    origen: 'panel',
  }
}

async function actorDelDashboard(supabase: ClienteAdmin, orgId: string): Promise<ActorHistorial | null> {
  const auth = await createClient()
  const {
    data: { user },
  } = await auth.auth.getUser()
  if (!user) return null

  const { data: fila, error } = await supabase
    .from('staff')
    .select('id, full_name')
    .eq('auth_user_id', user.id)
    .eq('organization_id', orgId)
    .is('deleted_at', null)
    .limit(1)
    .maybeSingle()
  if (error) console.error('[historial] staff del dashboard:', error.message)

  if (fila) {
    return {
      staffId: fila.id as string,
      userId: user.id,
      nombre: ((fila.full_name as string | null) ?? '').trim() || user.email || 'Usuario del dashboard',
      origen: 'dashboard',
    }
  }

  // Dueños que existen sólo en organization_members (sin fila de staff).
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>
  const nombreMeta =
    (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
    (typeof meta.name === 'string' && meta.name.trim()) ||
    ''
  return {
    staffId: null,
    userId: user.id,
    nombre: nombreMeta || user.email || 'Usuario del dashboard',
    origen: 'dashboard',
  }
}

/**
 * Quién hace la acción, o null si no hay que registrarla (kiosko, TV, sin
 * sesión) o no se pudo saber. `soloDashboard`: las acciones del panel no se
 * registran (el cobro de cada corte ya queda en `visits`; acá interesa el que
 * cobra desde el dashboard).
 */
export async function resolverActorHistorial(
  supabase: ClienteAdmin,
  orgId: string,
  opciones: { soloDashboard?: boolean } = {},
): Promise<ActorHistorial | null> {
  const pantalla = await pantallaDeLaLlamada()
  if (pantalla === 'otra') return null
  if (pantalla === 'panel' && opciones.soloDashboard) return null
  try {
    if (pantalla === 'dashboard') {
      const delDashboard = await actorDelDashboard(supabase, orgId)
      if (delDashboard || opciones.soloDashboard) return delDashboard
      return await actorDelPanel(supabase, orgId)
    }
    if (pantalla === 'panel') return await actorDelPanel(supabase, orgId)

    // Sin Referer: manda la cookie del panel, igual que getCurrentOrgId(). Con
    // `soloDashboard` y la cookie puesta ni se consulta: el cobro de la tablet
    // no paga una lectura para terminar descartado.
    if (opciones.soloDashboard) {
      if ((await cookies()).get('barber_session')?.value) return null
      return await actorDelDashboard(supabase, orgId)
    }
    const delPanel = await actorDelPanel(supabase, orgId)
    if (delPanel) return delPanel
    return await actorDelDashboard(supabase, orgId)
  } catch (err) {
    console.error('[historial] no se pudo saber quién hizo la acción:', err instanceof Error ? err.message : String(err))
    return null
  }
}

export interface EntradaHistorial {
  orgId: string
  branchId: string | null
  accion: AccionHistorial
  actor: ActorHistorial
  queueEntryId?: string | null
  clientId?: string | null
  barberId?: string | null
  detalle?: DetalleHistorial
  /**
   * Ids cuyos nombres se buscan después de responder y se suman al detalle (si
   * el detalle no los trae ya). `de`/`a` en null = Menor espera.
   */
  nombres?: {
    cliente?: string | null
    barbero?: string | null
    de?: string | null
    a?: string | null
  }
}

async function escribirEnHistorial(e: EntradaHistorial): Promise<void> {
  try {
    const supabase = createAdminClient()
    const detalle: DetalleHistorial = { ...(e.detalle ?? {}) }
    const n = e.nombres

    if (n) {
      const idsDeStaff = [...new Set([n.barbero, n.de, n.a].filter((x): x is string => isValidUUID(x)))]
      const idCliente = isValidUUID(n.cliente) ? (n.cliente as string) : null
      const [staffRes, clienteRes] = await Promise.all([
        idsDeStaff.length > 0
          ? supabase.from('staff').select('id, full_name').in('id', idsDeStaff)
          : Promise.resolve({ data: [] as { id: string; full_name: string | null }[], error: null }),
        idCliente
          ? supabase.from('clients').select('name').eq('id', idCliente).maybeSingle()
          : Promise.resolve({ data: null as { name: string | null } | null, error: null }),
      ])
      if (staffRes.error) console.error('[historial] nombres del equipo:', staffRes.error.message)
      if (clienteRes.error) console.error('[historial] nombre del cliente:', clienteRes.error.message)

      const nombreDe = new Map(
        ((staffRes.data ?? []) as { id: string; full_name: string | null }[]).map((s) => [s.id, s.full_name ?? null]),
      )
      const nombre = (id: string | null | undefined): string | null => (id ? nombreDe.get(id) ?? null : null)
      if (n.barbero !== undefined && detalle.barbero === undefined) detalle.barbero = nombre(n.barbero)
      if (n.de !== undefined && detalle.de === undefined) detalle.de = nombre(n.de)
      if (n.a !== undefined && detalle.a === undefined) detalle.a = nombre(n.a)
      if (n.cliente !== undefined && detalle.cliente === undefined) {
        detalle.cliente = (clienteRes.data as { name: string | null } | null)?.name ?? null
      }
    }

    const { error } = await supabase.from('historial_acciones').insert({
      organization_id: e.orgId,
      branch_id: e.branchId,
      accion: e.accion,
      origen: e.actor.origen,
      actor_staff_id: e.actor.staffId,
      actor_user_id: e.actor.userId,
      actor_nombre: e.actor.nombre.slice(0, 120),
      queue_entry_id: e.queueEntryId ?? null,
      client_id: e.clientId ?? null,
      barber_id: e.barberId ?? null,
      detalle,
    })
    if (error) console.error('[historial] no se pudo registrar', e.accion, error.message)
  } catch (err) {
    console.error('[historial] no se pudo registrar', e.accion, err instanceof Error ? err.message : String(err))
  }
}

/**
 * Anota la acción en el historial cuando la respuesta ya salió. Nunca tira ni
 * demora a quien la llama.
 */
export function registrarEnHistorial(entrada: EntradaHistorial): void {
  try {
    after(() => escribirEnHistorial(entrada))
  } catch {
    // Fuera de un request (no debería pasar): se escribe en el momento.
    void escribirEnHistorial(entrada)
  }
}
