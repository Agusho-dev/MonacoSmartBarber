// =============================================================================
// Una Mercusys MC210 de mentira, para probar el puente sin tener la cámara.
//
// Habla lo mismo que la real (FAQ 1168 de Mercusys y la ficha de la MC210):
//   - RTSP en un puerto propio (la real usa 554) con usuario y clave por Digest:
//     /stream1 (2304×1296, H.264 High, 15 cps) y /stream2 (640×360; la real, 1280×720), con audio
//     G.711 A-law y la pista «application/TP-LINK» que mandan las cámaras de esa
//     familia y que hay que ignorar.
//   - ONVIF (la real usa el 2020) con WS-Security: datos del equipo, perfiles,
//     giro (ContinuousMove, RelativeMove, Stop) y posiciones guardadas.
//   - WS-Discovery, para el buscador de cámaras (a toda la red, sólo con --anunciada).
//
// El giro SE VE: la escena es una foto más grande que el cuadro y el giro mueve
// el recorte. Arriba a la izquierda va la hora con milésimas, para medir demora.
//
//   node pruebas/camara-simulada.mts --escena foto.jpg --rtsp 5541 --onvif 2021 \
//        --nombre "Entrada" --usuario camara --clave 'Clave123!'
//
// Necesita ffmpeg en el PATH. Es una herramienta de desarrollo: no va en el
// paquete que se instala en los locales.
// =============================================================================

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import { parseArgs } from 'node:util'

const { values: op } = parseArgs({
  options: {
    escena: { type: 'string' },
    rtsp: { type: 'string', default: '5541' },
    onvif: { type: 'string', default: '2021' },
    nombre: { type: 'string', default: 'MC210 simulada' },
    usuario: { type: 'string', default: 'camara' },
    clave: { type: 'string', default: 'Clave123!' },
    host: { type: 'string', default: '127.0.0.1' },
    /** Ancho del stream nítido (la real: 2304). Más chico para simular muchas a la vez. */
    ancho: { type: 'string', default: '2304' },
    cps: { type: 'string', default: '15' },
    /** Cada cuántos segundos hay un cuadro clave. */
    clavecada: { type: 'string', default: '3' },
    /** Rechaza ContinuousMove, como hicieron algunos firmwares de la familia. */
    sincontinuo: { type: 'boolean', default: false },
    /** Atiende sólo en --host y no en todas las placas: para probar que cambió de dirección. */
    solo: { type: 'boolean', default: false },
    /** Sin responder al buscador (como una cámara en otra subred). */
    oculta: { type: 'boolean', default: false },
    /** Contesta cuando se pregunta a toda la red. Si en esa red hay un puente de verdad, le aparece como una más. */
    anunciada: { type: 'boolean', default: false },
    mac: { type: 'string', default: 'a8:42:a1:00:00:01' },
  },
})

if (!op.escena) {
  console.error('Falta --escena <foto>')
  process.exit(2)
}

const ANCHO = Math.round(Number(op.ancho) / 16) * 16
const ALTO = Math.round((ANCHO * 9) / 16 / 2) * 2
const CPS = Number(op.cps)
const GOP = Math.max(1, Math.round(CPS * Number(op.clavecada)))
const PUERTO_RTSP = Number(op.rtsp)
const PUERTO_ONVIF = Number(op.onvif)
const log = (...a: unknown[]) => console.log(`[${op.nombre}]`, ...a)

// ── La escena: una foto 1,55 veces más grande que el cuadro, en YUV ──────────

