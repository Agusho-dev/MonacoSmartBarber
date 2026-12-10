// =============================================================================
// H.264 sobre RTP: de los paquetes de la cámara a cuadros enteros, y de vuelta a
// paquetes chicos para el navegador. Sin decodificar: son los mismos bytes.
//
// Hay que rearmar los paquetes porque los de la cámara vienen sobre TCP y pueden
// pesar lo que quieran; por WebRTC (UDP) uno de más de ~1.200 bytes se pierde.
// Y porque el navegador necesita los parámetros (SPS y PPS) adentro del video,
// delante de cada cuadro clave, y no todas las cámaras los repiten.
// =============================================================================

export const NAL_CUADRO_CLAVE = 5
export const NAL_SPS = 7
export const NAL_PPS = 8

export interface Cuadro {
  /** Las unidades NAL del cuadro, sin código de inicio. */
  nales: Buffer[]
  /** Reloj de 90 kHz de la cámara. */
  ts: number
  clave: boolean
  bytes: number
  /** Cuándo llegó al puente (ms). */
  llego: number
}

export interface PaqueteRtp {
  marcador: boolean
  payload: number
  seq: number
  ts: number
  datos: Buffer
}

/** Lee la cabecera RTP. Null si el paquete no es válido. */
export function leerRtp(b: Buffer): PaqueteRtp | null {
  if (b.length < 12 || b[0] >> 6 !== 2) return null
  const conRelleno = (b[0] & 0x20) !== 0
  const conExtension = (b[0] & 0x10) !== 0
  let o = 12 + (b[0] & 0x0f) * 4
  if (conExtension) {
    if (b.length < o + 4) return null
    o += 4 + b.readUInt16BE(o + 2) * 4
  }
  let fin = b.length
  if (conRelleno) fin -= b[b.length - 1]
  if (fin < o) return null
  return { marcador: (b[1] & 0x80) !== 0, payload: b[1] & 0x7f, seq: b.readUInt16BE(2), ts: b.readUInt32BE(4), datos: b.subarray(o, fin) }
}

/** Los SPS y PPS que la cámara anuncia en el SDP (`sprop-parameter-sets`). */
export function parametrosDelSdp(sprop: string | undefined): { sps: Buffer | null; pps: Buffer | null } {
  let sps: Buffer | null = null
  let pps: Buffer | null = null
  for (const p of (sprop ?? '').split(',')) {
    if (!p) continue
    const b = Buffer.from(p, 'base64')
    if (b.length < 2) continue
    if ((b[0] & 0x1f) === NAL_SPS) sps ??= b
    if ((b[0] & 0x1f) === NAL_PPS) pps ??= b
  }
  return { sps, pps }
}

/**
 * Junta los paquetes en cuadros. Un hueco en la secuencia tira el cuadro que se
 * estaba armando (le falta un pedazo) y sigue con el próximo.
 */
export class ArmadorDeCuadros {
  sps: Buffer | null
  pps: Buffer | null
  perdidos = 0
  private readonly alCuadro: (c: Cuadro) => void
  private nales: Buffer[] = []
  private fragmento: Buffer[] | null = null
  private ts: number | null = null
  private seq: number | null = null
  private roto = false

  constructor(inicial: { sps: Buffer | null; pps: Buffer | null }, alCuadro: (c: Cuadro) => void) {
    this.sps = inicial.sps
    this.pps = inicial.pps
    this.alCuadro = alCuadro
  }

