import { createClient, createAdminClient } from '@/lib/supabase/server'
import { getCurrentOrgId } from '@/lib/actions/org'
import { getScopedBranchIds } from '@/lib/actions/branch-access'
import { redirect } from 'next/navigation'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { getActiveTimezone } from '@/lib/i18n'
import { getLocalDayBounds } from '@/lib/time-utils'
import { limitesDelMes, mesDeHoy, SELECT_EVENTO_DISCIPLINA } from '@/lib/disciplina-mes'
import type { DisciplinaDelMes } from '@/lib/actions/disciplinary'
import { EquipoClient } from './equipo-client'
import type { Metadata } from 'next'
import type { Role } from '@/lib/types/database'
import { accesoDelUsuario, exigirAccesoARuta } from '@/lib/guardia-de-pagina'

// Todas las columnas de staff MENOS `pin`. Esta página lee staff con la sesión
// del usuario (`authenticated`), y desde la mig 224b ese rol ya no tiene permiso
// sobre el PIN: un `select('*')` daría 42501 y la página no cargaría. El PIN
// se edita en /dashboard/barberos, que va con service role.
const COLUMNAS_STAFF =
    'id, auth_user_id, branch_id, role, full_name, email, commission_pct, is_active, created_at, updated_at, status, phone, role_id, avatar_url, hidden_from_checkin, organization_id, deleted_at, is_also_barber, hidden_from_mobile'

export const metadata: Metadata = {
    title: 'Equipo | BarberOS',
}

