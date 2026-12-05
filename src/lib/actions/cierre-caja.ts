'use server'

// =============================================================================
// Cierre de la caja de efectivo con arqueo (mig 243). Pantalla
// /dashboard/cierre-caja, permiso `caja.cierre`, sólo las sucursales del rol.
// Lo que se espera en el cajón lo calcula la base (`caja_efectivo_calcular`):
// la previa de la pantalla y el cierre usan la misma función, y el cierre lo
// vuelve a calcular en el momento de guardar (no confía en lo que vio el
// navegador). Todo cierre y toda anulación quedan en el historial.
// =============================================================================

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/server'
import { getCurrentUserAccess } from './permissions-gate'
import { assertBranchAccess } from './branch-access'
import { isValidUUID } from '@/lib/validation'
import { registrarEnHistorial, resolverActorHistorial } from '@/lib/historial/registrar'
import {
  cierreDesdeFila,
  estadoDesdeCalculo,
  type CierreCaja,
  type EstadoCajaEfectivo,
  type GastoEfectivo,
  type MovimientoEfectivo,
} from '@/lib/caja-efectivo'

export type ResultadoCajaEfectivo =
  | {
      ok: true
      estado: EstadoCajaEfectivo
      movimientos: MovimientoEfectivo[]
      gastos: GastoEfectivo[]
      cierres: CierreCaja[]
    }
  | { ok: false; error: string }

const SIN_PERMISO = 'No tenés permiso para cerrar la caja.'
const SIN_SUCURSAL = 'No tenés acceso a esta sucursal.'

/** Permiso + alcance del rol sobre la sucursal. Devuelve la org. */
async function puertaDeLaCaja(branchId: string): Promise<{ ok: true; orgId: string } | { ok: false; error: string }> {
  if (!isValidUUID(branchId)) return { ok: false, error: 'Sucursal inválida.' }
  const acceso = await getCurrentUserAccess()
  if (acceso.permisos['caja.cierre'] !== true) return { ok: false, error: SIN_PERMISO }
  const alcance = await assertBranchAccess(branchId)
  if (!alcance.ok) return { ok: false, error: SIN_SUCURSAL }
  return { ok: true, orgId: alcance.orgId }
}

/** Mensaje para la pantalla: los RAISE de las funciones (P0001) ya vienen en castellano. */
function mensajeDeLaBase(error: { code?: string; message: string }, porDefecto: string): string {
  return error.code === 'P0001' && error.message ? error.message : porDefecto
}

export async function obtenerCajaEfectivo(branchId: string): Promise<ResultadoCajaEfectivo> {
  const puerta = await puertaDeLaCaja(branchId)
  if (!puerta.ok) return puerta

  const supabase = createAdminClient()
  const { data: calculo, error: errCalculo } = await supabase.rpc('caja_efectivo_calcular', {
    p_branch_id: branchId,
    p_hasta: new Date().toISOString(),
  })
  if (errCalculo || !calculo) {
    console.error('[cierre-caja] calcular:', errCalculo?.message)
    return { ok: false, error: 'No pudimos calcular la caja. Probá de nuevo.' }
  }
  const estado = estadoDesdeCalculo(calculo as Record<string, unknown>)

  const [visitasRes, gastosRes, cierresRes] = await Promise.all([
    supabase
      .from('visits')
      .select(
        'id, completed_at, amount, prepaid_amount, payment_method, tip_amount, tip_payment_method, client:clients(name), barber:staff(full_name)',
      )
      .eq('branch_id', branchId)
      .gte('completed_at', estado.inicio)
      .lte('completed_at', estado.hasta)
      .or('payment_method.eq.cash,tip_payment_method.eq.cash')
      .order('completed_at', { ascending: false })
      .limit(500),
    supabase
      .from('expense_tickets')
      .select('id, created_at, amount, category, description')
      .eq('branch_id', branchId)
      .is('payment_account_id', null)
      .gte('created_at', estado.inicio)
      .lte('created_at', estado.hasta)
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('cierres_caja')
      .select('*')
      .eq('branch_id', branchId)
      .order('hasta', { ascending: false })
      .limit(30),
  ])

  // Un tablero de plata nunca muestra ceros por un fallo de lectura (Known Risk #15).
  if (visitasRes.error || gastosRes.error || cierresRes.error) {
    console.error('[cierre-caja] leer movimientos:', {
      visitas: visitasRes.error?.message,
      gastos: gastosRes.error?.message,
      cierres: cierresRes.error?.message,
    })
    return { ok: false, error: 'No pudimos leer los movimientos de la caja. Probá de nuevo.' }
  }

  const movimientos: MovimientoEfectivo[] = (visitasRes.data ?? []).map((v) => {
    const amount = Number(v.amount ?? 0)
    const prepaid = Math.min(Number(v.prepaid_amount ?? 0), amount)
    const cliente = v.client as unknown as { name: string | null } | null
    const barbero = v.barber as unknown as { full_name: string | null } | null
    return {
      visitId: v.id as string,
      hora: v.completed_at as string,
      barbero: barbero?.full_name ?? '—',
      cliente: cliente?.name ?? 'Cliente',
      monto: v.payment_method === 'cash' ? Math.max(0, amount - prepaid) : 0,
      propina: v.tip_payment_method === 'cash' ? Number(v.tip_amount ?? 0) : 0,
    }
  })

  const gastos: GastoEfectivo[] = (gastosRes.data ?? []).map((g) => ({
    id: g.id as string,
    hora: g.created_at as string,
    categoria: (g.category as string) ?? 'Gasto',
    descripcion: (g.description as string | null) ?? null,
    monto: Number(g.amount ?? 0),
  }))

  const cierres = (cierresRes.data ?? []).map((f) => cierreDesdeFila(f as Record<string, unknown>))

  return { ok: true, estado, movimientos, gastos, cierres }
}

