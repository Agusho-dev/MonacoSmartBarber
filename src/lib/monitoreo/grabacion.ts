// =============================================================================
// Monitoreo: la grabación en Google Drive. Lo que comparten el puente (puente/)
// y el panel. Módulo PURO: sin imports, para que el puente lo empaquete igual.
//
//   puente ──latido──► panel: qué está grabando, cuánto tiene por subir
//   panel ──latido──► puente: si tiene que grabar y cuántos días se guarda
//   puente ──POST /api/monitoreo/puente/grabacion──► panel: «abrime una subida»
//   puente ──PUT (los bytes)──► Google Drive, directo
// =============================================================================

/** Cada cuánto se corta un archivo. Los cortes van con el reloj: 14.00, 14.15, 14.30… */
export const SEGUNDOS_POR_ARCHIVO = 900

/** El primer archivo después de conectar el Drive dura poco: así se ve enseguida que anda. */
export const SEGUNDOS_PRIMER_ARCHIVO = 60

export const DIAS_POR_DEFECTO = 30
export const DIAS_POSIBLES = [7, 15, 30, 60, 90] as const

/** De a cuánto se mandan los bytes a Google (tiene que ser múltiplo de 256 KiB). */
export const TROZO_SUBIDA = 8 * 1024 * 1024

/** Un archivo nunca pesa más que esto (15 minutos en 2K a 4 Mbps son ~450 MB). */
export const MAX_BYTES_ARCHIVO = 2 * 1024 ** 3

/** Un archivo nunca dura más que esto, aunque la cámara tarde en mandar un cuadro clave. */
export const MAX_SEGUNDOS_ARCHIVO = 30 * 60

/** Lo que el panel le contesta al puente en cada latido. Un panel viejo no lo manda: no se graba. */
export interface OrdenGrabacion {
  activa: boolean
  dias: number
  segundos: number
}

export const SIN_GRABAR: OrdenGrabacion = { activa: false, dias: DIAS_POR_DEFECTO, segundos: SEGUNDOS_POR_ARCHIVO }

/** Lo que llega en el latido, revisado: un valor raro vale lo de siempre. */
export function leerOrdenGrabacion(x: unknown): OrdenGrabacion {
  if (!x || typeof x !== 'object') return SIN_GRABAR
  const o = x as Record<string, unknown>
  const dias = typeof o.dias === 'number' && o.dias >= 1 && o.dias <= 365 ? Math.round(o.dias) : DIAS_POR_DEFECTO
  const segundos = typeof o.segundos === 'number' && o.segundos >= 20 && o.segundos <= MAX_SEGUNDOS_ARCHIVO ? Math.round(o.segundos) : SEGUNDOS_POR_ARCHIVO
  return { activa: o.activa === true, dias, segundos }
}

/** Por qué un puente no está subiendo. */
export type ErrorGrabacion =
  /** No llega a Google (o a nuestro panel): internet del local. */
  | 'sin_internet'
  /** El Drive está lleno. */
  | 'drive_lleno'
  /** Google rechaza la subida por otra cosa. */
  | 'drive'
  /** El Drive no está conectado (o se desconectó): los archivos esperan en el local. */
  | 'sin_drive'
  /** No queda lugar en la tablet o en la compu para guardar lo que espera. */
  | 'sin_lugar'
  /** No se pudo escribir en la tablet o en la compu. */
  | 'almacen'

export const ERRORES_GRABACION: readonly ErrorGrabacion[] = ['sin_internet', 'drive_lleno', 'drive', 'sin_drive', 'sin_lugar', 'almacen']

/** Lo que cuenta el puente en cada latido. */
export interface EstadoGrabacionPuente {
  /** Las cámaras que tienen un archivo abierto ahora. */
  grabando: string[]
  /** Archivos cerrados que esperan subir. */
  pendientes: number
  pendientesMB: number
  /** Desde cuándo espera el más viejo (ms, hora del servidor). */
  pendienteDesde: number | null
  /** La última vez que terminó de subir un archivo (ms, hora del servidor). */
  ultimaSubida: number | null
  error: ErrorGrabacion | null
  /** Archivos que se tiraron sin subir porque no había lugar, desde que arrancó. */
  perdidos: number
  /** Lo que queda para guardar en el aparato (MB). Null = no se sabe. */
  libreMB: number | null
}

// ── El pedido de subida ─────────────────────────────────────────────────────

