// =============================================================================
// Un tramo de video H.264 como MP4, con el índice ADELANTE: así se puede ver
// mientras baja (Drive, el navegador, el celular) sin leer el archivo entero.
//
//   [ ftyp ][ moov: el índice de cada cuadro ][ mdat: los cuadros ]
//
// Los cuadros ya están guardados tal como van en el mdat (cada NAL con su largo de
// 4 bytes adelante). Al cerrar el tramo se arma sólo la cabecera, con el índice de
// 9 bytes por cuadro que se fue anotando; el archivo es la cabecera y los cuadros,
// uno detrás del otro, sin copiar nada.
//
// Sólo video: el sonido de la cámara (G.711) no entra en un MP4 que se vea en
// cualquier lado, y grabar lo que hablan los clientes es otro tema.
// =============================================================================

/** El reloj de la cámara (RTP): 90.000 por segundo. */
export const RELOJ_VIDEO = 90_000

/** Por cuadro: su largo (4), su duración en el reloj de la cámara (4) y si es clave (1). */
export const BYTES_POR_CUADRO = 9

export interface EntradaIndice {
  tam: number
  dur: number
  clave: boolean
}

export function anotar(destino: Uint8Array, o: number, e: EntradaIndice): void {
  const v = new DataView(destino.buffer, destino.byteOffset, destino.byteLength)
  v.setUint32(o, e.tam)
  v.setUint32(o + 4, e.dur)
  destino[o + 8] = e.clave ? 1 : 0
}

export interface ResumenIndice {
  cuadros: number
  /** Lo que ocupan los cuadros. */
  bytes: number
  /** En el reloj de la cámara. */
  duracion: number
}

/** Lo que dice un índice. Un pedazo final a medias (un corte a mitad de una escritura) no cuenta. */
export function resumirIndice(indice: Uint8Array, maxBytes = Infinity): ResumenIndice {
  const v = new DataView(indice.buffer, indice.byteOffset, indice.byteLength)
  const n = Math.floor(indice.length / BYTES_POR_CUADRO)
  let bytes = 0
  let duracion = 0
  let cuadros = 0
  for (let i = 0; i < n; i++) {
    const tam = v.getUint32(i * BYTES_POR_CUADRO)
    // Los datos de un cuadro pueden no haber llegado a escribirse: se corta ahí.
    if (bytes + tam > maxBytes) break
    bytes += tam
    duracion += v.getUint32(i * BYTES_POR_CUADRO + 4)
    cuadros++
  }
  return { cuadros, bytes, duracion }
}

/** Un cuadro de la cámara como va en el MP4: cada NAL con su largo adelante. */
export function aMuestra(nales: readonly Uint8Array[]): Uint8Array {
  let n = 0
  for (const x of nales) n += 4 + x.length
  const b = new Uint8Array(n)
  const v = new DataView(b.buffer)
  let o = 0
  for (const x of nales) {
    v.setUint32(o, x.length)
    b.set(x, o + 4)
    o += 4 + x.length
  }
  return b
}

// ── Las cajas ───────────────────────────────────────────────────────────────

const texto = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0) & 0xff)

/** Sin «...valores» para las listas largas: un tramo tiene miles de cuadros. */
function numeros(bytes: number, ...valores: number[]): Uint8Array {
  return lista(bytes, valores)
}

function lista(bytes: number, valores: readonly number[]): Uint8Array {
  const b = new Uint8Array(bytes * valores.length)
  const v = new DataView(b.buffer)
  valores.forEach((x, i) => {
    if (bytes === 1) v.setUint8(i, x)
    else if (bytes === 2) v.setUint16(i * 2, x)
    else v.setUint32(i * 4, x >>> 0)
  })
  return b
}
const u8 = (...v: number[]) => numeros(1, ...v)
const u16 = (...v: number[]) => numeros(2, ...v)
const u32 = (...v: number[]) => numeros(4, ...v)
const ceros = (n: number) => new Uint8Array(n)

function juntar(partes: readonly Uint8Array[]): Uint8Array {
  let n = 0
  for (const p of partes) n += p.length
  const b = new Uint8Array(n)
  let o = 0
  for (const p of partes) {
    b.set(p, o)
    o += p.length
  }
  return b
}

function caja(tipo: string, ...contenido: Uint8Array[]): Uint8Array {
  const cuerpo = juntar(contenido)
  return juntar([u32(8 + cuerpo.length), texto(tipo), cuerpo])
}

/** Una caja con versión (0) y banderas. */
const cajaPlena = (tipo: string, banderas: number, ...contenido: Uint8Array[]) => caja(tipo, u32(banderas & 0xffffff), ...contenido)

/** La matriz de una imagen derecha. */
const MATRIZ = u32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000)

/** Segundos desde 1904, como cuenta el MP4. */
const fechaMp4 = (ms: number) => Math.floor(ms / 1000) + 2_082_844_800

export interface DatosCabecera {
  sps: Uint8Array
  pps: Uint8Array
  ancho: number
  alto: number
  /** Del SPS: los perfiles High llevan el formato de color en el avcC. */
  perfil: { croma: number; bitsLuma: number; bitsCroma: number } | null
  indice: Uint8Array
  /** Cuándo empezó (ms). */
  creado: number
  /** Hasta dónde hay cuadros guardados: el índice puede ir un poco adelante. */
  maxBytes?: number
}

