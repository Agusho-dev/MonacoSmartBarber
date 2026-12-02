// =============================================================================
// Una fuente = un stream de una cámara (el fluido o el nítido), compartido por
// todos los que miran. La cámara ve UNA sola conexión por calidad, haya uno o
// diez mirando: las MC210 aguantan pocas a la vez.
//
// - Se reconecta sola, con espera creciente. Con la clave mal va mucho más
//   despacio: insistir bloquea la cuenta de la cámara.
// - Guarda los cuadros desde el último cuadro clave. Quien se suma los recibe de
//   golpe y ve la imagen al instante, en vez de esperar al próximo (2 a 4 s).
// =============================================================================

import { ArmadorDeCuadros, leerSps, parametrosDelSdp, type Cuadro } from './h264.mts'
import { ClienteRtsp, ErrorCamara, type CodigoErrorCamara } from './rtsp.mts'

export interface DatosConexion { host: string; puerto: number; usuario: string; clave: string; ruta: string }

export type EstadoFuente = 'apagada' | 'conectando' | 'en_vivo' | 'reintentando'

export interface OyenteFuente {
  alCuadro: (c: Cuadro) => void
  alAudio?: (paquete: Buffer) => void
}

export interface InfoFuente { ancho: number; alto: number; cps: number; kbps: number; audio: 'PCMA' | 'PCMU' | null }

const ESPERAS_MS = [500, 1000, 2000, 4000, 8000, 15_000]
/** Con la clave mal o un formato que no sirve, reintentar seguido no ayuda. */
const ESPERA_LARGA_MS = 60_000
const CODIGOS_LENTOS = new Set<CodigoErrorCamara>(['credenciales', 'codec', 'sin_video'])

/** Más que esto no se guarda: una cámara con un cuadro clave cada medio minuto. */
const TOPE_CUADROS = 400
const TOPE_BYTES = 12 * 1024 * 1024
/** Un stream a pedido sigue abierto este rato después del último que miraba. */
const GRACIA_MS = 12_000

export class Fuente {
  estado: EstadoFuente = 'apagada'
  error: ErrorCamara | null = null
  info: InfoFuente = { ancho: 0, alto: 0, cps: 0, kbps: 0, audio: null }
  /** Cuándo llegó el último cuadro (performance.now), 0 si nunca. */
  ultimoCuadro = 0
  conexiones = 0

  private readonly datos: () => DatosConexion
  private readonly siempre: boolean
  private readonly alCambiar: () => void
  private readonly oyentes = new Set<OyenteFuente>()
  private cliente: ClienteRtsp | null = null
  private armador: ArmadorDeCuadros | null = null
  private grupo: Cuadro[] = []
  private grupoBytes = 0
  private grupoCompleto = false
  private intento = 0
  private reloj: NodeJS.Timeout | null = null
  private gracia: NodeJS.Timeout | null = null
  private vuelta = 0
  private destruida = false
  private medicion = { desde: 0, cuadros: 0, bytes: 0 }
  private hueco = 0

  constructor(op: { datos: () => DatosConexion; siempre: boolean; alCambiar: () => void }) {
    this.datos = op.datos
    this.siempre = op.siempre
    this.alCambiar = op.alCambiar
  }

  /** La que va siempre conectada se arranca aparte: avisa su estado, y quien la crea todavía no terminó. */
  empezar(): void {
    if (this.siempre && this.estado === 'apagada') this.encender()
  }

  get sps() {
    return this.armador?.sps ?? null
  }
  get pps() {
    return this.armador?.pps ?? null
  }
  get mirando() {
    return this.oyentes.size
  }

  /** Lo más que tardó en llegar un cuadro después del anterior (ms), desde la última vez que se preguntó. */
  peorHueco(): number {
    const n = Math.round(this.hueco)
    this.hueco = 0
    return n
  }

  /** Los cuadros desde el último clave, o [] si todavía no hay. */
  grupoActual(): readonly Cuadro[] {
    return this.grupoCompleto ? this.grupo : []
  }

  sumar(o: OyenteFuente): () => void {
    this.oyentes.add(o)
    if (this.gracia) {
      clearTimeout(this.gracia)
      this.gracia = null
    }
    if (this.estado === 'apagada') this.encender()
    // Alguien quiere mirar: no hace falta terminar la espera larga de un reintento.
    else if (this.estado === 'reintentando' && this.error && !CODIGOS_LENTOS.has(this.error.codigo)) this.reintentarYa()
    return () => {
      if (!this.oyentes.delete(o) || this.oyentes.size > 0 || this.siempre || this.destruida) return
      this.gracia = setTimeout(() => {
        this.gracia = null
        if (this.oyentes.size === 0) this.apagar()
      }, GRACIA_MS)
    }
  }

  /** Los datos de la cámara cambiaron (otra clave, otra dirección): empezar de nuevo. */
  reiniciar(): void {
    if (this.estado === 'apagada') return
    this.cortar()
    this.intento = 0
    this.encender()
  }

