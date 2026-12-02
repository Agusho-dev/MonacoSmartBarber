// =============================================================================
// Un espectador = un navegador mirando este local. Una sola conexión WebRTC por
// la que van todas sus cámaras, el sonido de una y el canal de control.
//
// El navegador ofrece y el puente contesta. Las direcciones (candidatos ICE) van
// y vienen a medida que aparecen, sin esperar a tenerlas todas: así conecta en
// menos de un segundo.
// =============================================================================

import {
  RTCPeerConnection,
  RTCRtpCodecParameters,
  RTCIceCandidate,
  useAbsSendTime,
  useH264,
  useSdesMid,
  type RTCDataChannel,
  type RTCIceServer,
} from 'werift'
import type { Camara } from './camara.mts'
import { SalidaAudio, SalidaVideo } from './salida.mts'
import { leerControlDelVisor, type CandidatoIce, type ControlDelPuente, type EstadoDeCamara, type SenalDelPuente } from '../../src/lib/monitoreo/protocolo.ts'

// ── La oferta: un solo H.264 por pista ──────────────────────────────────────

/**
 * El navegador ofrece varias versiones de H.264 (y VP8, VP9, AV1…). Se deja una:
 * la del perfil que manda la cámara si está, para que el decodificador del equipo
 * se prepare para lo que va a recibir.
 */
export function elegirH264(sdp: string, perfilCamara: number): string {
  const lineas = sdp.split(/\r?\n/)
  const secciones: string[][] = [[]]
  for (const l of lineas) {
    if (l.startsWith('m=')) secciones.push([])
    secciones[secciones.length - 1].push(l)
  }
  return secciones
    .map((s) => {
      if (!s[0]?.startsWith('m=video')) return s.join('\r\n')
      const candidatos = s.flatMap((l) => {
        const m = /^a=rtpmap:(\d+) H264\/90000/i.exec(l)
        if (!m) return []
        const fmtp = s.find((x) => x.startsWith(`a=fmtp:${m[1]} `)) ?? ''
        if (!/packetization-mode=1/.test(fmtp)) return []
        const perfil = parseInt(/profile-level-id=([0-9a-f]{2})/i.exec(fmtp)?.[1] ?? '42', 16)
        return [{ pt: m[1], perfil }]
      })
      if (candidatos.length === 0) return s.join('\r\n')
      const preferencia = [perfilCamara, 100, 77, 66]
      const puntaje = (p: number) => (preferencia.indexOf(p) + 1 || 99)
      const { pt } = [...candidatos].sort((a, b) => puntaje(a.perfil) - puntaje(b.perfil))[0]
      return s
        .filter((l) => {
          const m = /^a=(?:rtpmap|fmtp|rtcp-fb):(\d+)/.exec(l)
          return !m || m[1] === pt
        })
        .map((l, i) => (i === 0 ? l.replace(/^(m=video \S+ \S+).*$/, `$1 ${pt}`) : l))
        .join('\r\n')
    })
    .join('\r\n')
}

// ── El espectador ───────────────────────────────────────────────────────────

export interface PermisosDelEspectador { mover: boolean; oir: boolean }

export interface OpcionesEspectador {
  n: string
  sdp: string
  /** En el orden de las pistas de video de la oferta. */
  camaras: Camara[]
  permisos: PermisosDelEspectador
  iceServers: RTCIceServer[]
  mandar: (m: SenalDelPuente) => void
  alCerrar: () => void
}

/** Lo que usa el puente de un espectador. En una tablet lo cumple tablet/espectador.mts. */
export interface ContratoEspectador {
  readonly n: string
  readonly ids: string[]
  readonly callado: number
  negociar: () => Promise<void>
  recibirIce: (lista: CandidatoIce[]) => void
  cambiarPermisos: (p: PermisosDelEspectador) => void
  avisarEstado: () => void
  cerrar: () => void
  /** Cómo le va (sólo una tablet): viaja en el latido, para diagnosticar a distancia. */
  salud?: () => Record<string, string | number>
}

/** Sin conectar en este tiempo, se abandona (el navegador reintenta). */
const LIMITE_PARA_CONECTAR_MS = 20_000
/** El navegador late cada 2 s. Callado este rato, se fue sin avisar (ICE tarda 30). */
const CALLADO_MS = 12_000
const TANDA_ICE_MS = 60

export class Espectador implements ContratoEspectador {
  readonly n: string
  conectado = false
  private readonly op: OpcionesEspectador
  private permisos: PermisosDelEspectador
  private readonly pc: RTCPeerConnection
  private readonly videos = new Map<string, SalidaVideo>()
  private audio: SalidaAudio | null = null
  private control: RTCDataChannel | null = null
  private cerrado = false
  private iceSalida: CandidatoIce[] = []
  private relojIce: NodeJS.Timeout | null = null
  private readonly limite: NodeJS.Timeout
  private gracia: NodeJS.Timeout | null = null
  private ultimoSigno = performance.now()
  private readonly vigia: NodeJS.Timeout
  private girando = new Set<string>()
  /** Los que llegan antes de la oferta aplicada. */
  private icePendiente: CandidatoIce[] | null = []

