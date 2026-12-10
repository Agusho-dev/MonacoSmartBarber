// La grabación entera en una compu, con video H.264 de verdad y un Drive de
// mentira: cómo se cortan los archivos, que suban enteros aunque internet falle,
// que lo que quedó a medias se recupere y que, sin lugar, se tire lo más viejo.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { AlmacenEnCarpeta, type MetaTramo } from '../src/almacen.mts'
import type { Camara } from '../src/camara.mts'
import type { OyenteFuente } from '../src/fuente.mts'
import { Grabaciones, type OpcionesGrabaciones } from '../src/grabador.mts'
import type { Cuadro } from '../src/h264.mts'
import { aMuestra, anotar, BYTES_POR_CUADRO } from '../src/mp4.mts'
import { siguienteCorte, type PedidoGrabacion, type RespuestaGrabacion } from '../../src/lib/monitoreo/grabacion.ts'
import { DriveSimulado } from './drive-simulado.mts'
import { hayFfmpeg, medirMp4, videoDePrueba, type VideoDePrueba } from './h264-prueba.mts'

const CPS = 15
const PASO = 90_000 / CPS
/** 14.13 en Córdoba. */
const INICIO = Date.UTC(2026, 11, 10, 17, 13, 0)
const MINUTO = 60_000

class FuenteFalsa {
  sps: Buffer | null
  pps: Buffer | null
  conexiones = 1
  info = { ancho: 320, alto: 180, cps: CPS, kbps: 0, audio: null }
  private readonly oyentes = new Set<OyenteFuente>()
  constructor(v: VideoDePrueba) {
    this.sps = v.sps
    this.pps = v.pps
  }
  sumar(o: OyenteFuente): () => void {
    this.oyentes.add(o)
    return () => void this.oyentes.delete(o)
  }
  mandar(c: Cuadro): void {
    for (const o of this.oyentes) o.alCuadro(c)
  }
}

const camaraFalsa = (id: string, nombre: string, fuente: FuenteFalsa) => ({ id, config: { nombre, grabar: true }, fluida: fuente }) as unknown as Camara

let video: VideoDePrueba
let drive: DriveSimulado
const carpetas: string[] = []

before(async () => {
  if (!hayFfmpeg) return
  // Dos segundos por cuadro clave, como una cámara de verdad; el video se repite.
  video = videoDePrueba({ ancho: 320, alto: 180, cps: CPS, segundos: 4, gop: 30 })
  drive = new DriveSimulado()
  await drive.abrir()
})

after(async () => {
  await drive?.cerrar()
  for (const c of carpetas) rmSync(c, { recursive: true, force: true })
})

function carpeta(): string {
  const c = mkdtempSync(join(tmpdir(), 'grabaciones-'))
  carpetas.push(c)
  return c
}

interface Prueba {
  g: Grabaciones
  almacen: AlmacenEnCarpeta
  reloj: { ms: number }
  pedidos: PedidoGrabacion[]
}

/** Lo que hace el panel, contra el Drive de mentira. */
function panelFalso(pedidos: PedidoGrabacion[], respuesta?: (p: PedidoGrabacion) => RespuestaGrabacion | null) {
  return async (p: PedidoGrabacion): Promise<RespuestaGrabacion> => {
    pedidos.push(p)
    const forzada = respuesta?.(p)
    if (forzada) return forzada
    if (p.accion === 'subir') return { ok: true, r: 'sesion', sesion: drive.abrirSesion({ bytes: p.bytes, nombre: `${p.camara}-${p.empezo}.mp4`, propiedades: { grabacion: p.id } }) }
    const a = drive.archivos.get(p.archivo)
    return a && a.propiedades.grabacion === p.id ? { ok: true, r: 'listo' } : { ok: true, r: 'no', motivo: 'no_coincide', reintentarEnMs: 0 }
  }
}

