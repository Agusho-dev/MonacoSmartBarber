// =============================================================================
// La salida de una cámara hacia UN navegador: toma cuadros de una fuente (la
// fluida o la nítida) y los manda por WebRTC.
//
// La gracia está en el cambio de calidad: es la MISMA pista de video todo el
// tiempo. Al pedir la nítida se sigue viendo la fluida hasta que la nítida tiene
// su primer cuadro clave, y ahí se cambia. El navegador sólo ve que la imagen
// ganó resolución: no hay corte, ni pantalla negra, ni renegociación.
// =============================================================================

import { RtpHeader, RtpPacket, type GenericNack, type RTCRtpSender } from 'werift'
import type { Fuente } from './fuente.mts'
import { empaquetar, type Cuadro, type PaqueteSaliente } from './h264.mts'
import type { Calidad } from '../../src/lib/monitoreo/protocolo.ts'

/** Paquetes guardados para reenviar los que el navegador avise que le faltaron. */
const HISTORIA = 2048
/** Con qué ritmo sale un cuadro grande: soltarlo de golpe lo pierde en un celular. */
const TANDA_PAQUETES = 12
const TANDA_MS = 6
/** Un navegador que se perdió pide un cuadro clave: se lo da el grupo guardado. */
const ENTRE_REFRESCOS_MS = 1500
/**
 * Entre un cuadro guardado y el siguiente. De golpe, 45 cuadros desbordan la cola
 * del decodificador de Chrome, que los tira y pide todo de nuevo (medido).
 */
const PAUSA_GUARDADO_MS = 5
const PAUSA_GUARDADO_GRANDE_MS = 12

const ahora90 = () => Math.floor(performance.now() * 90)

// El reloj de la cámara y el de esta compu no avanzan exactamente igual. La
// diferencia se acumula: sin seguirla, cada tanto había que corregir un segundo
// entero y la imagen se congelaba (medido: una vez por minuto con 1,5 % de error).
const SALTO = 90_000 // 1 s de golpe no es deriva: se reinició o le corrigieron la hora
const MARGEN_DERIVA = 2700 // 30 ms
const PASO_DERIVA = 270 // 3 ms por cuadro: no se nota y alcanza para un 4 % de error

/** Lleva las horas de una cámara a las nuestras, sin saltos. En 1/90.000 de segundo. */
export class RelojDeCamara {
  private corrimiento: number | null = null
  private desvio = 0

  /** Un cuadro con hora `ts` corresponde exactamente a `ahora`. */
  enganchar(ts: number, ahora: number): void {
    this.corrimiento = (ahora - ts) >>> 0
    this.desvio = 0
  }

  soltar(): void {
    this.corrimiento = null
  }

  pasar(ts: number, ahora: number): number {
    if (this.corrimiento === null) {
      this.enganchar(ts, ahora)
      return ahora
    }
    const nuestro = (ts + this.corrimiento) >>> 0
    const d = (nuestro - ahora) | 0
    if (Math.abs(d) >= SALTO) {
      this.enganchar(ts, ahora)
      return ahora
    }
    // El promedio separa la deriva de lo que un cuadro llegó antes o después por el wifi.
    this.desvio += (d - this.desvio) / 40
    if (Math.abs(this.desvio) <= MARGEN_DERIVA) return nuestro
    const paso = Math.sign(this.desvio) * PASO_DERIVA
    this.corrimiento = (this.corrimiento - paso) >>> 0
    this.desvio -= paso
    return (nuestro - paso) >>> 0
  }
}

export class SalidaVideo {
  calidad: Calidad | null = null
  private readonly sender: RTCRtpSender
  private readonly fuentes: Record<Calidad, Fuente>
  private readonly alCambiar: (q: Calidad | null, ancho: number, alto: number) => void
  private pedida: Calidad | null = null
  private soltar: Partial<Record<Calidad, () => void>> = {}
  private seq = Math.floor(Math.random() * 0x8000)
  private readonly base = Math.floor(Math.random() * 0x7fffffff)
  private ultimoTs = 0
  private readonly reloj = new RelojDeCamara()
  private readonly historia: (RtpPacket | undefined)[] = new Array(HISTORIA)
  private cola: { paquetes: PaqueteSaliente[]; ts: number; pausa: number }[] = []
  private drenando = false
  private ultimoRefresco = 0
  private cerrada = false

