// =============================================================================
// Monitoreo: el idioma entre el navegador y el puente de cada local.
//
// Módulo PURO (tipos y validadores): lo comparten el dashboard y el puente, que
// se empaqueta aparte (puente/). Cada lado valida lo que le llega del otro.
//
// Dos caminos:
//   1. La SEÑALIZACIÓN, por un tópico secreto de Supabase Realtime que el
//      servidor arma para cada sesión. Sólo sirve para ponerse de acuerdo.
//   2. El CONTROL, por el canal de datos de WebRTC, directo entre el navegador y
//      el local: elegir la calidad, girar la cámara, escuchar.
// El video nunca pasa por Vercel ni por Supabase.
// =============================================================================

/** Sube cuando un lado viejo dejaría de entender al nuevo. */
export const PROTOCOLO = 1

/** Fluida = la imagen liviana del mural (640×360). Nítida = la de 2K, a pedido. */
export type Calidad = 'fluida' | 'nitida'

export type EstadoVivo = 'en_vivo' | 'conectando' | 'sin_senal'

export type MotivoSinSenal =
  | 'sin_respuesta'
  | 'rechazada'
  | 'credenciales'
  | 'sin_video'
  | 'codec'
  | 'ocupada'
  | 'protocolo'
  | 'cortada'

export interface CandidatoIce {
  candidate: string
  sdpMid: string | null
  sdpMLineIndex: number | null
}

/** Una cámara que apareció buscando en la red del local. */
export interface CamaraHallada {
  /** El identificador propio de la cámara. Null si contestó pero no lo dijo. */
  identidad: string | null
  host: string
  puertoOnvif: number
  marca: string
  modelo: string
}

/**
 * Señalización: lo que manda el navegador. `n` es el intento de conexión.
 * `fotos` es el respaldo para las redes que no dejan pasar el video: el puente
 * contesta con el último cuadro clave de cada cámara. `buscar`, sólo en una
 * sesión de quien administra las cámaras.
 */
export type SenalDelVisor =
  | { t: 'hola' }
  | { t: 'oferta'; n: string; sdp: string; camaras: string[] }
  | { t: 'ice'; n: string; c: CandidatoIce[] }
  | { t: 'chau'; n: string }
  | { t: 'fotos'; c: string[] }
  | { t: 'buscar' }

/** Señalización: lo que contesta el puente. */
export type SenalDelPuente =
  | { t: 'listo'; v: number }
  | { t: 'respuesta'; n: string; sdp: string }
  | { t: 'ice'; n: string; c: CandidatoIce[] }
  | { t: 'rechazo'; n: string; motivo: 'vencida' | 'llena' | 'error' }
  /** Un cuadro clave H.264 (Annex B, base64) con su códec para WebCodecs; `d` null = sin señal. */
  | { t: 'foto'; c: string; w: number; h: number; k: string; d: string | null }
  /** `sin_permiso`: la Mac no deja que el programa mire su red. */
  | { t: 'halladas'; lista: CamaraHallada[]; fin: boolean; aviso?: 'sin_permiso' }

export interface EstadoDeCamara {
  c: string
  e: EstadoVivo
  m?: MotivoSinSenal
  /** Se puede girar desde el dashboard. */
  g: boolean
  /** Tiene sonido y está habilitado. */
  s: boolean
  /** Segundos desde la última imagen, al momento de avisar. Sólo sin señal, y si alguna vez hubo. */
  h?: number
}

export interface PosicionGuardada {
  id: string
  nombre: string
}

/** Control: lo que pide el navegador por el canal de datos. */
export type ControlDelVisor =
  | { t: 'ver'; c: string; q: Calidad | null }
  | { t: 'mover'; c: string; x: number; y: number }
  | { t: 'parar'; c: string }
  | { t: 'paso'; c: string; x: number; y: number }
  | { t: 'posiciones'; c: string }
  | { t: 'ir'; c: string; p: string }
  | { t: 'guardar'; c: string; nombre: string }
  | { t: 'olvidar'; c: string; p: string }
  | { t: 'oir'; c: string | null }
  /** (Tablet) Se perdió el hilo del video: mandar de nuevo desde el último cuadro clave. */
  | { t: 'refrescar'; c: string }
  /** `colchon` y `tarde` (tablet): cuánto se atrasa el video para ir parejo y cuántos cuadros llegaron tarde igual. */
  | { t: 'latido'; n: number; colchon?: number; tarde?: number }

/** Control: lo que contesta el puente. */
export type ControlDelPuente =
  | { t: 'estado'; camaras: EstadoDeCamara[] }
  | { t: 'calidad'; c: string; q: Calidad | null; w: number; h: number }
  | { t: 'posiciones'; c: string; lista: PosicionGuardada[]; error?: string }
  | { t: 'giro'; c: string; ok: boolean; motivo?: 'sin_giro' | 'credenciales' | 'sin_respuesta' }
  | { t: 'latido'; n: number }

// ── Validación ──────────────────────────────────────────────────────────────

const esObjeto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const esId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,64}$/.test(v)
const esVelocidad = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1
const esSdp = (v: unknown): v is string => typeof v === 'string' && v.length > 20 && v.length < 60_000 && v.startsWith('v=0')

