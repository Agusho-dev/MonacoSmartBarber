// =============================================================================
// Monitoreo: lo que leen las pantallas. Server-only y SIN 'use server': recibe
// el acceso ya resuelto, y en un archivo 'use server' todo export es un endpoint.
// =============================================================================

import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { getActiveTimezone } from '@/lib/i18n'
import { getLocalDayBounds } from '@/lib/time-utils'
import type { AccesoMonitoreo } from './acceso'
import { grabaSegun, hayDrive, leerFilaDrive } from './drive/servidor'
import type { EstadoGrabacionPuente } from './grabacion'
import { programaPara } from './programa'
import type { EstadoVivo, MotivoSinSenal } from './protocolo'
import { PUENTE_EN_LINEA_MS, type BarberoPulso, type CamaraConfigUi, type CamaraUi, type DatosMonitoreo, type Pulso, type PuenteUi, type SucursalUi } from './tipos'

const CAMARA_UI = 'id, branch_id, nombre, orden, estado, motivo, detalle, estado_at, ultimo_vivo_at, modelo, con_sonido, grabar'
const PUENTE_UI = 'branch_id, secreto_cifrado, vinculado_at, ultimo_latido_at, version, equipo, grabacion'

interface FilaCamaraUi {
  id: string
  branch_id: string
  nombre: string
  orden: number
  estado: string
  motivo: string | null
  detalle: string | null
  estado_at: string
  ultimo_vivo_at: string | null
  modelo: string | null
  con_sonido: boolean
}

const aCamaraUi = (f: FilaCamaraUi): CamaraUi => ({
  id: f.id,
  sucursalId: f.branch_id,
  nombre: f.nombre,
  orden: f.orden,
  estado: f.estado as EstadoVivo,
  motivo: f.motivo as MotivoSinSenal | null,
  detalle: f.detalle,
  estadoAt: f.estado_at,
  ultimoVivoAt: f.ultimo_vivo_at,
  modelo: f.modelo,
  conSonido: f.con_sonido,
})

interface FilaPuenteUi {
  branch_id: string
  secreto_cifrado: string | null
  vinculado_at: string | null
  ultimo_latido_at: string | null
  version: string | null
  equipo: Record<string, unknown> | null
  grabacion: Record<string, unknown> | null
}

function aPuenteUi(f: FilaPuenteUi): PuenteUi {
  const e = f.equipo ?? {}
  const plataforma = String(e.plataforma ?? '')
  return {
    vinculado: f.secreto_cifrado !== null,
    enLinea: f.secreto_cifrado !== null && !!f.ultimo_latido_at && Date.now() - Date.parse(f.ultimo_latido_at) < PUENTE_EN_LINEA_MS,
    ultimoLatidoAt: f.ultimo_latido_at,
    vinculadoAt: f.vinculado_at,
    equipo: { nombre: String(e.nombre ?? ''), so: String(e.so ?? ''), ip: String(e.ip ?? ''), esTablet: plataforma.startsWith('android'), limitada: e.bateria === 'limitada' },
    alDia: f.version === null || f.version === programaPara(plataforma).version || f.version === 'desarrollo',
    grabacion: f.grabacion && Object.keys(f.grabacion).length ? (f.grabacion as unknown as EstadoGrabacionPuente) : null,
  }
}

