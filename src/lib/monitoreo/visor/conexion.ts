// =============================================================================
// Monitoreo, lado navegador: la conexión con UN local.
//
// Por una sola conexión WebRTC llegan todas las cámaras de ese local, el sonido
// de una y el canal de control. El video viaja directo desde la compu del local
// hasta acá: no pasa por ningún servidor nuestro.
//
// Si el local lo conecta una tablet, el video no viene en las pistas sino por canales de
// datos (lector.ts). Acá es lo único que cambia: de cada cámara sale un MediaStream.
//
// Sin React a propósito: vive más que los componentes (agrandar una cámara o
// cambiar de vista no la corta) y las pantallas la leen con `suscribir`.
//
// Lo primero que llega es una foto de cada cámara, por el camino de las señales:
// se ve algo en el acto, mientras el video se arma. Y cuando las redes no dejan
// pasar el video directo (pasa con algunos 4G), siguen llegando, una cada tres
// segundos, y el video se sigue intentando por detrás.
// =============================================================================

import type { CamaraHallada, CandidatoIce, Calidad, ControlDelPuente, ControlDelVisor, EstadoDeCamara, PosicionGuardada, SenalDelPuente, SenalDelVisor } from '../protocolo'
import { PREFIJO_CANAL } from '../cuadros'
import { decodificarFoto, puedeDescomprimir } from './foto'
import { LectorDeVideo } from './lector'

/** Por dónde se ponen de acuerdo los dos lados (en producción, Supabase Realtime). */
export interface Transporte {
  mandar: (m: SenalDelVisor) => void
  /** Lo llama quien recibe del otro lado. */
  alRecibir: ((m: SenalDelPuente) => void) | null
}

export type EstadoConexion =
  | 'conectando' // todavía no hubo video
  | 'conectado'
  | 'reconectando' // hubo, se cortó, vuelve sola
  | 'sin_puente' // la compu del local no contesta
  | 'sin_camino' // contesta, pero las redes no dejan pasar el video

export interface VistaCamara {
  /** Lo que se está viendo de verdad (no lo que se pidió). */
  calidad: Calidad | null
  ancho: number
  alto: number
  estado: EstadoDeCamara | null
  /** Ya se dibujó al menos un cuadro de esta conexión. */
  conImagen: boolean
  /** Cuándo llegó la última foto de respaldo (0 = ninguna). Se dibuja con `fotoDe`. */
  foto: number
  /** Sin señal: cuándo fue la última imagen (ms de reloj), si el puente lo sabe. */
  ultimaImagen: number | null
}

export interface Medicion {
  /** Ida y vuelta hasta el local, en ms. */
  demora: number | null
  /** Por dónde va el video. */
  camino: 'local' | 'directo' | 'intermediario' | null
  kbps: number
  perdida: number
}

export interface FotoConexion {
  estado: EstadoConexion
  camaras: ReadonlyMap<string, VistaCamara>
  oyendo: string | null
  medicion: Medicion
  /** Se está viendo de a fotos: el video todavía no pasa. */
  deAFotos: boolean
}

export interface BusquedaEnElLocal {
  lista: CamaraHallada[]
  fin: boolean
  /** La Mac de ese local no deja que el programa mire su red. */
  sinPermiso: boolean
}

const VISTA_NUEVA: VistaCamara = { calidad: null, ancho: 0, alto: 0, estado: null, conImagen: false, foto: 0, ultimaImagen: null }
const SIN_MEDICION: Medicion = { demora: null, camino: null, kbps: 0, perdida: 0 }

const ESPERA_RESPUESTA_MS = 5000
const ESPERA_VIDEO_MS = 14_000
const TOLERANCIA_CORTE_MS = 2500
const REINTENTOS_MS = [200, 1500, 4000, 8000, 15_000]
const TANDA_ICE_MS = 70
/** Contestó y todavía no hay video: mientras se sigue probando, fotos. */
const PACIENCIA_FOTOS_MS = 5000
const ENTRE_FOTOS_MS = 3000
/**
 * Mediciones seguidas (una cada 2 s) sin un byte nuevo para dar la conexión por
 * muda. Una cámara manda varios cuadros por segundo: cuatro segundos sin nada de
 * ninguna es que del otro lado no hay nadie, y ICE tarda más en darse cuenta.
 */
const MEDICIONES_MUDAS = 2

const id = () => Math.random().toString(36).slice(2, 12)

export type MotivoGiro = 'sin_giro' | 'credenciales' | 'sin_respuesta'