function armar(extra: Partial<OpcionesGrabaciones> = {}, respuesta?: (p: PedidoGrabacion) => RespuestaGrabacion | null): Prueba {
  const almacen = new AlmacenEnCarpeta(carpeta())
  const reloj = { ms: INICIO }
  const pedidos: PedidoGrabacion[] = []
  const g = new Grabaciones({
    almacen,
    servidor: 'http://panel.invalido',
    credencial: { id: '00000000-0000-0000-0000-000000000000', secreto: 'x' },
    ahora: () => reloj.ms,
    mirando: () => 0,
    topeBytes: 1e9,
    velocidad: { libre: 1e12, mirando: 1e12 },
    trozo: 256 * 1024,
    escala: 0.001,
    pedir: panelFalso(pedidos, respuesta),
    ...extra,
  })
  return { g, almacen, reloj, pedidos }
}

/** Manda los cuadros [desde, hasta) como si fueran en vivo, con la hora del servidor al día. */
async function transmitir(fuente: FuenteFalsa, reloj: { ms: number }, desde: number, hasta: number, op: { ts0?: number; inicio?: number } = {}): Promise<void> {
  for (let i = desde; i < hasta; i++) {
    const f = video.cuadros[i % video.cuadros.length]
    reloj.ms = (op.inicio ?? INICIO) + Math.round((i * 1000) / CPS)
    fuente.mandar({ nales: f.nales, ts: ((op.ts0 ?? 0) + i * PASO) >>> 0, clave: f.clave, bytes: f.nales[0].length, llego: performance.now() })
    if (i % 60 === 0) await new Promise((r) => setImmediate(r))
  }
}