function leerIce(v: unknown): CandidatoIce[] | null {
  if (!Array.isArray(v) || v.length > 64) return null
  const salida: CandidatoIce[] = []
  for (const x of v) {
    if (!esObjeto(x) || typeof x.candidate !== 'string' || x.candidate.length > 500) return null
    salida.push({
      candidate: x.candidate,
      sdpMid: typeof x.sdpMid === 'string' ? x.sdpMid.slice(0, 16) : null,
      sdpMLineIndex: typeof x.sdpMLineIndex === 'number' ? x.sdpMLineIndex : null,
    })
  }
  return salida
}

export function leerSenalDelVisor(v: unknown): SenalDelVisor | null {
  if (!esObjeto(v)) return null
  if (v.t === 'hola') return { t: 'hola' }
  if (v.t === 'buscar') return { t: 'buscar' }
  if (v.t === 'fotos') return Array.isArray(v.c) && v.c.length <= 16 && v.c.every(esId) ? { t: 'fotos', c: v.c as string[] } : null
  if (!esId(v.n)) return null
  if (v.t === 'chau') return { t: 'chau', n: v.n }
  if (v.t === 'ice') {
    const c = leerIce(v.c)
    return c ? { t: 'ice', n: v.n, c } : null
  }
  if (v.t === 'oferta' && esSdp(v.sdp) && Array.isArray(v.camaras) && v.camaras.length <= 16 && v.camaras.every(esId)) {
    return { t: 'oferta', n: v.n, sdp: v.sdp, camaras: v.camaras as string[] }
  }
  return null
}

export function leerSenalDelPuente(v: unknown): SenalDelPuente | null {
  if (!esObjeto(v)) return null
  if (v.t === 'listo') return { t: 'listo', v: typeof v.v === 'number' ? v.v : 0 }
  if (v.t === 'foto') {
    if (!esId(v.c) || typeof v.k !== 'string' || !/^avc1\.[0-9A-F]{6}$/i.test(v.k)) return null
    return { t: 'foto', c: v.c, w: Number(v.w) || 0, h: Number(v.h) || 0, k: v.k, d: typeof v.d === 'string' ? v.d : null }
  }
  if (v.t === 'halladas') {
    if (!Array.isArray(v.lista)) return null
    const texto = (x: unknown) => (typeof x === 'string' ? x.slice(0, 120) : '')
    const lista = v.lista.slice(0, 64).flatMap((x): CamaraHallada[] =>
      esObjeto(x) && typeof x.host === 'string' && /^[\w.-]{1,253}$/.test(x.host)
        ? [{ identidad: typeof x.identidad === 'string' ? x.identidad.slice(0, 120) : null, host: x.host, puertoOnvif: Number(x.puertoOnvif) || 2020, marca: texto(x.marca), modelo: texto(x.modelo) }]
        : [],
    )
    return { t: 'halladas', lista, fin: v.fin === true, ...(v.aviso === 'sin_permiso' ? { aviso: 'sin_permiso' as const } : {}) }
  }
  if (!esId(v.n)) return null
  if (v.t === 'respuesta' && esSdp(v.sdp)) return { t: 'respuesta', n: v.n, sdp: v.sdp }
  if (v.t === 'ice') {
    const c = leerIce(v.c)
    return c ? { t: 'ice', n: v.n, c } : null
  }
  if (v.t === 'rechazo') return { t: 'rechazo', n: v.n, motivo: v.motivo === 'vencida' || v.motivo === 'llena' ? v.motivo : 'error' }
  return null
}

export function leerControlDelVisor(texto: unknown): ControlDelVisor | null {
  if (typeof texto !== 'string' || texto.length > 2000) return null
  let v: unknown
  try {
    v = JSON.parse(texto)
  } catch {
    return null
  }
  if (!esObjeto(v)) return null
  if (v.t === 'latido') return typeof v.n === 'number' ? { t: 'latido', n: v.n, ...(typeof v.colchon === 'number' && typeof v.tarde === 'number' ? { colchon: v.colchon, tarde: v.tarde } : {}) } : null
  if (v.t === 'oir') return v.c === null || esId(v.c) ? { t: 'oir', c: v.c } : null
  if (!esId(v.c)) return null
  switch (v.t) {
    case 'ver':
      return v.q === 'fluida' || v.q === 'nitida' || v.q === null ? { t: 'ver', c: v.c, q: v.q } : null
    case 'mover':
    case 'paso':
      return esVelocidad(v.x) && esVelocidad(v.y) ? { t: v.t, c: v.c, x: v.x, y: v.y } : null
    case 'parar':
      return { t: 'parar', c: v.c }
    case 'refrescar':
      return { t: 'refrescar', c: v.c }
    case 'posiciones':
      return { t: 'posiciones', c: v.c }
    case 'ir':
    case 'olvidar':
      return typeof v.p === 'string' && v.p.length > 0 && v.p.length <= 64 ? { t: v.t, c: v.c, p: v.p } : null
    case 'guardar': {
      const nombre = typeof v.nombre === 'string' ? v.nombre.trim().slice(0, 30) : ''
      return nombre ? { t: 'guardar', c: v.c, nombre } : null
    }
    default:
      return null
  }
}