  reintentarYa(): void {
    if (this.estado !== 'reintentando') return
    this.intento = 0
    this.encender()
  }

  destruir(): void {
    this.destruida = true
    this.oyentes.clear()
    if (this.gracia) clearTimeout(this.gracia)
    this.apagar()
  }

  // ── Conexión ──────────────────────────────────────────────────────────────

  private pasar(e: EstadoFuente): void {
    if (this.estado === e) return
    this.estado = e
    this.alCambiar()
  }

  private cortar(): void {
    this.vuelta++
    if (this.reloj) clearTimeout(this.reloj)
    this.reloj = null
    this.cliente?.cerrar()
    this.cliente = null
    this.armador = null
    this.grupo = []
    this.grupoBytes = 0
    this.grupoCompleto = false
  }

  private apagar(): void {
    this.cortar()
    this.error = null
    this.pasar('apagada')
  }

  private encender(): void {
    if (this.destruida) return
    this.cortar()
    this.pasar('conectando')
    void this.conectar(this.vuelta)
  }

  private async conectar(vuelta: number): Promise<void> {
    const d = this.datos()
    // El armador existe antes de conectar: los primeros paquetes pueden venir
    // pegados a la respuesta del PLAY.
    const armador = new ArmadorDeCuadros({ sps: null, pps: null }, (c) => {
      if (vuelta === this.vuelta) this.llegoCuadro(c)
    })
    const cliente = new ClienteRtsp({
      ...d,
      conAudio: true,
      alVideo: (p) => armador.recibir(p),
      alAudio: (p) => {
        for (const o of this.oyentes) o.alAudio?.(p)
      },
      alCortarse: (e) => {
        if (vuelta === this.vuelta) this.fallo(e)
      },
    })
    this.cliente = cliente
    this.armador = armador
    try {
      const abierto = await cliente.abrir()
      if (vuelta !== this.vuelta) {
        cliente.cerrar()
        return
      }
      const p = parametrosDelSdp(abierto.video.fmtp['sprop-parameter-sets'])
      armador.sps ??= p.sps
      armador.pps ??= p.pps
      this.info = { ...this.info, audio: abierto.audio?.codec === 'PCMU' ? 'PCMU' : abierto.audio ? 'PCMA' : null }
      this.conexiones++
      this.medicion = { desde: performance.now(), cuadros: 0, bytes: 0 }
    } catch (e) {
      if (vuelta === this.vuelta) this.fallo(e instanceof ErrorCamara ? e : new ErrorCamara('protocolo', e instanceof Error ? e.message : String(e)))
    }
  }

  private fallo(e: ErrorCamara): void {
    this.cortar()
    this.error = e
    if (!this.siempre && this.oyentes.size === 0) return this.apagar()
    const base = CODIGOS_LENTOS.has(e.codigo) ? ESPERA_LARGA_MS : ESPERAS_MS[Math.min(this.intento, ESPERAS_MS.length - 1)]
    this.intento++
    // Con un poco de azar: después de un corte de luz no vuelven todas en el mismo instante.
    const espera = base * (0.85 + Math.random() * 0.3)
    this.pasar('reintentando')
    this.reloj = setTimeout(() => this.encender(), espera)
    this.alCambiar()
  }

  private llegoCuadro(c: Cuadro): void {
    if (this.ultimoCuadro) this.hueco = Math.max(this.hueco, c.llego - this.ultimoCuadro)
    this.ultimoCuadro = c.llego
    if (c.clave) {
      this.grupo = [c]
      this.grupoBytes = c.bytes
      this.grupoCompleto = true
      const s = this.armador?.sps ? leerSps(this.armador.sps) : null
      if (s && (s.ancho !== this.info.ancho || s.alto !== this.info.alto)) this.info = { ...this.info, ancho: s.ancho, alto: s.alto }
    } else if (this.grupoCompleto) {
      this.grupo.push(c)
      this.grupoBytes += c.bytes
      if (this.grupo.length > TOPE_CUADROS || this.grupoBytes > TOPE_BYTES) {
        this.grupo = []
        this.grupoBytes = 0
        this.grupoCompleto = false
      }
    }
    if (this.estado !== 'en_vivo' && this.grupoCompleto) {
      this.error = null
      this.intento = 0
      this.pasar('en_vivo')
    }
    const m = this.medicion
    m.cuadros++
    m.bytes += c.bytes
    const dt = c.llego - m.desde
    if (dt >= 4000) {
      this.info = { ...this.info, cps: Math.round((m.cuadros / dt) * 10_000) / 10, kbps: Math.round((m.bytes * 8) / dt) }
      this.medicion = { desde: c.llego, cuadros: 0, bytes: 0 }
    }
    for (const o of this.oyentes) o.alCuadro(c)
  }
}