  constructor(op: OpcionesEspectador) {
    this.op = op
    this.permisos = op.permisos
    this.n = op.n
    this.pc = new RTCPeerConnection({
      codecs: {
        video: [useH264()],
        audio: [
          new RTCRtpCodecParameters({ mimeType: 'audio/PCMA', clockRate: 8000, channels: 1, payloadType: 8 }),
          new RTCRtpCodecParameters({ mimeType: 'audio/PCMU', clockRate: 8000, channels: 1, payloadType: 0 }),
        ],
      },
      headerExtensions: { video: [useSdesMid(), useAbsSendTime()], audio: [useSdesMid()] },
      iceServers: op.iceServers,
      bundlePolicy: 'max-bundle',
    })
    this.pc.onIceCandidate.subscribe((c) => {
      if (c?.candidate) this.sumarIce({ candidate: c.candidate, sdpMid: c.sdpMid ?? '0', sdpMLineIndex: c.sdpMLineIndex ?? 0 })
    })
    this.pc.connectionStateChange.subscribe((e) => this.cambioEstado(e))
    this.pc.onDataChannel.subscribe((canal) => this.abrirControl(canal))
    this.limite = setTimeout(() => {
      if (!this.conectado) this.cerrar()
    }, LIMITE_PARA_CONECTAR_MS)
    this.vigia = setInterval(() => {
      if (this.conectado && this.callado > CALLADO_MS) this.cerrar()
    }, 3000)
  }

  get ids(): string[] {
    return this.op.camaras.map((c) => c.id)
  }

  /** Le dieron o le sacaron el permiso de girar mientras miraba. */
  cambiarPermisos(p: PermisosDelEspectador): void {
    if (p.mover === this.permisos.mover && p.oir === this.permisos.oir) return
    this.permisos = p
    if (!p.oir) this.audio?.oir(null)
    this.avisarEstado()
  }

  /** Hace cuánto que no da señales de vida. */
  get callado(): number {
    return performance.now() - this.ultimoSigno
  }

  async negociar(): Promise<void> {
    const perfil = this.op.camaras.find((c) => c.perfilH264)?.perfilH264 ?? 100
    await this.pc.setRemoteDescription({ type: 'offer', sdp: elegirH264(this.op.sdp, perfil) })
    let i = 0
    for (const t of this.pc.getTransceivers()) {
      t.setDirection('sendonly')
      if (t.kind === 'audio') {
        this.audio = new SalidaAudio(t.sender)
        continue
      }
      const camara = this.op.camaras[i++]
      if (!camara) continue
      const salida = new SalidaVideo({
        sender: t.sender,
        fluida: camara.fluida,
        nitida: camara.nitida,
        alCambiar: (q, w, h) => this.decir({ t: 'calidad', c: camara.id, q, w, h }),
      })
      this.videos.set(camara.id, salida)
    }
    const respuesta = await this.pc.createAnswer()
    // Junta direcciones en segundo plano: la respuesta sale ya.
    const listo = this.pc.setLocalDescription(respuesta)
    const pendientes = this.icePendiente ?? []
    this.icePendiente = null
    this.op.mandar({ t: 'respuesta', n: this.n, sdp: this.pc.localDescription?.sdp ?? respuesta.sdp })
    for (const c of pendientes) this.agregarIce(c)
    await listo
  }

  recibirIce(lista: CandidatoIce[]): void {
    if (this.icePendiente) this.icePendiente.push(...lista)
    else for (const c of lista) this.agregarIce(c)
  }

  /** Cambió el estado de alguna cámara: se le avisa al navegador. */
  avisarEstado(): void {
    this.decir({ t: 'estado', camaras: this.op.camaras.map((c) => this.estadoDe(c)) })
  }

  cerrar(): void {
    if (this.cerrado) return
    this.cerrado = true
    clearTimeout(this.limite)
    clearInterval(this.vigia)
    if (this.gracia) clearTimeout(this.gracia)
    if (this.relojIce) clearTimeout(this.relojIce)
    for (const v of this.videos.values()) v.cerrar()
    this.audio?.cerrar()
    // Si se fue con una cámara girando, que no siga girando sola.
    for (const id of this.girando) this.camara(id)?.giro.parar()
    this.pc.close().catch(() => {})
    this.op.alCerrar()
  }

  // ── ICE ───────────────────────────────────────────────────────────────────

