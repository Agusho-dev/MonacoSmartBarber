// =============================================================================
// Monitoreo, lado navegador: el video de una cámara que conecta una TABLET.
//
// Llega cuadro por cuadro por un canal de datos (ver ../cuadros.ts) y lo descomprime
// este navegador con WebCodecs. Sale como un MediaStream común: las pantallas no saben
// si del otro lado hay una compu o una tablet.
//
// Cuándo se muestra cada uno lo decide el compás (compas.ts). Mientras esperan están
// comprimidos: se descomprimen justo antes, porque un decodificador presta pocos cuadros
// a la vez y con varios guardados se frena.
// =============================================================================

import { JuntadorDeCuadros, type CuadroEntero } from '../cuadros'
import { Compas } from './compas'

/** Cuadros esperando el decodificador: más que esto es que este equipo no da abasto. */
const TOPE_COLA = 60
/** Un hueco así entre dos cuadros seguidos: la tablet tuvo que saltear porque la conexión no da. */
const HUECO_MS = 1200
/** Tan atrasado no se muestra (la pestaña estuvo tapada): se descomprime y se sigue con el próximo. */
const VIEJO_MS = 250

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

/** Una calidad de la cámara desde que empieza a llegar hasta que se cambia a la otra. */
class Tramo {
  readonly compas: Compas
  private readonly alSalir: (f: VideoFrame) => void
  private readonly alPerderse: () => void
  private decodificador: VideoDecoder | null = null
  private codec = ''
  private faltaClave = true
  /** El reloj de la cámara da la vuelta en 32 bits. */
  private vueltas = 0
  private ts: number | null = null
  /** Comprimidos, esperando su turno. `cuando` null = sólo para entender a los que siguen. */
  private cola: { us: number; cuando: number | null; clave: boolean; datos: Uint8Array<ArrayBuffer> }[] = []
  private enObra = new Map<number, { cuando: number | null; desde: number }>()
  private listos: { f: VideoFrame; cuando: number }[] = []
  private relojCola: ReturnType<typeof setTimeout> | null = null
  private relojListos: ReturnType<typeof setTimeout> | null = null
  /** Lo que tarda el decodificador en devolver un cuadro. */
  private demora = 30
  private cerrado = false

  constructor(colchon: number, alSalir: (f: VideoFrame) => void, alPerderse: () => void) {
    this.compas = new Compas(colchon)
    this.alSalir = alSalir
    this.alPerderse = alPerderse
  }

  recibir(c: CuadroEntero, llego: number): void {
    if (this.ts !== null && c.ts < this.ts && ((c.ts - this.ts) | 0) > 0) this.vueltas++
    this.ts = c.ts
    if (this.faltaClave && !c.clave) return
    this.faltaClave = false
    const ms = (this.vueltas * 0x1_0000_0000 + c.ts) / 90
    this.cola.push({ us: Math.round(ms * 1000), cuando: c.alDia ? null : this.compas.toca(ms, llego), clave: c.clave, datos: c.datos })
    this.avanzar()
  }

  cerrar(): void {
    this.cerrado = true
    this.vaciar()
  }

  /** Lo que tenía a medias no sirve más: se sigue desde el próximo cuadro clave. */
  private vaciar(): void {
    if (this.relojCola) clearTimeout(this.relojCola)
    if (this.relojListos) clearTimeout(this.relojListos)
    this.relojCola = this.relojListos = null
    for (const x of this.listos) x.f.close()
    this.listos = []
    this.cola = []
    this.enObra.clear()
    if (this.decodificador && this.decodificador.state !== 'closed') this.decodificador.close()
    this.decodificador = null
    this.faltaClave = true
  }

  private perdido(): void {
    if (this.cerrado || !this.decodificador) return
    this.vaciar()
    this.alPerderse()
  }

  private avanzar(): void {
    if (this.relojCola) clearTimeout(this.relojCola)
    this.relojCola = null
    const ahora = performance.now()
    for (let c = this.cola[0]; c; c = this.cola[0]) {
      const falta = c.cuando === null ? 0 : c.cuando - Math.min(300, this.demora + 25) - ahora
      if (falta > 2) {
        this.relojCola = setTimeout(() => this.avanzar(), falta)
        return
      }
      this.cola.shift()
      const proximo = this.cola[0]?.cuando ?? Infinity
      this.descomprimir(c, c.cuando !== null && c.cuando < ahora - VIEJO_MS && proximo <= ahora ? null : c.cuando)
    }
  }