  constructor(op: {
    sender: RTCRtpSender
    fluida: Fuente
    nitida: Fuente
    alCambiar: (q: Calidad | null, ancho: number, alto: number) => void
  }) {
    this.sender = op.sender
    this.fuentes = { fluida: op.fluida, nitida: op.nitida }
    this.alCambiar = op.alCambiar
    op.sender.onGenericNack.subscribe((n) => this.reenviar(n))
    op.sender.onPictureLossIndication.subscribe(() => this.refrescar())
  }

  /** null = pausa (la tarjeta no se ve): no sale un solo paquete. */
  pedir(q: Calidad | null): void {
    if (this.cerrada || q === this.pedida) return
    this.pedida = q
    if (q === null) {
      this.soltarTodo()
      this.calidad = null
      this.reloj.soltar()
      this.cola = []
      this.alCambiar(null, 0, 0)
      return
    }
    this.escuchar(q)
    // Si esa calidad ya tiene un grupo guardado, se cambia ahora.
    if (this.fuentes[q].grupoActual().length > 0) this.cambiarA(q)
  }

  /** La conexión recién quedó lista: lo que se haya mandado antes se perdió. */
  arrancar(): void {
    this.reloj.soltar()
    if (this.calidad) this.mandarGrupo(this.calidad)
    else if (this.pedida && this.fuentes[this.pedida].grupoActual().length > 0) this.cambiarA(this.pedida)
  }

  cerrar(): void {
    this.cerrada = true
    this.soltarTodo()
    this.cola = []
  }

  // ── Cambio de fuente ──────────────────────────────────────────────────────

  private escuchar(q: Calidad): void {
    if (this.soltar[q]) return
    this.soltar[q] = this.fuentes[q].sumar({ alCuadro: (c) => this.llego(q, c) })
  }

  private soltarTodo(): void {
    for (const q of ['fluida', 'nitida'] as const) {
      this.soltar[q]?.()
      delete this.soltar[q]
    }
  }

  private cambiarA(q: Calidad): void {
    this.calidad = q
    this.reloj.soltar()
    // La otra ya no hace falta.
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
    if (q !== this.calidad) {
      // La que se pidió acaba de tener su cuadro clave: éste es el momento.
      if (q === this.pedida && c.clave) this.cambiarA(q)
      return
    }
    this.encolar(c, this.reloj.pasar(c.ts, (this.base + ahora90()) >>> 0))
  }

  /**
   * Los cuadros guardados salen casi pegados y con un milisegundo entre uno y
   * otro: el navegador los pasa de corrido y queda en el presente. Con sus horas
   * reales los reproduciría a velocidad normal y quedaría atrasado para siempre.
   */
  private mandarGrupo(q: Calidad): void {
    const f = this.fuentes[q]
    const g = f.grupoActual()
    if (g.length === 0) return
    this.ultimoRefresco = performance.now()
    // Lo que quedara por salir es de antes de este cuadro clave.
    this.cola = []
    const pausa = f.info.alto > 720 ? PAUSA_GUARDADO_GRANDE_MS : PAUSA_GUARDADO_MS
    const ahora = (this.base + ahora90()) >>> 0
    g.forEach((c, i) => this.encolar(c, (ahora - (g.length - 1 - i) * 90) >>> 0, i < g.length - 1 ? pausa : 0))
    this.reloj.enganchar(g[g.length - 1].ts, ahora)
  }

  private refrescar(): void {
    const t = performance.now()
    if (!this.calidad || t - this.ultimoRefresco < ENTRE_REFRESCOS_MS) return
    this.ultimoRefresco = t
    this.mandarGrupo(this.calidad)
  }

  // ── Envío ─────────────────────────────────────────────────────────────────