/** Las sucursales de esta persona con su puente y sus cámaras. Tira si la base no contesta: nunca «no hay cámaras» por un error. */
export async function leerMonitoreo(acceso: AccesoMonitoreo): Promise<DatosMonitoreo> {
  const admin = createAdminClient()
  if (acceso.sucursales.length === 0) return { sucursales: [], permisos: acceso.permisos, conIntermediario: false, grabacion: null }
  const [sucursales, puentes, camaras, ajustes, drive] = await Promise.all([
    admin
      .from('branches')
      .select('id, name, slug, timezone, business_hours_open, business_hours_close, business_days')
      .eq('organization_id', acceso.orgId)
      .in('id', acceso.sucursales)
      .eq('is_active', true)
      .order('name'),
    admin.from('monitoreo_puentes').select(PUENTE_UI).eq('organization_id', acceso.orgId).in('branch_id', acceso.sucursales),
    admin.from('monitoreo_camaras').select(CAMARA_UI).eq('organization_id', acceso.orgId).in('branch_id', acceso.sucursales).order('orden').order('created_at').limit(200),
    admin.from('monitoreo_ajustes').select('turn_key_id').eq('organization_id', acceso.orgId).maybeSingle(),
    acceso.permisos.gestionar ? leerFilaDrive(admin, acceso.orgId).catch(() => null) : Promise.resolve(null),
  ])
  for (const r of [sucursales, puentes, camaras]) if (r.error) throw new Error(`[monitoreo] ${r.error.message}`)
  const p = new Map(((puentes.data ?? []) as FilaPuenteUi[]).map((f) => [f.branch_id, aPuenteUi(f)]))
  const c = ((camaras.data ?? []) as FilaCamaraUi[]).map(aCamaraUi)
  const lista = (sucursales.data ?? []).map(
    (s): SucursalUi => ({
      id: s.id as string,
      nombre: s.name as string,
      dePrueba: s.slug === 'test',
      zona: (s.timezone as string | null) ?? 'America/Argentina/Buenos_Aires',
      abre: (s.business_hours_open as string | null)?.slice(0, 5) ?? null,
      cierra: (s.business_hours_close as string | null)?.slice(0, 5) ?? null,
      dias: (s.business_days as number[] | null) ?? [],
      puente: p.get(s.id as string) ?? null,
      camaras: c.filter((x) => x.sucursalId === s.id),
    }),
  )
  // La sucursal de pruebas, al final y sólo para quien administra.
  const visibles = lista.filter((s) => acceso.permisos.gestionar || s.camaras.length > 0)
  visibles.sort((a, b) => Number(a.dePrueba) - Number(b.dePrueba))
  return {
    sucursales: visibles,
    permisos: acceso.permisos,
    conIntermediario: !!ajustes.data?.turn_key_id,
    grabacion: acceso.permisos.gestionar && drive?.drive_estado
      ? {
          graba: grabaSegun(drive),
          sinGrabar: ((camaras.data ?? []) as unknown as { id: string; grabar: boolean }[]).filter((x) => x.grabar === false).map((x) => x.id),
          problemaDrive: drive.drive_estado === 'revocado' ? 'Google cortó el acceso al Drive' : !drive.drive_confirmado_at ? 'Falta confirmar la cuenta de Drive' : null,
        }
      : null,
  }
}

/** La configuración de las cámaras de una sucursal, para administrarlas. Sin la clave. */
export async function leerConfiguracion(acceso: AccesoMonitoreo, sucursalId: string): Promise<{ puente: PuenteUi | null; camaras: CamaraConfigUi[]; grabacion: boolean }> {
  const admin = createAdminClient()
  const desde = new Date(Date.now() - 7 * 86_400_000).toISOString()
  const [puente, camaras, eventos, drive] = await Promise.all([
    admin.from('monitoreo_puentes').select(PUENTE_UI).eq('organization_id', acceso.orgId).eq('branch_id', sucursalId).maybeSingle(),
    admin
      .from('monitoreo_camaras')
      .select(`${CAMARA_UI}, host, puerto_rtsp, puerto_onvif, ruta_nitida, ruta_fluida, usuario, identidad, marca, firmware, invertir_x, invertir_y, medicion`)
      .eq('organization_id', acceso.orgId)
      .eq('branch_id', sucursalId)
      .order('orden')
      .order('created_at')
      .limit(50),
    admin.from('monitoreo_eventos').select('camara_id, empezo_at, termino_at').eq('branch_id', sucursalId).eq('tipo', 'camara_sin_senal').gte('empezo_at', desde).limit(1000),
    leerFilaDrive(admin, acceso.orgId).catch(() => null),
  ])
  for (const r of [puente, camaras, eventos]) if (r.error) throw new Error(`[monitoreo] ${r.error.message}`)
  type Fila = FilaCamaraUi & {
    host: string
    puerto_rtsp: number
    puerto_onvif: number
    ruta_nitida: string
    ruta_fluida: string
    usuario: string
    identidad: string | null
    marca: string | null
    firmware: string | null
    invertir_x: boolean
    invertir_y: boolean
    grabar: boolean
    medicion: { ancho?: number; alto?: number; cps?: number; kbps?: number; giro?: boolean } | null
  }
  return {
    grabacion: hayDrive(drive),
    puente: puente.data ? aPuenteUi(puente.data as FilaPuenteUi) : null,
    camaras: ((camaras.data ?? []) as unknown as Fila[]).map((f) => {
      const cortes = (eventos.data ?? []).filter((e) => e.camara_id === f.id)
      const largos = cortes.map((e) => (Date.parse((e.termino_at as string | null) ?? new Date().toISOString()) - Date.parse(e.empezo_at as string)) / 60_000)
      return {
        ...aCamaraUi(f),
        host: f.host,
        puertoRtsp: f.puerto_rtsp,
        puertoOnvif: f.puerto_onvif,
        rutaNitida: f.ruta_nitida,
        rutaFluida: f.ruta_fluida,
        usuario: f.usuario,
        identidad: f.identidad,
        marca: f.marca,
        firmware: f.firmware,
        invertirX: f.invertir_x,
        invertirY: f.invertir_y,
        grabar: f.grabar !== false,
        ancho: f.medicion?.ancho ?? 0,
        alto: f.medicion?.alto ?? 0,
        cps: f.medicion?.cps ?? 0,
        kbps: f.medicion?.kbps ?? 0,
        conGiro: f.medicion?.giro === true,
        cortes: { cantidad: cortes.length, masLargoMin: Math.round(Math.max(0, ...largos)) },
      }
    }),
  }
}