export async function cerrarCajaEfectivo(input: {
  branchId: string
  /** Una por apertura del formulario: un doble toque o un reintento no duplica el cierre. */
  clave: string
  billetes: { valor: number; cantidad: number }[]
  otros: number
  fondoSiguiente: number
  notas: string | null
}): Promise<{ ok: true; cierre: CierreCaja; yaRegistrado: boolean } | { ok: false; error: string }> {
  const puerta = await puertaDeLaCaja(input.branchId)
  if (!puerta.ok) return puerta
  if (!isValidUUID(input.clave)) return { ok: false, error: 'El cierre llegó mal. Recargá la pantalla.' }

  const billetes = Array.isArray(input.billetes) ? input.billetes : []
  if (
    billetes.length > 30 ||
    billetes.some(
      (b) =>
        !b ||
        !Number.isFinite(b.valor) ||
        b.valor <= 0 ||
        !Number.isInteger(b.cantidad) ||
        b.cantidad < 0,
    ) ||
    !Number.isFinite(input.otros) ||
    input.otros < 0 ||
    !Number.isFinite(input.fondoSiguiente) ||
    input.fondoSiguiente < 0
  ) {
    return { ok: false, error: 'Revisá el conteo: hay un número que no se entiende.' }
  }

  const supabase = createAdminClient()
  // Quién cierra: la persona logueada en el dashboard (no una tablet del panel).
  const actor = await resolverActorHistorial(supabase, puerta.orgId, { soloDashboard: true })
  if (!actor) return { ok: false, error: 'No pudimos confirmar quién cierra la caja. Volvé a entrar al sistema.' }

  const { data, error } = await supabase.rpc('caja_efectivo_cerrar', {
    p_branch_id: input.branchId,
    p_arqueo: { billetes, otros: input.otros },
    p_fondo_siguiente: input.fondoSiguiente,
    p_notas: input.notas?.slice(0, 1000) ?? null,
    p_clave: input.clave,
    p_actor_staff_id: actor.staffId,
    p_actor_user_id: actor.userId,
    p_actor_nombre: actor.nombre,
  })
  if (error || !data) {
    console.error('[cierre-caja] cerrar:', error?.message)
    return { ok: false, error: mensajeDeLaBase(error ?? { message: '' }, 'No pudimos cerrar la caja. Probá de nuevo.') }
  }

  const fila = data as Record<string, unknown>
  const cierre = cierreDesdeFila(fila)
  const yaRegistrado = fila.ya_registrado === true

  if (!yaRegistrado) {
    registrarEnHistorial({
      orgId: puerta.orgId,
      branchId: input.branchId,
      accion: 'caja_cerrada',
      actor,
      detalle: {
        cierreId: cierre.id,
        esperado: cierre.esperado,
        contado: cierre.contado,
        diferencia: cierre.diferencia,
        retiro: cierre.retiro,
        fondoSiguiente: cierre.fondoSiguiente,
        cantidadCobros: cierre.cantidadCobros,
      },
    })
  }

  revalidatePath('/dashboard/cierre-caja')
  return { ok: true, cierre, yaRegistrado }
}

export async function anularCierreCaja(input: {
  cierreId: string
  motivo: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isValidUUID(input.cierreId)) return { ok: false, error: 'Cierre inválido.' }
  const motivo = (input.motivo ?? '').trim()
  if (motivo.length < 3) return { ok: false, error: 'Escribí por qué se anula el cierre.' }

  const supabase = createAdminClient()
  const { data: existente, error: errLeer } = await supabase
    .from('cierres_caja')
    .select('id, branch_id, hasta')
    .eq('id', input.cierreId)
    .maybeSingle()
  if (errLeer) {
    console.error('[cierre-caja] leer para anular:', errLeer.message)
    return { ok: false, error: 'No pudimos leer el cierre. Probá de nuevo.' }
  }
  if (!existente) return { ok: false, error: 'Cierre no encontrado.' }

  const puerta = await puertaDeLaCaja(existente.branch_id as string)
  if (!puerta.ok) return puerta

  const actor = await resolverActorHistorial(supabase, puerta.orgId, { soloDashboard: true })
  if (!actor) return { ok: false, error: 'No pudimos confirmar quién anula el cierre. Volvé a entrar al sistema.' }

  const { error } = await supabase.rpc('caja_efectivo_anular', {
    p_cierre_id: input.cierreId,
    p_motivo: motivo.slice(0, 500),
    p_actor_staff_id: actor.staffId,
    p_actor_nombre: actor.nombre,
  })
  if (error) {
    console.error('[cierre-caja] anular:', error.message)
    return { ok: false, error: mensajeDeLaBase(error, 'No pudimos anular el cierre. Probá de nuevo.') }
  }

  const { data: tz } = await supabase
    .from('branches')
    .select('timezone')
    .eq('id', existente.branch_id as string)
    .maybeSingle()
  const hora = new Date(existente.hasta as string).toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: (tz?.timezone as string | undefined) ?? 'America/Argentina/Buenos_Aires',
  })

  registrarEnHistorial({
    orgId: puerta.orgId,
    branchId: existente.branch_id as string,
    accion: 'caja_cierre_anulado',
    actor,
    detalle: { cierreId: input.cierreId, horaDelCierre: hora, motivoAnulacion: motivo.slice(0, 500) },
  })

  revalidatePath('/dashboard/cierre-caja')
  return { ok: true }
}