const GRANDE_W = Math.round((ANCHO * 1.55) / 2) * 2
const GRANDE_H = Math.round((ALTO * 1.35) / 2) * 2
const dec = spawnSync(
  'ffmpeg',
  ['-v', 'error', '-i', op.escena, '-vf', `scale=${GRANDE_W}:${GRANDE_H}:force_original_aspect_ratio=increase,crop=${GRANDE_W}:${GRANDE_H}`, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1'],
  { maxBuffer: 256 * 1024 * 1024 },
)
if (dec.status !== 0 || dec.stdout.length !== (GRANDE_W * GRANDE_H * 3) / 2) {
  console.error('No pude leer la escena:', dec.stderr?.toString())
  process.exit(1)
}
const escena = dec.stdout
const planoU = GRANDE_W * GRANDE_H
const planoV = planoU + (GRANDE_W * GRANDE_H) / 4

// ── El giro: posición de −1 a 1 en cada eje ─────────────────────────────────

const giro = { x: 0, y: 0, vx: 0, vy: 0, hasta: 0 }
let posicionesGuardadas: { token: string; nombre: string; x: number; y: number }[] = [
  { token: '1', nombre: 'Sillones', x: -0.8, y: 0.1 },
  { token: '2', nombre: 'Entrada', x: 0.85, y: 0.2 },
]
let destino: { x: number; y: number } | null = null

function avanzarGiro(dt: number) {
  if (destino) {
    const paso = 1.6 * dt
    const dx = destino.x - giro.x
    const dy = destino.y - giro.y
    giro.x += Math.sign(dx) * Math.min(Math.abs(dx), paso)
    giro.y += Math.sign(dy) * Math.min(Math.abs(dy), paso)
    if (Math.abs(dx) < 0.005 && Math.abs(dy) < 0.005) destino = null
    return
  }
  if (giro.hasta && Date.now() > giro.hasta) {
    giro.vx = 0
    giro.vy = 0
    giro.hasta = 0
  }
  giro.x = Math.max(-1, Math.min(1, giro.x + giro.vx * dt))
  giro.y = Math.max(-1, Math.min(1, giro.y + giro.vy * dt))
}

// ── Letras de 5×7 para la hora (para medir la demora a simple vista) ─────────

const LETRAS: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
}

function escribir(cuadro: Buffer, texto: string, x0: number, y0: number, px: number) {
  let x = x0
  for (const c of texto) {
    const f = LETRAS[c] ?? LETRAS[' ']
    for (let r = 0; r < 7; r++)
      for (let k = 0; k < 5; k++) {
        if (f[r][k] !== '1') continue
        for (let dy = 0; dy < px; dy++) {
          const o = (y0 + r * px + dy) * ANCHO + x + k * px
          cuadro.fill(235, o, o + px)
        }
      }
    x += 6 * px
  }
}

const p2 = (n: number, l = 2) => String(n).padStart(l, '0')
function horaConMilesimas(d = new Date()) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${p2(d.getMilliseconds(), 3)}`
}

const cuadro = Buffer.allocUnsafe((ANCHO * ALTO * 3) / 2)
function dibujar(): Buffer {
  const ox = Math.round((((giro.x + 1) / 2) * (GRANDE_W - ANCHO)) / 2) * 2
  // El giro vertical de ONVIF es positivo hacia arriba.
  const oy = Math.round((((1 - giro.y) / 2) * (GRANDE_H - ALTO)) / 2) * 2
  for (let y = 0; y < ALTO; y++) {
    const o = (oy + y) * GRANDE_W + ox
    escena.copy(cuadro, y * ANCHO, o, o + ANCHO)
  }
  const cw = ANCHO / 2
  const ch = ALTO / 2
  const base = ANCHO * ALTO
  for (let y = 0; y < ch; y++) {
    const fila = (oy / 2 + y) * (GRANDE_W / 2) + ox / 2
    escena.copy(cuadro, base + y * cw, planoU + fila, planoU + fila + cw)
    escena.copy(cuadro, base + cw * ch + y * cw, planoV + fila, planoV + fila + cw)
  }
  const px = Math.max(2, Math.round(ANCHO / 480))
  escribir(cuadro, horaConMilesimas(), 12 * px, 10 * px, px)
  // Un punto que barre el borde de abajo: si el video se congela, se nota.
  const barra = Math.floor(((Date.now() % 4000) / 4000) * (ANCHO - 8 * px))
  for (let y = ALTO - 3 * px; y < ALTO; y++) cuadro.fill(200, y * ANCHO + barra, y * ANCHO + barra + 8 * px)
  return cuadro
}

// ── ffmpeg: un solo proceso con los dos streams en RTP hacia puertos locales ──

type Canal = { nombre: 'stream1' | 'stream2'; video: dgram.Socket; audio: dgram.Socket; pv: number; pa: number; sps: Buffer | null; pps: Buffer | null; clientes: Set<Sesion> }

async function abrirUdp(): Promise<[dgram.Socket, number]> {
  const s = dgram.createSocket({ type: 'udp4', recvBufferSize: 8 * 1024 * 1024 })
  await new Promise<void>((ok, mal) => {
    s.once('error', mal)
    s.bind(0, '127.0.0.1', ok)
  })
  return [s, s.address().port]
}

async function abrirCanal(nombre: Canal['nombre']): Promise<Canal> {
  const [video, pv] = await abrirUdp()
  const [audio, pa] = await abrirUdp()
  return { nombre, video, audio, pv, pa, sps: null, pps: null, clientes: new Set() }
}

const canales = { stream1: await abrirCanal('stream1'), stream2: await abrirCanal('stream2') }

const ff: ChildProcess = spawn(
  'ffmpeg',
  [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${ANCHO}x${ALTO}`, '-r', String(CPS), '-i', 'pipe:0',
    '-f', 'lavfi', '-re', '-i', 'anoisesrc=r=8000:a=0.02:c=pink',
    // Nítido (H.264 High a ~1,8 Mbps)
    '-map', '0:v', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'high', '-bf', '0', '-g', String(GOP), '-keyint_min', String(GOP), '-sc_threshold', '0',
    '-b:v', ANCHO > 1500 ? '1800k' : '900k', '-maxrate', ANCHO > 1500 ? '2400k' : '1200k', '-bufsize', '3000k', '-x264-params', 'sliced-threads=0:8x8dct=1:cabac=1',
    '-f', 'rtp', '-payload_type', '96', `rtp://127.0.0.1:${canales.stream1.pv}?pkt_size=1440`,
    '-map', '1:a', '-c:a', 'pcm_alaw', '-ar', '8000', '-ac', '1', '-f', 'rtp', `rtp://127.0.0.1:${canales.stream1.pa}?pkt_size=332`,
    // Fluido (640×360 a ~350 kbps)
    '-map', '0:v', '-vf', 'scale=640:360', '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'high', '-bf', '0', '-g', String(GOP), '-keyint_min', String(GOP), '-sc_threshold', '0',
    '-b:v', '350k', '-maxrate', '500k', '-bufsize', '700k', '-x264-params', 'sliced-threads=0',
    '-f', 'rtp', '-payload_type', '96', `rtp://127.0.0.1:${canales.stream2.pv}?pkt_size=1440`,
    '-map', '1:a', '-c:a', 'pcm_alaw', '-ar', '8000', '-ac', '1', '-f', 'rtp', `rtp://127.0.0.1:${canales.stream2.pa}?pkt_size=332`,
  ],
  { stdio: ['pipe', 'ignore', 'inherit'] },
)
ff.on('exit', (c) => {
  console.error('ffmpeg terminó', c)
  process.exit(1)
})

