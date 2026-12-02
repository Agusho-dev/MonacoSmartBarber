// =============================================================================
// El canal entre la página y la app de Android (android/…/Vista.java): es por donde
// la página pide lo que sola no puede, la red del wifi del local.
//
// Los mensajes son JSON, menos los datos de una conexión TCP, que llegan como texto
// con un byte por letra: la letra 1, el número de conexión y los bytes.
// =============================================================================

import { Buffer } from 'buffer'

export interface PlacaDeRed { placa: string; ip: string }

export interface Hola {
  app: string
  equipo: string
  android: string
  /** Android la deja trabajar siempre, sin frenarla para ahorrar batería. */
  exceptuada: boolean
  /** Lo que se guardó al vincular. Null = esta tablet no está vinculada. */
  config: string | null
  red: PlacaDeRed[]
}

type Mensaje = { t: string; id?: number } & Record<string, unknown>

const CADA_CUANTO_AVISAR = 256 * 1024

let puerto: MessagePort | null = null
let sinAvisar = 0
const porTipo = new Map<string, Set<(m: Mensaje) => void>>()
/** Las conexiones abiertas: a quién le toca cada número. */
const duenos = new Map<number, { datos?: (d: Buffer) => void; aviso: (m: Mensaje) => void }>()

/** Cómo es esta tablet en la red, al día. */
export const aparato = { equipo: 'Tablet', android: 'Android', app: '', exceptuada: true, red: [] as PlacaDeRed[] }

export function pedir(m: object): void {
  puerto?.postMessage(JSON.stringify(m))
}

export function alLlegar(tipo: string, f: (m: Mensaje) => void): void {
  const s = porTipo.get(tipo) ?? new Set()
  s.add(f)
  porTipo.set(tipo, s)
}

let ultimo = 0
/** Un número que no esté en uso. Viaja como una letra: se evitan los que Unicode reserva para pares. */
export function tomarNumero(d: { datos?: (d: Buffer) => void; aviso: (m: Mensaje) => void }): number {
  do ultimo = (ultimo % 50_000) + 1
  while (duenos.has(ultimo))
  duenos.set(ultimo, d)
  return ultimo
}

export function soltarNumero(id: number): void {
  duenos.delete(id)
}

export function aTexto(d: Uint8Array | string): string {
  const b = typeof d === 'string' ? Buffer.from(d, 'utf8') : d
  let t = ''
  for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192))
  return t
}

export function aBytes(texto: string, desde = 0): Buffer {
  const n = texto.length - desde
  const b = Buffer.allocUnsafe(n)
  for (let i = 0; i < n; i++) b[i] = texto.charCodeAt(i + desde)
  return b
}

function recibir(d: string): void {
  if (d.charCodeAt(0) === 1) {
    const n = d.length - 2
    // Sin esto la app deja de leer de las cámaras: es lo que evita que se acumule.
    sinAvisar += n
    if (sinAvisar >= CADA_CUANTO_AVISAR) {
      pedir({ t: 'leido', n: sinAvisar })
      sinAvisar = 0
    }
    duenos.get(d.charCodeAt(1))?.datos?.(aBytes(d, 2))
    return
  }
  const m = JSON.parse(d) as Mensaje
  if (m.t === 'red') aparato.red = m.red as PlacaDeRed[]
  if (typeof m.id === 'number') duenos.get(m.id)?.aviso(m)
  for (const f of porTipo.get(m.t) ?? []) f(m)
}

/**
 * La app entrega el canal apenas la página terminó de cargar. Si entrega otro, vale el
 * último: las conexiones que se abrieron por el anterior ya no existen.
 */
export function esperarCanal(): Promise<void> {
  return new Promise((ok) => {
    window.addEventListener('message', (e: MessageEvent) => {
      if (e.data !== 'canal' || !e.ports[0]) return
      const viejas = [...duenos.entries()]
      puerto = e.ports[0]
      puerto.onmessage = (m) => recibir(m.data as string)
      for (const [id, d] of viejas) d.aviso({ t: 'cerrado', id, codigo: 'ECONNRESET' })
      ok()
    })
  })
}