  private encolar(c: Cuadro, ts: number, pausa = 0): void {
    if (this.sender.dtlsTransport?.state !== 'connected') return
    // Las horas nunca van para atrás (RTP compara en 32 bits).
    if (this.ultimoTs && ((ts - this.ultimoTs) | 0) <= 0) ts = (this.ultimoTs + 90) >>> 0
    this.ultimoTs = ts
    const f = this.fuentes[this.calidad!]
    this.cola.push({ paquetes: empaquetar(c, f.sps, f.pps), ts, pausa })
    if (!this.drenando) void this.drenar()
  }

  private async drenar(): Promise<void> {
    this.drenando = true
    let enTanda = 0
    // El ritmo se lleva contra el reloj: los temporizadores de Windows se pasan
    // varios milisegundos, y así lo que se atrasó en uno se recupera en el próximo.
    let proximo = performance.now()
    while (this.cola.length > 0 && !this.cerrada) {
      const { paquetes, ts, pausa } = this.cola.shift()!
      for (const p of paquetes) {
        this.mandar(p, ts)
        if (++enTanda < TANDA_PAQUETES) continue
        enTanda = 0
        proximo = Math.max(proximo, performance.now() - 40) + TANDA_MS
        await this.hasta(proximo)
        if (this.cerrada) return
      }
      if (pausa) {
        proximo = Math.max(proximo, performance.now() - 40) + pausa
        await this.hasta(proximo)
      }
    }
    this.drenando = false
  }

  private async hasta(t: number): Promise<void> {
    const falta = t - performance.now()
    if (falta > 0.5) await new Promise((r) => setTimeout(r, falta))
  }

  private mandar(p: PaqueteSaliente, ts: number): void {
    const seq = this.seq
    this.seq = (this.seq + 1) & 0xffff
    const paquete = new RtpPacket(
      new RtpHeader({ version: 2, padding: false, extension: true, marker: p.marcador, payloadType: 96, sequenceNumber: seq, timestamp: ts, ssrc: 0, extensions: [] }),
      p.datos,
    )
    this.historia[seq % HISTORIA] = paquete
    this.sender.sendRtp(paquete).catch(() => {})
  }

  /** werift reenvía los últimos 128; los de un cuadro clave de 2K son más. */
  private reenviar(n: GenericNack): void {
    const dtls = this.sender.dtlsTransport
    if (!dtls || dtls.state !== 'connected') return
    for (const seq of n.lost) {
      const atras = (this.seq - seq) & 0xffff
      if (atras <= 128 || atras > HISTORIA) continue
      const p = this.historia[seq % HISTORIA]
      if (p && p.header.sequenceNumber === seq) dtls.sendRtp(p.payload, p.header).catch(() => {})
    }
  }
}

/** El sonido de la cámara elegida. Una sola pista, que cambia de dueño. */
export class SalidaAudio {
  private readonly sender: RTCRtpSender
  private soltar: (() => void) | null = null
  private seq = Math.floor(Math.random() * 0x8000)
  private ts = Math.floor(Math.random() * 0x7fffffff)

  constructor(sender: RTCRtpSender) {
    this.sender = sender
  }

  oir(fuente: Fuente | null): void {
    this.soltar?.()
    this.soltar = null
    if (!fuente) return
    this.soltar = fuente.sumar({
      alCuadro: () => {},
      alAudio: (b) => {
        if (b.length < 13 || this.sender.dtlsTransport?.state !== 'connected') return
        const datos = Buffer.from(b.subarray(12 + (b[0] & 0x0f) * 4))
        const p = new RtpPacket(
          new RtpHeader({ version: 2, padding: false, extension: true, marker: false, payloadType: 8, sequenceNumber: this.seq, timestamp: this.ts, ssrc: 0, extensions: [] }),
          datos,
        )
        this.seq = (this.seq + 1) & 0xffff
        // G.711: un byte por muestra, 8.000 por segundo.
        this.ts = (this.ts + datos.length) >>> 0
        this.sender.sendRtp(p).catch(() => {})
      },
    })
  }

  cerrar(): void {
    this.oir(null)
  }
}