let anterior = Date.now()
let ocupado = false
setInterval(() => {
  const ahora = Date.now()
  avanzarGiro((ahora - anterior) / 1000)
  anterior = ahora
  if (ocupado) return
  if (!ff.stdin!.write(Buffer.from(dibujar()))) {
    ocupado = true
    ff.stdin!.once('drain', () => (ocupado = false))
  }
}, 1000 / CPS)

// ── RTSP ────────────────────────────────────────────────────────────────────

interface Sesion { socket: net.Socket; canal: Canal | null; video: number | null; audio: number | null; suena: boolean }

for (const c of Object.values(canales)) {
  c.video.on('message', (m) => {
    // Los parámetros (SPS/PPS) para el SDP salen del propio video.
    const tipo = m[12] & 0x1f
    if (tipo === 7) c.sps = Buffer.from(m.subarray(12))
    else if (tipo === 8) c.pps = Buffer.from(m.subarray(12))
    else if (tipo === 24) {
      for (let o = 13; o + 2 < m.length; ) {
        const l = m.readUInt16BE(o)
        const nal = m.subarray(o + 2, o + 2 + l)
        if ((nal[0] & 0x1f) === 7) c.sps = Buffer.from(nal)
        if ((nal[0] & 0x1f) === 8) c.pps = Buffer.from(nal)
        o += 2 + l
      }
    }
    for (const s of c.clientes) mandar(s, s.video, m)
  })
  c.audio.on('message', (m) => {
    for (const s of c.clientes) mandar(s, s.audio, m)
  })
}

function mandar(s: Sesion, canal: number | null, m: Buffer) {
  if (!s.suena || canal === null || s.socket.destroyed) return
  const cab = Buffer.from([0x24, canal, m.length >> 8, m.length & 255])
  s.socket.write(Buffer.concat([cab, m]))
}

const REINO = 'TP-LINK IP-Camera'
const nonce = randomBytes(16).toString('hex')
const md5 = (t: string) => createHash('md5').update(t).digest('hex')

