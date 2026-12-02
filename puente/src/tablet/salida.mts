// =============================================================================
// Lo que sale de una cámara hacia UN navegador, desde una tablet: los cuadros como
// vinieron, por un canal de datos (src/lib/monitoreo/cuadros.ts). La tablet no
// descomprime nada: es lo que le permite seguir siendo el kiosko.
//
// Si la conexión no da, se saltean cuadros hasta el próximo cuadro clave. Es preferible
// un salto a una imagen atrasada, y los canales no pierden nada: sin esto, lo que no
// entra se acumula y cada vez se ve más viejo.
// =============================================================================

import { partirCuadro } from '../../../src/lib/monitoreo/cuadros.ts'
import type { Calidad } from '../../../src/lib/monitoreo/protocolo.ts'
import type { Fuente } from '../fuente.mts'
import { NAL_SPS, type Cuadro } from '../h264.mts'

/** Más que esto esperando salir: la conexión no alcanza. Es alrededor de un segundo de video. */
const TOPE_EN_ESPERA: Record<Calidad, number> = { fluida: 160 * 1024, nitida: 900 * 1024 }
const PARA_VOLVER = 24 * 1024
/** Para empezar al instante se manda lo guardado desde el último cuadro clave, si no es demasiado. */
const TOPE_DE_ARRANQUE = 1.5 * 1024 * 1024
const ENTRE_REFRESCOS_MS = 1000

const yaArmados = new WeakMap<Cuadro, Uint8Array>()

/** Cada unidad con su código de inicio, como lo piden los decodificadores. Se arma una vez, aunque miren diez. */
function conInicios(c: Cuadro, f: Fuente): Uint8Array {
  const hecho = yaArmados.get(c)
  if (hecho) return hecho
  const nales: Uint8Array[] = c.clave && f.sps && f.pps && !c.nales.some((n) => (n[0] & 0x1f) === NAL_SPS) ? [f.sps, f.pps, ...c.nales] : [...c.nales]
  const b = new Uint8Array(nales.reduce((n, x) => n + 4 + x.length, 0))
  let o = 0
  for (const n of nales) {
    b[o + 3] = 1
    b.set(n, o + 4)
    o += 4 + n.length
  }
  yaArmados.set(c, b)
  return b
}

export class SalidaVideo {
  private readonly canal: RTCDataChannel
  private readonly fuentes: Record<Calidad, Fuente>
  private readonly alCambiar: (q: Calidad | null, ancho: number, alto: number) => void
  private calidad: Calidad | null = null
  private pedida: Calidad | null = null
  private soltar: Partial<Record<Calidad, () => void>> = {}
  private salteando = false
  private ultimoRefresco = 0
  private cerrada = false
  private salteos = 0
  private espera = 0

  constructor(op: { canal: RTCDataChannel; fluida: Fuente; nitida: Fuente; alCambiar: (q: Calidad | null, ancho: number, alto: number) => void }) {
    this.canal = op.canal
    this.fuentes = { fluida: op.fluida, nitida: op.nitida }
    this.alCambiar = op.alCambiar
    op.canal.binaryType = 'arraybuffer'
    op.canal.onopen = () => {
      if (this.calidad) this.mandarGrupo(this.calidad)
      else if (this.pedida && this.fuentes[this.pedida].grupoActual().length > 0) this.cambiarA(this.pedida)
    }
  }

  /** null = pausa (no se ve): no sale nada. */
  pedir(q: Calidad | null): void {
    if (this.cerrada || q === this.pedida) return
    this.pedida = q
    if (q === null) {
      this.soltarTodo()
      this.calidad = null
      this.alCambiar(null, 0, 0)
      return
    }
    this.soltar[q] ??= this.fuentes[q].sumar({ alCuadro: (c) => this.llego(q, c) })
    if (this.fuentes[q].grupoActual().length > 0) this.cambiarA(q)
  }

  refrescar(): void {
    const t = performance.now()
    if (!this.calidad || t - this.ultimoRefresco < ENTRE_REFRESCOS_MS) return
    this.ultimoRefresco = t
    this.mandarGrupo(this.calidad)
  }

  /** Desde la última vez que se preguntó: cuántas veces hubo que saltear y lo más que hubo esperando salir. */
  salud(): { salteos: number; espera: number } {
    const r = { salteos: this.salteos, espera: this.espera }
    this.salteos = this.espera = 0
    return r
  }

  cerrar(): void {
    this.cerrada = true
    this.soltarTodo()
  }

  private soltarTodo(): void {
    for (const q of ['fluida', 'nitida'] as const) {
      this.soltar[q]?.()
      delete this.soltar[q]
    }
  }

