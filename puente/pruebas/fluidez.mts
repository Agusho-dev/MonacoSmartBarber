// =============================================================================
// ¿Se ve parejo el video de una tablet con una red mala?
//
//   node pruebas/fluidez.mts [--segundos 30] [--lector <otro lector.ts>]
//
// Mete video de verdad (H.264, 720p a 15 por segundo) en el lector de la pantalla, en un
// Chrome real, con distintas formas de llegar; y mira qué sale y cuándo: cuadros que
// vuelven para atrás, tildes y atraso. En el medio cambia a 2K y vuelve, como al agrandar.
// Necesita ffmpeg y Chrome.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import { partirCuadro } from '../../src/lib/monitoreo/cuadros.ts'
import { abrirChrome } from './cdp.mts'

const { values: op } = parseArgs({ options: { segundos: { type: 'string', default: '30' }, lector: { type: 'string', default: join(import.meta.dirname, '../../src/lib/monitoreo/visor/lector.ts') } } })
const SEGUNDOS = Number(op.segundos)
const CPS = 15

/** Cuadros sueltos (Annex B) de un video de prueba. */
function video(ancho: number, alto: number, kbps: number): { clave: boolean; datos: Uint8Array }[] {
  const b = execFileSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${ancho}x${alto}:r=${CPS}`, '-t', String(SEGUNDOS), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-bf', '0', '-g', String(CPS * 3), '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps}k`, '-x264-params', 'aud=1', '-f', 'h264', '-'],
    { maxBuffer: 1 << 28 },
  )
  const cortes: number[] = []
  for (let i = 0; i + 5 < b.length; i++) if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 0 && b[i + 3] === 1 && (b[i + 4] & 31) === 9) cortes.push(i)
  return cortes.map((c, i) => {
    const datos = b.subarray(c + 6, cortes[i + 1] ?? b.length)
    return { clave: datos.includes(Buffer.from([0, 0, 0, 1, 0x67])), datos }
  })
}

let semilla = 7
const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647
const FORMAS: Record<string, (ms: number) => number> = {
  parejo: (ms) => ms,
  'tandas de 200 ms': (ms) => Math.ceil(ms / 200) * 200,
  'tandas de 300 ms': (ms) => Math.ceil(ms / 300) * 300,
  'wifi cargado': (ms) => ms + 20 + azar() * 60 + (azar() < 0.04 ? 150 + azar() * 300 : 0),
  'un bache de 1,5 s': (ms) => (ms > 12_000 && ms < 13_500 ? 13_500 : ms + azar() * 30),
}

const { outputFiles } = await build({ stdin: { contents: `import { LectorDeVideo } from ${JSON.stringify(resolve(op.lector))}; globalThis.Lector = LectorDeVideo`, resolveDir: import.meta.dirname }, bundle: true, write: false, format: 'iife' })
const chica = video(1280, 720, 500)
const grande = video(2304, 1296, 2500)
const filas: Record<string, unknown> = {}
for (const [nombre, forma] of Object.entries(FORMAS)) {
  const p = await abrirChrome()
  // Desde una página segura: sin eso no hay VideoDecoder.
  await p.ir('chrome://version')
  await p.evaluar(outputFiles[0].text + ';1')
  let piso = 0
  const envios: { llega: number; d: string }[] = []
  const desdeGrande = Math.floor(chica.length * 0.6)
  const hastaGrande = Math.floor(chica.length * 0.8)
  let claveG = -1
  for (let i = 0; i < chica.length; i++) {
    const ms = (i * 1000) / CPS
    piso = Math.max(piso, forma(ms))
    const nitida = i >= desdeGrande && i < hastaGrande
    const de = nitida ? grande : chica
    // Al cambiar, primero todo lo que hay desde el último cuadro clave, para ponerse al día.
    const cambio = i === desdeGrande || i === hastaGrande
    if (cambio) claveG = de.slice(0, i + 1).findLastIndex((c) => c.clave)
    for (let k = cambio ? claveG : i; k <= i; k++) {
      const s = { clave: de[k].clave, nitida, alDia: k < i, ts: Math.round((((k * 1000) / CPS) * 90 + (nitida ? 4e9 : 1e6)) % 2 ** 32) }
      for (const x of partirCuadro(de[k].datos, s)) envios.push({ llega: piso, d: Buffer.from(x).toString('base64') })
    }
  }
  await p.evaluar(`globalThis.envios = []; 1`)
  for (let i = 0; i < envios.length; i += 400) await p.evaluar(`envios.push(...${JSON.stringify(envios.slice(i, i + 400))}); 1`)
  const r = await p.evaluar<{ salidas: [number, number, number][]; perdidas: number }>(`(async () => {
    const canal = {}; let perdidas = 0
    const l = new Lector(canal, () => perdidas++)
    const salidas = []; const lee = new MediaStreamTrackProcessor({ track: l.stream.getVideoTracks()[0] }).readable.getReader()
    ;(async () => { for (;;) { const { value: f, done } = await lee.read(); if (done) return; salidas.push([performance.now(), f.timestamp, f.codedWidth]); f.close() } })()
    const bytes = envios.map((e) => Uint8Array.from(atob(e.d), (c) => c.charCodeAt(0)).buffer)
    const t0 = performance.now() + 300
    let i = 0
    await new Promise((ok) => { const dar = () => { const t = performance.now() - t0; while (i < envios.length && envios[i].llega <= t) canal.onmessage({ data: bytes[i++] }); if (i >= envios.length) return setTimeout(ok, 1500); setTimeout(dar, Math.max(0, envios[i].llega - (performance.now() - t0))) }; dar() })
    return { salidas: salidas.map(([a, b, c]) => [a - t0, b / 1000, c]), perdidas }
  })()`)
  await p.cerrar()
  let atras = 0, tildes = 0, peor = 0
  const cada = 1000 / CPS
  for (let i = 1; i < r.salidas.length; i++) {
    const [a, ma, wa] = r.salidas[i - 1]
    const [b, mb, wb] = r.salidas[i]
    if (wa === wb && mb < ma) atras++
    if (b - a > cada * 1.8) tildes++
    peor = Math.max(peor, b - a)
  }
  const cambios = r.salidas.flatMap((s, i) => (i > 0 && s[2] !== r.salidas[i - 1][2] ? [Math.round(s[0] - r.salidas[i - 1][0])] : []))
  filas[nombre] = { 'cuadros vistos': `${r.salidas.length} de ${chica.length}`, 'vuelve para atrás': atras, 'tildes (>120 ms)': tildes, 'peor ms': Math.round(peor), 'al cambiar de calidad ms': cambios.join(' y '), perdidas: r.perdidas }
}
console.log(`${SEGUNDOS} s de video en Chrome`)
console.table(filas)
