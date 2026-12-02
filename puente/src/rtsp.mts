// =============================================================================
// Cliente RTSP: pide el video a la cámara por la red del local.
//
// Sólo lo que hace falta para una cámara IP: RTP intercalado sobre TCP (el wifi
// de 2,4 GHz pierde paquetes y por UDP se vería), Digest o Basic, y una conexión
// por stream. No decodifica nada: entrega los paquetes RTP como llegan.
//
// Tolerante a propósito. Las cámaras de la familia TP-Link (Tapo, Mercusys)
// mandan en el SDP una pista «application/TP-LINK» que no es de nadie, controles
// relativos o absolutos según el modelo, y a veces respuestas pegadas a los
// datos. Todo eso se saltea; lo que no se entiende se dice con palabras que
// sirven para arreglarlo (`ErrorCamara.codigo`).
// =============================================================================

import { createHash, randomBytes } from 'node:crypto'
import net from 'node:net'

export type CodigoErrorCamara =
  | 'sin_respuesta' // nadie contesta en esa dirección
  | 'rechazada' // la dirección existe pero el puerto está cerrado
  | 'credenciales' // usuario o clave de la cuenta de la cámara
  | 'sin_video' // contesta pero no ofrece ese stream
  | 'codec' // manda H.265 u otro que el navegador no reproduce
  | 'ocupada' // llegó a su tope de conexiones
  | 'protocolo' // contestó algo que no entendemos
  | 'cortada' // estaba andando y se cortó

export class ErrorCamara extends Error {
  readonly codigo: CodigoErrorCamara
  constructor(codigo: CodigoErrorCamara, detalle: string) {
    super(detalle)
    this.name = 'ErrorCamara'
    this.codigo = codigo
  }
}

export interface PistaSdp {
  tipo: 'video' | 'audio' | 'otra'
  control: string
  payload: number
  codec: string
  reloj: number
  canales: number
  fmtp: Record<string, string>
}

/** Los campos de `a=fmtp:96 packetization-mode=1; profile-level-id=…`. */
function leerFmtp(texto: string): Record<string, string> {
  const r: Record<string, string> = {}
  for (const parte of texto.split(';')) {
    const i = parte.indexOf('=')
    if (i > 0) r[parte.slice(0, i).trim().toLowerCase()] = parte.slice(i + 1).trim()
  }
  return r
}

/** Los payload de audio que no necesitan `rtpmap` (RFC 3551). */
const PAYLOAD_FIJO: Record<number, [string, number]> = { 0: ['PCMU', 8000], 8: ['PCMA', 8000], 9: ['G722', 8000] }

export function leerSdp(sdp: string): { control: string | null; pistas: PistaSdp[] } {
  const pistas: PistaSdp[] = []
  let control: string | null = null
  let actual: PistaSdp | null = null
  for (const linea of sdp.split(/\r?\n/)) {
    if (linea.startsWith('m=')) {
      const [tipo, , , pt] = linea.slice(2).split(/\s+/)
      const payload = /^\d+$/.test(pt ?? '') ? Number(pt) : -1
      const fijo = PAYLOAD_FIJO[payload]
      actual = {
        tipo: tipo === 'video' || tipo === 'audio' ? tipo : 'otra',
        control: '',
        payload,
        codec: fijo?.[0] ?? '',
        reloj: fijo?.[1] ?? 0,
        canales: 1,
        fmtp: {},
      }
      pistas.push(actual)
    } else if (linea.startsWith('a=control:')) {
      const valor = linea.slice(10).trim()
      if (actual) actual.control = valor
      else control = valor
    } else if (actual && linea.startsWith('a=rtpmap:')) {
      const m = /^a=rtpmap:(\d+)\s+([^/\s]+)\/(\d+)(?:\/(\d+))?/.exec(linea)
      // Sólo el primer payload de la pista: es el que manda la cámara.
      if (m && Number(m[1]) === actual.payload) {
        actual.codec = m[2].toUpperCase()
        actual.reloj = Number(m[3])
        actual.canales = m[4] ? Number(m[4]) : 1
      }
    } else if (actual && linea.startsWith('a=fmtp:')) {
      const m = /^a=fmtp:(\d+)\s+(.*)$/.exec(linea)
      if (m && Number(m[1]) === actual.payload) actual.fmtp = leerFmtp(m[2])
    }
  }
  return { control, pistas }
}