function autorizado(metodo: string, cab: Map<string, string>): boolean {
  const a = cab.get('authorization')
  if (!a?.startsWith('Digest ')) return false
  const campos = Object.fromEntries([...a.slice(7).matchAll(/(\w+)="?([^",]*)"?/g)].map((m) => [m[1], m[2]]))
  const ha1 = md5(`${op.usuario}:${REINO}:${op.clave}`)
  const ha2 = md5(`${metodo}:${campos.uri}`)
  return campos.username === op.usuario && campos.nonce === nonce && campos.response === md5(`${ha1}:${nonce}:${ha2}`)
}

function sdp(c: Canal): string {
  const sprop = c.sps && c.pps ? `; sprop-parameter-sets=${c.sps.toString('base64')},${c.pps.toString('base64')}` : ''
  const perfil = c.sps ? c.sps.subarray(1, 4).toString('hex') : '640028'
  return [
    'v=0', `o=- 14665860 31787219 1 IN IP4 ${op.host}`, 's=Session streamed by "TP-LINK RTSP Server"', 't=0 0', 'a=smart_encoder:virtualIFrame=1',
    'm=application/TP-LINK 0 RTP/AVP smart/1/90000', 'a=rtpmap:95 TP-LINK/90000', 'a=control:track3',
    'm=video 0 RTP/AVP 96', 'c=IN IP4 0.0.0.0', 'b=AS:4096', 'a=range:npt=0-', 'a=control:track1', 'a=rtpmap:96 H264/90000',
    `a=fmtp:96 packetization-mode=1; profile-level-id=${perfil}${sprop}`,
    'm=audio 0 RTP/AVP 8', 'a=rtpmap:8 PCMA/8000', 'a=control:track2', '',
  ].join('\r\n')
}

net
  .createServer((socket) => {
    socket.setNoDelay(true)
    const s: Sesion = { socket, canal: null, video: null, audio: null, suena: false }
    const id = randomBytes(4).toString('hex').toUpperCase()
    let pendiente = Buffer.alloc(0)
    const cerrar = () => {
      s.canal?.clientes.delete(s)
      s.suena = false
    }
    socket.on('close', cerrar)
    socket.on('error', cerrar)
    socket.on('data', (d) => {
      pendiente = Buffer.concat([pendiente, d as Buffer])
      for (;;) {
        // El RTCP que manda el cliente viaja intercalado: se saltea.
        if (pendiente[0] === 0x24) {
          if (pendiente.length < 4 || pendiente.length < 4 + pendiente.readUInt16BE(2)) return
          pendiente = pendiente.subarray(4 + pendiente.readUInt16BE(2))
          continue
        }
        const fin = pendiente.indexOf('\r\n\r\n')
        if (fin < 0) return
        const lineas = pendiente.subarray(0, fin).toString().split('\r\n')
        pendiente = pendiente.subarray(fin + 4)
        const [metodo, url] = lineas[0].split(' ')
        const cab = new Map(lineas.slice(1).map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]))
        const cseq = cab.get('cseq') ?? '0'
        const responder = (codigo: string, extra: string[] = [], cuerpo = '') => {
          socket.write([`RTSP/1.0 ${codigo}`, `CSeq: ${cseq}`, ...extra, ...(cuerpo ? [`Content-Length: ${Buffer.byteLength(cuerpo)}`] : []), '', cuerpo].join('\r\n'))
        }
        if (metodo === 'OPTIONS') {
          responder('200 OK', ['Public: OPTIONS, DESCRIBE, SETUP, TEARDOWN, PLAY, GET_PARAMETER, SET_PARAMETER'])
          continue
        }
        if (!autorizado(metodo, cab)) {
          responder('401 Unauthorized', [`WWW-Authenticate: Digest realm="${REINO}", algorithm=MD5, nonce="${nonce}"`])
          continue
        }
        const camino = new URL(url.replace(/^rtsp:/, 'http:')).pathname
        const c = camino.startsWith('/stream1') ? canales.stream1 : camino.startsWith('/stream2') ? canales.stream2 : null
        if (!c) {
          responder('404 Not Found')
          continue
        }
        if (metodo === 'DESCRIBE') {
          responder('200 OK', [`Content-Type: application/sdp`, `Content-Base: rtsp://${op.host}:${PUERTO_RTSP}${camino}/`], sdp(c))
        } else if (metodo === 'SETUP') {
          const t = cab.get('transport') ?? ''
          const m = /interleaved=(\d+)-(\d+)/.exec(t)
          if (!m) {
            responder('461 Unsupported Transport')
            continue
          }
          if (camino.endsWith('track1')) s.video = Number(m[1])
          if (camino.endsWith('track2')) s.audio = Number(m[1])
          s.canal = c
          responder('200 OK', [`Transport: RTP/AVP/TCP;unicast;interleaved=${m[1]}-${m[2]};ssrc=00000001;mode="PLAY"`, `Session: ${id};timeout=60`])
        } else if (metodo === 'PLAY') {
          s.suena = true
          c.clientes.add(s)
          log('empieza a ver', c.nombre, `(${c.clientes.size})`)
          responder('200 OK', [`Session: ${id};timeout=60`, 'Range: npt=0.000-'])
        } else if (metodo === 'TEARDOWN') {
          cerrar()
          responder('200 OK', [`Session: ${id}`])
          socket.end()
        } else responder('200 OK', [`Session: ${id}`])
      }
    })
  })
  .listen(PUERTO_RTSP, op.solo || op.host === '127.0.0.1' ? op.host : undefined, () => log(`RTSP en rtsp://${op.host}:${PUERTO_RTSP}/stream1 y /stream2 (${ANCHO}×${ALTO} a ${CPS})`))

