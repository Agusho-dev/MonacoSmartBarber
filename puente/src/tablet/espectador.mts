// =============================================================================
// Un navegador mirando este local, atendido por una tablet. Lo mismo que hace
// ../espectador.mts en una compu, pero con el WebRTC del propio navegador de Android y
// el video por canales de datos (ver salida.mts).
//
// En la respuesta, las pistas de video que ofreció quien mira quedan sin usar: él se
// entera de que esto es una tablet cuando le aparecen los canales «v1:<cámara>».
// =============================================================================

import { PREFIJO_CANAL } from '../../../src/lib/monitoreo/cuadros.ts'
import { leerControlDelVisor, type CandidatoIce, type ControlDelPuente, type EstadoDeCamara } from '../../../src/lib/monitoreo/protocolo.ts'
import type { Camara } from '../camara.mts'
import type { ContratoEspectador, OpcionesEspectador, PermisosDelEspectador } from '../espectador.mts'
import { SalidaAudio, SalidaVideo } from './salida.mts'

const LIMITE_PARA_CONECTAR_MS = 20_000
const CALLADO_MS = 12_000
const TANDA_ICE_MS = 60

export class Espectador implements ContratoEspectador {
  readonly n: string
  private readonly op: OpcionesEspectador
  private permisos: PermisosDelEspectador
  private readonly pc: RTCPeerConnection
  private readonly videos = new Map<string, SalidaVideo>()
  private audio: SalidaAudio | null = null
  private control: RTCDataChannel | null = null
  private conectado = false
  private cerrado = false
  private iceSalida: CandidatoIce[] = []
  private relojIce: ReturnType<typeof setTimeout> | null = null
  private readonly limite: ReturnType<typeof setTimeout>
  private readonly vigia: ReturnType<typeof setInterval>
  private ultimoSigno = performance.now()
  private girando = new Set<string>()
  private icePendiente: CandidatoIce[] | null = []
  private ritmo = { colchon: 0, tarde: 0 }
  private red = { camino: '?', vuelta: 0 }

  constructor(op: OpcionesEspectador) {
    this.op = op
    this.permisos = op.permisos
    this.n = op.n
    this.pc = new RTCPeerConnection({ iceServers: op.iceServers, bundlePolicy: 'max-bundle' })
    this.pc.onicecandidate = (e) => {
      if (!e.candidate?.candidate) return
      this.iceSalida.push({ candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex })
      this.relojIce ??= setTimeout(() => {
        this.relojIce = null
        const c = this.iceSalida.splice(0)
        if (c.length && !this.cerrado) this.op.mandar({ t: 'ice', n: this.n, c })
      }, TANDA_ICE_MS)
    }
    this.pc.onconnectionstatechange = () => {
      const e = this.pc.connectionState
      if (e === 'connected' && !this.conectado) {
        this.conectado = true
        this.ultimoSigno = performance.now()
        clearTimeout(this.limite)
      } else if (e === 'failed' || e === 'closed') this.cerrar()
    }
    this.pc.ondatachannel = (e) => {
      if (e.channel.label !== 'control') return
      this.control = e.channel
      e.channel.onmessage = (m) => this.llegoControl(m.data)
      e.channel.onopen = () => this.avisarEstado()
      if (e.channel.readyState === 'open') this.avisarEstado()
    }
    this.limite = setTimeout(() => !this.conectado && this.cerrar(), LIMITE_PARA_CONECTAR_MS)
    this.vigia = setInterval(() => {
      if (this.conectado && this.callado > CALLADO_MS) this.cerrar()
      else if (this.conectado) void this.medirRed()
    }, 3000)
  }

  get ids(): string[] {
    return this.op.camaras.map((c) => c.id)
  }

  get callado(): number {
    return performance.now() - this.ultimoSigno
  }

  async negociar(): Promise<void> {
    await this.pc.setRemoteDescription({ type: 'offer', sdp: this.op.sdp })
    for (const t of this.pc.getTransceivers()) {
      if (t.receiver.track.kind !== 'audio') {
        t.direction = 'inactive'
        continue
      }
      // Muda hasta que alguien pida escuchar: la pista se pone después, sin volver a negociar.
      t.direction = 'sendonly'
      this.audio = new SalidaAudio(t.sender)
    }
    for (const camara of this.op.camaras) {
      const canal = this.pc.createDataChannel(PREFIJO_CANAL + camara.id, { ordered: true })
      this.videos.set(camara.id, new SalidaVideo({ canal, fluida: camara.fluida, nitida: camara.nitida, alCambiar: (q, w, h) => this.decir({ t: 'calidad', c: camara.id, q, w, h }) }))
    }
    await this.pc.setLocalDescription(await this.pc.createAnswer())
    this.op.mandar({ t: 'respuesta', n: this.n, sdp: this.pc.localDescription!.sdp })
    for (const c of this.icePendiente ?? []) this.agregarIce(c)
    this.icePendiente = null
  }

