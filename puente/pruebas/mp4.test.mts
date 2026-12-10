// El MP4 que arma el grabador, contra ffprobe y ffmpeg: que se lea entero, con
// el tamaño, la cantidad de cuadros y la duración de lo que se grabó.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { leerSps } from '../src/h264.mts'
import { aMuestra, anotar, BYTES_POR_CUADRO, cabeceraMp4, resumirIndice } from '../src/mp4.mts'

const hayFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0

/** Separa un H.264 «Annex B» en sus NAL. */
function nalesDe(b: Buffer): Buffer[] {
  const nales: Buffer[] = []
  let inicio = -1
  for (let i = 0; i + 3 <= b.length; i++) {
    const largo = b[i] === 0 && b[i + 1] === 0 ? (b[i + 2] === 1 ? 3 : b[i + 2] === 0 && b[i + 3] === 1 ? 4 : 0) : 0
    if (!largo) continue
    if (inicio >= 0) nales.push(b.subarray(inicio, i))
    inicio = i + largo
    i += largo - 1
  }
  if (inicio >= 0) nales.push(b.subarray(inicio))
  return nales
}

interface Grabado { sps: Buffer; pps: Buffer; muestras: Uint8Array[]; claves: boolean[] }

function grabar(op: { ancho: number; alto: number; cps: number; segundos: number; perfil: string; gop: number }): Grabado {
  const r = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${op.ancho}x${op.alto}:rate=${op.cps}`, '-t', String(op.segundos), '-c:v', 'libx264', '-profile:v', op.perfil, '-bf', '0', '-g', String(op.gop), '-keyint_min', String(op.gop), '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-f', 'h264', 'pipe:1'],
    { maxBuffer: 64 * 1024 * 1024 },
  )
  assert.equal(r.status, 0, r.stderr?.toString())
  let sps: Buffer | null = null
  let pps: Buffer | null = null
  const muestras: Uint8Array[] = []
  const claves: boolean[] = []
  for (const n of nalesDe(r.stdout)) {
    const tipo = n[0] & 0x1f
    if (tipo === 7) sps ??= n
    else if (tipo === 8) pps ??= n
    else if (tipo === 1 || tipo === 5) {
      muestras.push(aMuestra([n]))
      claves.push(tipo === 5)
    }
  }
  assert.ok(sps && pps)
  return { sps, pps, muestras, claves }
}

function indiceDe(g: Grabado, dur: (i: number) => number): Uint8Array {
  const indice = new Uint8Array(g.muestras.length * BYTES_POR_CUADRO)
  g.muestras.forEach((m, i) => anotar(indice, i * BYTES_POR_CUADRO, { tam: m.length, dur: dur(i), clave: g.claves[i] }))
  return indice
}

function probar(archivo: string): { ancho: number; alto: number; cuadros: number; duracion: number; codec: string } {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_read_frames:format=duration', '-of', 'json', archivo])
  assert.equal(r.status, 0, r.stderr.toString())
  const j = JSON.parse(r.stdout.toString()) as { streams: { codec_name: string; width: number; height: number; nb_read_frames: string }[]; format: { duration: string } }
  const s = j.streams[0]
  return { ancho: s.width, alto: s.height, cuadros: Number(s.nb_read_frames), duracion: Number(j.format.duration), codec: s.codec_name }
}

/** Decodifica el archivo entero: cualquier error de ffmpeg sale en stderr. */
function decodificar(archivo: string): string {
  return spawnSync('ffmpeg', ['-v', 'error', '-i', archivo, '-f', 'null', '-']).stderr.toString().trim()
}

test('un tramo grabado se lee entero, con su tamaño, sus cuadros y su duración', { skip: !hayFfmpeg && 'falta ffmpeg' }, () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'mp4-'))
  try {
    for (const caso of [
      { ancho: 640, alto: 360, cps: 15, segundos: 4, perfil: 'high', gop: 30 },
      { ancho: 1280, alto: 720, cps: 12, segundos: 3, perfil: 'main', gop: 24 },
      { ancho: 320, alto: 240, cps: 10, segundos: 2, perfil: 'baseline', gop: 10 },
    ]) {
      const g = grabar(caso)
      const dur = Math.round(90_000 / caso.cps)
      // Un reloj de cámara que no es parejo: cada tanto un cuadro tarda un poco más.
      const indice = indiceDe(g, (i) => dur + (i % 7 === 3 ? 90 : 0))
      const datos = Buffer.concat(g.muestras)
      const s = leerSps(g.sps)!
      const c = cabeceraMp4({ sps: g.sps, pps: g.pps, ancho: s.ancho, alto: s.alto, perfil: s, indice, creado: Date.UTC(2026, 11, 10, 17) })!
      assert.equal(c.datos, datos.length)
      assert.equal(c.cuadros, g.muestras.length)
      const archivo = join(carpeta, `${caso.perfil}.mp4`)
      writeFileSync(archivo, Buffer.concat([c.cabecera, datos]))
      const p = probar(archivo)
      assert.equal(p.codec, 'h264')
      assert.deepEqual([p.ancho, p.alto], [caso.ancho, caso.alto])
      assert.equal(p.cuadros, g.muestras.length)
      assert.ok(Math.abs(p.duracion - c.duracion / 90_000) < 0.1, `duración ${p.duracion} contra ${c.duracion / 90_000}`)
      assert.equal(decodificar(archivo), '', `${caso.perfil}: ffmpeg encontró errores`)
    }
  } finally {
    rmSync(carpeta, { recursive: true, force: true })
  }
})

test('un índice cortado a mitad, o con cuadros que no llegaron a guardarse, se arma hasta donde hay', { skip: !hayFfmpeg && 'falta ffmpeg' }, () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'mp4-'))
  try {
    const g = grabar({ ancho: 320, alto: 180, cps: 15, segundos: 3, perfil: 'high', gop: 15 })
    const indice = indiceDe(g, () => 6000)
    const s = leerSps(g.sps)!
    // Un corte de luz a mitad del último renglón del índice.
    const cortado = indice.subarray(0, indice.length - 4)
    // Y los datos del último cuadro anotado, a medio escribir.
    const datos = Buffer.concat(g.muestras.slice(0, -2))
    const parcial = Buffer.concat([datos, Buffer.from(g.muestras.at(-2)!).subarray(0, 10)])
    const c = cabeceraMp4({ sps: g.sps, pps: g.pps, ancho: s.ancho, alto: s.alto, perfil: s, indice: cortado, creado: Date.now(), maxBytes: parcial.length })!
    assert.equal(c.cuadros, g.muestras.length - 2)
    assert.equal(c.datos, datos.length)
    const archivo = join(carpeta, 'cortado.mp4')
    writeFileSync(archivo, Buffer.concat([c.cabecera, parcial.subarray(0, c.datos)]))
    assert.equal(probar(archivo).cuadros, g.muestras.length - 2)
    assert.equal(decodificar(archivo), '')
  } finally {
    rmSync(carpeta, { recursive: true, force: true })
  }
})

test('sin cuadros no hay archivo', () => {
  assert.equal(cabeceraMp4({ sps: new Uint8Array([0x67, 100, 0, 30]), pps: new Uint8Array([0x68]), ancho: 1, alto: 1, perfil: null, indice: new Uint8Array(5), creado: 0 }), null)
  assert.deepEqual(resumirIndice(new Uint8Array(0)), { cuadros: 0, bytes: 0, duracion: 0 })
})