/**
 * Qué está pasando en cada local según la fila: quién corta y hace cuánto, quién
 * está libre y cuántos esperan. Consultas livianas y sin clientes (Known Risk
 * #10): acá importa el movimiento del local, no a quién se atiende.
 */
export async function leerPulso(acceso: AccesoMonitoreo): Promise<Pulso> {
  const ahora = Date.now()
  if (acceso.sucursales.length === 0) return { tomadoMs: ahora, sucursales: {} }
  const admin = createAdminClient()
  const { start, end } = getLocalDayBounds(await getActiveTimezone())
  const [fila, equipo] = await Promise.all([
    admin
      .from('queue_entries')
      .select('branch_id, barber_id, status, is_break, checked_in_at, started_at, paused_at, paused_duration_seconds')
      .in('branch_id', acceso.sucursales)
      .in('status', ['waiting', 'in_progress'])
      .limit(500),
    admin
      .from('staff')
      .select('id, full_name, branch_id, avatar_url')
      .eq('organization_id', acceso.orgId)
      .in('branch_id', acceso.sucursales)
      .or('role.eq.barber,is_also_barber.eq.true')
      .eq('is_active', true)
      .order('full_name')
      .limit(300),
  ])
  if (fila.error) throw new Error(`[monitoreo] queue_entries: ${fila.error.message}`)
  if (equipo.error) throw new Error(`[monitoreo] staff: ${equipo.error.message}`)
  const ids = (equipo.data ?? []).map((s) => s.id as string)
  const fichadas = ids.length
    ? await admin.from('attendance_logs').select('staff_id, action_type').in('staff_id', ids).gte('recorded_at', start).lte('recorded_at', end).order('recorded_at', { ascending: false }).limit(1000)
    : { data: [], error: null }
  if (fichadas.error) throw new Error(`[monitoreo] attendance_logs: ${fichadas.error.message}`)
  // La última marca del día manda: quien fichó la salida no está.
  const ultima = new Map<string, string>()
  for (const f of fichadas.data ?? []) if (!ultima.has(f.staff_id as string)) ultima.set(f.staff_id as string, f.action_type as string)

  const sucursales: Pulso['sucursales'] = {}
  for (const id of acceso.sucursales) {
    const entradas = (fila.data ?? []).filter((e) => e.branch_id === id)
    const esperando = entradas.filter((e) => e.status === 'waiting' && !e.is_break)
    const llegadas = esperando.map((e) => Date.parse(e.checked_in_at as string)).filter(Number.isFinite)
    const barberos = (equipo.data ?? []).flatMap((s): BarberoPulso[] => {
      if (s.branch_id !== id) return []
      const en = entradas.find((e) => e.status === 'in_progress' && e.barber_id === s.id)
      if (!en && ultima.get(s.id as string) !== 'clock_in') return []
      let desdeMs: number | null = null
      if (en?.started_at) {
        const pausado = en.paused_at ? Math.max(0, ahora - Date.parse(en.paused_at as string)) : 0
        desdeMs = Date.parse(en.started_at as string) + ((en.paused_duration_seconds as number | null) ?? 0) * 1000 + pausado
      }
      return [{ id: s.id as string, nombre: s.full_name as string, avatar: s.avatar_url as string | null, hace: !en ? 'libre' : en.is_break ? 'descanso' : 'cortando', desdeMs }]
    })
    const orden = { cortando: 0, descanso: 1, libre: 2 } as const
    barberos.sort((a, b) => orden[a.hace] - orden[b.hace] || (a.desdeMs ?? 0) - (b.desdeMs ?? 0))
    sucursales[id] = { barberos, esperando: esperando.length, esperaDesdeMs: llegadas.length ? Math.min(...llegadas) : null }
  }
  return { tomadoMs: ahora, sucursales }
}
