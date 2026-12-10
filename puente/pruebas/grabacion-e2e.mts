// =============================================================================
// La grabación de punta a punta, sin panel ni Google de verdad:
//
//   cámara simulada ─RTSP─► puente (compu, o la tablet en un Chrome) ─► Drive de mentira
//                              └─latido / grabación─► panel de mentira
//
// El Drive está en OTRA dirección que el panel: en la tablet, el navegador hace el
// CORS de verdad contra una sesión abierta con el Origin de la página, como Google.
//
//   npm run armar                                    (la tablet usa lo publicado)
//   node pruebas/grabacion-e2e.mts --modo tablet     (o --modo compu)
//
// En la tablet, a mitad de un archivo, la página se recarga (como una actualización
// o la recarga de las 5 de la mañana): lo que quedó abierto se tiene que recuperar.
// Termina con 0 si todos los archivos llegaron enteros y se ven.
// =============================================================================

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import dgram from 'node:dgram'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { abrirChrome, dormir } from './cdp.mts'
import { DriveSimulado } from './drive-simulado.mts'
import { medirMp4 } from './h264-prueba.mts'

const { values: op } = parseArgs({ options: { modo: { type: 'string', default: 'tablet' }, segundos: { type: 'string', default: '20' }, durante: { type: 'string', default: '75' } } })
const aca = dirname(fileURLToPath(import.meta.url))
const publicado = join(aca, '..', '..', 'public', 'puente')
const SEGUNDOS = Number(op.segundos)
const carpeta = mkdtempSync(join(tmpdir(), 'grabacion-e2e-'))
const hijos: ChildProcess[] = []
const log = (...a: unknown[]) => console.log(`[e2e ${new Date().toISOString().slice(11, 19)}]`, ...a)

// ── La cámara ────────────────────────────────────────────────────────────────
const escena = join(carpeta, 'escena.jpg')
spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080', '-frames:v', '1', escena])
const RTSP = 5561
const ONVIF = 2061
const camara = spawn(process.execPath, [join(aca, 'camara-simulada.mts'), '--escena', escena, '--rtsp', String(RTSP), '--onvif', String(ONVIF), '--ancho', '1280', '--nombre', 'Entrada', '--clavecada', '2', '--oculta'], { stdio: ['ignore', 'pipe', 'pipe'] })
hijos.push(camara)
camara.stderr!.on('data', (d) => process.stderr.write(`[cámara] ${d}`))

// ── El Drive y el panel de mentira ──────────────────────────────────────────
const drive = new DriveSimulado()
await drive.abrir()
const CAMARA = randomUUID()
const credencial = { id: randomUUID(), secreto: randomBytes(32).toString('base64url') }
const CODIGO = 'PRUEBA23'
const programa = JSON.parse(readFileSync(join(aca, '..', '..', 'src', 'lib', 'monitoreo', 'programa.json'), 'utf8')) as { tablet: string }
const pedidos: { accion: string; id: string; empezo?: number; termino?: number; bytes?: number; origen?: string | null }[] = []
const estados: unknown[] = []

