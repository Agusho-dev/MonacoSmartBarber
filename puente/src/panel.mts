// =============================================================================
// Hablar con el panel (el dashboard) por HTTPS: vincularse una vez y latir.
//
// El latido es ida y vuelta: el puente cuenta cómo están sus cámaras y el panel
// le contesta la configuración si cambió, y qué versión del programa corresponde.
// =============================================================================

import os from 'node:os'
import type { ConfigCamara, ResumenCamara } from './camara.mts'
import { VERSION } from './version.mts'
import type { EstadoGrabacionPuente, PedidoGrabacion, RespuestaGrabacion } from '../../src/lib/monitoreo/grabacion.ts'

export interface Credencial { id: string; secreto: string }

export interface DatosRealtime { url: string; clave: string }

export interface RespuestaVincular {
  ok: true
  id: string
  secreto: string
  organizacion: string
  sucursal: string
}

export interface RespuestaLatido {
  ok: true
  /** La hora del servidor (ms): las sesiones vencen según ella. */
  ahora: number
  organizacion: string
  sucursal: string
  realtime: DatosRealtime
  /** La revisión de la configuración de las cámaras. */
  rev: string
  /** Sólo si la revisión cambió. */
  camaras?: ConfigCamara[]
  /** El programa que está publicado ahora. */
  programa: { version: string; sha256: string; ruta: string }
  proximoMs: number
  /** Si hay que grabar (mig 244). Un panel viejo no lo manda: no se graba. */
  grabacion?: unknown
}

export class ErrorPanel extends Error {
  readonly estado: number
  constructor(estado: number, mensaje: string) {
    super(mensaje)
    this.name = 'ErrorPanel'
    this.estado = estado
  }
}

export function datosDelEquipo(): Record<string, string | number> {
  const ip = Object.values(os.networkInterfaces())
    .flatMap((l) => l ?? [])
    .find((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.'))?.address
  return {
    nombre: os.hostname().replace(/\.local$/, ''),
    // En Windows, os.version() dice «Windows 11 Pro»; en los demás, el núcleo.
    so: process.platform === 'win32' || process.platform === 'android' ? os.version().slice(0, 60) : process.platform === 'darwin' ? 'macOS' : 'Linux',
    plataforma: `${process.platform} ${process.arch}`,
    node: process.version,
    ip: ip ?? '',
  }
}

async function pegar<T>(url: string, cuerpo: unknown, autorizacion?: string): Promise<T> {
  let r: Response
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': `MonacoPuente/${VERSION}`, ...(autorizacion ? { Authorization: `Bearer ${autorizacion}` } : {}) },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    })
  } catch (e) {
    const causa = e instanceof Error && e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : String(e)
    throw new ErrorPanel(0, `No se pudo llegar al panel (${causa}).`)
  }
  const texto = await r.text()
  let datos: { ok?: boolean; error?: string } = {}
  try {
    datos = JSON.parse(texto)
  } catch {
    // Una página de error del hosting: se usa el código.
  }
  if (!r.ok || datos.ok !== true) throw new ErrorPanel(r.status, datos.error ?? `El panel contestó ${r.status}.`)
  return datos as T
}

export function vincular(servidor: string, codigo: string): Promise<RespuestaVincular> {
  return pegar(`${servidor}/api/monitoreo/puente/vincular`, { codigo, equipo: datosDelEquipo() })
}

export function latir(
  servidor: string,
  c: Credencial,
  { mas, ...cuerpo }: { mas?: Record<string, string>; rev: string | null; camaras: ResumenCamara[]; arranco: number; vistos: number; grabacion?: EstadoGrabacionPuente },
): Promise<RespuestaLatido> {
  return pegar(`${servidor}/api/monitoreo/puente/latido`, { ...cuerpo, version: VERSION, equipo: { ...datosDelEquipo(), ...mas } }, `${c.id}.${c.secreto}`)
}

/** La grabación: abrir la subida de un archivo en Drive, o avisar que terminó (grabador.mts). */
export function pedirGrabacion(servidor: string, c: Credencial, pedido: PedidoGrabacion): Promise<RespuestaGrabacion> {
  return pegar(`${servidor}/api/monitoreo/puente/grabacion`, pedido, `${c.id}.${c.secreto}`)
}

export async function bajarPrograma(servidor: string, ruta: string): Promise<Buffer> {
  const r = await fetch(new URL(ruta, servidor), { signal: AbortSignal.timeout(120_000), redirect: 'error' })
  if (!r.ok) throw new ErrorPanel(r.status, `No se pudo bajar el programa (${r.status}).`)
  return Buffer.from(await r.arrayBuffer())
}