async function esperarQue(cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const hasta = Date.now() + ms
  while (!(await cond())) {
    if (Date.now() > hasta) throw new Error('no pasó a tiempo')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const ORDEN = { activa: true, dias: 30, segundos: 900 }
const subidos = (pedidos: PedidoGrabacion[]) => pedidos.filter((p): p is Extract<PedidoGrabacion, { accion: 'subir' }> => p.accion === 'subir')
const vivos = () => [...drive.archivos.values()].filter((a) => !a.borrado && !a.carpeta)

function medirArchivo(id: string) {
  const a = drive.archivos.get(id)!
  const ruta = join(carpeta(), 'a.mp4')
  writeFileSync(ruta, a.datos)
  return medirMp4(ruta)
}

test('los cortes van con el reloj: 14.00, 14.15, 14.30…', () => {
  const t = (h: number, m: number, s = 0) => Date.UTC(2026, 11, 10, h + 3, m, s)
  assert.equal(siguienteCorte(t(14, 13), 900), t(14, 15))
  assert.equal(siguienteCorte(t(14, 15), 900), t(14, 30))
  assert.equal(siguienteCorte(t(14, 29, 59), 900), t(14, 30))
  assert.equal(siguienteCorte(t(23, 50), 900), t(24, 0))
})

test('cada cámara se corta con el reloj y cada archivo sube entero y se ve', { skip: !hayFfmpeg && 'falta ffmpeg' }, async () => {
  drive.archivos.clear()
  const { g, almacen, reloj, pedidos } = armar()
  const fuente = new FuenteFalsa(video)
  // Archivos de un minuto, para no grabar 15 en la prueba: 14.13 → 14.14 → 14.15 …
  g.aplicar({ ...ORDEN, segundos: 60 }, new Map([['c1', camaraFalsa('c1', 'Entrada', fuente)]]))
  // Hasta las 14.17 y un cuadro más: el de las 14.17 cierra el cuarto y abre el quinto.
  await transmitir(fuente, reloj, 0, 4 * 60 * CPS + 1)
  assert.deepEqual(g.resumen()?.grabando, ['c1'])
  await esperarQue(async () => vivos().length === 4 && (await almacen.listar()).length === 1)

  const s = subidos(pedidos).sort((a, b) => a.empezo - b.empezo)
  assert.deepEqual(
    s.map((p) => [p.empezo - INICIO, p.termino - INICIO]),
    [0, 1, 2, 3].map((i) => [i * MINUTO, (i + 1) * MINUTO]),
  )
  for (const p of s) {
    const a = vivos().find((x) => x.propiedades.grabacion === p.id)!
    assert.equal(a.datos.length, p.bytes)
    const m = medirArchivo(a.id)
    assert.deepEqual([m.codec, m.ancho, m.alto, m.cuadros], ['h264', 320, 180, 60 * CPS])
    assert.ok(Math.abs(m.duracion - 60) < 0.1, `duración ${m.duracion}`)
    assert.equal(m.errores, '')
  }
  const r = g.resumen()!
  assert.equal(r.pendientes, 0)
  assert.equal(r.error, null)
  assert.equal(r.ultimaSubida, reloj.ms)
  assert.deepEqual(r.grabando, ['c1'])
  await g.parar()
})

test('con internet que se corta a mitad, 503, la sesión vencida y la respuesta final perdida, sube igual y sin repetir', { skip: !hayFfmpeg && 'falta ffmpeg' }, async () => {
  drive.archivos.clear()
  let n = 0
  let vencida = false
  let perdida = false
  drive.alPut = (p) => {
    n++
    if (n === 2) return 'cortar'
    if (n === 4) return '503'
    if (!p.preguntar && p.desde >= 512 * 1024 && !vencida) {
      vencida = true
      return '404'
    }
    if (!p.preguntar && p.hasta + 1 === p.total && vencida && !perdida) {
      perdida = true
      return '500-al-final'
    }
    return undefined
  }
  try {
    const { g, almacen, reloj, pedidos } = armar()
    const fuente = new FuenteFalsa(video)
    g.aplicar(ORDEN, new Map([['c1', camaraFalsa('c1', 'Entrada', fuente)]]))
    await transmitir(fuente, reloj, 0, 2 * 60 * CPS)
    g.aplicar({ ...ORDEN, activa: false }, new Map())
    await esperarQue(async () => vivos().length === 1 && (await almacen.listar()).length === 0)
    const [a] = vivos()
    const s = subidos(pedidos)
    // Una sesión por la vencida, y nada más.
    assert.equal(s.length, 2)
    assert.equal(a.datos.length, s[0].bytes)
    const m = medirArchivo(a.id)
    assert.equal(m.cuadros, 2 * 60 * CPS)
    assert.equal(m.errores, '')
    await g.parar()
  } finally {
    drive.alPut = null
  }
})

test('un archivo que quedó abierto (se cortó la luz) se cierra con lo que tenía y sube', { skip: !hayFfmpeg && 'falta ffmpeg' }, async () => {
  drive.archivos.clear()
  const { g, almacen, reloj } = armar()
  const id = '11111111-2222-4333-8444-555555555555'
  const meta: MetaTramo = {
    id,
    camara: 'c9',
    nombre: 'Fondo',
    empezo: INICIO,
    termino: INICIO,
    estado: 'grabando',
    cuadros: 0,
    bytes: 0,
    ancho: 320,
    alto: 180,
    sps: video.sps.toString('base64'),
    pps: video.pps.toString('base64'),
    sesion: null,
    total: 0,
    subido: 0,
    archivo: null,
    intentos: 0,
    noAntesDe: 0,
  }
  await almacen.crear(meta)
  const cuantos = 45
  const muestras = video.cuadros.slice(0, cuantos).map((c) => aMuestra(c.nales))
  const indice = new Uint8Array(cuantos * BYTES_POR_CUADRO)
  muestras.forEach((m, i) => anotar(indice, i * BYTES_POR_CUADRO, { tam: m.length, dur: PASO, clave: video.cuadros[i].clave }))
  await almacen.agregar(id, Buffer.concat(muestras), indice)
  // El corte: datos de un cuadro más a medio escribir y medio renglón de índice.
  await appendFile(join((almacen as unknown as { carpeta: string }).carpeta, `${id}.datos`), Buffer.alloc(10, 7))
  await appendFile(join((almacen as unknown as { carpeta: string }).carpeta, `${id}.indice`), Buffer.alloc(4, 1))
  reloj.ms = INICIO + 5 * MINUTO
  g.aplicar(ORDEN, new Map())
  await esperarQue(async () => vivos().length === 1 && (await almacen.listar()).length === 0)
  const m = medirArchivo(vivos()[0].id)
  assert.equal(m.cuadros, cuantos)
  assert.ok(Math.abs(m.duracion - cuantos / CPS) < 0.1)
  assert.equal(m.errores, '')
  await g.parar()
})

test('recién conectado, el primer archivo dura un minuto; una reconexión de la cámara corta el archivo', { skip: !hayFfmpeg && 'falta ffmpeg' }, async () => {
  drive.archivos.clear()
  const { g, almacen, reloj, pedidos } = armar()
  const fuente = new FuenteFalsa(video)
  const camaras = new Map([['c1', camaraFalsa('c1', 'Entrada', fuente)]])
  // El primer latido dice que no; el segundo, que sí: se acaba de conectar el Drive.
  g.aplicar({ ...ORDEN, activa: false }, camaras)
  g.aplicar(ORDEN, camaras)
  await transmitir(fuente, reloj, 0, 90 * CPS)
  // La cámara se reconecta: otra conexión, otro reloj.
  fuente.conexiones++
  await transmitir(fuente, reloj, 90 * CPS, 120 * CPS, { ts0: 123_456_789 })
  g.aplicar({ ...ORDEN, activa: false }, new Map())
  await esperarQue(async () => vivos().length === 3 && (await almacen.listar()).length === 0)
  assert.deepEqual(
    subidos(pedidos)
      .map((p) => [p.empezo - INICIO, p.termino - INICIO])
      .sort((a, b) => a[0] - b[0]),
    [
      [0, MINUTO],
      [MINUTO, 1.5 * MINUTO],
      [1.5 * MINUTO, 2 * MINUTO],
    ],
  )
  for (const a of vivos()) assert.equal(medirArchivo(a.id).errores, '')
  await g.parar()
})

test('sin Drive, lo grabado espera; sin lugar, se tira lo más viejo; lo vencido no se sube', { skip: !hayFfmpeg && 'falta ffmpeg' }, async () => {
  drive.archivos.clear()
  let conDrive = false
  const { g, almacen, reloj, pedidos } = armar({ topeBytes: 400 * 1024 }, (p) => (conDrive ? null : p.accion === 'subir' ? { ok: true, r: 'no', motivo: 'sin_drive', reintentarEnMs: 60_000 } : null))
  const fuente = new FuenteFalsa(video)
  g.aplicar({ ...ORDEN, segundos: 20 }, new Map([['c1', camaraFalsa('c1', 'Entrada', fuente)]]))
  await transmitir(fuente, reloj, 0, 3 * 60 * CPS)
  g.aplicar({ ...ORDEN, activa: false }, new Map())
  await esperarQue(() => (g.resumen()?.perdidos ?? 0) > 0)
  const r = g.resumen()!
  assert.ok(r.pendientes > 0 && r.pendientes < 9, `pendientes: ${r.pendientes}`)
  assert.ok(r.pendientesMB * 1e6 <= 400 * 1024 * 1.05)
  // La causa es que no hay Drive; lo que se perdió por falta de lugar se cuenta aparte.
  assert.equal(r.error, 'sin_drive')
  assert.equal(vivos().length, 0)
  // Vuelve el Drive: sube lo que quedó, empezando por lo más viejo.
  conDrive = true
  const antes = subidos(pedidos).length
  ;(g as unknown as { pausaHasta: number }).pausaHasta = 0
  g.aplicar({ ...ORDEN, activa: false }, new Map())
  await esperarQue(async () => (await almacen.listar()).length === 0)
  assert.equal(vivos().length, r.pendientes)
  assert.ok(subidos(pedidos).length > antes)
  await g.parar()

  // Un archivo más viejo que los días que se guardan no se sube: se tira.
  drive.archivos.clear()
  const p2 = armar()
  const f2 = new FuenteFalsa(video)
  p2.g.aplicar({ ...ORDEN, dias: 1 }, new Map([['c1', camaraFalsa('c1', 'Entrada', f2)]]))
  await transmitir(f2, p2.reloj, 0, 30 * CPS)
  p2.reloj.ms += 2 * 86_400_000
  p2.g.aplicar({ ...ORDEN, dias: 1, activa: false }, new Map())
  await esperarQue(async () => (await p2.almacen.listar()).length === 0)
  assert.equal(vivos().length, 0)
  assert.equal(subidos(p2.pedidos).length, 0)
  await p2.g.parar()
})