// ── Autenticación ───────────────────────────────────────────────────────────

const hash = (algoritmo: string, texto: string) => createHash(algoritmo).update(texto).digest('hex')

interface Desafio { esquema: 'digest' | 'basic'; campos: Record<string, string> }

function leerDesafios(valores: string[]): Desafio[] {
  return valores.map((v) => {
    const esquema = v.slice(0, 6).toLowerCase() === 'digest' ? 'digest' : 'basic'
    const campos: Record<string, string> = {}
    for (const m of v.matchAll(/([a-z]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/gi)) campos[m[1].toLowerCase()] = m[2] ?? m[3]
    return { esquema, campos }
  })
}

/** Digest antes que Basic; SHA-256 antes que MD5 si la cámara ofrece los dos. */
function elegirDesafio(d: Desafio[]): Desafio | null {
  const puntaje = (x: Desafio) => (x.esquema === 'basic' ? 0 : x.campos.algorithm?.toUpperCase().startsWith('SHA-256') ? 2 : 1)
  return [...d].sort((a, b) => puntaje(b) - puntaje(a))[0] ?? null
}

export function cabeceraAutorizacion(d: Desafio, metodo: string, uri: string, usuario: string, clave: string, nc: number): string {
  if (d.esquema === 'basic') return 'Basic ' + Buffer.from(`${usuario}:${clave}`).toString('base64')
  const { realm = '', nonce = '', opaque, algorithm } = d.campos
  const alg = algorithm?.toUpperCase().startsWith('SHA-256') ? 'sha256' : 'md5'
  const qop = d.campos.qop?.split(',').map((x) => x.trim()).includes('auth') ? 'auth' : null
  const ha1 = hash(alg, `${usuario}:${realm}:${clave}`)
  const ha2 = hash(alg, `${metodo}:${uri}`)
  const partes = [`username="${usuario}"`, `realm="${realm}"`, `nonce="${nonce}"`, `uri="${uri}"`]
  if (qop) {
    const cnonce = randomBytes(8).toString('hex')
    const cuenta = nc.toString(16).padStart(8, '0')
    partes.push(`response="${hash(alg, `${ha1}:${nonce}:${cuenta}:${cnonce}:${qop}:${ha2}`)}"`, `qop=${qop}`, `nc=${cuenta}`, `cnonce="${cnonce}"`)
  } else partes.push(`response="${hash(alg, `${ha1}:${nonce}:${ha2}`)}"`)
  if (algorithm) partes.push(`algorithm=${algorithm}`)
  if (opaque !== undefined) partes.push(`opaque="${opaque}"`)
  return 'Digest ' + partes.join(', ')
}

// ── Cliente ─────────────────────────────────────────────────────────────────

export interface OpcionesRtsp {
  host: string
  puerto: number
  ruta: string
  usuario: string
  clave: string
  /** Sin audio no se pide la pista: menos tráfico en el wifi del local. */
  conAudio?: boolean
  /** Cuánto esperar a que conteste cada paso. */
  esperaMs?: number
  /** Sin datos por este tiempo, se da por cortada. */
  silencioMs?: number
  alVideo: (paquete: Buffer) => void
  alAudio?: (paquete: Buffer) => void
  /** Una sola vez, cuando la conexión ya no sirve (después de haber conectado). */
  alCortarse: (motivo: ErrorCamara) => void
}

export interface StreamAbierto {
  video: PistaSdp
  audio: PistaSdp | null
}

interface Respuesta { codigo: number; texto: string; cabeceras: Map<string, string[]>; cuerpo: string }

/** Cuánto puede pesar una respuesta sin terminar: más que esto no es RTSP. */
const TOPE_PENDIENTE = 256 * 1024

export class ClienteRtsp {
  private readonly op: OpcionesRtsp
  private readonly url: string
  private socket: net.Socket | null = null
  private pendiente: Buffer[] = []
  private largo = 0
  private cseq = 0
  private nc = 0
  private desafio: Desafio | null = null
  private sesion: string | null = null
  private esperando: { resolver: (r: Respuesta) => void; rechazar: (e: Error) => void; cseq: number } | null = null
  private latido: NodeJS.Timeout | null = null
  private vigia: NodeJS.Timeout | null = null
  private ultimoDato = 0
  private canalVideo = -1
  private canalAudio = -1
  private andando = false
  private cerrado = false

  constructor(op: OpcionesRtsp) {
    this.op = op
    const ruta = op.ruta.startsWith('/') ? op.ruta : `/${op.ruta}`
    this.url = `rtsp://${op.host}:${op.puerto}${ruta}`
  }

  /** Conecta, negocia y empieza a recibir. Si algo falla, tira `ErrorCamara` y no queda nada abierto. */
  async abrir(): Promise<StreamAbierto> {
    try {
      await this.conectar()
      await this.pedir('OPTIONS', this.url)
      const desc = await this.pedirAutenticado('DESCRIBE', this.url, { Accept: 'application/sdp' })
      const { pistas } = leerSdp(desc.cuerpo)
      const video = pistas.find((p) => p.tipo === 'video')
      if (!video) throw new ErrorCamara('sin_video', 'La cámara contestó, pero no ofrece video en esa ruta.')
      if (video.codec !== 'H264') {
        throw new ErrorCamara('codec', `La cámara manda ${video.codec || 'un formato desconocido'} y el navegador necesita H.264.`)
      }
      const base = this.baseDeControl(desc)
      const audio = this.op.conAudio ? (pistas.find((p) => p.tipo === 'audio' && (p.codec === 'PCMA' || p.codec === 'PCMU')) ?? null) : null

      this.canalVideo = await this.preparar(base, video, 0)
      if (audio) {
        try {
          this.canalAudio = await this.preparar(base, audio, 2)
        } catch (e) {
          // Sin audio se puede mirar igual: no vale la pena perder el video por eso.
          if (!(e instanceof ErrorCamara) || e.codigo === 'sin_respuesta' || e.codigo === 'cortada') throw e
        }
      }
      await this.pedirAutenticado('PLAY', base, { Range: 'npt=0.000-' })
      this.andando = true
      this.ultimoDato = Date.now()
      this.vigilar()
      return { video, audio: this.canalAudio >= 0 ? audio : null }
    } catch (e) {
      this.cerrar()
      throw e
    }
  }

  /** Corta sin avisar a `alCortarse` (lo pidió el puente). */
  cerrar(): void {
    if (this.cerrado) return
    this.cerrado = true
    if (this.latido) clearInterval(this.latido)
    if (this.vigia) clearInterval(this.vigia)
    this.esperando?.rechazar(new ErrorCamara('cortada', 'Se cerró la conexión.'))
    this.esperando = null
    const s = this.socket
    this.socket = null
    this.pendiente = []
    this.largo = 0
    if (!s || s.destroyed) return
    if (this.sesion) {
      // TEARDOWN de cortesía: libera el cupo de la cámara enseguida.
      s.write(this.armar('TEARDOWN', this.url, {}))
      s.end()
      setTimeout(() => s.destroy(), 500).unref()
    } else s.destroy()
  }

  // ── Conexión ──────────────────────────────────────────────────────────────

  private conectar(): Promise<void> {
    const espera = this.op.esperaMs ?? 6000
    return new Promise((ok, mal) => {
      const s = net.connect({ host: this.op.host, port: this.op.puerto })
      this.socket = s
      s.setNoDelay(true)
      s.setKeepAlive(true, 15_000)
      const reloj = setTimeout(() => {
        s.destroy()
        mal(new ErrorCamara('sin_respuesta', `Nadie contesta en ${this.op.host}:${this.op.puerto}.`))
      }, espera)
      let conectado = false
      s.once('connect', () => {
        conectado = true
        clearTimeout(reloj)
        ok()
      })
      s.on('data', (d) => this.recibir(d as Buffer))
      s.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(reloj)
        if (!conectado) {
          mal(
            e.code === 'ECONNREFUSED'
              ? new ErrorCamara('rechazada', `${this.op.host} existe, pero el puerto ${this.op.puerto} está cerrado.`)
              : new ErrorCamara('sin_respuesta', `No se pudo llegar a ${this.op.host}:${this.op.puerto} (${e.code ?? e.message}).`),
          )
        } else this.seCorto(new ErrorCamara('cortada', `Se cortó la conexión (${e.code ?? e.message}).`))
      })
      s.on('close', () => {
        clearTimeout(reloj)
        if (conectado) this.seCorto(new ErrorCamara('cortada', 'La cámara cerró la conexión.'))
      })
    })
  }

  private seCorto(motivo: ErrorCamara): void {
    if (this.cerrado) return
    const avisar = this.andando
    this.esperando?.rechazar(motivo)
    this.esperando = null
    this.sesion = null
    this.cerrar()
    if (avisar) this.op.alCortarse(motivo)
  }

  private vigilar(): void {
    const silencio = this.op.silencioMs ?? 10_000
    this.vigia = setInterval(() => {
      if (Date.now() - this.ultimoDato > silencio) {
        this.seCorto(new ErrorCamara('cortada', `La cámara dejó de mandar video hace ${Math.round(silencio / 1000)} s.`))
      }
    }, 1000)
  }

  // ── Pedidos ───────────────────────────────────────────────────────────────

  private armar(metodo: string, uri: string, extra: Record<string, string>): string {
    const l = [`${metodo} ${uri} RTSP/1.0`, `CSeq: ${++this.cseq}`, 'User-Agent: MonacoPuente']
    if (this.desafio) l.push(`Authorization: ${cabeceraAutorizacion(this.desafio, metodo, uri, this.op.usuario, this.op.clave, ++this.nc)}`)
    if (this.sesion) l.push(`Session: ${this.sesion}`)
    for (const [k, v] of Object.entries(extra)) l.push(`${k}: ${v}`)
    return l.join('\r\n') + '\r\n\r\n'
  }

  private pedir(metodo: string, uri: string, extra: Record<string, string> = {}): Promise<Respuesta> {
    const s = this.socket
    if (!s || s.destroyed) return Promise.reject(new ErrorCamara('cortada', 'La conexión ya estaba cerrada.'))
    const espera = this.op.esperaMs ?? 6000
    return new Promise((ok, mal) => {
      const texto = this.armar(metodo, uri, extra)
      const reloj = setTimeout(() => {
        this.esperando = null
        mal(new ErrorCamara('sin_respuesta', `La cámara no contestó a ${metodo}.`))
      }, espera)
      this.esperando = {
        cseq: this.cseq,
        resolver: (r) => {
          clearTimeout(reloj)
          ok(r)
        },
        rechazar: (e) => {
          clearTimeout(reloj)
          mal(e)
        },
      }
      s.write(texto)
    })
  }

  private async pedirAutenticado(metodo: string, uri: string, extra: Record<string, string> = {}): Promise<Respuesta> {
    let r = await this.pedir(metodo, uri, extra)
    if (r.codigo === 401) {
      const ofrecidos = leerDesafios(r.cabeceras.get('www-authenticate') ?? [])
      const elegido = elegirDesafio(ofrecidos)
      // Un 401 con otro nonce sobre una sesión andando es un nonce vencido: se reintenta una vez.
      if (elegido) {
        this.desafio = elegido
        r = await this.pedir(metodo, uri, extra)
      }
      if (r.codigo === 401) throw new ErrorCamara('credenciales', 'La cámara rechazó el usuario o la clave.')
    }
    if (r.codigo === 403) throw new ErrorCamara('credenciales', 'La cámara no autoriza a esa cuenta.')
    if (r.codigo === 404) throw new ErrorCamara('sin_video', 'La cámara no tiene video en esa ruta.')
    if (r.codigo === 453 || r.codigo === 503) throw new ErrorCamara('ocupada', 'La cámara ya tiene demasiadas conexiones de video.')
    if (r.codigo < 200 || r.codigo >= 300) throw new ErrorCamara('protocolo', `La cámara contestó «${r.codigo} ${r.texto}» a ${metodo}.`)
    return r
  }

  private baseDeControl(desc: Respuesta): string {
    const b = desc.cabeceras.get('content-base')?.[0] ?? desc.cabeceras.get('content-location')?.[0]
    if (!b) return this.url
    // La cámara puede anunciar otra dirección (la de adentro de su red): manda la que sí contestó.
    try {
      const u = new URL(b.replace(/^rtsp:/i, 'http:'))
      return `rtsp://${this.op.host}:${this.op.puerto}${u.pathname}${u.search}`
    } catch {
      return this.url
    }
  }

  private async preparar(base: string, pista: PistaSdp, canal: number): Promise<number> {
    const c = pista.control
    const uri = /^rtsp:\/\//i.test(c) ? c : !c || c === '*' ? base : `${base.replace(/\/$/, '')}/${c.replace(/^\//, '')}`
    const r = await this.pedirAutenticado('SETUP', uri, { Transport: `RTP/AVP/TCP;unicast;interleaved=${canal}-${canal + 1}` })
    const s = r.cabeceras.get('session')?.[0]
    if (s) {
      this.sesion = s.split(';')[0].trim()
      const t = /timeout=(\d+)/i.exec(s)
      this.latir(t ? Number(t[1]) : 60)
    }
    const m = /interleaved=(\d+)/i.exec(r.cabeceras.get('transport')?.[0] ?? '')
    return m ? Number(m[1]) : canal
  }

  /** Sin un pedido de vez en cuando, la cámara da por terminada la sesión. */
  private latir(limiteSegundos: number): void {
    if (this.latido) clearInterval(this.latido)
    const cada = Math.max(5, Math.min(25, limiteSegundos / 2)) * 1000
    this.latido = setInterval(() => {
      const s = this.socket
      // Sin esperar la respuesta: si la cámara murió, lo dice el vigía del video.
      if (s && !s.destroyed && !this.esperando) s.write(this.armar('GET_PARAMETER', this.url, {}))
    }, cada)
  }

  // ── Lo que llega ──────────────────────────────────────────────────────────

  private recibir(d: Buffer): void {
    this.ultimoDato = Date.now()
    this.pendiente.push(d)
    this.largo += d.length
    let b = this.pendiente.length === 1 ? d : Buffer.concat(this.pendiente, this.largo)
    for (;;) {
      if (b.length < 4) break
      if (b[0] === 0x24) {
        const n = b.readUInt16BE(2)
        if (b.length < 4 + n) break
        const canal = b[1]
        // `subarray` comparte memoria con el buffer de red; quien lo guarde, copia.
        if (canal === this.canalVideo) this.op.alVideo(b.subarray(4, 4 + n))
        else if (canal === this.canalAudio) this.op.alAudio?.(b.subarray(4, 4 + n))
        if (this.cerrado) return
        b = b.subarray(4 + n)
        continue
      }
      const fin = b.indexOf('\r\n\r\n')
      if (fin < 0) {
        if (b.length > TOPE_PENDIENTE) return this.seCorto(new ErrorCamara('protocolo', 'La cámara mandó algo que no es RTSP.'))
        break
      }
      const lineas = b.subarray(0, fin).toString('latin1').split('\r\n')
      const cabeceras = new Map<string, string[]>()
      for (const l of lineas.slice(1)) {
        const i = l.indexOf(':')
        if (i < 0) continue
        const k = l.slice(0, i).trim().toLowerCase()
        cabeceras.set(k, [...(cabeceras.get(k) ?? []), l.slice(i + 1).trim()])
      }
      const n = Number(cabeceras.get('content-length')?.[0] ?? 0)
      if (b.length < fin + 4 + n) break
      const cuerpo = b.subarray(fin + 4, fin + 4 + n).toString()
      b = b.subarray(fin + 4 + n)
      const m = /^RTSP\/\d\.\d\s+(\d+)\s*(.*)$/.exec(lineas[0])
      if (m) this.llegoRespuesta({ codigo: Number(m[1]), texto: m[2], cabeceras, cuerpo })
      else if (!/^[A-Z_]+ \S+ RTSP/.test(lineas[0])) return this.seCorto(new ErrorCamara('protocolo', 'La cámara mandó algo que no es RTSP.'))
      // Un pedido de la cámara (algunas mandan OPTIONS): no hace falta contestar.
      if (this.cerrado) return
    }
    this.pendiente = b.length ? [b] : []
    this.largo = b.length
  }

  private llegoRespuesta(r: Respuesta): void {
    const e = this.esperando
    if (!e) return // la del latido
    const cseq = Number(r.cabeceras.get('cseq')?.[0] ?? e.cseq)
    if (cseq !== e.cseq) return
    this.esperando = null
    e.resolver(r)
  }
}
