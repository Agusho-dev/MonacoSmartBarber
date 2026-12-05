'use server'

import { createClient, createAdminClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { getCurrentOrgId } from './org'
import { getCurrentUserAccess, type AccesoDelUsuario } from './permissions-gate'
import { getAllowedBranchIds } from './branch-access'
import { registrarEnHistorial, resolverActorHistorial } from '@/lib/historial/registrar'
import type { DetalleHistorial } from '@/lib/historial/acciones'

// ── Quién puede tocar el equipo (5/dic/2026) ────────────────────────────────
// Hasta acá estas acciones validaban sólo la org: cualquiera con usuario del
// dashboard (un encargado de la fila, por ejemplo) podía abrir Barberos por la
// dirección y ponerse `role = 'admin'`, darse un rol con todos los permisos o
// cambiarle la contraseña al dueño. Reglas:
//  1. el permiso de la acción (staff.create / staff.edit / staff.deactivate);
//  2. sólo dueños y admins dan el rol owner/admin, o tocan a un dueño/admin;
//  3. nadie se cambia su propio rol (salvo dueños y admins);
//  4. un rol de acceso se asigna sólo si no da MÁS permisos ni más sucursales
//     que los de quien lo asigna;
//  5. fuera de dueños y admins, sólo se toca al equipo de las propias sucursales.
// `deactivateBarber` y `toggleBarberVisibility` quedan como estaban: las usa
// también el panel del barbero (cookie del PIN), que no tiene permisos de rol.

const ROLES_DE_DUENO = new Set(['owner', 'admin'])

const NOMBRE_DEL_ROL: Record<string, string> = {
  owner: 'dueño',
  admin: 'administrador',
  receptionist: 'recepcionista',
  barber: 'barbero',
}

async function nombreDelRolDeAcceso(
  supabase: ReturnType<typeof createAdminClient>,
  roleId: string | null | undefined,
): Promise<string | null> {
  if (!roleId) return null
  const { data } = await supabase.from('roles').select('name').eq('id', roleId).maybeSingle()
  return (data?.name as string | undefined) ?? null
}

/** Altas, cambios de rol, accesos y bajas del equipo van al historial (mig 243). */
async function anotarCambioDelEquipo(
  supabase: ReturnType<typeof createAdminClient>,
  orgId: string,
  accion: 'equipo_alta' | 'equipo_editado' | 'equipo_acceso' | 'equipo_baja',
  staffId: string,
  branchId: string | null,
  detalle: DetalleHistorial,
): Promise<void> {
  const actor = await resolverActorHistorial(supabase, orgId, { soloDashboard: true })
  if (!actor) return
  registrarEnHistorial({ orgId, branchId, accion, actor, barberId: staffId, detalle })
}

type PuertaEquipo =
  | { ok: true; acceso: AccesoDelUsuario; sucursales: string[] | null }
  | { ok: false; error: string }

async function puertaDelEquipo(permiso: 'staff.create' | 'staff.edit' | 'staff.deactivate'): Promise<PuertaEquipo> {
  const acceso = await getCurrentUserAccess()
  if (acceso.permisos[permiso] !== true) {
    return { ok: false, error: 'No tenés permiso para hacer esto.' }
  }
  const sucursales = acceso.esDuenoOAdmin ? null : await getAllowedBranchIds()
  return { ok: true, acceso, sucursales }
}

function sucursalPermitida(sucursales: string[] | null, branchId: string | null | undefined): boolean {
  if (sucursales === null) return true
  return Boolean(branchId) && sucursales.includes(branchId as string)
}

/** null = se puede asignar; si no, el motivo para la pantalla. */
async function motivoParaNoAsignarRol(
  supabase: ReturnType<typeof createAdminClient>,
  orgId: string,
  roleId: string,
  puerta: { acceso: AccesoDelUsuario; sucursales: string[] | null },
): Promise<string | null> {
  const { data: rol, error } = await supabase
    .from('roles')
    .select('permissions, role_branch_scope(branch_id)')
    .eq('id', roleId)
    .eq('organization_id', orgId)
    .maybeSingle()
  if (error) return 'No pudimos leer el rol. Probá de nuevo.'
  if (!rol) return 'Ese rol no existe en tu organización.'
  if (puerta.acceso.esDuenoOAdmin) return null

  const permisosDelRol = (rol.permissions ?? {}) as Record<string, boolean>
  const daDeMas = Object.entries(permisosDelRol).some(([k, v]) => v === true && puerta.acceso.permisos[k] !== true)
  if (daDeMas) return 'Ese rol da permisos que vos no tenés: lo tiene que asignar un dueño o administrador.'

  if (puerta.sucursales !== null) {
    const alcance = ((rol.role_branch_scope ?? []) as { branch_id: string }[]).map((r) => r.branch_id)
    // Un rol sin alcance cargado ve TODAS las sucursales.
    if (alcance.length === 0 || alcance.some((b) => !puerta.sucursales!.includes(b))) {
      return 'Ese rol llega a sucursales que vos no manejás: lo tiene que asignar un dueño o administrador.'
    }
  }
  return null
}

export async function toggleBarberStatus(_staffId: string) {
  return { error: 'El estado de los barberos ahora se gestiona mediante el sistema de descansos.' }
}

export async function deactivateBarber(staffId: string) {
  const supabase = createAdminClient()

  // Verificar organización para evitar modificar staff de otra org
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  // Proteger servicio en progreso: no permitir desactivar si tiene un corte activo
  const { data: inProgressEntry } = await supabase
    .from('queue_entries')
    .select('id, client_id, branch_id')
    .eq('barber_id', staffId)
    .eq('status', 'in_progress')
    .eq('is_break', false)
    .maybeSingle()

  if (inProgressEntry) {
    // Buscar otro barbero activo en la misma sucursal para reasignar
    const { data: otherBarber } = await supabase
      .from('staff')
      .select('id')
      .eq('branch_id', inProgressEntry.branch_id)
      .or('role.eq.barber,is_also_barber.eq.true')
      .eq('is_active', true)
      .eq('organization_id', orgId)
      .neq('id', staffId)
      .limit(1)
      .maybeSingle()

    if (!otherBarber) {
      return {
        error: 'No se puede desactivar: tiene un servicio en progreso y no hay otro barbero activo para reasignarlo. Finalizá o reasigná el corte primero.',
      }
    }

    // Reasignar el servicio en progreso a otro barbero
    await supabase
      .from('queue_entries')
      .update({ barber_id: otherBarber.id })
      .eq('id', inProgressEntry.id)
  }

  const { error: updateError } = await supabase
    .from('staff')
    .update({ is_active: false })
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (updateError) {
    return { error: 'Error al desactivar barbero: ' + updateError.message }
  }

  // Reasignar clientes waiting al pool dinámico, preservando priority_order
  const { data: waitingEntries, error: queueError } = await supabase
    .from('queue_entries')
    .select('id')
    .eq('barber_id', staffId)
    .eq('status', 'waiting')
    .eq('is_break', false)

  if (queueError) {
    return { error: 'Barbero desactivado, pero error al reasignar clientes: ' + queueError.message }
  }

  const reassignedCount = waitingEntries?.length ?? 0

  if (reassignedCount > 0) {
    const ids = waitingEntries!.map((e) => e.id)
    const { error: reassignError } = await supabase
      .from('queue_entries')
      .update({ barber_id: null, is_dynamic: true })
      .in('id', ids)

    if (reassignError) {
      return { error: 'Barbero desactivado, pero error al reasignar clientes: ' + reassignError.message }
    }
  }

  // Cancelar ghost entries de descanso del barbero desactivado
  await supabase
    .from('queue_entries')
    .update({ status: 'cancelled' })
    .eq('barber_id', staffId)
    .eq('is_break', true)
    .in('status', ['waiting', 'in_progress'])

  revalidatePath('/barbero/fila')
  revalidatePath('/dashboard/fila')
  revalidatePath('/dashboard/barberos')
  revalidatePath('/checkin')
  return { success: true, reassignedCount }
}

export async function activateBarber(staffId: string) {
  const supabase = createAdminClient()

  // Verificar organización para evitar modificar staff de otra org
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const { error } = await supabase
    .from('staff')
    .update({ is_active: true })
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (error) {
    return { error: 'Error al activar barbero: ' + error.message }
  }

  revalidatePath('/barbero/fila')
  revalidatePath('/dashboard/fila')
  revalidatePath('/dashboard/barberos')
  revalidatePath('/checkin')
  return { success: true }
}

export async function toggleBarberVisibility(staffId: string) {
  const supabase = createAdminClient()

  // Verificar organización para evitar modificar staff de otra org
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const { data: staff, error: fetchError } = await supabase
    .from('staff')
    .select('hidden_from_checkin')
    .eq('id', staffId)
    .eq('organization_id', orgId)
    .single()

  if (fetchError || !staff) {
    return { error: 'Error al obtener el estado del barbero.' }
  }

  const newValue = !staff.hidden_from_checkin

  const { error } = await supabase
    .from('staff')
    .update({ hidden_from_checkin: newValue })
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (error) {
    return { error: 'Error al cambiar visibilidad: ' + error.message }
  }

  revalidatePath('/barbero/fila')
  revalidatePath('/dashboard/fila')
  revalidatePath('/checkin')
  return { success: true, hidden: newValue }
}

export async function toggleBarberMobileVisibility(staffId: string) {
  const supabase = createAdminClient()

  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const { data: staff, error: fetchError } = await supabase
    .from('staff')
    .select('hidden_from_mobile')
    .eq('id', staffId)
    .eq('organization_id', orgId)
    .single()

  if (fetchError || !staff) {
    return { error: 'Error al obtener el estado del barbero.' }
  }

  const newValue = !staff.hidden_from_mobile

  const { error } = await supabase
    .from('staff')
    .update({ hidden_from_mobile: newValue })
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (error) {
    return { error: 'Error al cambiar visibilidad en app: ' + error.message }
  }

  revalidatePath('/dashboard/barberos')
  return { success: true, hidden: newValue }
}

export async function createStaffMember(data: {
  full_name: string
  branch_id: string | null
  pin: string | null
  role: string
  role_id: string | null
  email: string | null
  phone: string | null
  is_also_barber: boolean
}) {
  const supabase = createAdminClient()
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const puerta = await puertaDelEquipo('staff.create')
  if (!puerta.ok) return { error: puerta.error }
  if (!puerta.acceso.esDuenoOAdmin) {
    if (ROLES_DE_DUENO.has(data.role)) return { error: 'Sólo un dueño o administrador puede dar ese rol.' }
    if (!sucursalPermitida(puerta.sucursales, data.branch_id)) {
      return { error: 'Sólo podés sumar gente a tus sucursales.' }
    }
  }
  if (data.role_id) {
    const motivo = await motivoParaNoAsignarRol(supabase, orgId, data.role_id, puerta)
    if (motivo) return { error: motivo }
  }

  const { data: inserted, error } = await supabase
    .from('staff')
    .insert({ ...data, organization_id: orgId })
    .select('id')
    .single()

  if (error) {
    return { error: 'Error al crear staff: ' + error.message }
  }

  if (inserted?.id) {
    const rolDeAcceso = await nombreDelRolDeAcceso(supabase, data.role_id)
    await anotarCambioDelEquipo(supabase, orgId, 'equipo_alta', inserted.id, data.branch_id, {
      persona: data.full_name,
      rol: rolDeAcceso ?? NOMBRE_DEL_ROL[data.role] ?? data.role,
    })
  }

  // Espejar en clients + etiquetar "Staff" (best-effort, no bloquea la creacion)
  if (inserted?.id && data.phone) {
    try {
      const { prepareStaffContact } = await import('./staff-contact')
      await prepareStaffContact(inserted.id)
    } catch (e) {
      console.warn('[createStaffMember] prepareStaffContact fallo:', e)
    }
  }

  revalidatePath('/dashboard/barberos')
  revalidatePath('/dashboard/mensajeria')
  return { success: true, data: inserted }
}

export async function updateStaffMember(staffId: string, data: {
  full_name: string
  branch_id: string | null
  pin: string | null
  role: string
  role_id: string | null
  email: string | null
  phone: string | null
  is_also_barber: boolean
}) {
  const supabase = createAdminClient()
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const puerta = await puertaDelEquipo('staff.edit')
  if (!puerta.ok) return { error: puerta.error }

  const { data: actual, error: errActual } = await supabase
    .from('staff')
    .select('id, role, role_id, branch_id, full_name, pin, phone, email, is_also_barber')
    .eq('id', staffId)
    .eq('organization_id', orgId)
    .maybeSingle()
  if (errActual) return { error: 'No pudimos leer el miembro del equipo. Probá de nuevo.' }
  if (!actual) return { error: 'No se encontró el miembro del equipo.' }

  const cambiaRol = data.role !== actual.role
  const cambiaRolDeAcceso = (data.role_id ?? null) !== ((actual.role_id as string | null) ?? null)
  if (!puerta.acceso.esDuenoOAdmin) {
    if (ROLES_DE_DUENO.has(actual.role as string)) {
      return { error: 'Sólo un dueño o administrador puede editar a otro dueño o administrador.' }
    }
    if (ROLES_DE_DUENO.has(data.role)) return { error: 'Sólo un dueño o administrador puede dar ese rol.' }
    if ((cambiaRol || cambiaRolDeAcceso) && puerta.acceso.staffId === staffId) {
      return { error: 'No podés cambiarte tu propio rol.' }
    }
    if (!sucursalPermitida(puerta.sucursales, actual.branch_id as string | null)
      || !sucursalPermitida(puerta.sucursales, data.branch_id)) {
      return { error: 'Sólo podés editar al equipo de tus sucursales.' }
    }
  }
  if (cambiaRolDeAcceso && data.role_id) {
    const motivo = await motivoParaNoAsignarRol(supabase, orgId, data.role_id, puerta)
    if (motivo) return { error: motivo }
  }

  const { error } = await supabase
    .from('staff')
    .update(data)
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (error) {
    return { error: 'Error al actualizar staff: ' + error.message }
  }

  // Qué cambió (sin valores sensibles: del PIN sólo que cambió).
  const cambios: string[] = []
  if ((data.full_name ?? '') !== ((actual.full_name as string | null) ?? '')) cambios.push('nombre')
  if ((data.branch_id ?? null) !== ((actual.branch_id as string | null) ?? null)) cambios.push('sucursal')
  if (cambiaRol) {
    const de = NOMBRE_DEL_ROL[actual.role as string] ?? String(actual.role)
    const a = NOMBRE_DEL_ROL[data.role] ?? data.role
    cambios.push(`rol: ${de} → ${a}`)
  }
  if (cambiaRolDeAcceso) {
    const [de, a] = await Promise.all([
      nombreDelRolDeAcceso(supabase, actual.role_id as string | null),
      nombreDelRolDeAcceso(supabase, data.role_id),
    ])
    cambios.push(`rol de acceso: ${de ?? 'ninguno'} → ${a ?? 'ninguno'}`)
  }
  if (data.pin && data.pin !== ((actual.pin as string | null) ?? null)) cambios.push('PIN')
  if ((data.phone ?? null) !== ((actual.phone as string | null) ?? null)) cambios.push('teléfono')
  if ((data.email ?? null) !== ((actual.email as string | null) ?? null)) cambios.push('email')
  if (Boolean(data.is_also_barber) !== Boolean(actual.is_also_barber)) {
    cambios.push(`también atiende: ${data.is_also_barber ? 'sí' : 'no'}`)
  }
  if (cambios.length > 0) {
    await anotarCambioDelEquipo(supabase, orgId, 'equipo_editado', staffId, data.branch_id ?? (actual.branch_id as string | null), {
      persona: data.full_name,
      cambios,
    })
  }

  // Resincronizar mirror client + etiqueta "Staff" si hay telefono (idempotente).
  if (data.phone) {
    try {
      const { prepareStaffContact } = await import('./staff-contact')
      await prepareStaffContact(staffId)
    } catch (e) {
      console.warn('[updateStaffMember] prepareStaffContact fallo:', e)
    }
  }

  revalidatePath('/dashboard/barberos')
  revalidatePath('/dashboard/mensajeria')
  return { success: true }
}

export async function fetchBarberDayStats(staffId: string, branchId: string) {
  const orgId = await getCurrentOrgId()
  if (!orgId) return { servicesCount: 0, revenue: 0 }

  // Validar que el staff pertenece a esta org y a este branch
  const adminClient = createAdminClient()
  const { data: staffCheck } = await adminClient
    .from('staff')
    .select('id')
    .eq('id', staffId)
    .eq('branch_id', branchId)
    .eq('organization_id', orgId)
    .maybeSingle()
  if (!staffCheck) return { servicesCount: 0, revenue: 0 }

  const supabase = await createClient()

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const todayISO = today.toISOString()

  const { data: visits } = await supabase
    .from('visits')
    .select('amount')
    .eq('barber_id', staffId)
    .eq('branch_id', branchId)
    .gte('completed_at', todayISO)

  const servicesCount = visits?.length ?? 0
  const revenue = visits?.reduce((sum, v) => sum + Number(v.amount), 0) ?? 0

  return { servicesCount, revenue }
}

/**
 * Datos de asignación de la sucursal para el panel del barbero (los refresca en
 * cada evento de la fila, todas las tablets a la vez).
 *
 * `latestClockInAt` (staffId → `recorded_at` ISO): la hora del fichaje de
 * entrada VIGENTE de cada barbero, o sea la de su último log del día cuando ese
 * log es un `clock_in`. Un barbero que ya fichó la salida no aparece. El panel
 * lo usa para el hint de Menor espera (quién está libre desde cuándo) y lo lee
 * de forma defensiva, así que en los retornos tempranos va vacío.
 */
export async function fetchBranchAssignmentData(branchId: string): Promise<{
  dailyServiceCounts: Record<string, number>
  lastCompletedAt: Record<string, string>
  latestAttendance: Record<string, string>
  latestClockInAt: Record<string, string>
  /**
   * `branches.asesoria_habilitada` (mig 217): también prende la ficha de
   * asesoría en el panel (mig 238). Viaja acá porque el panel ya pide esto en
   * cada evento de la fila: prenderla en una sucursal llega a sus tablets sin
   * recargarlas. Opcional a propósito: los bundles viejos lo ignoran (KR#38) y
   * sin dato (la sucursal no se pudo leer) el panel conserva lo que tenía.
   */
  asesoriaHabilitada?: boolean
}> {
  const orgId = await getCurrentOrgId()
  if (!orgId) return { dailyServiceCounts: {}, lastCompletedAt: {}, latestAttendance: {}, latestClockInAt: {} }

  const supabase = createAdminClient()

  // Validar que el branch pertenece a la org del caller
  const { data: branchCheck } = await supabase
    .from('branches')
    .select('id, asesoria_habilitada')
    .eq('id', branchId)
    .eq('organization_id', orgId)
    .maybeSingle()
  if (!branchCheck) return { dailyServiceCounts: {}, lastCompletedAt: {}, latestAttendance: {}, latestClockInAt: {} }

  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)

  // attendance_logs viaja también acá: fue removido del realtime publication
  // (mig 124) por carga, así que el panel del barbero no se entera cuando otro
  // barbero ficha mientras su tab está abierto. Sin esto, `notClockedInBarbers`
  // queda stale toda la jornada y `assignDynamicBarbers` pre-asigna los
  // dinámicos al único barbero que el panel "ve" fichado (el dueño del tab).
  // Incidente prod 2026-05-28 (Nico Ulloque): Thomas Franco apareció en su
  // "Mi fila" porque Chipi/Simón estaban fichados pero su panel los marcaba
  // como NO fichados.
  const [dailyRes, lastRes, attendanceRes] = await Promise.all([
    supabase
      .from('visits')
      .select('barber_id')
      .eq('branch_id', branchId)
      .gte('completed_at', dayStart.toISOString())
      .not('barber_id', 'is', null),
    supabase
      .from('visits')
      .select('barber_id, completed_at')
      .eq('branch_id', branchId)
      .not('barber_id', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(200),
    supabase
      .from('attendance_logs')
      .select('staff_id, action_type, recorded_at')
      .eq('branch_id', branchId)
      .gte('recorded_at', dayStart.toISOString())
      .order('recorded_at', { ascending: false }),
  ])

  const dailyServiceCounts: Record<string, number> = {}
  for (const v of (dailyRes.data ?? []) as { barber_id: string }[]) {
    dailyServiceCounts[v.barber_id] = (dailyServiceCounts[v.barber_id] || 0) + 1
  }

  const lastCompletedAt: Record<string, string> = {}
  for (const v of (lastRes.data ?? []) as { barber_id: string; completed_at: string }[]) {
    if (!lastCompletedAt[v.barber_id]) {
      lastCompletedAt[v.barber_id] = v.completed_at
    }
  }

  // Los logs vienen del más nuevo al más viejo: el primero de cada barbero es el
  // vigente. Si es una entrada, su hora es la de `latestClockInAt`.
  const latestAttendance: Record<string, string> = {}
  const latestClockInAt: Record<string, string> = {}
  for (const log of (attendanceRes.data ?? []) as { staff_id: string; action_type: string; recorded_at: string }[]) {
    if (!latestAttendance[log.staff_id]) {
      latestAttendance[log.staff_id] = log.action_type
      if (log.action_type === 'clock_in' && log.recorded_at) {
        latestClockInAt[log.staff_id] = log.recorded_at
      }
    }
  }

  return {
    dailyServiceCounts,
    lastCompletedAt,
    latestAttendance,
    latestClockInAt,
    asesoriaHabilitada: branchCheck.asesoria_habilitada === true,
  }
}

export async function manageStaffAccess(
  staffId: string,
  email: string,
  password?: string
) {
  const supabase = createAdminClient()

  // Verificar organización para evitar modificar staff de otra org
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const puerta = await puertaDelEquipo('staff.edit')
  if (!puerta.ok) return { error: puerta.error }

  // 1. Get the current staff to check if they already have an auth_user_id
  const { data: staff, error: fetchError } = await supabase
    .from('staff')
    .select('auth_user_id, role, role_id, branch_id, full_name, email')
    .eq('id', staffId)
    .eq('organization_id', orgId)
    .single()

  if (fetchError || !staff) {
    return { error: 'Error al buscar el barbero/staff' }
  }

  // El usuario y la contraseña SON el acceso: cambiárselos a alguien es poder
  // entrar con su rol. Mismas reglas que para asignarle ese rol.
  if (!puerta.acceso.esDuenoOAdmin) {
    if (ROLES_DE_DUENO.has(staff.role as string)) {
      return { error: 'Sólo un dueño o administrador puede cambiar el acceso de un dueño o administrador.' }
    }
    if (!sucursalPermitida(puerta.sucursales, staff.branch_id as string | null)) {
      return { error: 'Sólo podés dar acceso al equipo de tus sucursales.' }
    }
    if (staff.role_id) {
      const motivo = await motivoParaNoAsignarRol(supabase, orgId, staff.role_id as string, puerta)
      if (motivo) return { error: motivo }
    }
  }

  // 2. We need to check if we are creating a new user or updating an existing one
  if (staff.auth_user_id) {
    // UPDATING EXISTING USER
    const updatePayload: { email: string; password?: string, app_metadata?: { organization_id: string } } = { 
      email,
      app_metadata: { organization_id: orgId } // sync org id
    }
    if (password) {
      updatePayload.password = password
    }

    const { error: updateAuthError } = await supabase.auth.admin.updateUserById(
      staff.auth_user_id,
      updatePayload
    )

    if (updateAuthError) {
      if (updateAuthError.message.includes('already registered')) {
        return { error: 'El email ya está en uso por otra cuenta.' }
      }
      return { error: `Error al actualizar acceso: ${updateAuthError.message}` }
    }

    // Also update the email in the staff table just in case it differs
    await supabase.from('staff').update({ email }).eq('id', staffId).eq('organization_id', orgId)

  } else {
    // CREATING NEW USER
    if (!password) {
      return { error: 'La contraseña es obligatoria para crear un nuevo usuario.' }
    }

    const { data: newUser, error: createAuthError } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { organization_id: orgId } // ensure correct filtering inside JWT
    })

    if (createAuthError) {
      if (createAuthError.message.includes('already registered')) {
        return { error: 'El email ya está en uso por otra cuenta.' }
      }
      return { error: `Error al crear acceso: ${createAuthError.message}` }
    }

    if (newUser?.user?.id) {
      // Vincular el nuevo usuario de auth con el perfil de staff
      const { error: linkError } = await supabase
        .from('staff')
        .update({
          auth_user_id: newUser.user.id,
          email: email // actualizar email en staff también
        })
        .eq('id', staffId)
        .eq('organization_id', orgId)

      if (linkError) {
        // Revertir creación de auth user si no se pudo vincular
        await supabase.auth.admin.deleteUser(newUser.user.id)
        return { error: 'Error al vincular el acceso con el perfil del staff.' }
      }
    }
  }

  const acceso = !staff.auth_user_id
    ? 'creado'
    : email !== ((staff.email as string | null) ?? '')
      ? password ? 'email_y_contrasena' : 'email'
      : 'contrasena'
  await anotarCambioDelEquipo(supabase, orgId, 'equipo_acceso', staffId, (staff.branch_id as string | null) ?? null, {
    persona: (staff.full_name as string | null) ?? null,
    acceso,
  })

  revalidatePath('/dashboard/equipo')

  return { success: true }
}