export interface Cabecera {
  /** ftyp + moov + el comienzo del mdat. Después van los cuadros. */
  cabecera: Uint8Array
  /** Cuántos bytes de cuadros van detrás. */
  datos: number
  cuadros: number
  /** En el reloj de la cámara. */
  duracion: number
}

/** La cabecera del MP4. Null si el índice no tiene ningún cuadro. */
export function cabeceraMp4(d: DatosCabecera): Cabecera | null {
  const r = resumirIndice(d.indice, d.maxBytes)
  if (r.cuadros === 0) return null
  const n = r.cuadros
  const v = new DataView(d.indice.buffer, d.indice.byteOffset, d.indice.byteLength)
  const tam = (i: number) => v.getUint32(i * BYTES_POR_CUADRO)
  const dur = (i: number) => v.getUint32(i * BYTES_POR_CUADRO + 4)
  const clave = (i: number) => d.indice[i * BYTES_POR_CUADRO + 8] === 1

  // stts: las duraciones, juntando las iguales seguidas.
  const tiempos: number[] = []
  for (let i = 0; i < n; i++) {
    const x = dur(i)
    if (tiempos.length && tiempos[tiempos.length - 1] === x) tiempos[tiempos.length - 2]++
    else tiempos.push(1, x)
  }
  const claves: number[] = []
  for (let i = 0; i < n; i++) if (clave(i)) claves.push(i + 1)
  const tamanos = new Uint8Array(n * 4)
  const vt = new DataView(tamanos.buffer)
  for (let i = 0; i < n; i++) vt.setUint32(i * 4, tam(i))

  const creado = fechaMp4(d.creado)
  const ms = Math.round((r.duracion / RELOJ_VIDEO) * 1000)
  const avcC = caja(
    'avcC',
    u8(1, d.sps[1] ?? 0, d.sps[2] ?? 0, d.sps[3] ?? 0, 0xff, 0xe1),
    u16(d.sps.length),
    d.sps,
    u8(1),
    u16(d.pps.length),
    d.pps,
    // ISO 14496-15: los perfiles High repiten el formato de color.
    ...(d.perfil && [100, 110, 122, 144].includes(d.sps[1] ?? 0) ? [u8(0xfc | (d.perfil.croma & 3), 0xf8 | (d.perfil.bitsLuma & 7), 0xf8 | (d.perfil.bitsCroma & 7), 0)] : []),
  )
  const nombreCompresor = ceros(32)
  const avc1 = caja(
    'avc1',
    ceros(6),
    u16(1), // data_reference_index
    ceros(16),
    u16(d.ancho, d.alto),
    u32(0x00480000, 0x00480000, 0), // 72 ppp
    u16(1), // frame_count
    nombreCompresor,
    u16(0x0018, 0xffff),
    avcC,
  )
  const stbl = (desplazamiento: number) =>
    caja(
      'stbl',
      cajaPlena('stsd', 0, u32(1), avc1),
      cajaPlena('stts', 0, u32(tiempos.length / 2), lista(4, tiempos)),
      cajaPlena('stss', 0, u32(claves.length), lista(4, claves)),
      // Un solo bloque con todos los cuadros.
      cajaPlena('stsc', 0, u32(1, 1, n, 1)),
      cajaPlena('stsz', 0, u32(0, n), tamanos),
      cajaPlena('stco', 0, u32(1, desplazamiento)),
    )
  const moov = (desplazamiento: number) =>
    caja(
      'moov',
      cajaPlena('mvhd', 0, u32(creado, creado, 1000, ms, 0x00010000), u16(0x0100), ceros(10), MATRIZ, ceros(24), u32(2)),
      caja(
        'trak',
        cajaPlena('tkhd', 3, u32(creado, creado, 1, 0, ms), ceros(8), u16(0, 0, 0, 0), MATRIZ, u32(d.ancho * 0x10000, d.alto * 0x10000)),
        caja(
          'mdia',
          cajaPlena('mdhd', 0, u32(creado, creado, RELOJ_VIDEO, r.duracion), u16(0x55c4, 0)),
          cajaPlena('hdlr', 0, u32(0), texto('vide'), ceros(12), texto('Camara\0')),
          caja('minf', cajaPlena('vmhd', 1, ceros(8)), caja('dinf', cajaPlena('dref', 0, u32(1), cajaPlena('url ', 1))), stbl(desplazamiento)),
        ),
      ),
    )

  const ftyp = caja('ftyp', texto('isom'), u32(0x200), texto('isomiso2avc1mp41'))
  // El largo del moov no depende del número que va en stco: se arma una vez para medirlo.
  const largoMoov = moov(0).length
  const inicio = ftyp.length + largoMoov + 8
  if (8 + r.bytes > 0xffffffff) throw new Error('Un tramo de más de 4 GB no entra en este MP4.')
  return { cabecera: juntar([ftyp, moov(inicio), u32(8 + r.bytes), texto('mdat')]), datos: r.bytes, cuadros: n, duracion: r.duracion }
}
