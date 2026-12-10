// =============================================================================
// Una cámara del local: sus dos calidades, el giro y cómo está.
//
// La fluida queda SIEMPRE conectada: es la que dice si la cámara vive (cuadros de
// verdad, no un ping) y la que hace que el mural abra al instante. La nítida se
// pide sólo cuando alguien agranda la cámara.
// =============================================================================

import { Fuente, type DatosConexion } from './fuente.mts'
import { Giro } from './giro.mts'
import { leerSps } from './h264.mts'
import { ClienteOnvif } from './onvif.mts'
import type { EstadoVivo, MotivoSinSenal } from '../../src/lib/monitoreo/protocolo.ts'

export interface ConfigCamara {
  id: string
  nombre: string
  host: string
  puertoRtsp: number
  puertoOnvif: number
  usuario: string
  clave: string
  rutaFluida: string
  rutaNitida: string
  /** El identificador propio de la cámara (ONVIF), para reencontrarla si cambia de dirección. */
  identidad: string | null
  conSonido: boolean
  invertirX: boolean
  invertirY: boolean
  /** False = no se graba aunque la grabación esté prendida (mig 244). Un panel viejo no lo manda. */
  grabar?: boolean
}

export interface ResumenCamara {
  id: string
  estado: EstadoVivo
  motivo: MotivoSinSenal | null
  detalle: string | null
  host: string
  ancho: number
  alto: number
  cps: number
  kbps: number
  giro: boolean
  mirando: number
  conexiones: number
  /** Segundos desde la última imagen. Null = nunca hubo desde que arrancó el puente. */
  hace: number | null
  /** Lo que dijo la cámara de sí misma, cuando se pudo averiguar. */
  quien: QuienEs | null
}

export interface QuienEs { identidad: string | null; marca: string; modelo: string; firmware: string }

/** Un bache de menos de esto no es «sin señal»: se está reconectando. */
const TOLERANCIA_MS = 9000

export class Camara {
  readonly id: string
  config: ConfigCamara
  readonly fluida: Fuente
  readonly nitida: Fuente
  readonly giro: Giro
  quien: QuienEs | null = null
  private readonly alCambiar: (c: Camara) => void
  private nacio = performance.now()
  private ultimo: EstadoVivo = 'conectando'
  private readonly reloj: NodeJS.Timeout

  constructor(config: ConfigCamara, alCambiar: (c: Camara) => void) {
    this.id = config.id
    this.config = config
    this.alCambiar = alCambiar
    this.giro = new Giro(() => this.avisar())
    this.giro.invertirX = config.invertirX
    this.giro.invertirY = config.invertirY
    const cambio = () => this.revisar()
    this.fluida = new Fuente({ datos: () => this.datos('rutaFluida'), siempre: true, alCambiar: cambio })
    this.nitida = new Fuente({ datos: () => this.datos('rutaNitida'), siempre: false, alCambiar: () => {} })
    this.fluida.empezar()
    this.giro.conectar(this.clienteOnvif())
    this.reloj = setInterval(() => this.revisar(), 2000)
  }

  private datos(ruta: 'rutaFluida' | 'rutaNitida'): DatosConexion {
    const c = this.config
    return { host: c.host, puerto: c.puertoRtsp, usuario: c.usuario, clave: c.clave, ruta: c[ruta] }
  }

  private clienteOnvif(): ClienteOnvif {
    const c = this.config
    return new ClienteOnvif(c.host, c.puertoOnvif, { usuario: c.usuario, clave: c.clave })
  }

  get estado(): EstadoVivo {
    const f = this.fluida
    const ahora = performance.now()
    if (f.estado === 'en_vivo' && ahora - f.ultimoCuadro < TOLERANCIA_MS) return 'en_vivo'
    // Con un motivo que no se arregla esperando, se dice enseguida.
    if (f.error && ['credenciales', 'codec', 'sin_video'].includes(f.error.codigo)) return 'sin_senal'
    return ahora - Math.max(f.ultimoCuadro, this.nacio) < TOLERANCIA_MS ? 'conectando' : 'sin_senal'
  }

