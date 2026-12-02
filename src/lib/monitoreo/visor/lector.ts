// =============================================================================
// Monitoreo, lado navegador: el video de una cámara que conecta una TABLET.
//
// Llega cuadro por cuadro por un canal de datos (ver ../cuadros.ts) y lo descomprime
// este navegador con WebCodecs. Sale como un MediaStream común: las pantallas no saben
// si del otro lado hay una compu o una tablet.
// =============================================================================

import { JuntadorDeCuadros, type CuadroEntero } from '../cuadros'

/**
 * Cuánto se puede demorar un cuadro para que no vaya a los tirones. El wifi los junta
 * y los suelta de a varios; respetando la distancia entre uno y otro, se ve parejo.
 */
const COLCHON_MS = 160
/** Cuadros esperando el decodificador: más que esto es que este equipo no da abasto. */
const TOPE_COLA = 60
/** Un hueco así entre dos cuadros seguidos: la tablet tuvo que saltear porque la conexión no da. */
const HUECO_MS = 1200

interface Pintor { stream: MediaStream; pintar: (f: VideoFrame) => void; cerrar: () => void }

/** Chrome y Edge arman una pista directamente con los cuadros. */
function pintorDirecto(): Pintor | null {
  type Generador = MediaStreamTrack & { writable: WritableStream<VideoFrame> }
  const G = (globalThis as { MediaStreamTrackGenerator?: new (o: { kind: 'video' }) => Generador }).MediaStreamTrackGenerator
  if (!G) return null
  const pista = new G({ kind: 'video' })
  const w = pista.writable.getWriter()
  return {
    stream: new MediaStream([pista]),
    pintar: (f) => void w.write(f).catch(() => f.close()),
    cerrar: () => void w.close().catch(() => {}),
  }
}

/** Safari y Firefox: se dibujan en un lienzo que no está en la página, y de ahí sale la pista. */
function pintorConLienzo(): Pintor {
  const lienzo = document.createElement('canvas')
  const c = lienzo.getContext('2d', { alpha: false })
  const stream = lienzo.captureStream()
  return {
    stream,
    pintar: (f) => {
      if (lienzo.width !== f.displayWidth || lienzo.height !== f.displayHeight) {
        lienzo.width = f.displayWidth
        lienzo.height = f.displayHeight
      }
      c?.drawImage(f, 0, 0)
      f.close()
    },
    cerrar: () => {},
  }
}

/** `avc1.640016`: sale de los parámetros que vienen adelante de cada cuadro clave. */
export function codecDe(datos: Uint8Array): string | null {
  for (let i = 0; i + 8 < Math.min(datos.length, 512); i++) {
    if (datos[i] || datos[i + 1] || datos[i + 2] !== 0 || datos[i + 3] !== 1) continue
    if ((datos[i + 4] & 0x1f) === 7) return `avc1.${[5, 6, 7].map((k) => datos[i + k].toString(16).padStart(2, '0')).join('')}`
    i += 3
  }
  return null
}

export class LectorDeVideo {
  readonly stream: MediaStream
  /** Cuántas veces hubo un hueco desde la última vez que se preguntó. */
  private huecos = 0
  private readonly pintor: Pintor
  private readonly juntador = new JuntadorDeCuadros()
  private readonly alPerderse: () => void
  private readonly mostrar = new Map<number, boolean>()
  private decodificador: VideoDecoder | null = null
  private codec = ''
  private faltaClave = true
  private vueltas = 0
  private anterior: { ts: number; nitida: boolean } | null = null
  private ultimo: { ms: number; cuando: number } | null = null
  private relojes = new Set<ReturnType<typeof setTimeout>>()
  private cerrado = false

  constructor(canal: RTCDataChannel, alPerderse: () => void) {
    this.alPerderse = alPerderse
    this.pintor = pintorDirecto() ?? pintorConLienzo()
    this.stream = this.pintor.stream
    canal.binaryType = 'arraybuffer'
    canal.onmessage = (e) => {
      const c = e.data instanceof ArrayBuffer ? this.juntador.recibir(e.data) : null
      if (c && !this.cerrado) this.llego(c)
    }
  }

  cuantosHuecos(): number {
    const n = this.huecos
    this.huecos = 0
    return n
  }

  /** Deja de leer. El último cuadro queda en pantalla hasta que haya otro video. */
  cerrar(): void {
    this.cerrado = true
    for (const r of this.relojes) clearTimeout(r)
    this.relojes.clear()
    this.soltarDecodificador()
    this.pintor.cerrar()
  }

  private llego(c: CuadroEntero): void {
    // La liviana y la 2K tienen cada una su reloj, que además da la vuelta en 32 bits.
    if (this.anterior?.nitida === c.nitida) {
      const d = (c.ts - this.anterior.ts) | 0
      if (d > 0 && c.ts < this.anterior.ts) this.vueltas++
      if (!c.alDia && d > HUECO_MS * 90) this.huecos++
    }
    this.anterior = { ts: c.ts, nitida: c.nitida }
    if (this.faltaClave && !c.clave) return
    if (c.clave && !this.preparar(c.datos)) return
    const d = this.decodificador
    if (!d || d.state !== 'configured') return
    if (d.decodeQueueSize > TOPE_COLA && !c.alDia) {
      this.faltaClave = true
      return
    }
    const us = Math.round(((this.vueltas * 0x1_0000_0000 + c.ts) / 90) * 1000)
    this.mostrar.set(us, !c.alDia)
    try {
      d.decode(new EncodedVideoChunk({ type: c.clave ? 'key' : 'delta', timestamp: us, data: c.datos }))
    } catch {
      this.perdido()
    }
  }

  private preparar(datos: Uint8Array): boolean {
    const codec = codecDe(datos)
    if (!codec) return false
    if (!this.decodificador || this.decodificador.state === 'closed') {
      this.decodificador = new VideoDecoder({ output: (f) => this.salio(f), error: () => this.perdido() })
      this.codec = ''
    }
    if (codec !== this.codec) {
      this.decodificador.configure({ codec, optimizeForLatency: true })
      this.codec = codec
    }
    this.faltaClave = false
    return true
  }

  private perdido(): void {
    if (this.cerrado || this.faltaClave) return
    this.faltaClave = true
    this.soltarDecodificador()
    this.alPerderse()
  }

  private soltarDecodificador(): void {
    if (this.decodificador && this.decodificador.state !== 'closed') this.decodificador.close()
    this.decodificador = null
    this.mostrar.clear()
  }

  private salio(f: VideoFrame): void {
    const va = this.mostrar.get(f.timestamp) ?? true
    this.mostrar.delete(f.timestamp)
    if (this.cerrado || !va) return f.close()
    const ahora = performance.now()
    const ms = f.timestamp / 1000
    const tocaba = this.ultimo ? this.ultimo.cuando + (ms - this.ultimo.ms) : ahora
    const cuando = tocaba < ahora || tocaba > ahora + COLCHON_MS ? ahora : tocaba
    this.ultimo = { ms, cuando }
    if (cuando - ahora < 4) return this.pintor.pintar(f)
    const r = setTimeout(() => {
      this.relojes.delete(r)
      if (this.cerrado) f.close()
      else this.pintor.pintar(f)
    }, cuando - ahora)
    this.relojes.add(r)
  }
}
