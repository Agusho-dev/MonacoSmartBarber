// =============================================================================
// Encontrar las cámaras en la red del local.
//
// Primero se pregunta por multicast, que es lo que corresponde (onvif.mts). En
// muchos routers el multicast del cable no llega al wifi, así que al mismo tiempo
// se prueba, una por una, si alguna dirección de la red tiene abierto el puerto
// de ONVIF de estas cámaras. A las que aparecen se les pregunta quiénes son.
// =============================================================================

import dgram from 'node:dgram'
import net from 'node:net'
import os from 'node:os'
import { buscarCamaras, leerProbeMatch, mensajeProbe, type CamaraEncontrada } from './onvif.mts'
import type { CamaraHallada } from '../../src/lib/monitoreo/protocolo.ts'

/** El puerto ONVIF de la familia TP-Link (Mercusys, Tapo, VIGI). */
const PUERTO_ONVIF = 2020
const A_LA_VEZ = 48

/** Las direcciones de la red de cada placa (sólo redes chicas: las de un local). */
export function vecinos(interfaces = os.networkInterfaces()): string[] {
  const salida = new Set<string>()
  const propias = new Set<string>()
  for (const lista of Object.values(interfaces))
    for (const i of lista ?? []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue
      propias.add(i.address)
      const [a, b, c] = i.address.split('.')
      for (let n = 1; n < 255; n++) salida.add(`${a}.${b}.${c}.${n}`)
    }
  for (const p of propias) salida.delete(p)
  return [...salida]
}

/** `sin_camino`: el sistema ni siquiera lo intentó. */
function probar(host: string, puerto: number, esperaMs: number): Promise<'abierto' | 'cerrado' | 'sin_camino'> {
  return new Promise((ok) => {
    const s = net.connect({ host, port: puerto })
    const fin = (r: 'abierto' | 'cerrado' | 'sin_camino') => {
      s.destroy()
      ok(r)
    }
    s.setTimeout(esperaMs, () => fin('cerrado'))
    s.once('connect', () => fin('abierto'))
    s.once('error', (e: NodeJS.ErrnoException) => fin(e.code === 'EHOSTUNREACH' ? 'sin_camino' : 'cerrado'))
  })
}

/** Le pregunta a UNA dirección quién es (el mismo mensaje del multicast, directo). */
export function preguntarA(host: string, esperaMs = 1200): Promise<CamaraEncontrada | null> {
  return new Promise((ok) => {
    const s = dgram.createSocket('udp4')
    const fin = (r: CamaraEncontrada | null) => {
      clearTimeout(reloj)
      s.removeAllListeners()
      try {
        s.close()
      } catch {
        // Ya estaba cerrado.
      }
      ok(r)
    }
    const reloj = setTimeout(() => fin(null), esperaMs)
    s.on('error', () => fin(null))
    s.on('message', (m) => {
      const c = leerProbeMatch(m.toString())[0]
      if (c) fin({ ...c, host })
    })
    s.send(mensajeProbe(), 3702, host, (e) => e && fin(null))
  })
}

export interface CamaraUbicada { id: string; identidad: string | null; host: string; perdida: boolean }

/**
 * A qué dirección se mudó cada cámara, según quién contestó dónde. Se mueve la que
 * no contesta más y también la que tiene a OTRA en su lugar: después de un corte de
 * luz, el router puede repartir las mismas direcciones al revés, y «Entrada»
 * mostraría los sillones. Una con dos direcciones que sigue en la suya se queda.
 */
export function mudanzas(camaras: readonly CamaraUbicada[], halladas: ReadonlyMap<string, string>): { id: string; host: string }[] {
  const enDireccion = new Map([...halladas].map(([identidad, host]) => [host, identidad]))
  return camaras.flatMap((c) => {
    const host = c.identidad ? halladas.get(c.identidad) : undefined
    if (!host || host === c.host) return []
    const otra = enDireccion.get(c.host)
    return c.perdida || (otra !== undefined && otra !== c.identidad) ? [{ id: c.id, host }] : []
  })
}

/** «MERCUSYS» → «Mercusys». */
export const marcaDe = (c: { nombre: string; modelo: string }): string => {
  const t = `${c.nombre} ${c.modelo}`.toUpperCase()
  for (const [clave, marca] of [['MERCUSYS', 'Mercusys'], ['MC2', 'Mercusys'], ['MC5', 'Mercusys'], ['TAPO', 'Tapo'], ['VIGI', 'VIGI'], ['TP-', 'TP-Link'], ['HIKVISION', 'Hikvision'], ['DAHUA', 'Dahua']] as const) if (t.includes(clave)) return marca
  return c.nombre
}

/**
 * Avisa cada cámara apenas aparece; termina cuando no queda nada por probar.
 *
 * Contesta `sinPermiso` si la Mac no deja que el programa mire su red («Red local», en
 * los ajustes): ahí NINGUNA dirección se puede ni intentar, y la del router siempre se
 * puede. Sin este aviso, parece que no hubiera cámaras.
 */
export async function buscarEnElLocal(alHallar: (c: CamaraHallada) => void, op: { barrer?: boolean } = {}): Promise<{ sinPermiso: boolean }> {
  let probadas = 0
  let sinCamino = 0
  const vistas = new Set<string>()
  const avisar = (c: CamaraHallada) => {
    const clave = `${c.host}:${c.puertoOnvif}`
    if (vistas.has(clave)) return
    vistas.add(clave)
    alHallar(c)
  }
  const deEncontrada = (c: CamaraEncontrada): CamaraHallada => ({ identidad: c.identidad, host: c.host, puertoOnvif: c.puertoOnvif, marca: marcaDe(c), modelo: c.modelo })

  const porMulticast = buscarCamaras(4000, (c) => avisar(deEncontrada(c)))
  const porBarrido = (async () => {
    if (op.barrer === false) return
    const cola = vecinos()
    await Promise.all(
      Array.from({ length: A_LA_VEZ }, async () => {
        for (let host = cola.shift(); host; host = cola.shift()) {
          const r = await probar(host, PUERTO_ONVIF, 450)
          probadas++
          if (r === 'sin_camino') sinCamino++
          if (r !== 'abierto') continue
          const quien = await preguntarA(host)
          avisar(quien ? deEncontrada(quien) : { identidad: null, host, puertoOnvif: PUERTO_ONVIF, marca: '', modelo: '' })
        }
      }),
    )
  })()
  await Promise.all([porMulticast, porBarrido])
  return { sinPermiso: process.platform === 'darwin' && vistas.size === 0 && probadas > 0 && sinCamino === probadas }
}