  private sumarIce(c: CandidatoIce): void {
    this.iceSalida.push(c)
    this.relojIce ??= setTimeout(() => {
      this.relojIce = null
      const c = this.iceSalida
      this.iceSalida = []
      if (c.length && !this.cerrado) this.op.mandar({ t: 'ice', n: this.n, c })
    }, TANDA_ICE_MS)
  }

  private agregarIce(c: CandidatoIce): void {
    if (this.cerrado || !c.candidate) return
    this.pc.addIceCandidate(new RTCIceCandidate({ candidate: c.candidate, sdpMid: c.sdpMid ?? undefined, sdpMLineIndex: c.sdpMLineIndex ?? undefined })).catch(() => {})
  }

  private cambioEstado(e: string): void {
    if (e === 'connected') {
      if (this.gracia) clearTimeout(this.gracia)
      this.gracia = null
      if (this.conectado) return
      this.conectado = true
      this.ultimoSigno = performance.now()
      clearTimeout(this.limite)
      for (const v of this.videos.values()) v.arrancar()
    } else if (e === 'failed' || e === 'closed') this.cerrar()
    else if (e === 'disconnected' && !this.gracia) {
      // Un bache de red se recupera solo; si no, el navegador arma otra conexión.
      this.gracia = setTimeout(() => this.cerrar(), 15_000)
    }
  }

  // ── Control ───────────────────────────────────────────────────────────────

  private abrirControl(canal: RTCDataChannel): void {
    this.control = canal
    canal.onMessage.subscribe((m) => this.llegoControl(typeof m === 'string' ? m : m.toString()))
    const saludar = () => this.avisarEstado()
    if (canal.readyState === 'open') saludar()
    else canal.stateChanged.subscribe((e) => e === 'open' && saludar())
  }

  private decir(m: ControlDelPuente): void {
    if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m))
  }

  private camara(id: string): Camara | undefined {
    return this.op.camaras.find((c) => c.id === id)
  }

  private estadoDe(c: Camara): EstadoDeCamara {
    const e: EstadoDeCamara = { c: c.id, e: c.estado, g: c.giro.disponible && this.permisos.mover, s: c.conSonido && this.permisos.oir }
    if (c.estado === 'sin_senal') {
      if (c.motivo) e.m = c.motivo
      if (c.hace !== null) e.h = c.hace
    }
    return e
  }

  private llegoControl(texto: string): void {
    this.ultimoSigno = performance.now()
    const m = leerControlDelVisor(texto)
    if (!m) return
    if (m.t === 'latido') return this.decir({ t: 'latido', n: m.n })
    if (m.t === 'oir') {
      const c = m.c ? this.camara(m.c) : undefined
      this.audio?.oir(c && c.conSonido && this.permisos.oir ? c.fluida : null)
      return
    }
    const camara = this.camara(m.c)
    if (!camara || m.t === 'refrescar') return
    if (m.t === 'ver') return this.videos.get(m.c)?.pedir(m.q)

    // De acá para abajo, todo mueve la cámara.
    if (!this.permisos.mover) return this.decir({ t: 'giro', c: m.c, ok: false, motivo: 'sin_giro' })
    switch (m.t) {
      case 'mover':
        this.girando.add(m.c)
        this.contarGiro(m.c, camara.giro.mover(m.x, m.y))
        break
      case 'parar':
        this.girando.delete(m.c)
        camara.giro.parar()
        break
      case 'paso':
        this.contarGiro(m.c, camara.giro.paso(m.x, m.y))
        break
      case 'ir':
        this.contarGiro(m.c, camara.giro.irA(m.p))
        break
      case 'posiciones':
        this.mandarPosiciones(camara)
        break
      case 'guardar':
        this.contarGiro(m.c, camara.giro.guardar(m.nombre).then((r) => (this.mandarPosiciones(camara), r)))
        break
      case 'olvidar':
        this.contarGiro(m.c, camara.giro.olvidar(m.p).then((r) => (this.mandarPosiciones(camara), r)))
        break
    }
  }

  private mandarPosiciones(camara: Camara): void {
    camara.giro.posiciones().then(
      (lista) => this.decir({ t: 'posiciones', c: camara.id, lista }),
      () => this.decir({ t: 'posiciones', c: camara.id, lista: [], error: 'No pudimos leer las posiciones.' }),
    )
  }

  /** Sólo se avisa lo que falla: un giro que anda se ve. */
  private contarGiro(c: string, r: Promise<{ ok: boolean; motivo?: 'sin_giro' | 'credenciales' | 'sin_respuesta' }>): void {
    r.then((x) => {
      if (!x.ok) this.decir({ t: 'giro', c, ok: false, motivo: x.motivo })
    }).catch(() => {})
  }
}
