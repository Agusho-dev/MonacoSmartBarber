// Monitoreo: lo que viaja del servidor a las pantallas. Módulo puro.
// Acá no va ninguna credencial: ni la clave de una cámara ni el secreto de un puente.

import type { EstadoGrabacionPuente } from './grabacion'
import type { EstadoVivo, MotivoSinSenal } from './protocolo'

export interface CamaraUi {
  id: string
  sucursalId: string
  nombre: string
  orden: number
  /** Según el último latido del puente. Con video en vivo, manda lo que dice la conexión. */
  estado: EstadoVivo
  motivo: MotivoSinSenal | null
  detalle: string | null
  estadoAt: string
  ultimoVivoAt: string | null
  modelo: string | null
  conSonido: boolean
}

/** Lo que sólo ve quien administra las cámaras. */
export interface CamaraConfigUi extends CamaraUi {
  host: string
  puertoRtsp: number
  puertoOnvif: number
  rutaNitida: string
  rutaFluida: string
  usuario: string
  identidad: string | null
  marca: string | null
  firmware: string | null
  invertirX: boolean
  invertirY: boolean
  /** Se graba en Drive cuando la grabación está prendida (mig 244). */
  grabar: boolean
  ancho: number
  alto: number
  cps: number
  kbps: number
  conGiro: boolean
  /** Cortes de señal de los últimos 7 días. */
  cortes: { cantidad: number; masLargoMin: number }
}

export interface PuenteUi {
  vinculado: boolean
  /** Latió hace menos de 2,5 minutos. */
  enLinea: boolean
  ultimoLatidoAt: string | null
  vinculadoAt: string | null
  /** `limitada`: una tablet a la que Android puede cortar para ahorrar batería. */
  equipo: { nombre: string; so: string; ip: string; esTablet: boolean; limitada: boolean }
  alDia: boolean
  /** Lo que contó de la grabación en su último latido. Null = no graba (o es una versión vieja). */
  grabacion: EstadoGrabacionPuente | null
}

export interface SucursalUi {
  id: string
  nombre: string
  zona: string
  /** «09:00», «21:00» y los días que abre (0 = domingo). */
  abre: string | null
  cierra: string | null
  dias: number[]
  puente: PuenteUi | null
  camaras: CamaraUi[]
  /** La sucursal «Test»: ocupa lugar en el mural sólo si tiene cámaras. */
  dePrueba: boolean
}

export interface PermisosMonitoreo {
  mover: boolean
  gestionar: boolean
}

/** Un permiso temporal para mirar. Se renueva mientras la pantalla está abierta. */
export interface SesionVisor {
  /** Firmado por el servidor: sólo sirve para renovar esta misma sesión. */
  pase: string
  venceEnMs: number
  locales: { sucursalId: string; topico: string; camaras: string[] }[]
  ice: RTCIceServer[]
}

export interface DatosMonitoreo {
  sucursales: SucursalUi[]
  permisos: PermisosMonitoreo
  /** Hay un intermediario configurado para las redes que no dejan pasar el video. */
  conIntermediario: boolean
  /** La grabación en Drive, para quien administra: si está grabando y qué cámaras no se graban. */
  grabacion: { graba: boolean; sinGrabar: string[]; problemaDrive: string | null } | null
}

// ── Lo que pasa en cada local según la fila ─────────────────────────────────

export interface BarberoPulso {
  id: string
  nombre: string
  avatar: string | null
  hace: 'cortando' | 'descanso' | 'libre'
  /** Desde cuándo corta o descansa, descontadas las pausas (ms de reloj). */
  desdeMs: number | null
}

export interface PulsoSucursal {
  barberos: BarberoPulso[]
  esperando: number
  /** Cuándo llegó el que más espera. */
  esperaDesdeMs: number | null
}

export interface Pulso {
  tomadoMs: number
  sucursales: Record<string, PulsoSucursal>
}

export type Resultado<T = unknown> = ({ ok: true } & T) | { ok: false; error: string }

export const PUENTE_EN_LINEA_MS = 150_000