const panel = http.createServer(async (q, r) => {
  const u = new URL(q.url ?? '/', 'http://x')
  const partes: Buffer[] = []
  for await (const p of q) partes.push(p as Buffer)
  const cuerpo = partes.length ? JSON.parse(Buffer.concat(partes).toString() || 'null') : null
  const json = (estado: number, x: unknown) => {
    r.writeHead(estado, { 'Content-Type': 'application/json' })
    r.end(JSON.stringify(x))
  }
  if (u.pathname.startsWith('/puente/')) {
    const f = join(publicado, u.pathname.slice('/puente/'.length))
    if (!existsSync(f)) return json(404, {})
    r.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' })
    let contenido = readFileSync(f).toString()
    // La página deja hablar con Google; el Drive de mentira está en otra dirección.
    if (f.endsWith('tablet.html')) {
      if (!/connect-src[^;]*https:\/\/www\.googleapis\.com/.test(contenido)) throw new Error('tablet.html no deja hablar con Google Drive')
      contenido = contenido.replace("connect-src 'self'", `connect-src 'self' ${drive.url}`)
    }
    return void r.end(contenido)
  }
  if (u.pathname === '/api/monitoreo/puente/vincular') {
    if (cuerpo?.codigo !== CODIGO) return json(404, { ok: false, error: 'código' })
    return json(200, { ok: true, ...credencial, organizacion: 'Prueba', sucursal: 'Test' })
  }
  if (q.headers.authorization !== `Bearer ${credencial.id}.${credencial.secreto}`) return json(401, { ok: false, error: 'no' })
  if (u.pathname === '/api/monitoreo/puente/latido') {
    if (cuerpo?.grabacion) estados.push(cuerpo.grabacion)
    return json(200, {
      ok: true,
      ahora: Date.now(),
      organizacion: 'Prueba',
      sucursal: 'Test',
      // Realtime no hace falta para grabar: una dirección que no contesta.
      realtime: { url: 'http://127.0.0.1:9', clave: 'x' },
      rev: 'r1',
      ...(cuerpo?.rev === 'r1'
        ? {}
        : { camaras: [{ id: CAMARA, nombre: 'Entrada', host: '127.0.0.1', puertoRtsp: RTSP, puertoOnvif: ONVIF, usuario: 'camara', clave: 'Clave123!', rutaFluida: '/stream2', rutaNitida: '/stream1', identidad: null, conSonido: false, invertirX: false, invertirY: false, grabar: true }] }),
      programa: { version: op.modo === 'tablet' ? programa.tablet : 'desarrollo', sha256: '', ruta: '/puente/tablet.html' },
      proximoMs: 2000,
      grabacion: { activa: true, dias: 30, segundos: SEGUNDOS },
    })
  }
  if (u.pathname === '/api/monitoreo/puente/grabacion') {
    const origen = (q.headers.origin as string | undefined) ?? null
    pedidos.push({ ...cuerpo, origen })
    if (cuerpo.accion === 'subir') {
      // Como el panel: la sesión se abre con el Origin de la página que va a subir.
      const sesion = drive.abrirSesion({ bytes: cuerpo.bytes, origen, nombre: `${cuerpo.empezo}.mp4`, propiedades: { grabacion: cuerpo.id } })
      return json(200, { ok: true, r: 'sesion', sesion })
    }
    const a = drive.archivos.get(cuerpo.archivo)
    const bien = !!a && a.propiedades.grabacion === cuerpo.id && a.datos.length === pedidos.find((p) => p.accion === 'subir' && p.id === cuerpo.id)?.bytes
    return json(200, bien ? { ok: true, r: 'listo' } : { ok: true, r: 'no', motivo: 'no_coincide', reintentarEnMs: 0 })
  }
  json(404, {})
})
await new Promise<void>((ok) => panel.listen(0, '127.0.0.1', ok))
const PANEL = `http://127.0.0.1:${(panel.address() as AddressInfo).port}`
log(`panel ${PANEL} · drive ${drive.url} · modo ${op.modo} · archivos de ${SEGUNDOS} s`)

async function terminar(codigo: number): Promise<never> {
  for (const h of hijos) h.kill('SIGKILL')
  panel.close()
  await drive.cerrar()
  rmSync(carpeta, { recursive: true, force: true })
  process.exit(codigo)
}

await dormir(2500)

// ── El puente ────────────────────────────────────────────────────────────────
let recargar: (() => Promise<void>) | null = null
let parar: () => Promise<void> = async () => {}

