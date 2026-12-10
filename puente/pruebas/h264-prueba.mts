// Video H.264 de verdad para las pruebas (ffmpeg), separado en cuadros como los
// arma el puente: sólo las NAL de imagen, con el SPS y el PPS aparte.
import { spawnSync } from 'node:child_process'

export const hayFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0

export interface VideoDePrueba {
  sps: Buffer
  pps: Buffer
  cuadros: { nales: Buffer[]; clave: boolean }[]
}

/** Separa un H.264 «Annex B» en sus NAL. */
export function nalesDe(b: Buffer): Buffer[] {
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

export function videoDePrueba(op: { ancho: number; alto: number; cps: number; segundos: number; gop: number; perfil?: string }): VideoDePrueba {
  const r = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${op.ancho}x${op.alto}:rate=${op.cps}`, '-t', String(op.segundos), '-c:v', 'libx264', '-profile:v', op.perfil ?? 'high', '-bf', '0', '-g', String(op.gop), '-keyint_min', String(op.gop), '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-f', 'h264', 'pipe:1'],
    { maxBuffer: 256 * 1024 * 1024 },
  )
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr?.toString()}`)
  let sps: Buffer | null = null
  let pps: Buffer | null = null
  const cuadros: VideoDePrueba['cuadros'] = []
  for (const n of nalesDe(r.stdout)) {
    const tipo = n[0] & 0x1f
    if (tipo === 7) sps ??= Buffer.from(n)
    else if (tipo === 8) pps ??= Buffer.from(n)
    else if (tipo === 1 || tipo === 5) cuadros.push({ nales: [Buffer.from(n)], clave: tipo === 5 })
  }
  if (!sps || !pps) throw new Error('ffmpeg no dio SPS/PPS')
  return { sps, pps, cuadros }
}

export interface Medida { ancho: number; alto: number; cuadros: number; duracion: number; codec: string; errores: string }

/** Lo que ve ffprobe de un MP4, y si ffmpeg lo puede decodificar entero. */
export function medirMp4(archivo: string): Medida {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_read_frames:format=duration', '-of', 'json', archivo])
  if (r.status !== 0) throw new Error(`ffprobe: ${r.stderr.toString()}`)
  const j = JSON.parse(r.stdout.toString()) as { streams: { codec_name: string; width: number; height: number; nb_read_frames: string }[]; format: { duration: string } }
  const s = j.streams[0]
  const errores = spawnSync('ffmpeg', ['-v', 'error', '-i', archivo, '-f', 'null', '-']).stderr.toString().trim()
  return { ancho: s.width, alto: s.height, cuadros: Number(s.nb_read_frames), duracion: Number(j.format.duration), codec: s.codec_name, errores }
}