export default async function EquipoPage() {
    await exigirAccesoARuta('/dashboard/equipo')
    const orgId = await getCurrentOrgId()
    if (!orgId) redirect('/login')
    const branchIds = await getScopedBranchIds()

    // Cada dato se pide sólo si la persona puede ver alguna pestaña que lo use.
    // Antes viajaba todo a cualquiera que abriera Equipo: un encargado que sólo
    // ve Descansos recibía en la página 3 meses de cobros con comisiones, los
    // sueldos y la disciplina de todo el equipo, aunque no se dibujaran.
    const { permisos } = await accesoDelUsuario()
    const ve = (...claves: string[]) => claves.some((k) => permisos[k] === true)
    const veEquipo = ve('staff.view')
    const veDescansos = ve('breaks.view')
    const veIncentivos = ve('incentives.view')
    const veDisciplina = ve('discipline.view')
    const veRoles = ve('roles.manage')
    const vacio = <T,>() => Promise.resolve({ data: [] as T[], error: null })

    const supabase = await createClient()

    const now = new Date()

    // Bounds del "hoy" en TZ de la org (no UTC). El bug previo usaba
    // `now.toISOString().slice(0,10)` que es UTC-based: cuando el server corre
    // en UTC y la hora local cruza la medianoche UTC (ej: 21:04 ART = 00:04
    // UTC del día siguiente), `todayStr` apuntaba al día siguiente y la query
    // dejaba a todos los cortes del día reportando 0.
    const tz = await getActiveTimezone()
    const { start: todayStart, end: todayEnd } = getLocalDayBounds(tz)

    // El mes en curso de Disciplina. Los anteriores los pide el cliente (getDisciplinaDelMes).
    const { desdeFecha: fromDate, desdeIso: inicioDelMesIso } = limitesDelMes(mesDeHoy(tz), tz)

    const thirtyDaysAgo = new Date(now)
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
    const thirtyDaysAgoStr = thirtyDaysAgo.toISOString()

    const today = new Date()
    const defaultPeriod = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`

    // Check if current user is owner
    const {
        data: { user: authUser },
    } = await supabase.auth.getUser()

    let isOwner = false
    let currentStaff = null
    if (authUser) {
        const { data: staffData } = await supabase
            .from('staff')
            .select(COLUMNAS_STAFF)
            .eq('auth_user_id', authUser.id)
            .eq('is_active', true)
            .single()
        currentStaff = staffData
        isOwner = currentStaff?.role === 'owner'
    }

    // Historial de servicios: 3 meses cubre stats mensuales del listado de perfiles
    // y el período más útil del historial por barbero. Reducir de 12 meses (fetchAll)
    // a 3 meses baja el tiempo de carga de 5-10 segundos a <1 segundo en orgs grandes.
    // Pendiente (segunda pasada): hacer este fetch lazy al abrir el perfil de un barbero.
    const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1)
    const threeMonthsAgoStr = threeMonthsAgo.toISOString().slice(0, 10)

    const [
        { data: barbers },
        { data: branches },
        { data: todayVisits },
        { data: breakConfigs },
        { data: incentiveRules },
        { data: incentiveAchievements },
        { data: disciplinaryRules },
        { data: disciplinaryEvents, error: errorEventosDisciplina },
        { data: roles },
        { data: breakRequests },
        { data: activeBreakEntries },
        { data: breakOvertimeHistory },
        serviceHistory,
        attendanceLogs,
        { data: salaryConfigs },
        { data: calendarBarbers },
    ] = await Promise.all([
        branchIds.length > 0 && (veEquipo || veIncentivos || veDisciplina)
            ? supabase.from('staff').select(`${COLUMNAS_STAFF}, branch:branches(*)`).eq('organization_id', orgId).in('branch_id', branchIds).is('deleted_at', null).order('full_name')
            : Promise.resolve({ data: [] }),
        branchIds.length > 0
            ? supabase.from('branches').select('*').eq('organization_id', orgId).in('id', branchIds).eq('is_active', true).order('name')
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && veEquipo
            ? supabase.from('visits').select('barber_id, amount').in('branch_id', branchIds).gte('completed_at', todayStart).lte('completed_at', todayEnd)
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && veDescansos
            ? supabase.from('break_configs').select('*').in('branch_id', branchIds).order('name')
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && veIncentivos
            ? supabase.from('incentive_rules').select('*').in('branch_id', branchIds).order('name')
            : Promise.resolve({ data: [] }),
        veIncentivos
            ? supabase
                .from('incentive_achievements')
                .select('*, rule:incentive_rules(name)')
                .eq('period_label', defaultPeriod)
            : vacio(),
        branchIds.length > 0 && veDisciplina
            ? supabase.from('disciplinary_rules').select('*').in('branch_id', branchIds).order('event_type').order('occurrence_number')
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && (veDisciplina || veEquipo)
            ? supabase.from('disciplinary_events').select(SELECT_EVENTO_DISCIPLINA).in('branch_id', branchIds).gte('event_date', fromDate).order('event_date', { ascending: false })
            : Promise.resolve({ data: [], error: null }),
        veEquipo || veRoles
            ? supabase
                .from('roles')
                .select('*, role_branch_scope(branch_id)')
                .eq('organization_id', orgId)
                .order('name')
            : vacio(),
        branchIds.length > 0 && veDescansos
            ? supabase.from('break_requests').select('*, staff:staff_id(id, full_name), break_config:break_config_id(name, duration_minutes)').in('branch_id', branchIds).in('status', ['pending', 'approved']).order('requested_at', { ascending: true })
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && veDisciplina
            ? supabase.from('queue_entries').select('id, barber_id, branch_id, started_at, break_request_id, break_duration_minutes, barber:staff(id, full_name, branch_id), break_request:break_requests(id, branch_id, break_config:break_configs(name, duration_minutes))').in('branch_id', branchIds).eq('is_break', true).eq('status', 'in_progress')
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && (veDisciplina || veEquipo)
            ? supabase.from('break_requests').select('*, staff:staff_id(id, full_name, branch_id), break_config:break_config_id(name, duration_minutes)').in('branch_id', branchIds).eq('status', 'completed').gt('overtime_seconds', 0).gte('actual_completed_at', thirtyDaysAgoStr).order('actual_completed_at', { ascending: false })
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && veEquipo
            ? fetchAll((from, to) =>
                createAdminClient()
                    .from('visits')
                    .select('id, amount, payment_method, commission_amount, started_at, completed_at, branch_id, service:services(name), client:clients(name), barber:staff(id, full_name)')
                    .eq('organization_id', orgId)
                    .in('branch_id', branchIds)
                    .gte('completed_at', threeMonthsAgoStr)
                    .order('completed_at', { ascending: false })
                    .range(from, to)
            )
            : Promise.resolve([]),
        branchIds.length > 0 && veDisciplina
            ? fetchAll<DisciplinaDelMes['attendanceLogs'][number]>(
                (from, to) =>
                    supabase
                        .from('attendance_logs')
                        .select('id, staff_id, branch_id, action_type, recorded_at, face_verified')
                        .in('branch_id', branchIds)
                        .gte('recorded_at', inicioDelMesIso)
                        .order('recorded_at', { ascending: false })
                        .order('id')
                        .range(from, to),
                { contexto: 'disciplina: fichadas del mes' },
            )
            : Promise.resolve([]),
        branchIds.length > 0 && veEquipo
            ? supabase.from('salary_configs').select('*, staff!inner(organization_id, branch_id)').eq('staff.organization_id', orgId).in('staff.branch_id', branchIds)
            : Promise.resolve({ data: [] }),
        branchIds.length > 0 && veEquipo
            ? supabase
                .from('staff')
                .select('id, full_name, branch_id, staff_schedules(*), staff_schedule_exceptions(*)')
                .eq('organization_id', orgId)
                .in('branch_id', branchIds)
                .or('role.eq.barber,is_also_barber.eq.true')
                .eq('is_active', true)
                .order('full_name')
            : Promise.resolve({ data: [] }),
    ])

    // Obtener nombre de la organización activa (para PDFs de boletín)
    const { data: orgRow } = await createAdminClient()
        .from('organizations')
        .select('name')
        .eq('id', orgId)
        .maybeSingle()
    const orgName = orgRow?.name ?? 'BarberOS'

    return (
        <EquipoClient
            barbers={barbers ?? []}
            branches={branches ?? []}
            todayVisits={todayVisits ?? []}
            breakConfigs={breakConfigs ?? []}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            breakRequests={(breakRequests ?? []) as any}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            activeBreakEntries={(activeBreakEntries ?? []) as any}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            breakOvertimeHistory={(breakOvertimeHistory ?? []) as any}
            incentiveRules={incentiveRules ?? []}
            incentiveAchievements={incentiveAchievements ?? []}
            disciplinaryRules={disciplinaryRules ?? []}
            disciplinaryEvents={disciplinaryEvents ?? []}
            errorEventosDisciplina={Boolean(errorEventosDisciplina)}
            attendanceLogs={attendanceLogs}
            defaultPeriod={defaultPeriod}
            fromDate={fromDate}
            roles={(roles as Role[]) ?? []}
            isOwner={isOwner}
            // El mismo acceso con el que se filtraron los datos de arriba.
            permissions={permisos}
            serviceHistory={serviceHistory}
            salaryConfigs={salaryConfigs ?? []}
            calendarBarbers={calendarBarbers ?? []}
            orgName={orgName}
        />
    )
}