// ── ONVIF ───────────────────────────────────────────────────────────────────

const uuid = `3fa1fe68-b915-4053-a3e1-${op.mac!.replaceAll(':', '')}`
const direccionOnvif = `http://${op.host}:${PUERTO_ONVIF}/onvif`
const etiqueta = (xml: string, n: string) => new RegExp(`<(?:\\w+:)?${n}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${n}>`).exec(xml)?.[1]?.trim() ?? null
const atributos = (xml: string, n: string) => {
  const m = new RegExp(`<(?:\\w+:)?${n}\\s([^>]*?)/?>`).exec(xml)
  return m ? Object.fromEntries([...m[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])) : null
}

const sobre = (cuerpo: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:ter="http://www.onvif.org/ver10/error"><SOAP-ENV:Body>${cuerpo}</SOAP-ENV:Body></SOAP-ENV:Envelope>`
const falla = (sub: string, texto: string) =>
  sobre(`<SOAP-ENV:Fault><SOAP-ENV:Code><SOAP-ENV:Value>SOAP-ENV:Sender</SOAP-ENV:Value><SOAP-ENV:Subcode><SOAP-ENV:Value>${sub}</SOAP-ENV:Value></SOAP-ENV:Subcode></SOAP-ENV:Code><SOAP-ENV:Reason><SOAP-ENV:Text xml:lang="en">${texto}</SOAP-ENV:Text></SOAP-ENV:Reason></SOAP-ENV:Fault>`)

const perfil = (token: string, nombre: string, w: number, h: number) =>
  `<trt:Profiles token="${token}" fixed="true"><tt:Name>${nombre}</tt:Name><tt:VideoEncoderConfiguration token="${token}_enc"><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>${w}</tt:Width><tt:Height>${h}</tt:Height></tt:Resolution><tt:RateControl><tt:FrameRateLimit>${CPS}</tt:FrameRateLimit></tt:RateControl><tt:H264><tt:GovLength>${GOP}</tt:GovLength><tt:H264Profile>High</tt:H264Profile></tt:H264></tt:VideoEncoderConfiguration><tt:PTZConfiguration token="PTZConfig1"><tt:Name>PTZ</tt:Name><tt:NodeToken>PTZNode1</tt:NodeToken></tt:PTZConfiguration></trt:Profiles>`

http
  .createServer((req, res) => {
    const partes: Buffer[] = []
    req.on('data', (d) => partes.push(d))
    req.on('end', () => {
      const xml = Buffer.concat(partes).toString()
      const cuerpo = /<(?:\w+:)?Body[^>]*>([\s\S]*)<\/(?:\w+:)?Body>/.exec(xml)?.[1] ?? ''
      const operacion = /<(?:\w+:)?(\w+)/.exec(cuerpo)?.[1] ?? ''
      const enviar = (x: string, codigo = 200) => {
        res.writeHead(codigo, { 'Content-Type': 'application/soap+xml; charset=utf-8' })
        res.end(x)
      }
      if (operacion === 'GetSystemDateAndTime') {
        const d = new Date()
        return enviar(sobre(`<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:DateTimeType>NTP</tt:DateTimeType><tt:UTCDateTime><tt:Time><tt:Hour>${d.getUTCHours()}</tt:Hour><tt:Minute>${d.getUTCMinutes()}</tt:Minute><tt:Second>${d.getUTCSeconds()}</tt:Second></tt:Time><tt:Date><tt:Year>${d.getUTCFullYear()}</tt:Year><tt:Month>${d.getUTCMonth() + 1}</tt:Month><tt:Day>${d.getUTCDate()}</tt:Day></tt:Date></tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>`))
      }
      const u = etiqueta(xml, 'Username')
      const digest = etiqueta(xml, 'Password')
      const n = etiqueta(xml, 'Nonce')
      const creado = etiqueta(xml, 'Created')
      const esperado = n && creado ? createHash('sha1').update(Buffer.concat([Buffer.from(n, 'base64'), Buffer.from(creado + op.clave)])).digest('base64') : ''
      if (u !== op.usuario || digest !== esperado) return enviar(falla('ter:NotAuthorized', 'The action requested requires authorization and the sender is not authorized'), 400)
      if (Math.abs(Date.parse(creado!) - Date.now()) > 5 * 60_000) return enviar(falla('ter:NotAuthorized', 'Message too old'), 400)

      switch (operacion) {
        case 'GetDeviceInformation':
          return enviar(sobre(`<tds:GetDeviceInformationResponse><tds:Manufacturer>MERCUSYS</tds:Manufacturer><tds:Model>MC210</tds:Model><tds:FirmwareVersion>1.3.1 Build 260422 Rel.36561n</tds:FirmwareVersion><tds:SerialNumber>${op.mac!.replaceAll(':', '')}</tds:SerialNumber><tds:HardwareId>1.0</tds:HardwareId></tds:GetDeviceInformationResponse>`))
        case 'GetCapabilities':
          return enviar(sobre(`<tds:GetCapabilitiesResponse><tds:Capabilities><tt:Device><tt:XAddr>${direccionOnvif}/device_service</tt:XAddr></tt:Device><tt:Media><tt:XAddr>${direccionOnvif}/service</tt:XAddr></tt:Media><tt:PTZ><tt:XAddr>${direccionOnvif}/service</tt:XAddr></tt:PTZ></tds:Capabilities></tds:GetCapabilitiesResponse>`))
        case 'GetProfiles':
          return enviar(sobre(`<trt:GetProfilesResponse>${perfil('profile_1', 'mainStream', ANCHO, ALTO)}${perfil('profile_2', 'minorStream', 640, 360)}</trt:GetProfilesResponse>`))
        case 'GetStreamUri': {
          const t = etiqueta(cuerpo, 'ProfileToken')
          return enviar(sobre(`<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://${op.host}:${PUERTO_RTSP}/${t === 'profile_2' ? 'stream2' : 'stream1'}</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>`))
        }
        case 'GetConfigurationOptions':
          return enviar(sobre(`<tptz:GetConfigurationOptionsResponse><tptz:PTZConfigurationOptions><tt:Spaces><tt:RelativePanTiltTranslationSpace><tt:URI>http://www.onvif.org/ver10/tptz/PanTiltSpaces/TranslationGenericSpace</tt:URI></tt:RelativePanTiltTranslationSpace>${op.sincontinuo ? '' : '<tt:ContinuousPanTiltVelocitySpace><tt:URI>http://www.onvif.org/ver10/tptz/PanTiltSpaces/VelocityGenericSpace</tt:URI></tt:ContinuousPanTiltVelocitySpace>'}</tt:Spaces></tptz:PTZConfigurationOptions></tptz:GetConfigurationOptionsResponse>`))
        case 'ContinuousMove': {
          if (op.sincontinuo) return enviar(falla('ter:ActionNotSupported', 'ContinuousMove not supported'), 400)
          const v = atributos(cuerpo, 'PanTilt')
          destino = null
          giro.vx = Number(v?.x ?? 0) * 0.9
          giro.vy = Number(v?.y ?? 0) * 0.9
          giro.hasta = 0
          log('gira', giro.vx.toFixed(2), giro.vy.toFixed(2))
          return enviar(sobre('<tptz:ContinuousMoveResponse/>'))
        }
        case 'RelativeMove': {
          const v = atributos(cuerpo, 'PanTilt')
          destino = { x: Math.max(-1, Math.min(1, giro.x + Number(v?.x ?? 0))), y: Math.max(-1, Math.min(1, giro.y + Number(v?.y ?? 0))) }
          log('paso', v?.x, v?.y)
          return enviar(sobre('<tptz:RelativeMoveResponse/>'))
        }
        case 'Stop':
          giro.vx = 0
          giro.vy = 0
          destino = null
          log('frena en', giro.x.toFixed(2), giro.y.toFixed(2))
          return enviar(sobre('<tptz:StopResponse/>'))
        case 'GetPresets':
          return enviar(sobre(`<tptz:GetPresetsResponse>${posicionesGuardadas.map((p) => `<tptz:Preset token="${p.token}"><tt:Name>${p.nombre}</tt:Name></tptz:Preset>`).join('')}</tptz:GetPresetsResponse>`))
        case 'SetPreset': {
          const t = String(posicionesGuardadas.length + 1)
          posicionesGuardadas.push({ token: t, nombre: etiqueta(cuerpo, 'PresetName') ?? `Posición ${t}`, x: giro.x, y: giro.y })
          return enviar(sobre(`<tptz:SetPresetResponse><tptz:PresetToken>${t}</tptz:PresetToken></tptz:SetPresetResponse>`))
        }
        case 'RemovePreset':
          posicionesGuardadas = posicionesGuardadas.filter((p) => p.token !== etiqueta(cuerpo, 'PresetToken'))
          return enviar(sobre('<tptz:RemovePresetResponse/>'))
        case 'GotoPreset': {
          const p = posicionesGuardadas.find((x) => x.token === etiqueta(cuerpo, 'PresetToken'))
          if (!p) return enviar(falla('ter:InvalidArgVal', 'No such preset'), 400)
          destino = { x: p.x, y: p.y }
          log('va a', p.nombre)
          return enviar(sobre('<tptz:GotoPresetResponse/>'))
        }
        default:
          return enviar(falla('ter:ActionNotSupported', `Optional Action Not Implemented: ${operacion}`), 400)
      }
    })
  })
  .listen(PUERTO_ONVIF, op.solo || op.host === '127.0.0.1' ? op.host : undefined, () => log(`ONVIF en ${direccionOnvif}/device_service`))