export async function softDeleteStaff(staffId: string) {
  const supabase = createAdminClient()

  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const puerta = await puertaDelEquipo('staff.deactivate')
  if (!puerta.ok) return { error: puerta.error }

  // Verificar que el staff pertenece a la org
  const { data: staff, error: fetchError } = await supabase
    .from('staff')
    .select('id, is_active, role, branch_id, full_name')
    .eq('id', staffId)
    .eq('organization_id', orgId)
    .is('deleted_at', null)
    .single()

  if (fetchError || !staff) {
    return { error: 'No se encontró el miembro del equipo.' }
  }
  if (puerta.acceso.staffId === staffId) return { error: 'No podés darte de baja a vos mismo.' }
  if (!puerta.acceso.esDuenoOAdmin) {
    if (ROLES_DE_DUENO.has(staff.role as string)) {
      return { error: 'Sólo un dueño o administrador puede dar de baja a otro dueño o administrador.' }
    }
    if (!sucursalPermitida(puerta.sucursales, staff.branch_id as string | null)) {
      return { error: 'Sólo podés dar de baja al equipo de tus sucursales.' }
    }
  }

  // Reasignar clientes en cola si estaba activo
  if (staff.is_active) {
    await supabase
      .from('queue_entries')
      .update({ barber_id: null, is_dynamic: true })
      .eq('barber_id', staffId)
      .eq('status', 'waiting')
      .eq('is_break', false)

    // Cancelar entradas de descanso
    await supabase
      .from('queue_entries')
      .update({ status: 'cancelled' })
      .eq('barber_id', staffId)
      .eq('is_break', true)
      .in('status', ['waiting', 'in_progress'])
  }

  // Soft-delete: marcar como eliminado e inactivo
  const { error } = await supabase
    .from('staff')
    .update({ deleted_at: new Date().toISOString(), is_active: false })
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (error) {
    return { error: 'Error al eliminar: ' + error.message }
  }

  await anotarCambioDelEquipo(supabase, orgId, 'equipo_baja', staffId, (staff.branch_id as string | null) ?? null, {
    persona: (staff.full_name as string | null) ?? null,
  })

  revalidatePath('/barbero/fila')
  revalidatePath('/dashboard/fila')
  revalidatePath('/dashboard/barberos')
  revalidatePath('/checkin')
  return { success: true }
}

export async function updateBarberAvatar(staffId: string, avatarUrl: string) {
  const supabase = createAdminClient()

  // Verificar organización para evitar modificar staff de otra org
  const orgId = await getCurrentOrgId()
  if (!orgId) return { error: 'Organización no encontrada' }

  const { error } = await supabase
    .from('staff')
    .update({ avatar_url: avatarUrl })
    .eq('id', staffId)
    .eq('organization_id', orgId)

  if (error) {
    return { error: 'Error al actualizar el avatar: ' + error.message }
  }

  revalidatePath('/dashboard/barberos')
  return { success: true }
}