  recibir(crudo: Buffer): void {
    const p = leerRtp(crudo)
    if (!p || p.datos.length < 1) return
    if (this.seq !== null) {
      const salto = (p.seq - this.seq) & 0xffff
      if (salto === 0) return // repetido
      if (salto !== 1) {
        this.perdidos += salto < 0x8000 ? salto - 1 : 0
        this.roto = true
        this.fragmento = null
      }
    }
    this.seq = p.seq
    // Cambió la hora sin que llegara el marcador: el cuadro anterior terminó.
    if (this.ts !== null && p.ts !== this.ts) this.terminar()
    this.ts = p.ts

    const d = p.datos
    const tipo = d[0] & 0x1f
    if (tipo >= 1 && tipo <= 23) this.agregar(Buffer.from(d))
    else if (tipo === 24) {
      // STAP-A: varias NAL chicas en un paquete.
      for (let o = 1; o + 2 <= d.length; ) {
        const n = d.readUInt16BE(o)
        o += 2
        if (n === 0 || o + n > d.length) break
        this.agregar(Buffer.from(d.subarray(o, o + n)))
        o += n
      }
    } else if (tipo === 28 && d.length > 2) {
      // FU-A: una NAL grande en varios paquetes.
      const inicio = (d[1] & 0x80) !== 0
      const fin = (d[1] & 0x40) !== 0
      if (inicio) this.fragmento = [Buffer.from([(d[0] & 0xe0) | (d[1] & 0x1f)])]
      if (this.fragmento) {
        this.fragmento.push(Buffer.from(d.subarray(2)))
        if (fin) {
          const entera = Buffer.concat(this.fragmento)
          this.fragmento = null
          this.agregar(entera)
        }
      } else this.roto = true
    }
    if (p.marcador) this.terminar()
  }

  private agregar(nal: Buffer): void {
    const tipo = nal[0] & 0x1f
    if (tipo === NAL_SPS) this.sps = nal
    else if (tipo === NAL_PPS) this.pps = nal
    // Sólo la imagen: los SEI, el AUD y el relleno no le sirven al navegador, y
    // los parámetros se agregan al salir.
    else if (tipo >= 1 && tipo <= 5) this.nales.push(nal)
  }

  private terminar(): void {
    const { nales, roto, ts } = this
    this.nales = []
    this.fragmento = null
    this.roto = false
    if (nales.length === 0 || ts === null || roto) return
    const clave = nales.some((n) => (n[0] & 0x1f) === NAL_CUADRO_CLAVE)
    let bytes = 0
    for (const n of nales) bytes += n.length
    this.alCuadro({ nales, ts, clave, bytes, llego: performance.now() })
  }
}

export interface PaqueteSaliente { datos: Buffer; marcador: boolean }

/** Lo que entra en un paquete de WebRTC sin que la red lo parta. */
export const MAX_PAYLOAD = 1180

/** Un cuadro en paquetes listos para WebRTC, con sus parámetros delante si es clave. */
export function empaquetar(c: Cuadro, sps: Buffer | null, pps: Buffer | null, max = MAX_PAYLOAD): PaqueteSaliente[] {
  const salida: PaqueteSaliente[] = []
  if (c.clave && sps && pps) {
    if (1 + 2 + sps.length + 2 + pps.length <= max) {
      const cab = Buffer.allocUnsafe(1 + 2 + sps.length + 2 + pps.length)
      // El NRI del STAP-A es el más alto de lo que lleva adentro.
      cab[0] = (Math.max(sps[0] & 0x60, pps[0] & 0x60) || 0x60) | 24
      cab.writeUInt16BE(sps.length, 1)
      sps.copy(cab, 3)
      cab.writeUInt16BE(pps.length, 3 + sps.length)
      pps.copy(cab, 5 + sps.length)
      salida.push({ datos: cab, marcador: false })
    } else salida.push({ datos: sps, marcador: false }, { datos: pps, marcador: false })
  }
  for (const nal of c.nales) {
    if (nal.length <= max) {
      salida.push({ datos: nal, marcador: false })
      continue
    }
    const indicador = (nal[0] & 0xe0) | 28
    const tipo = nal[0] & 0x1f
    const trozo = max - 2
    for (let o = 1; o < nal.length; o += trozo) {
      const hasta = Math.min(nal.length, o + trozo)
      const b = Buffer.allocUnsafe(2 + hasta - o)
      b[0] = indicador
      b[1] = tipo | (o === 1 ? 0x80 : 0) | (hasta === nal.length ? 0x40 : 0)
      nal.copy(b, 2, o, hasta)
      salida.push({ datos: b, marcador: false })
    }
  }
  if (salida.length) salida[salida.length - 1].marcador = true
  return salida
}