  recibirIce(lista: CandidatoIce[]): void {
    if (this.icePendiente) this.icePendiente.push(...lista)
    else for (const c of lista) this.agregarIce(c)
  }

  cambiarPermisos(p: PermisosDelEspectador): void {
    if (p.mover === this.permisos.mover && p.oir === this.permisos.oir) return
    this.permisos = p
    if (!p.oir) this.audio?.oir(null)
    this.avisarEstado()
  }

  avisarEstado(): void {
    this.decir({ t: 'estado', camaras: this.op.camaras.map((c) => this.estadoDe(c)) })
  }

  salud(): Record<string, string | number> {
    const v = [...this.videos.values()].map((x) => x.salud())
    const r = { ...this.red, ...this.ritmo, salteos: v.reduce((n, x) => n + x.salteos, 0), esperaKB: Math.round(Math.max(0, ...v.map((x) => x.espera)) / 1024) }
    this.ritmo.tarde = 0
    return r
  }

  /** Por dónde va el video (la misma red, internet o el intermediario) y cuánto tarda en ir y volver. */
  private async medirRed(): Promise<void> {
    const informe = await this.pc.getStats().catch(() => null)
    informe?.forEach((s: RTCStats & Record<string, unknown>) => {
      if (s.type !== 'candidate-pair' || s.nominated !== true || s.state !== 'succeeded') return
      const tipo = (k: string) => String((informe.get(String(s[k])) as Record<string, unknown> | undefined)?.candidateType ?? '?')
      this.red = { camino: `${tipo('localCandidateId')}-${tipo('remoteCandidateId')}`, vuelta: Math.round(Number(s.currentRoundTripTime ?? 0) * 1000) }
    })
  }

  cerrar(): void {
    if (this.cerrado) return
    this.cerrado = true
    clearTimeout(this.limite)
    clearInterval(this.vigia)
    if (this.relojIce) clearTimeout(this.relojIce)
    for (const v of this.videos.values()) v.cerrar()
    this.audio?.cerrar()
    for (const id of this.girando) this.camara(id)?.giro.parar()
    this.pc.onconnectionstatechange = null
    this.pc.close()
    this.op.alCerrar()
  }

  private agregarIce(c: CandidatoIce): void {
    if (!this.cerrado && c.candidate) this.pc.addIceCandidate({ candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex }).catch(() => {})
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

  private llegoControl(texto: unknown): void {
    this.ultimoSigno = performance.now()
    const m = leerControlDelVisor(texto)
    if (!m) return
    if (m.t === 'latido') {
      this.ritmo = { colchon: m.colchon ?? 0, tarde: this.ritmo.tarde + (m.tarde ?? 0) }
      return this.decir({ t: 'latido', n: m.n })
    }
    if (m.t === 'oir') {
      const c = m.c ? this.camara(m.c) : undefined
      this.audio?.oir(c && c.conSonido && this.permisos.oir ? c.fluida : null)
      return
    }
    const camara = this.camara(m.c)
    if (!camara) return
    if (m.t === 'ver') return this.videos.get(m.c)?.pedir(m.q)
    if (m.t === 'refrescar') return this.videos.get(m.c)?.refrescar()
    if (!this.permisos.mover) return this.decir({ t: 'giro', c: m.c, ok: false, motivo: 'sin_giro' })
    const g = camara.giro
    switch (m.t) {
      case 'mover':
        this.girando.add(m.c)
        return this.contarGiro(m.c, g.mover(m.x, m.y))
      case 'parar':
        this.girando.delete(m.c)
        return void g.parar()
      case 'paso':
        return this.contarGiro(m.c, g.paso(m.x, m.y))
      case 'ir':
        return this.contarGiro(m.c, g.irA(m.p))
      case 'posiciones':
        return this.mandarPosiciones(camara)
      case 'guardar':
        return this.contarGiro(m.c, g.guardar(m.nombre).then((r) => (this.mandarPosiciones(camara), r)))
      case 'olvidar':
        return this.contarGiro(m.c, g.olvidar(m.p).then((r) => (this.mandarPosiciones(camara), r)))
    }
  }

  private mandarPosiciones(camara: Camara): void {
    camara.giro.posiciones().then(
      (lista) => this.decir({ t: 'posiciones', c: camara.id, lista }),
      () => this.decir({ t: 'posiciones', c: camara.id, lista: [], error: 'No pudimos leer las posiciones.' }),
    )
  }

  private contarGiro(c: string, r: Promise<{ ok: boolean; motivo?: 'sin_giro' | 'credenciales' | 'sin_respuesta' }>): void {
    r.then((x) => {
      if (!x.ok) this.decir({ t: 'giro', c, ok: false, motivo: x.motivo })
    }).catch(() => {})
  }
}
