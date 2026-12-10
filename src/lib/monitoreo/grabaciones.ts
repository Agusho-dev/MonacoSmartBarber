// =============================================================================
// La grabación en Google Drive, del lado del servidor:
//   - lo que piden los puentes: abrir la subida de un archivo y avisar que llegó;
//   - el mantenimiento (cron): borrar lo vencido, medir el espacio, arreglar lo que
//     quedó a medias;
//   - lo que muestra la pantalla de Monitoreo.
//
// El servidor nunca ve un cuadro de video: abre la subida en Drive (una dirección
// que sirve para ESE archivo) y el puente le manda los bytes a Google directo.
// =============================================================================

import 'server-only'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import type { AccesoMonitoreo } from './acceso'
import * as api from './drive/api'
import { accesoDrive, appDrive, asegurarCarpeta, hayDrive, leerFilaDrive, marcarErrorDrive, olvidarCarpetas, redirectUriDrive, urlsGoogle, type FilaDrive } from './drive/servidor'
import {
  bytesPorDia,
  DIAS_POR_DEFECTO,
  ERRORES_GRABACION,
  horaLocal,
  MAX_BYTES_ARCHIVO,
  MAX_SEGUNDOS_ARCHIVO,
  nombreDeArchivo,
  nombreDeDia,
  nombreDeRaiz,
  type EstadoGrabacionPuente,
  type MotivoSinSubir,
  type RespuestaGrabacion,
} from './grabacion'
import type { PuenteAutenticado } from './servidor'
import { PUENTE_EN_LINEA_MS } from './tipos'

type Admin = ReturnType<typeof createAdminClient>

const ZONA_POR_DEFECTO = 'America/Argentina/Buenos_Aires'
const DIA_MS = 86_400_000

const no = (motivo: MotivoSinSubir, reintentarEnMs: number | null): RespuestaGrabacion => ({ ok: true, r: 'no', motivo, reintentarEnMs })

// ── Lo que piden los puentes ─────────────────────────────────────────────────

const Uuid = z.string().uuid()
const Ms = z.number().int().positive().max(9e15)
const PedidoGrabacion = z.discriminatedUnion('accion', [
  z.object({
    accion: z.literal('subir'),
    id: Uuid,
    camara: Uuid,
    empezo: Ms,
    termino: Ms,
    bytes: z.number().int().positive().max(MAX_BYTES_ARCHIVO + 64 * 1024 * 1024),
    cuadros: z.number().int().nonnegative().max(1_000_000),
    ancho: z.number().int().min(0).max(8192),
    alto: z.number().int().min(0).max(8192),
  }),
  z.object({ accion: z.literal('listo'), id: Uuid, archivo: z.string().regex(/^[\w-]{10,200}$/) }),
])

export class PedidoInvalido extends Error {}

/**
 * POST /api/monitoreo/puente/grabacion. Lo que no se puede hacer ahora vuelve como
 * `r: 'no'` con cuándo reintentar; un error de verdad (la base, Google caído) tira.
 */