export interface RespuestaPosiciones { lista: PosicionGuardada[]; error?: string }

export class ConexionLocal {
  private readonly ids: readonly string[]
  private readonly transporte: Transporte
  private readonly iceServers: () => RTCIceServer[]
  private readonly oyentes = new Set<() => void>()
  private foto: FotoConexion
  private pc: RTCPeerConnection | null = null
  private control: RTCDataChannel | null = null
  private n = ''
  private streams = new Map<string, MediaStream>()
  private lectores = new Map<string, LectorDeVideo>()
  private audio: MediaStream | null = null
  private pedidas = new Map<string, Calidad | null>()
  private cerrada = false
  private intento = 0
  private huboRespuesta = false
  /** Falló y está dejando pasar un rato para volver a probar. */
  private enEspera = false
  private reloj: ReturnType<typeof setTimeout> | null = null
  private corte: ReturnType<typeof setTimeout> | null = null
  private medidor: ReturnType<typeof setInterval> | null = null
  private iceSalida: CandidatoIce[] = []
  private relojIce: ReturnType<typeof setTimeout> | null = null
  private iceAdelantado: CandidatoIce[] = []
  private anterior = { bytes: 0, t: 0, recibidos: 0, perdidos: 0 }
  private mudas = 0
  private esperaPosiciones = new Map<string, (r: { lista: PosicionGuardada[]; error?: string }) => void>()
  private fotos = new Map<string, ImageBitmap>()
  private relojFotos: ReturnType<typeof setInterval> | null = null
  private arranqueFotos: ReturnType<typeof setTimeout> | null = null
  private alBuscar: ((b: BusquedaEnElLocal) => void) | null = null
  private pausada = false
  private readonly oyentesGiro = new Set<(c: string, motivo: MotivoGiro) => void>()
  /** El puente no contesta: puede haberse reiniciado y no saber de esta sesión. */
  alPerderPuente: (() => void) | null = null

  constructor(op: { camaras: readonly string[]; transporte: Transporte; iceServers: () => RTCIceServer[] }) {
    this.ids = op.camaras
    this.transporte = op.transporte
    this.iceServers = op.iceServers
    this.foto = {
      estado: 'conectando',
      camaras: new Map(op.camaras.map((c) => [c, VISTA_NUEVA])),
      oyendo: null,
      medicion: SIN_MEDICION,
      deAFotos: false,
    }
    op.transporte.alRecibir = (m) => void this.llego(m)
  }

  // ── Para las pantallas ────────────────────────────────────────────────────

  suscribir = (f: () => void): (() => void) => {
    this.oyentes.add(f)
    return () => this.oyentes.delete(f)
  }
  leer = (): FotoConexion => this.foto

  /** Avisa cuando un giro no anduvo (los que andan se ven). */
  alFallarGiro(f: (c: string, motivo: MotivoGiro) => void): () => void {
    this.oyentesGiro.add(f)
    return () => this.oyentesGiro.delete(f)
  }

  /** El stream de una cámara. Cambia de objeto con cada conexión, y al saber que del otro lado hay una tablet. */
  stream(c: string): MediaStream | null {
    return this.streams.get(c) ?? null
  }
  streamDeAudio(): MediaStream | null {
    return this.audio
  }

  /** Qué calidad hace falta de cada cámara (null = no se está viendo). */
  ver(c: string, q: Calidad | null): void {
    if (this.pedidas.get(c) === q) return
    this.pedidas.set(c, q)
    this.decir({ t: 'ver', c, q })
  }
  mover(c: string, x: number, y: number): void {
    this.lectores.get(c)?.apurar()
    this.decir({ t: 'mover', c, x: limitar(x), y: limitar(y) })
  }
  parar(c: string): void {
    this.decir({ t: 'parar', c })
  }
  paso(c: string, x: number, y: number): void {
    this.lectores.get(c)?.apurar()
    this.decir({ t: 'paso', c, x: limitar(x), y: limitar(y) })
  }
  irA(c: string, p: string): void {
    this.decir({ t: 'ir', c, p })
  }
  guardarPosicion(c: string, nombre: string): Promise<RespuestaPosiciones> {
    return this.esperarPosiciones(c, { t: 'guardar', c, nombre })
  }
  olvidarPosicion(c: string, p: string): Promise<RespuestaPosiciones> {
    return this.esperarPosiciones(c, { t: 'olvidar', c, p })
  }
  oir(c: string | null): void {
    this.cambiar({ oyendo: c })
    this.decir({ t: 'oir', c })
  }
  posiciones(c: string): Promise<RespuestaPosiciones> {
    return this.esperarPosiciones(c, { t: 'posiciones', c })
  }