  private cambiarA(q: Calidad): void {
    this.calidad = q
    const otra: Calidad = q === 'fluida' ? 'nitida' : 'fluida'
    if (this.pedida !== otra) {
      this.soltar[otra]?.()
      delete this.soltar[otra]
    }
    this.mandarGrupo(q)
    const i = this.fuentes[q].info
    this.alCambiar(q, i.ancho, i.alto)
  }

  private llego(q: Calidad, c: Cuadro): void {
    // La que se pidió acaba de tener su cuadro clave: éste es el momento de cambiar.
    if (q !== this.calidad) return q === this.pedida && c.clave ? this.cambiarA(q) : undefined
    this.mandar(q, c, false)
  }

  private mandarGrupo(q: Calidad): void {
    const g = this.fuentes[q].grupoActual()
    this.salteando = false
    const mucho = g.reduce((n, c) => n + c.bytes, 0) > TOPE_DE_ARRANQUE
    // Demasiado para mandarlo de una: se ve el cuadro clave, quieto, y sigue en el próximo.
    const van = mucho ? g.slice(0, 1) : g
    van.forEach((c, i) => this.mandar(q, c, i < van.length - 1))
    if (mucho && g.length > 1) this.salteando = true
  }

  private mandar(q: Calidad, c: Cuadro, alDia: boolean): void {
    if (this.canal.readyState !== 'open') return
    this.espera = Math.max(this.espera, this.canal.bufferedAmount)
    if (this.salteando) {
      if (!c.clave || this.canal.bufferedAmount > PARA_VOLVER) return
      this.salteando = false
    } else if (!alDia && this.canal.bufferedAmount > TOPE_EN_ESPERA[q]) {
      this.salteando = true
      this.salteos++
      return
    }
    for (const p of partirCuadro(conInicios(c, this.fuentes[q]), { clave: c.clave, nitida: q === 'nitida', alDia, ts: c.ts })) this.canal.send(p)
  }
}

// ── El sonido ───────────────────────────────────────────────────────────────

/** G.711: cada byte es una muestra comprimida. Ley A y ley mu (RFC 5391). */
function tabla(ley: 'PCMA' | 'PCMU'): Float32Array {
  const t = new Float32Array(256)
  for (let i = 0; i < 256; i++) {
    const x = ley === 'PCMA' ? i ^ 0x55 : ~i & 0xff
    const exponente = (x >> 4) & 7
    const resto = x & 15
    const v = ley === 'PCMA' ? (exponente === 0 ? resto * 16 + 8 : (resto * 16 + 264) << (exponente - 1)) : (((resto << 3) + 132) << exponente) - 132
    t[i] = (ley === 'PCMA' ? (x & 0x80 ? v : -v) : x & 0x80 ? -v : v) / 32768
  }
  return t
}

/** El sonido de una cámara, como una pista normal de WebRTC: quien mira no nota la diferencia. */
export class SalidaAudio {
  private readonly sender: RTCRtpSender
  private soltar: (() => void) | null = null
  private ctx: AudioContext | null = null
  private destino: MediaStreamAudioDestinationNode | null = null
  private proximo = 0

  constructor(sender: RTCRtpSender) {
    this.sender = sender
  }

  oir(f: Fuente | null): void {
    this.soltar?.()
    this.soltar = null
    if (!f) return void this.ctx?.suspend()
    if (!this.ctx) {
      this.ctx = new AudioContext()
      this.destino = this.ctx.createMediaStreamDestination()
      void this.sender.replaceTrack(this.destino.stream.getAudioTracks()[0])
    }
    void this.ctx.resume()
    this.proximo = 0
    const valores = tabla(f.info.audio ?? 'PCMA')
    this.soltar = f.sumar({ alCuadro: () => {}, alAudio: (p) => p.length > 12 && this.tocar(p.subarray(12 + (p[0] & 0x0f) * 4), valores) })
  }

  cerrar(): void {
    this.oir(null)
    void this.ctx?.close()
    this.ctx = null
  }

  private tocar(d: Uint8Array, valores: Float32Array): void {
    const c = this.ctx
    if (!c || !this.destino || c.state !== 'running') return
    const b = c.createBuffer(1, d.length, 8000)
    const m = b.getChannelData(0)
    for (let i = 0; i < d.length; i++) m[i] = valores[d[i]]
    const s = c.createBufferSource()
    s.buffer = b
    s.connect(this.destino)
    // Un pedazo detrás del otro, con un colchón para lo que llega tarde.
    if (this.proximo < c.currentTime || this.proximo > c.currentTime + 0.6) this.proximo = c.currentTime + 0.2
    s.start(this.proximo)
    this.proximo += b.duration
  }
}