  get motivo(): MotivoSinSenal | null {
    return this.estado === 'sin_senal' ? (this.fluida.error?.codigo ?? 'cortada') : null
  }

  /** Segundos desde la última imagen. */
  get hace(): number | null {
    return this.fluida.ultimoCuadro ? Math.round((performance.now() - this.fluida.ultimoCuadro) / 1000) : null
  }

  /** Su identificador propio, si se sabe. */
  get identidad(): string | null {
    return this.config.identidad ?? this.quien?.identidad ?? null
  }

  get conSonido(): boolean {
    return this.config.conSonido && this.fluida.info.audio !== null
  }

  get perfilH264(): number | null {
    return this.fluida.sps ? (leerSps(this.fluida.sps)?.perfil ?? null) : null
  }

  /** Hace rato que no se llega a ella: puede ser que el router le haya cambiado la dirección. */
  get perdida(): boolean {
    return this.estado === 'sin_senal' && ['sin_respuesta', 'rechazada', 'cortada'].includes(this.motivo ?? '')
  }

  /** Cambios desde el dashboard. Sólo reconecta si cambió algo de la conexión. */
  aplicar(nueva: ConfigCamara): void {
    const vieja = this.config
    this.config = nueva
    this.giro.invertirX = nueva.invertirX
    this.giro.invertirY = nueva.invertirY
    const cambio = (['host', 'puertoRtsp', 'puertoOnvif', 'usuario', 'clave', 'rutaFluida', 'rutaNitida'] as const).some((k) => vieja[k] !== nueva[k])
    if (cambio) this.reconectar()
    else if (vieja.conSonido !== nueva.conSonido) this.avisar()
  }

  mudar(host: string): void {
    if (host === this.config.host) return
    this.config = { ...this.config, host }
    this.reconectar()
  }

  private reconectar(): void {
    this.nacio = performance.now()
    this.fluida.reiniciar()
    this.nitida.reiniciar()
    this.giro.conectar(this.clienteOnvif())
    this.revisar()
  }

  resumen(): ResumenCamara {
    const i = this.fluida.info
    const s = this.nitida.info
    return {
      id: this.id,
      estado: this.estado,
      motivo: this.motivo,
      detalle: this.estado === 'sin_senal' ? (this.fluida.error?.message ?? null) : null,
      host: this.config.host,
      ancho: s.ancho || i.ancho,
      alto: s.alto || i.alto,
      cps: i.cps,
      kbps: i.kbps,
      giro: this.giro.disponible,
      mirando: this.fluida.mirando + this.nitida.mirando,
      conexiones: this.fluida.conexiones,
      hace: this.hace,
      quien: this.quien,
    }
  }

  async informacion(): Promise<{ marca: string; modelo: string; version: string; serie: string } | null> {
    return this.clienteOnvif().informacion().catch(() => null)
  }

  /** El último cuadro clave, como lo pide WebCodecs (Annex B con sus parámetros). */
  fotoH264(): { datos: Buffer; codec: string; ancho: number; alto: number } | null {
    const clave = this.estado === 'en_vivo' ? this.fluida.grupoActual()[0] : undefined
    const { sps, pps } = this.fluida
    if (!clave || !sps || !pps || sps.length < 4) return null
    const inicio = Buffer.from([0, 0, 0, 1])
    return {
      datos: Buffer.concat([sps, pps, ...clave.nales].flatMap((n) => [inicio, n])),
      codec: `avc1.${sps.subarray(1, 4).toString('hex').toUpperCase()}`,
      ancho: this.fluida.info.ancho,
      alto: this.fluida.info.alto,
    }
  }

  destruir(): void {
    clearInterval(this.reloj)
    this.giro.destruir()
    this.fluida.destruir()
    this.nitida.destruir()
  }

  private revisar(): void {
    const e = this.estado
    if (e === this.ultimo) return
    this.ultimo = e
    // Volvió: puede que recién ahora conteste si se puede girar.
    if (e === 'en_vivo') this.giro.revisar()
    this.avisar()
  }

  private avisar(): void {
    this.alCambiar(this)
  }
}