  /** La última foto de respaldo de una cámara, para dibujarla en un <canvas>. */
  fotoDe(c: string): ImageBitmap | null {
    return this.fotos.get(c) ?? null
  }

  /** Busca cámaras en la red de este local. Avisa a medida que aparecen. */
  buscar(alLlegar: (b: BusquedaEnElLocal) => void): () => void {
    this.alBuscar = alLlegar
    this.transporte.mandar({ t: 'buscar' })
    return () => {
      if (this.alBuscar === alLlegar) this.alBuscar = null
    }
  }

  private esperarPosiciones(c: string, pedido: ControlDelVisor): Promise<RespuestaPosiciones> {
    return new Promise((ok) => {
      const reloj = setTimeout(() => terminar({ lista: [], error: 'La cámara no contestó.' }), 8000)
      const terminar = (r: RespuestaPosiciones) => {
        clearTimeout(reloj)
        if (this.esperaPosiciones.get(c) === terminar) this.esperaPosiciones.delete(c)
        ok(r)
      }
      this.esperaPosiciones.set(c, terminar)
      this.decir(pedido)
    })
  }

  /** El <video> dibujó un cuadro: lo avisa quien lo tiene en pantalla. */
  huboImagen(c: string, ancho: number, alto: number): void {
    const v = this.foto.camaras.get(c)
    if (!v || (v.conImagen && v.ancho === ancho && v.alto === alto)) return
    this.cambiarCamara(c, { conImagen: true, ancho, alto })
  }

  // ── Vida ──────────────────────────────────────────────────────────────────

  empezar(): void {
    // Sin cámaras cargadas todavía, la sesión sirve para buscarlas: no hay video que pedir.
    if (this.ids.length > 0) void this.conectar()
  }

  /** La pantalla quedó atrás: se corta el video y se sigue desde donde estaba al volver. */
  pausar(): void {
    if (this.cerrada || this.pausada) return
    this.pausada = true
    if (this.n) this.transporte.mandar({ t: 'chau', n: this.n })
    this.limpiarRelojes()
    this.pararFotos()
    this.soltarPc()
    this.cambiar({ estado: this.streams.size > 0 ? 'reconectando' : 'conectando', medicion: SIN_MEDICION })
  }

  reanudar(): void {
    if (this.cerrada || !this.pausada) return
    this.pausada = false
    this.intento = 0
    this.empezar()
  }

  /** La persona volvió a la pestaña o a tener red: no esperar al próximo reintento. */
  apurar(): void {
    if (this.cerrada || this.pausada || this.foto.estado === 'conectado') return
    this.intento = 0
    this.empezar()
  }

  cerrar(): void {
    this.cerrada = true
    if (this.n) this.transporte.mandar({ t: 'chau', n: this.n })
    this.limpiarRelojes()
    this.pararFotos()
    this.soltarPc()
    this.transporte.alRecibir = null
    this.oyentes.clear()
    for (const f of this.fotos.values()) f.close()
    this.fotos.clear()
  }

  private limpiarRelojes(): void {
    for (const r of [this.reloj, this.corte, this.relojIce]) if (r) clearTimeout(r)
    if (this.medidor) clearInterval(this.medidor)
    this.reloj = this.corte = this.relojIce = null
    this.medidor = null
    if (this.arranqueFotos) clearTimeout(this.arranqueFotos)
    this.arranqueFotos = null
  }

  private soltarPc(): void {
    const pc = this.pc
    this.pc = null
    this.control = null
    for (const l of this.lectores.values()) l.cerrar()
    this.lectores.clear()
    if (!pc) return
    pc.onconnectionstatechange = pc.onicecandidate = pc.ondatachannel = null
    pc.close()
  }