export async function procesarPedidoGrabacion(puente: PuenteAutenticado, cuerpo: unknown, origen: string | null): Promise<RespuestaGrabacion> {
  const d = PedidoGrabacion.safeParse(cuerpo)
  if (!d.success) throw new PedidoInvalido(d.error.issues[0]?.message ?? 'pedido inválido')
  const admin = createAdminClient()
  const p = d.data
  if (p.accion === 'listo') return terminarSubida(admin, puente, p.id, p.archivo)

  const [camara, fila, previa] = await Promise.all([
    admin.from('monitoreo_camaras').select('id, nombre').eq('id', p.camara).eq('branch_id', puente.branchId).maybeSingle(),
    leerFilaDrive(admin, puente.organizationId),
    admin.from('monitoreo_grabaciones').select('branch_id, estado').eq('id', p.id).maybeSingle(),
  ])
  if (camara.error) throw new Error(`[monitoreo] monitoreo_camaras: ${camara.error.message}`)
  if (previa.error) throw new Error(`[monitoreo] monitoreo_grabaciones: ${previa.error.message}`)
  // La sacaron del panel: lo grabado de esa cámara ya no se sube.
  if (!camara.data) return no('camara_borrada', null)
  if (previa.data && previa.data.branch_id !== puente.branchId) return no('camara_borrada', null)
  if (previa.data?.estado === 'subida') return { ok: true, r: 'ya' }
  if (!hayDrive(fila)) return no('sin_drive', 10 * 60_000)

  const ahora = Date.now()
  const duracion = p.termino - p.empezo
  if (duracion < 0 || duracion > (MAX_SEGUNDOS_ARCHIVO + 300) * 1000 || p.empezo > ahora + 10 * 60_000) throw new PedidoInvalido('las horas del archivo no tienen sentido')
  if (p.termino < ahora - fila.grabacion_dias * DIA_MS) return no('vencida', null)

  let acceso: string
  try {
    acceso = await accesoDrive(admin, fila)
  } catch (e) {
    return sinGoogle(e)
  }

  const { data: suc, error: errSuc } = await admin.from('branches').select('name, timezone').eq('id', puente.branchId).maybeSingle()
  if (errSuc) throw new Error(`[monitoreo] branches: ${errSuc.message}`)
  const zona = (suc?.timezone as string | null) || ZONA_POR_DEFECTO
  const sucursal = (suc?.name as string | null) ?? 'Sucursal'
  const desde = horaLocal(p.empezo, zona)
  const hasta = horaLocal(p.termino, zona)
  const nombre = nombreDeArchivo(desde, hasta, camara.data.nombre as string)

  let sesion: string
  try {
    sesion = await abrirEnSuCarpeta(admin, acceso, fila, {
      sucursalId: puente.branchId,
      sucursal,
      dia: desde,
      archivo: { nombre, bytes: p.bytes, origen, propiedades: { grabacion: p.id, camara: p.camara, sucursal: puente.branchId }, descripcion: `${sucursal} · ${camara.data.nombre} · ${desde.fecha}` },
    })
  } catch (e) {
    return sinGoogle(e)
  }

  const { error } = await admin.from('monitoreo_grabaciones').upsert(
    {
      id: p.id,
      organization_id: puente.organizationId,
      branch_id: puente.branchId,
      camara_id: p.camara,
      camara_nombre: camara.data.nombre,
      empezo_at: new Date(p.empezo).toISOString(),
      termino_at: new Date(p.termino).toISOString(),
      bytes: p.bytes,
      cuadros: p.cuadros,
      ancho: p.ancho || null,
      alto: p.alto || null,
      estado: 'subiendo',
      drive_cuenta: fila.drive_cuenta,
      drive_archivo_id: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  )
  if (error) throw new Error(`[monitoreo] monitoreo_grabaciones: ${error.message}`)
  return { ok: true, r: 'sesion', sesion }
}

/** Google no contestó o no dejó: que el puente espere (nunca que tire lo grabado). */
function sinGoogle(e: unknown): RespuestaGrabacion {
  if (e instanceof api.ErrorDrive) {
    if (e.revocado || e.razon === 'sin_conexion') return no('sin_drive', 30 * 60_000)
    if (e.lleno) return no('drive_lleno', 30 * 60_000)
    console.error('[monitoreo] Drive:', e.message)
    return no('drive', 2 * 60_000)
  }
  throw e
}

/**
 * Abre la subida adentro de Cámaras de … / Sucursal / Día. Si alguien borró una
 * carpeta en Drive, se vuelven a crear (una vez).
 */
async function abrirEnSuCarpeta(
  admin: Admin,
  acceso: string,
  fila: FilaDrive & { drive_cuenta: string; drive_carpeta_id: string },
  op: { sucursalId: string; sucursal: string; dia: ReturnType<typeof horaLocal>; archivo: { nombre: string; bytes: number; origen: string | null; propiedades: Record<string, string>; descripcion: string } },
): Promise<string> {
  const urls = urlsGoogle()
  const carpetaDelDia = async () => {
    const deSucursal = await asegurarCarpeta(admin, acceso, { orgId: fila.organization_id, cuenta: fila.drive_cuenta, clave: `sucursal:${op.sucursalId}`, nombre: op.sucursal, padre: fila.drive_carpeta_id })
    return asegurarCarpeta(admin, acceso, { orgId: fila.organization_id, cuenta: fila.drive_cuenta, clave: `dia:${op.sucursalId}:${op.dia.fecha}`, nombre: nombreDeDia(op.dia), padre: deSucursal, fecha: op.dia.fecha })
  }
  for (let intento = 0; ; intento++) {
    try {
      return await api.abrirSubida(acceso, { ...op.archivo, padre: await carpetaDelDia() }, urls)
    } catch (e) {
      if (!(e instanceof api.ErrorDrive && e.noEsta) || intento > 0) throw e
      // Una carpeta ya no está: se olvidan las recordadas y, si faltaba la de todo, se rehace.
      await olvidarCarpetas(admin, fila.organization_id, fila.drive_cuenta)
      if (!(await api.leerArchivo(acceso, fila.drive_carpeta_id, urls))) fila.drive_carpeta_id = await rehacerRaiz(admin, acceso, fila)
    }
  }
}

/** La carpeta de todo, de nuevo (la borraron en Drive). */
async function rehacerRaiz(admin: Admin, acceso: string, fila: FilaDrive & { drive_cuenta: string }): Promise<string> {
  const { data } = await admin.from('organizations').select('name').eq('id', fila.organization_id).maybeSingle()
  const nombre = nombreDeRaiz((data?.name as string | null) ?? '')
  const urls = urlsGoogle()
  const id = (await api.buscarCarpeta(acceso, nombre, 'root', urls)) ?? (await api.crearCarpeta(acceso, nombre, 'root', urls))
  const { error } = await admin.from('monitoreo_ajustes').update({ drive_carpeta_id: id }).eq('organization_id', fila.organization_id)
  if (error) console.error('[monitoreo] guardar la carpeta de las cámaras:', error.message)
  await admin.from('monitoreo_drive_carpetas').upsert({ organization_id: fila.organization_id, cuenta: fila.drive_cuenta, clave: 'raiz', drive_id: id }, { onConflict: 'organization_id,cuenta,clave' })
  return id
}

/** El puente terminó de mandar los bytes: se mira que el archivo esté en Drive y entero. */
async function terminarSubida(admin: Admin, puente: PuenteAutenticado, id: string, archivo: string): Promise<RespuestaGrabacion> {
  const { data: g, error } = await admin.from('monitoreo_grabaciones').select('branch_id, bytes, estado, drive_cuenta').eq('id', id).maybeSingle()
  if (error) throw new Error(`[monitoreo] monitoreo_grabaciones: ${error.message}`)
  if (!g || g.branch_id !== puente.branchId) return no('camara_borrada', null)
  if (g.estado === 'subida') return { ok: true, r: 'listo' }
  const fila = await leerFilaDrive(admin, puente.organizationId)
  // Se conectó otra cuenta mientras subía: no se puede mirar, se cree lo que dice el puente.
  if (hayDrive(fila) && fila.drive_cuenta === g.drive_cuenta) {
    let acceso: string
    try {
      acceso = await accesoDrive(admin, fila)
    } catch (e) {
      return sinGoogle(e)
    }
    let a: api.ArchivoDrive | null
    try {
      a = await api.leerArchivo(acceso, archivo, urlsGoogle())
    } catch (e) {
      return sinGoogle(e)
    }
    if (!a || a.propiedades.grabacion !== id || a.bytes !== Number(g.bytes)) {
      console.error('[monitoreo] lo que llegó a Drive no es lo que se mandó:', { id, esperado: g.bytes, llego: a?.bytes ?? null })
      if (a?.propiedades.grabacion === id) await api.borrar(acceso, a.id, urlsGoogle()).catch(() => undefined)
      return no('no_coincide', 0)
    }
  }
  const ahora = new Date().toISOString()
  const { error: e2 } = await admin.from('monitoreo_grabaciones').update({ estado: 'subida', drive_archivo_id: archivo, subida_at: ahora, updated_at: ahora }).eq('id', id)
  if (e2) throw new Error(`[monitoreo] monitoreo_grabaciones: ${e2.message}`)
  return { ok: true, r: 'listo' }
}

// ── Lo que cuenta el puente en el latido ────────────────────────────────────

const numero = z.number().finite().nonnegative().catch(0)
const masOMenos = z.number().finite().nonnegative().nullable().catch(null)

/** Tolerante, como el resto del latido: un dato raro vale su valor por defecto. */
export const EstadoGrabacionLatido = z
  .object({
    grabando: z.array(z.string().uuid()).max(64).catch([]),
    pendientes: numero,
    pendientesMB: numero,
    pendienteDesde: masOMenos,
    ultimaSubida: masOMenos,
    error: z.enum(ERRORES_GRABACION as [string, ...string[]]).nullable().catch(null),
    perdidos: numero,
    libreMB: masOMenos,
  })
  .nullable()
  .optional()
  .catch(null)

// ── El mantenimiento (cron) ─────────────────────────────────────────────────

export interface ResultadoMantenimiento {
  organizaciones: number
  borradas: number
  recortadas: number
  arregladas: number
  carpetas: number
  errores: number
}

const PRESUPUESTO_MS = 45_000
/** Con el Drive casi lleno se borra lo más viejo antes de tiempo: grabar lo de hoy importa más. */
const LLENO = 0.97
const OBJETIVO = 0.93

/**
 * Lo que hace el cron cada hora, por organización con Drive: borrar lo que pasó
 * los días elegidos, medir el espacio (y hacer lugar si está casi lleno), cerrar
 * lo que quedó a medias y borrar las carpetas de días vacíos. Idempotente.
 */
export async function mantenerGrabaciones(): Promise<ResultadoMantenimiento> {
  const admin = createAdminClient()
  const inicio = Date.now()
  const r: ResultadoMantenimiento = { organizaciones: 0, borradas: 0, recortadas: 0, arregladas: 0, carpetas: 0, errores: 0 }
  const queda = () => PRESUPUESTO_MS - (Date.now() - inicio)

  // Los permisos del OAuth que nadie usó.
  const { error: e0 } = await admin.from('monitoreo_drive_estados').delete().lt('expira_at', new Date(inicio - DIA_MS).toISOString())
  if (e0) console.error('[monitoreo] monitoreo_drive_estados:', e0.message)

  const { data: filas, error } = await admin.from('monitoreo_ajustes').select('organization_id').eq('drive_estado', 'conectado').not('drive_confirmado_at', 'is', null)
  if (error) throw new Error(`[monitoreo] monitoreo_ajustes: ${error.message}`)
  for (const { organization_id: orgId } of filas ?? []) {
    if (queda() < 5000) break
    try {
      const fila = await leerFilaDrive(admin, orgId as string)
      if (!hayDrive(fila)) continue
      r.organizaciones++
      const acceso = await accesoDrive(admin, fila)
      await mantenerUna(admin, fila, acceso, r, queda)
    } catch (e) {
      r.errores++
      console.error('[monitoreo] mantenimiento de grabaciones:', e instanceof Error ? e.message : e)
      if (e instanceof api.ErrorDrive && e.estado >= 500) await marcarErrorDrive(admin, orgId as string, 'error', 'Google no contestó al revisar las grabaciones.')
    }
  }

  // Organizaciones que desconectaron el Drive: sus renglones viejos ya no sirven (los
  // archivos quedaron en esa cuenta y desde acá no se pueden tocar).
  const conectadas = (filas ?? []).map((f) => f.organization_id as string)
  let viejos = admin.from('monitoreo_grabaciones').delete().lt('termino_at', new Date(inicio - 120 * DIA_MS).toISOString())
  if (conectadas.length) viejos = viejos.not('organization_id', 'in', `(${conectadas.join(',')})`)
  const { error: e9 } = await viejos
  if (e9) console.error('[monitoreo] grabaciones viejas:', e9.message)
  return r
}

async function mantenerUna(admin: Admin, fila: FilaDrive & { drive_cuenta: string }, acceso: string, r: ResultadoMantenimiento, queda: () => number): Promise<void> {
  const urls = urlsGoogle()
  const org = fila.organization_id
  const dias = fila.grabacion_dias || DIAS_POR_DEFECTO

  const borrarRenglones = async (lista: { id: string; drive_archivo_id: string | null }[]) => {
    for (let i = 0; i < lista.length && queda() > 3000; i += 4) {
      const tanda = lista.slice(i, i + 4)
      const hechas = await Promise.all(tanda.map(async (g) => (g.drive_archivo_id ? api.borrar(acceso, g.drive_archivo_id, urls).then(() => g.id) : g.id)))
      const { error } = await admin.from('monitoreo_grabaciones').delete().in('id', hechas)
      if (error) throw new Error(`[monitoreo] monitoreo_grabaciones: ${error.message}`)
      r.borradas += hechas.length
    }
  }

  // 1. Lo vencido.
  const vence = new Date(Date.now() - dias * DIA_MS).toISOString()
  const { data: vencidas, error: e1 } = await admin
    .from('monitoreo_grabaciones')
    .select('id, drive_archivo_id')
    .eq('organization_id', org)
    .eq('estado', 'subida')
    .eq('drive_cuenta', fila.drive_cuenta)
    .lt('termino_at', vence)
    .order('termino_at')
    .limit(400)
  if (e1) throw new Error(`[monitoreo] monitoreo_grabaciones: ${e1.message}`)
  await borrarRenglones((vencidas ?? []) as { id: string; drive_archivo_id: string | null }[])
  // Las vencidas de una cuenta anterior: sus archivos no se pueden borrar desde acá.
  const { error: eOtra } = await admin.from('monitoreo_grabaciones').delete().eq('organization_id', org).neq('drive_cuenta', fila.drive_cuenta).lt('termino_at', vence)
  if (eOtra) console.error('[monitoreo] grabaciones de otra cuenta:', eOtra.message)

  // 2. El espacio. Casi lleno: lo más viejo se va antes de tiempo.
  const cuenta = await api.leerCuenta(acceso, urls)
  let usado = cuenta.usado
  if (cuenta.limite && usado > cuenta.limite * LLENO) {
    const { data: viejas, error: e2 } = await admin
      .from('monitoreo_grabaciones')
      .select('id, drive_archivo_id, bytes')
      .eq('organization_id', org)
      .eq('estado', 'subida')
      .eq('drive_cuenta', fila.drive_cuenta)
      .order('termino_at')
      .limit(400)
    if (e2) throw new Error(`[monitoreo] monitoreo_grabaciones: ${e2.message}`)
    const lista: { id: string; drive_archivo_id: string | null }[] = []
    for (const g of viejas ?? []) {
      if (usado <= cuenta.limite * OBJETIVO) break
      lista.push(g as { id: string; drive_archivo_id: string | null })
      usado -= Number(g.bytes)
    }
    const antes = r.borradas
    await borrarRenglones(lista)
    r.recortadas += r.borradas - antes
    if (lista.length) console.warn(`[monitoreo] Drive casi lleno (${fila.drive_cuenta}): se borraron ${lista.length} grabaciones antes de tiempo.`)
  }
  const espacio = { limite: cuenta.limite, usado, at: new Date().toISOString(), ...(r.recortadas ? { recortadoAt: new Date().toISOString() } : {}) }
  await admin.from('monitoreo_ajustes').update({ drive_espacio: espacio, drive_nombre: cuenta.nombre || fila.drive_nombre }).eq('organization_id', org)

  // 3. Lo que quedó «subiendo» hace mucho: o llegó y nadie avisó, o no llegó.
  const { data: colgadas, error: e3 } = await admin
    .from('monitoreo_grabaciones')
    .select('id, bytes, drive_cuenta')
    .eq('organization_id', org)
    .eq('estado', 'subiendo')
    .lt('updated_at', new Date(Date.now() - 36 * 3600_000).toISOString())
    .limit(50)
  if (e3) throw new Error(`[monitoreo] monitoreo_grabaciones: ${e3.message}`)
  for (const g of colgadas ?? []) {
    if (queda() < 3000) break
    const a = g.drive_cuenta === fila.drive_cuenta ? await api.buscarGrabacion(acceso, g.id as string, urls) : null
    if (a && a.bytes === Number(g.bytes)) {
      await admin.from('monitoreo_grabaciones').update({ estado: 'subida', drive_archivo_id: a.id, subida_at: new Date().toISOString() }).eq('id', g.id)
    } else {
      if (a) await api.borrar(acceso, a.id, urls)
      await admin.from('monitoreo_grabaciones').delete().eq('id', g.id)
    }
    r.arregladas++
  }

  // 4. Las carpetas de los días que ya vencieron, si quedaron vacías.
  const hoy = new Date(Date.now() - (dias + 1) * DIA_MS).toISOString().slice(0, 10)
  const { data: carpetas, error: e4 } = await admin.from('monitoreo_drive_carpetas').select('clave, drive_id').eq('organization_id', org).eq('cuenta', fila.drive_cuenta).lt('fecha', hoy).limit(40)
  if (e4) throw new Error(`[monitoreo] monitoreo_drive_carpetas: ${e4.message}`)
  for (const c of carpetas ?? []) {
    if (queda() < 3000) break
    if (await api.tieneAlgo(acceso, c.drive_id as string, urls).catch(() => true)) continue
    await api.borrar(acceso, c.drive_id as string, urls)
    await admin.from('monitoreo_drive_carpetas').delete().eq('organization_id', org).eq('cuenta', fila.drive_cuenta).eq('clave', c.clave)
    r.carpetas++
  }
}

// ── Lo que muestra la pantalla ──────────────────────────────────────────────

export interface CamaraGrabacionUi {
  id: string
  nombre: string
  grabar: boolean
  grabando: boolean
  /** El final del último archivo que llegó a Drive. */
  ultimaSubidaAt: string | null
}

export interface SucursalGrabacionUi {
  id: string
  nombre: string
  aparato: 'tablet' | 'compu' | null
  enLinea: boolean
  /** Lo que contó su puente en el último latido. Null = nunca grabó. */
  puente: EstadoGrabacionPuente | null
  camaras: CamaraGrabacionUi[]
}

export interface EstadoGrabacionUi {
  /** Las variables de la app de Google están en el servidor. */
  servidorListo: boolean
  /** Para cargar en Google Cloud. */
  redirectUri: string
  /** Puede conectar, pausar y desconectar (administra las cámaras de TODAS las sucursales). */
  puedeConfigurar: boolean
  conexion: {
    cuenta: string
    nombre: string | null
    estado: 'conectado' | 'error' | 'revocado'
    error: string | null
    conectadaAt: string | null
    confirmada: boolean
    carpetaUrl: string | null
    espacio: { limite: number | null; usado: number; at: string; recortadoAt?: string } | null
  } | null
  activa: boolean
  dias: number
  /** Graba de verdad: conectado, confirmado y prendido. */
  graba: boolean
  /** Lo que ocupan por día las cámaras que se graban (bytes). */
  bytesPorDia: number
  sucursales: SucursalGrabacionUi[]
}

/** Quien administra las cámaras de todas las sucursales (no un encargado de una). */
export async function puedeConfigurarGrabacion(acceso: AccesoMonitoreo): Promise<boolean> {
  if (!acceso.permisos.gestionar) return false
  const { data, error } = await createAdminClient().from('branches').select('id').eq('organization_id', acceso.orgId).eq('is_active', true)
  if (error) throw new Error(`[monitoreo] branches: ${error.message}`)
  return (data ?? []).every((b) => acceso.sucursales.includes(b.id as string))
}

const leerEstadoPuente = (x: unknown): EstadoGrabacionPuente | null => {
  if (!x || typeof x !== 'object' || Object.keys(x).length === 0) return null
  const r = EstadoGrabacionLatido.safeParse(x)
  return r.success && r.data ? (r.data as EstadoGrabacionPuente) : null
}

export async function leerEstadoGrabacion(acceso: AccesoMonitoreo): Promise<EstadoGrabacionUi> {
  const admin = createAdminClient()
  const desde = new Date(Date.now() - DIA_MS).toISOString()
  const sucursales = acceso.sucursales
  const [fila, puedeConfigurar, suc, puentes, camaras, ultimas] = await Promise.all([
    leerFilaDrive(admin, acceso.orgId),
    puedeConfigurarGrabacion(acceso),
    sucursales.length ? admin.from('branches').select('id, name, slug').eq('organization_id', acceso.orgId).in('id', sucursales).eq('is_active', true).order('name') : Promise.resolve({ data: [], error: null }),
    sucursales.length ? admin.from('monitoreo_puentes').select('branch_id, secreto_cifrado, ultimo_latido_at, equipo, grabacion').eq('organization_id', acceso.orgId).in('branch_id', sucursales) : Promise.resolve({ data: [], error: null }),
    sucursales.length ? admin.from('monitoreo_camaras').select('id, branch_id, nombre, grabar, medicion').eq('organization_id', acceso.orgId).in('branch_id', sucursales).order('orden').order('created_at').limit(200) : Promise.resolve({ data: [], error: null }),
    sucursales.length
      ? admin.from('monitoreo_grabaciones').select('camara_id, termino_at').eq('organization_id', acceso.orgId).in('branch_id', sucursales).eq('estado', 'subida').gte('termino_at', desde).order('termino_at', { ascending: false }).limit(1000)
      : Promise.resolve({ data: [], error: null }),
  ])
  for (const x of [suc, puentes, camaras, ultimas]) if (x.error) throw new Error(`[monitoreo] ${x.error.message}`)

  const ultimaDe = new Map<string, string>()
  for (const u of ultimas.data ?? []) if (u.camara_id && !ultimaDe.has(u.camara_id as string)) ultimaDe.set(u.camara_id as string, u.termino_at as string)
  const graba = hayDrive(fila) && fila.grabacion_activa
  const lista: SucursalGrabacionUi[] = (suc.data ?? [])
    // La de pruebas, sólo si tiene cámaras.
    .filter((s) => s.slug !== 'test' || (camaras.data ?? []).some((c) => c.branch_id === s.id))
    .map((s) => {
      const p = (puentes.data ?? []).find((x) => x.branch_id === s.id)
      const estado = leerEstadoPuente(p?.grabacion)
      const vinculado = !!p?.secreto_cifrado
      const plataforma = String((p?.equipo as Record<string, unknown> | null)?.plataforma ?? '')
      return {
        id: s.id as string,
        nombre: s.name as string,
        aparato: vinculado ? (plataforma.startsWith('android') ? 'tablet' : 'compu') : null,
        enLinea: vinculado && !!p?.ultimo_latido_at && Date.now() - Date.parse(p.ultimo_latido_at as string) < PUENTE_EN_LINEA_MS,
        puente: estado,
        camaras: (camaras.data ?? [])
          .filter((c) => c.branch_id === s.id)
          .map((c) => ({ id: c.id as string, nombre: c.nombre as string, grabar: c.grabar !== false, grabando: estado?.grabando.includes(c.id as string) ?? false, ultimaSubidaAt: ultimaDe.get(c.id as string) ?? null })),
      }
    })
  const kbps = (camaras.data ?? []).filter((c) => c.grabar !== false).map((c) => Number((c.medicion as { kbps?: number } | null)?.kbps ?? 0))
  return {
    servidorListo: appDrive() !== null,
    redirectUri: redirectUriDrive(),
    puedeConfigurar,
    conexion:
      fila?.drive_estado && fila.drive_cuenta
        ? {
            cuenta: fila.drive_cuenta,
            nombre: fila.drive_nombre,
            estado: fila.drive_estado,
            error: fila.drive_error,
            conectadaAt: fila.drive_conectado_at,
            confirmada: !!fila.drive_confirmado_at,
            carpetaUrl: fila.drive_carpeta_id ? api.enlaceCarpeta(fila.drive_carpeta_id) : null,
            espacio: fila.drive_espacio,
          }
        : null,
    activa: fila?.grabacion_activa ?? false,
    dias: fila?.grabacion_dias ?? DIAS_POR_DEFECTO,
    graba,
    bytesPorDia: bytesPorDia(kbps),
    sucursales: lista,
  }
}