if (op.modo === 'compu') {
  process.env.PUENTE_PRUEBAS = '1'
  const { Puente } = await import('../src/puente.mts')
  const { AlmacenEnCarpeta } = await import('../src/almacen.mts')
  const puente = new Puente({ servidor: PANEL, credencial, almacen: new AlmacenEnCarpeta(join(carpeta, 'grabaciones')), topeGrabacion: 1024 ** 3 })
  puente.empezar()
  parar = () => puente.parar()
} else {
  const p = await abrirChrome()
  let guardado: string | null = null
  const conexiones = new Map<number, net.Socket>()
  const oidos = new Map<number, dgram.Socket>()
  const aLaPagina = (t: string) => void p.evaluar(`globalThis.__app?.postMessage(${JSON.stringify(t)})`).catch(() => {})
  const avisar = (o: object) => aLaPagina(JSON.stringify(o))
  // Lo que en Android hace la app: prestar conexiones a la red del local (Red.java).
  const atender = (m: { t: string; id: number; host: string; puerto: number; espera?: number; d: string; desde: string; config: string | null }) => {
    if (m.t === 'abrir') {
      const s = net.connect({ host: m.host, port: m.puerto })
      conexiones.set(m.id, s)
      let conectado = false
      s.on('connect', () => {
        conectado = true
        avisar({ t: 'conectado', id: m.id })
      })
      s.on('data', (d) => aLaPagina(String.fromCharCode(1, m.id) + d.toString('latin1')))
      s.on('error', (e: NodeJS.ErrnoException) => conexiones.delete(m.id) && avisar({ t: conectado ? 'cerrado' : 'error', id: m.id, codigo: e.code }))
      s.on('close', () => conexiones.delete(m.id) && avisar({ t: 'cerrado', id: m.id }))
    } else if (m.t === 'escribir') conexiones.get(m.id)?.write(Buffer.from(m.d, 'latin1'))
    else if (m.t === 'cerrar') {
      conexiones.get(m.id)?.destroy()
      conexiones.delete(m.id)
    } else if (m.t === 'udp_abrir') {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      oidos.set(m.id, s)
      s.on('error', () => {})
      s.bind(0, () => avisar({ t: 'udp_listo', id: m.id }))
    } else if (m.t === 'udp_cerrar') {
      oidos.get(m.id)?.close()
      oidos.delete(m.id)
    } else if (m.t === 'guardar') guardado = m.config
  }
  await p.mandar('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.__entorno = { PUENTE_PRUEBAS: '1' }` })
  await p.mandar('Runtime.addBinding', { name: '__aLaApp' })
  p.alEvento('Runtime.bindingCalled', (e) => e.name === '__aLaApp' && atender(JSON.parse(String(e.payload))))
  /** La app le da el canal a la página cada vez que termina de cargar. */
  const darCanal = async (vincular: boolean) => {
    await dormir(600)
    for (const s of conexiones.values()) s.destroy()
    conexiones.clear()
    await p.evaluar(`(() => { const c = new MessageChannel(); globalThis.__app = c.port1; c.port1.onmessage = (e) => __aLaApp(e.data); window.postMessage('canal', '*', [c.port2]) })()`)
    avisar({ t: 'hola', app: 'simulada', equipo: 'Tablet simulada', android: 'Android 13', exceptuada: true, config: guardado, red: [] })
    if (vincular) avisar({ t: 'vincular', codigo: CODIGO })
  }
  await p.ir(`${PANEL}/puente/tablet.html`)
  await darCanal(true)
  setInterval(() => {
    for (const l of p.consola.splice(0)) if (/Grabación|excepción|error/i.test(l)) console.log('  [tablet]', l.replace(/^\[\w+\] /, ''))
  }, 1000)
  recargar = async () => {
    await p.evaluar('location.reload()').catch(() => {})
    await darCanal(false)
  }
  parar = () => p.cerrar()
}

// ── Correr, recargar a la mitad de un archivo, y esperar a que suba todo ─────
const durante = Number(op.durante) * 1000
const inicio = Date.now()
if (recargar) {
  // A mitad de un archivo: lejos de los cortes.
  await dormir(durante / 2)
  const enElArchivo = (Date.now() % (SEGUNDOS * 1000)) / 1000
  if (enElArchivo < 5 || enElArchivo > SEGUNDOS - 5) await dormir(SEGUNDOS * 500)
  log('Se recarga la página de la tablet a mitad de un archivo.')
  await recargar()
}
await dormir(Math.max(0, durante - (Date.now() - inicio)))
log('Se deja de transmitir: se esperan las últimas subidas.')
camara.kill('SIGKILL')
// La cámara calla: a los ~4 s se cierra el archivo que estaba abierto, y sube.
await dormir(10_000)
const hasta = Date.now() + 60_000
while (Date.now() < hasta && pedidos.filter((p) => p.accion === 'subir').length > pedidos.filter((p) => p.accion === 'listo').length) await dormir(500)
await dormir(3000)
await parar()

// ── Lo que llegó ─────────────────────────────────────────────────────────────
const subidas = pedidos.filter((p) => p.accion === 'subir').sort((a, b) => a.empezo! - b.empezo!)
const archivos = [...drive.archivos.values()].filter((a) => !a.borrado)
let mal = 0
console.log('')
for (const s of subidas) {
  const a = archivos.find((x) => x.propiedades.grabacion === s.id)
  const ruta = join(carpeta, `${s.id}.mp4`)
  if (a) writeFileSync(ruta, a.datos)
  const m = a ? medirMp4(ruta) : null
  const dur = (s.termino! - s.empezo!) / 1000
  const bien = !!m && m.codec === 'h264' && m.cuadros > 0 && Math.abs(m.duracion - dur) < 1 && !m.errores && a!.datos.length === s.bytes
  if (!bien) mal++
  console.log(
    `${bien ? 'bien' : 'MAL '}  ${new Date(s.empezo!).toISOString().slice(11, 19)} → ${new Date(s.termino!).toISOString().slice(11, 19)} (${dur.toFixed(1)} s)  ${m ? `${m.ancho}×${m.alto}, ${m.cuadros} cuadros, ${m.duracion.toFixed(2)} s, ${(a!.datos.length / 1024).toFixed(0)} KB` : 'NO LLEGÓ'}${m?.errores ? `\n      ffmpeg: ${m.errores.slice(0, 300)}` : ''}  origen: ${s.origen ?? '—'}`,
  )
}
const huecos = subidas.slice(1).map((s, i) => (s.empezo! - subidas[i].termino!) / 1000)
console.log(`\n${subidas.length} archivos, ${mal} mal; huecos entre archivos: ${huecos.map((h) => h.toFixed(1)).join(', ') || '—'} s; PUT a Drive: ${drive.puts}`)
console.log(`Lo último que contó el puente: ${JSON.stringify(estados.at(-1))}`)
if (op.modo === 'tablet' && subidas.some((s) => s.origen !== PANEL)) {
  console.log('MAL: la tablet no mandó su Origin al pedir la subida.')
  mal++
}
// Recargando la página, el hueco más largo es el de la recarga: unos segundos, no un archivo entero.
if (huecos.some((h) => h > 12)) {
  console.log('MAL: hay un hueco de más de 12 s entre archivos.')
  mal++
}
if (subidas.length < Math.floor(durante / 1000 / SEGUNDOS) - 1) {
  console.log('MAL: llegaron menos archivos de los que se grabaron.')
  mal++
}
await terminar(mal ? 1 : 0)