  private async conectar(): Promise<void> {
    if (this.cerrada || this.pausada) return
    this.limpiarRelojes()
    if (this.n) this.transporte.mandar({ t: 'chau', n: this.n })
    // La conexión vieja se cierra, pero su último cuadro queda en pantalla: el
    // <video> recién cambia cuando la nueva tiene algo para mostrar.
    this.soltarPc()
    const n = (this.n = id())
    this.huboRespuesta = false
    this.enEspera = false
    this.iceSalida = []
    this.iceAdelantado = []
    this.anterior = { bytes: 0, t: 0, recibidos: 0, perdidos: 0 }
    this.mudas = 0

    const pc = new RTCPeerConnection({ iceServers: this.iceServers(), bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' })
    this.pc = pc
    const control = pc.createDataChannel('control', { ordered: true })
    this.control = control
    control.onopen = () => {
      for (const [c, q] of this.pedidas) if (q) this.decir({ t: 'ver', c, q })
      if (this.foto.oyendo) this.decir({ t: 'oir', c: this.foto.oyendo })
    }
    control.onmessage = (e) => this.llegoControl(e.data)

    const nuevos = new Map<string, MediaStream>()
    for (const c of this.ids) nuevos.set(c, new MediaStream([pc.addTransceiver('video', { direction: 'recvonly' }).receiver.track]))
    const audio = new MediaStream([pc.addTransceiver('audio', { direction: 'recvonly' }).receiver.track])

    // Los abre una tablet, uno por cámara: el video viene por ahí y no por las pistas.
    pc.ondatachannel = (e) => {
      const c = e.channel.label.slice(PREFIJO_CANAL.length)
      if (this.pc !== pc || !e.channel.label.startsWith(PREFIJO_CANAL) || !this.ids.includes(c) || !puedeDescomprimir()) return
      const l = new LectorDeVideo(e.channel, () => this.decir({ t: 'refrescar', c }))
      this.lectores.get(c)?.cerrar()
      this.lectores.set(c, l)
      nuevos.set(c, l.stream)
      this.cambiarCamara(c, { conImagen: false })
    }

    pc.onicecandidate = (e) => {
      if (!e.candidate?.candidate || this.n !== n) return
      const { candidate, sdpMid, sdpMLineIndex } = e.candidate
      this.iceSalida.push({ candidate, sdpMid, sdpMLineIndex })
      this.relojIce ??= setTimeout(() => {
        this.relojIce = null
        const c = this.iceSalida
        this.iceSalida = []
        if (c.length && this.n === n && !this.cerrada) this.transporte.mandar({ t: 'ice', n, c })
      }, TANDA_ICE_MS)
    }
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return
      switch (pc.connectionState) {
        case 'connected':
          if (this.corte) clearTimeout(this.corte)
          if (this.reloj) clearTimeout(this.reloj)
          this.corte = this.reloj = null
          this.intento = 0
          this.streams = nuevos
          this.audio = audio
          this.pararFotos()
          this.cambiar({ estado: 'conectado' })
          this.medidor ??= setInterval(() => void this.medir(), 2000)
          void this.medir()
          break
        case 'disconnected':
          this.corte ??= setTimeout(() => this.reintentar(), TOLERANCIA_CORTE_MS)
          break
        case 'failed':
        case 'closed':
          this.reintentar()
      }
    }

    try {
      const oferta = await pc.createOffer()
      if (this.pc !== pc) return
      await pc.setLocalDescription(oferta)
      if (this.pc !== pc || !oferta.sdp) return
      this.transporte.mandar({ t: 'oferta', n, sdp: oferta.sdp, camaras: [...this.ids] })
    } catch {
      return this.reintentar()
    }
    this.reloj = setTimeout(() => {
      if (!this.huboRespuesta) return this.reintentar()
      // Contestó: se le da un rato más para encontrar el camino.
      this.reloj = setTimeout(() => this.reintentar(), ESPERA_VIDEO_MS - ESPERA_RESPUESTA_MS)
    }, ESPERA_RESPUESTA_MS)
  }

  private reintentar(): void {
    if (this.cerrada || this.pausada) return
    const huboVideo = this.streams.size > 0
    this.limpiarRelojes()
    const espera = REINTENTOS_MS[Math.min(this.intento, REINTENTOS_MS.length - 1)]
    this.intento++
    // Los primeros intentos no se anuncian como falla: casi siempre es un bache.
    const estado: EstadoConexion = this.intento < 2 ? (huboVideo ? 'reconectando' : 'conectando') : this.huboRespuesta ? 'sin_camino' : 'sin_puente'
    this.cambiar({ estado, medicion: SIN_MEDICION })
    // Una conexión que andaba y se cortó puede ser un puente recién reiniciado,
    // que no sabe de esta sesión: se la vuelve a anunciar sin esperar a fallar.
    if (!this.huboRespuesta || (huboVideo && this.intento === 1)) this.alPerderPuente?.()
    if (this.huboRespuesta && this.intento > 1) this.empezarFotos()
    else this.pararFotos()
    this.enEspera = true
    this.reloj = setTimeout(() => void this.conectar(), espera)
  }

  // ── El respaldo: fotos ────────────────────────────────────────────────────

  private pedirFotos(): void {
    const c = [...this.pedidas].flatMap(([id, q]) => (q ? [id] : []))
    if (c.length) this.transporte.mandar({ t: 'fotos', c })
  }

  private empezarFotos(): void {
    if (this.relojFotos || this.cerrada || this.pausada) return
    this.pedirFotos()
    this.relojFotos = setInterval(() => this.pedirFotos(), ENTRE_FOTOS_MS)
    this.cambiar({ deAFotos: true })
  }

  private pararFotos(): void {
    if (this.relojFotos) clearInterval(this.relojFotos)
    this.relojFotos = null
    if (this.foto.deAFotos) this.cambiar({ deAFotos: false })
  }

  private async llegoFoto(m: Extract<SenalDelPuente, { t: 'foto' }>): Promise<void> {
    if (!this.foto.camaras.has(m.c) || this.foto.estado === 'conectado') return
    const imagen = m.d ? await decodificarFoto(m.k, m.d) : null
    if (this.cerrada) return imagen?.close()
    if (!imagen) return
    this.fotos.get(m.c)?.close()
    this.fotos.set(m.c, imagen)
    this.cambiarCamara(m.c, { foto: Date.now(), ancho: imagen.width, alto: imagen.height })
  }

  // ── Lo que llega ──────────────────────────────────────────────────────────

  private async llego(m: SenalDelPuente): Promise<void> {
    if (this.cerrada) return
    if (m.t === 'listo') {
      // La primera imagen, ya: el video tarda un poco más.
      if (this.foto.estado !== 'conectado' && !this.relojFotos && [...this.foto.camaras.values()].every((v) => !v.conImagen && !v.foto)) this.pedirFotos()
      if (this.enEspera) return void this.conectar()
      // El puente recién entró a la sesión: la oferta que se mandó antes se perdió.
      if (!this.huboRespuesta && this.pc?.connectionState !== 'connected') {
        const sdp = this.pc?.localDescription?.sdp
        if (sdp) this.transporte.mandar({ t: 'oferta', n: this.n, sdp, camaras: [...this.ids] })
      }
      return
    }
    if (m.t === 'foto') return this.llegoFoto(m)
    if (m.t === 'halladas') {
      this.alBuscar?.({ lista: m.lista, fin: m.fin, sinPermiso: m.aviso === 'sin_permiso' })
      if (m.fin) this.alBuscar = null
      return
    }
    if (m.n !== this.n || !this.pc) return
    const pc = this.pc
    if (m.t === 'respuesta') {
      if (this.huboRespuesta || pc.signalingState !== 'have-local-offer') return
      this.huboRespuesta = true
      try {
        await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp })
        if (this.pc !== pc) return
        for (const c of this.iceAdelantado) pc.addIceCandidate(c).catch(() => {})
        this.iceAdelantado = []
        this.arranqueFotos ??= setTimeout(() => {
          this.arranqueFotos = null
          if (this.pc === pc && pc.connectionState !== 'connected') this.empezarFotos()
        }, PACIENCIA_FOTOS_MS)
      } catch {
        this.reintentar()
      }
    } else if (m.t === 'ice') {
      if (!pc.remoteDescription) this.iceAdelantado.push(...m.c)
      else for (const c of m.c) pc.addIceCandidate(c).catch(() => {})
    } else if (m.t === 'rechazo') this.reintentar()
  }

  private llegoControl(datos: unknown): void {
    if (typeof datos !== 'string') return
    let m: ControlDelPuente
    try {
      m = JSON.parse(datos) as ControlDelPuente
    } catch {
      return
    }
    if (m.t === 'estado') {
      const camaras = new Map(this.foto.camaras)
      for (const e of m.camaras) {
        const v = camaras.get(e.c)
        if (v) camaras.set(e.c, { ...v, estado: e, ultimaImagen: e.h === undefined ? null : Date.now() - e.h * 1000 })
      }
      this.cambiar({ camaras })
    } else if (m.t === 'calidad') this.cambiarCamara(m.c, { calidad: m.q, ...(m.q ? {} : { conImagen: false }) })
    else if (m.t === 'posiciones') this.esperaPosiciones.get(m.c)?.({ lista: m.lista, error: m.error })
    else if (m.t === 'giro' && !m.ok) for (const f of [...this.oyentesGiro]) f(m.c, m.motivo ?? 'sin_respuesta')
  }

  private decir(m: ControlDelVisor): void {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m))
  }

  // ── Medición ──────────────────────────────────────────────────────────────

  private async medir(): Promise<void> {
    const pc = this.pc
    if (!pc) return
    // «Sigo acá»: sin esto, el puente suelta la conexión a los pocos segundos.
    const ritmos = [...this.lectores.values()].map((l) => l.ritmo())
    const ritmo = ritmos.length ? { colchon: Math.max(...ritmos.map((r) => r.colchon)), tarde: ritmos.reduce((n, r) => n + r.tarde, 0) } : {}
    this.decir({ t: 'latido', n: Math.round(performance.now()), ...ritmo })
    const informe = await pc.getStats().catch(() => null)
    if (!informe || this.pc !== pc) return
    let bytes = 0
    let recibidos = 0
    let perdidos = 0
    let par: (RTCStats & Record<string, unknown>) | null = null
    let elegido: string | null = null
    informe.forEach((r: RTCStats & Record<string, unknown>) => {
      if (r.type === 'inbound-rtp') {
        bytes += Number(r.bytesReceived ?? 0)
        recibidos += Number(r.packetsReceived ?? 0)
        perdidos += Number(r.packetsLost ?? 0)
      } else if (r.type === 'data-channel' && String(r.label).startsWith(PREFIJO_CANAL)) bytes += Number(r.bytesReceived ?? 0)
      else if (r.type === 'transport' && typeof r.selectedCandidatePairId === 'string') elegido = r.selectedCandidatePairId
    })
    informe.forEach((r: RTCStats & Record<string, unknown>) => {
      if (r.type === 'candidate-pair' && (r.id === elegido || (!elegido && r.nominated === true && r.state === 'succeeded'))) par = r
    })
    const t = performance.now()
    const a = this.anterior
    const dt = t - a.t
    const llegaron = recibidos - a.recibidos
    const faltaron = Math.max(0, perdidos - a.perdidos)
    // Una tablet no pierde paquetes: si la conexión no alcanza, saltea. Vale como pérdida.
    const huecos = [...this.lectores.values()].reduce((s, l) => s + l.cuantosHuecos(), 0)
    const p = par as (RTCStats & Record<string, unknown>) | null
    const tipo = (clave: 'localCandidateId' | 'remoteCandidateId') => {
      const c = p ? informe.get(String(p[clave])) : null
      return c ? String(c.candidateType) : null
    }
    const tipos = [tipo('localCandidateId'), tipo('remoteCandidateId')]
    this.cambiar({
      medicion: {
        demora: p && typeof p.currentRoundTripTime === 'number' ? Math.round(p.currentRoundTripTime * 1000) : null,
        camino: !p ? null : tipos.includes('relay') ? 'intermediario' : tipos.every((x) => x === 'host' || x === 'prflx') ? 'local' : 'directo',
        kbps: a.t ? Math.max(0, Math.round(((bytes - a.bytes) * 8) / dt)) : 0,
        perdida: huecos > 0 ? 0.1 : a.t && llegaron + faltaron > 0 ? faltaron / (llegaron + faltaron) : 0,
      },
    })
    // Conectado y con cámaras en vivo, pero no llega nada: el otro lado se colgó.
    const deberiaLlegar = [...this.pedidas].some(([c, q]) => q !== null && this.foto.camaras.get(c)?.estado?.e === 'en_vivo')
    this.mudas = a.t && deberiaLlegar && bytes === a.bytes ? this.mudas + 1 : 0
    this.anterior = { bytes, t, recibidos, perdidos }
    if (this.mudas >= MEDICIONES_MUDAS) {
      this.mudas = 0
      this.reintentar()
    }
  }

  // ── Estado ────────────────────────────────────────────────────────────────

  private cambiarCamara(c: string, cambios: Partial<VistaCamara>): void {
    const v = this.foto.camaras.get(c)
    if (!v) return
    const camaras = new Map(this.foto.camaras)
    camaras.set(c, { ...v, ...cambios })
    this.cambiar({ camaras })
  }

  private cambiar(c: Partial<FotoConexion>): void {
    this.foto = { ...this.foto, ...c }
    for (const f of [...this.oyentes]) f()
  }
}

const limitar = (v: number) => Math.max(-1, Math.min(1, Math.round(v * 100) / 100))