// ── El tamaño de la imagen, del SPS ─────────────────────────────────────────

class LectorDeBits {
  private readonly b: Buffer
  private o = 0
  constructor(b: Buffer) {
    this.b = b
  }
  bit(): number {
    const v = this.o >> 3 < this.b.length ? (this.b[this.o >> 3] >> (7 - (this.o & 7))) & 1 : 0
    this.o++
    return v
  }
  bits(n: number): number {
    let v = 0
    for (let i = 0; i < n; i++) v = v * 2 + this.bit()
    return v
  }
  /** Exp-Golomb sin signo. */
  ue(): number {
    let ceros = 0
    while (this.bit() === 0 && ceros < 32) ceros++
    return ceros === 0 ? 0 : 2 ** ceros - 1 + this.bits(ceros)
  }
  se(): number {
    const v = this.ue()
    return v % 2 ? (v + 1) / 2 : -v / 2
  }
}

export interface DatosSps {
  perfil: number
  nivel: number
  ancho: number
  alto: number
  /** chroma_format_idc (1 = 4:2:0) y las profundidades menos 8: el MP4 las repite para los perfiles High. */
  croma: number
  bitsLuma: number
  bitsCroma: number
}

export function leerSps(sps: Buffer): DatosSps | null {
  if (sps.length < 5 || (sps[0] & 0x1f) !== NAL_SPS) return null
  // Se sacan los bytes de emulación (00 00 03 → 00 00).
  const limpio: number[] = []
  for (let i = 1; i < sps.length; i++) {
    if (i >= 3 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0) continue
    limpio.push(sps[i])
  }
  const r = new LectorDeBits(Buffer.from(limpio))
  const perfil = r.bits(8)
  r.bits(8)
  const nivel = r.bits(8)
  r.ue()
  let croma = 1
  let bitsLuma = 0
  let bitsCroma = 0
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(perfil)) {
    croma = r.ue()
    if (croma === 3) r.bit()
    bitsLuma = r.ue()
    bitsCroma = r.ue()
    r.bit()
    if (r.bit()) {
      for (let i = 0; i < (croma !== 3 ? 8 : 12); i++) {
        if (!r.bit()) continue
        let ultimo = 8
        let proximo = 8
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (proximo !== 0) proximo = (ultimo + r.se() + 256) % 256
          ultimo = proximo === 0 ? ultimo : proximo
        }
      }
    }
  }
  r.ue()
  const orden = r.ue()
  if (orden === 0) r.ue()
  else if (orden === 1) {
    r.bit()
    r.se()
    r.se()
    const n = r.ue()
    for (let i = 0; i < n && i < 256; i++) r.se()
  }
  r.ue()
  r.bit()
  const anchoMb = r.ue() + 1
  const altoMapa = r.ue() + 1
  const soloCuadros = r.bit()
  if (!soloCuadros) r.bit()
  r.bit()
  let ancho = anchoMb * 16
  let alto = (2 - soloCuadros) * altoMapa * 16
  if (r.bit()) {
    const [izq, der, arr, aba] = [r.ue(), r.ue(), r.ue(), r.ue()]
    const ux = croma === 0 || croma === 3 ? 1 : 2
    const uy = (croma === 1 ? 2 : 1) * (2 - soloCuadros)
    ancho -= (izq + der) * ux
    alto -= (arr + aba) * uy
  }
  if (ancho < 16 || alto < 16 || ancho > 8192 || alto > 8192) return null
  return { perfil, nivel, ancho, alto, croma, bitsLuma, bitsCroma }
}