  private descomprimir(c: { us: number; clave: boolean; datos: Uint8Array<ArrayBuffer> }, cuando: number | null): void {
    if (c.clave && !this.preparar(c.datos)) return
    const d = this.decodificador
    if (!d || d.state !== 'configured') return
    if (d.decodeQueueSize > TOPE_COLA && cuando !== null) {
      // Este equipo no da abasto: lo que hay en la cola tampoco va a salir a tiempo.
      const clave = this.cola.findIndex((x) => x.clave)
      this.cola = clave < 0 ? [] : this.cola.slice(clave)
      this.faltaClave = clave < 0
      return
    }
    this.enObra.set(c.us, { cuando, desde: performance.now() })
    try {
      d.decode(new EncodedVideoChunk({ type: c.clave ? 'key' : 'delta', timestamp: c.us, data: c.datos }))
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
    return true
  }

  private salio(f: VideoFrame): void {
    const x = this.enObra.get(f.timestamp)
    this.enObra.delete(f.timestamp)
    if (this.cerrado || !x || x.cuando === null) return f.close()
    this.demora = Math.max(performance.now() - x.desde, this.demora * 0.97)
    this.listos.push({ f, cuando: x.cuando })
    this.mostrar()
  }

  /** De a uno y en orden. Si se juntaron varios que ya tocaban, vale el último. */
  private mostrar(): void {
    if (this.relojListos) clearTimeout(this.relojListos)
    this.relojListos = null
    const ahora = performance.now()
    let toca: VideoFrame | null = null
    while (this.listos.length > 0 && this.listos[0].cuando <= ahora + 3) {
      toca?.close()
      toca = this.listos.shift()!.f
    }
    if (this.listos.length > 0) this.relojListos = setTimeout(() => this.mostrar(), this.listos[0].cuando - ahora)
    if (toca) this.alSalir(toca)
  }
}

export class LectorDeVideo {
  readonly stream: MediaStream
  private readonly pintor: Pintor
  private readonly juntador = new JuntadorDeCuadros()
  private readonly alPerderse: () => void
  private nitida: boolean | null = null
  private ts = 0
  /** El que se está viendo, y el de la otra calidad hasta que tenga qué mostrar. */
  private actual: Tramo | null = null
  private proximo: Tramo | null = null
  private huecos = 0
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

  /** Cuántas veces hubo un hueco desde la última vez que se preguntó. */
  cuantosHuecos(): number {
    const n = this.huecos
    this.huecos = 0
    return n
  }

  /** Cuánto se atrasa el video para que vaya parejo, y cuántas veces no alcanzó desde la última vez. */
  ritmo(): { colchon: number; tarde: number } {
    const c = (this.proximo ?? this.actual)?.compas
    return c ? { colchon: Math.round(c.colchon), tarde: c.cuantosTarde() } : { colchon: 0, tarde: 0 }
  }

  /** Alguien la está girando: por un rato importa más verlo ya que verlo parejo. */
  apurar(): void {
    ;(this.proximo ?? this.actual)?.compas.apurar(performance.now())
  }

  /** Deja de leer. El último cuadro queda en pantalla hasta que haya otro video. */
  cerrar(): void {
    this.cerrado = true
    this.actual?.cerrar()
    this.proximo?.cerrar()
    this.pintor.cerrar()
  }

  private llego(c: CuadroEntero): void {
    if (this.nitida !== c.nitida) {
      if (!c.clave) return
      this.nitida = c.nitida
      const colchon = (this.proximo ?? this.actual)?.compas.colchon ?? 0
      this.proximo?.cerrar()
      const t: Tramo = new Tramo(
        colchon,
        (f) => this.salio(t, f),
        () => this.alPerderse(),
      )
      this.proximo = t
    } else if (!c.alDia && ((c.ts - this.ts) | 0) > HUECO_MS * 90) this.huecos++
    this.ts = c.ts
    ;(this.proximo ?? this.actual)?.recibir(c, performance.now())
  }

  private salio(t: Tramo, f: VideoFrame): void {
    if (t === this.proximo) {
      this.actual?.cerrar()
      this.actual = t
      this.proximo = null
    }
    this.pintor.pintar(f)
  }
}