export type PedidoGrabacion =
  | {
      accion: 'subir'
      /** Lo inventa el puente al abrir el archivo. */
      id: string
      camara: string
      /** ms, hora del servidor. */
      empezo: number
      termino: number
      /** Del archivo entero, como va a quedar en Drive. */
      bytes: number
      cuadros: number
      ancho: number
      alto: number
    }
  | { accion: 'listo'; id: string; archivo: string }

/** Por qué el panel no abre la subida. */
export type MotivoSinSubir =
  /** El Drive no está conectado: que espere. */
  | 'sin_drive'
  /** Google no contesta o rechaza: que espere. */
  | 'drive'
  | 'drive_lleno'
  /** La cámara ya no está en el panel: tirar el archivo. */
  | 'camara_borrada'
  /** Es más viejo que los días que se guardan: tirar el archivo. */
  | 'vencida'
  /** Lo que llegó a Drive no es lo que se mandó: subirlo de nuevo. */
  | 'no_coincide'

/**
 * Lo que contesta el panel. Todas son respuestas «buenas» (HTTP 200): un error
 * de verdad (401, 503) llega como error.
 *   - sesion: la dirección de Google para mandar los bytes de ESE archivo.
 *   - ya: ya estaba subido; se borra la copia local.
 *   - no: no se sube; con `reintentarEnMs` null, se tira.
 */
export type RespuestaGrabacion =
  | { ok: true; r: 'sesion'; sesion: string }
  | { ok: true; r: 'ya' }
  | { ok: true; r: 'listo' }
  | { ok: true; r: 'no'; motivo: MotivoSinSubir; reintentarEnMs: number | null }

// ── El reloj de los cortes ──────────────────────────────────────────────────

/** El próximo corte después de `ms`: el siguiente múltiplo de `segundos` en el reloj. */
export function siguienteCorte(ms: number, segundos: number): number {
  const paso = segundos * 1000
  return (Math.floor(ms / paso) + 1) * paso
}

// ── Cómo se llama cada cosa en Drive ────────────────────────────────────────

const DIAS_SEMANA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

export interface HoraLocal {
  /** 2026-12-10 */
  fecha: string
  diaSemana: number
  hora: number
  minuto: number
}

/** La fecha y la hora de `ms` en la zona de la sucursal. */
export function horaLocal(ms: number, zona: string): HoraLocal {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const p = (t: string) => partes.find((x) => x.type === t)?.value ?? ''
  const semana = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p('weekday'))
  return { fecha: `${p('year')}-${p('month')}-${p('day')}`, diaSemana: Math.max(0, semana), hora: Number(p('hour')) % 24, minuto: Number(p('minute')) }
}

const dosCifras = (n: number) => String(n).padStart(2, '0')

/** La carpeta de un día: «2026-12-10 (miércoles)». Ordenadas por nombre quedan en orden. */
export function nombreDeDia(h: HoraLocal): string {
  return `${h.fecha} (${DIAS_SEMANA[h.diaSemana]})`
}

/**
 * Un archivo: «14.00 a 14.15 · Entrada.mp4». Con la hora adelante, en la carpeta
 * del día quedan en orden y las cámaras del mismo momento, juntas.
 */
export function nombreDeArchivo(desde: HoraLocal, hasta: HoraLocal, camara: string): string {
  const limpio = sinRaros(camara) || 'Cámara'
  return `${dosCifras(desde.hora)}.${dosCifras(desde.minuto)} a ${dosCifras(hasta.hora)}.${dosCifras(hasta.minuto)} · ${limpio}.mp4`
}

/** La carpeta de todo: «Cámaras de Monaco Smart Barber». */
export function nombreDeRaiz(organizacion: string): string {
  const limpio = sinRaros(organizacion)
  return limpio ? `Cámaras de ${limpio}` : 'Cámaras'
}

/** Sin los caracteres que algunos sistemas no aceptan en un nombre de archivo (al bajarlo). */
function sinRaros(t: string): string {
  return [...t]
    .map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? ' ' : c))
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 60)
}

// ── Cuánto ocupa ────────────────────────────────────────────────────────────

/** Lo que pesa por día grabar cámaras que mandan `kbps` cada una (sin dato, 450). */
export function bytesPorDia(kbps: readonly number[]): number {
  return kbps.reduce((n, k) => n + ((k > 0 ? k : 450) * 1000 * 86_400) / 8, 0)
}
