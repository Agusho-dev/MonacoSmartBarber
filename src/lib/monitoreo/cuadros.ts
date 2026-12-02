// =============================================================================
// Monitoreo: el video de una tablet, cuadro por cuadro.
//
// Una compu manda el video por WebRTC como lo haría una videollamada. Una tablet no
// puede: el navegador no deja meter en una pista un video que ya viene comprimido, y
// volver a comprimirlo la dejaría sin aire. Entonces manda los cuadros tal como los
// dio la cámara por un canal de datos de la misma conexión, y los descomprime quien
// mira (visor/lector.ts).
//
// El canal es ordenado y sin pérdidas, uno por cámara. Un cuadro se parte en pedazos
// chicos porque algunos navegadores no aceptan mensajes grandes.
//
// Lo usan los dos lados: puente/src/tablet y el panel. Módulo PURO.
// =============================================================================

/** El nombre del canal de una cámara: `v1:<id>`. */
export const PREFIJO_CANAL = 'v1:'

const CABECERA = 12
const PEDAZO = 16 * 1024 - CABECERA
/** Más grande que esto no es un cuadro de estas cámaras. */
const TOPE_CUADRO = 8 * 1024 * 1024

const PRIMERO = 1
const ULTIMO = 2
const CLAVE = 4
const NITIDA = 8
const AL_DIA = 16

export interface SobreElCuadro {
  /** Se puede empezar a ver desde éste. Trae adelante los parámetros del video. */
  clave: boolean
  /** De la imagen 2K; si no, de la liviana. */
  nitida: boolean
  /** Es viejo: hay que pasarlo por el decodificador para llegar al de ahora, pero no mostrarlo. */
  alDia: boolean
  /** La hora de la cámara, en 1/90.000 de segundo. Da la vuelta cada 13 horas. */
  ts: number
}

export interface CuadroEntero extends SobreElCuadro { datos: Uint8Array<ArrayBuffer> }

export function partirCuadro(datos: Uint8Array, s: SobreElCuadro): Uint8Array<ArrayBuffer>[] {
  const pedazos: Uint8Array<ArrayBuffer>[] = []
  const bandera = (s.clave ? CLAVE : 0) | (s.nitida ? NITIDA : 0) | (s.alDia ? AL_DIA : 0)
  for (let o = 0; o < datos.length || o === 0; o += PEDAZO) {
    const parte = datos.subarray(o, o + PEDAZO)
    const p = new Uint8Array(CABECERA + parte.length)
    const v = new DataView(p.buffer)
    v.setUint8(0, bandera | (o === 0 ? PRIMERO : 0) | (o + PEDAZO >= datos.length ? ULTIMO : 0))
    v.setUint32(4, s.ts >>> 0)
    v.setUint32(8, datos.length)
    p.set(parte, CABECERA)
    pedazos.push(p)
  }
  return pedazos
}

/** Junta los pedazos. Lo que no cierra se descarta: el próximo cuadro empieza de cero. */
export class JuntadorDeCuadros {
  private datos: Uint8Array<ArrayBuffer> | null = null
  private lleno = 0

  recibir(m: ArrayBuffer): CuadroEntero | null {
    if (m.byteLength < CABECERA) return null
    const v = new DataView(m)
    const b = v.getUint8(0)
    const largo = v.getUint32(8)
    if (b & PRIMERO) {
      this.datos = largo > 0 && largo <= TOPE_CUADRO ? new Uint8Array(largo) : null
      this.lleno = 0
    }
    const parte = new Uint8Array(m, CABECERA)
    if (!this.datos || this.datos.length !== largo || this.lleno + parte.length > largo) {
      this.datos = null
      return null
    }
    this.datos.set(parte, this.lleno)
    this.lleno += parte.length
    if (!(b & ULTIMO)) return null
    const datos = this.datos
    const entero = this.lleno === largo
    this.datos = null
    return entero ? { datos, clave: (b & CLAVE) !== 0, nitida: (b & NITIDA) !== 0, alDia: (b & AL_DIA) !== 0, ts: v.getUint32(4) } : null
  }
}