// ── WS-Discovery ────────────────────────────────────────────────────────────

if (!op.oculta) {
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true })
  s.on('error', (e) => log('sin buscador:', e.message))
  s.on('message', (m, de) => {
    const xml = m.toString()
    if (!/Probe/.test(xml) || /ProbeMatch/.test(xml)) return
    const id = etiqueta(xml, 'MessageID')
    const r = `<?xml version="1.0" encoding="UTF-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:wsdd="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:tds="http://www.onvif.org/ver10/network/wsdl"><SOAP-ENV:Header><wsa:MessageID>uuid:${randomUUID()}</wsa:MessageID><wsa:RelatesTo>${id}</wsa:RelatesTo></SOAP-ENV:Header><SOAP-ENV:Body><wsdd:ProbeMatches><wsdd:ProbeMatch><wsa:EndpointReference><wsa:Address>urn:uuid:${uuid}</wsa:Address></wsa:EndpointReference><wsdd:Types>tds:NetworkVideoTransmitter</wsdd:Types><wsdd:Scopes>onvif://www.onvif.org/name/MERCUSYS onvif://www.onvif.org/hardware/MC210 onvif://www.onvif.org/Profile/Streaming onvif://www.onvif.org/type/ptz</wsdd:Scopes><wsdd:XAddrs>${direccionOnvif}/device_service</wsdd:XAddrs><wsdd:MetadataVersion>1</wsdd:MetadataVersion></wsdd:ProbeMatch></wsdd:ProbeMatches></SOAP-ENV:Body></SOAP-ENV:Envelope>`
    setTimeout(() => s.send(r, de.port, de.address), 20 + Math.random() * 200)
  })
  s.bind(3702, () => {
    if (!op.anunciada) return
    for (const lista of Object.values(os.networkInterfaces()))
      for (const i of lista ?? []) if (i.family === 'IPv4') try { s.addMembership('239.255.255.250', i.address) } catch { /* una interfaz sin multicast */ }
  })
}

const apagar = () => {
  ff.removeAllListeners('exit')
  ff.kill('SIGKILL')
  process.exit(0)
}
process.on('SIGINT', apagar)
process.on('SIGTERM', apagar)
