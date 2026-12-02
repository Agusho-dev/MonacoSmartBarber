// Monitoreo: qué mostrar en lugar de la imagen (o encima). Módulo puro.
//
// El principio del mural es «silencio = todo bien»: una cámara que anda no lleva
// ningún cartel. Sólo habla la que tiene un problema, y dice qué hacer.

import type { MotivoSinSenal } from '@/lib/monitoreo/protocolo'
import type { EstadoConexion, VistaCamara } from '@/lib/monitoreo/visor/conexion'
import type { CamaraUi, PuenteUi } from '@/lib/monitoreo/tipos'
import { desdeCuando, explicarMotivo } from './textos'

export type EstadoBaldosa =
  | { tipo: 'bien' }
  | { tipo: 'cargando' }
  /** Hay una imagen quieta y la conexión vuelve sola. */
  | { tipo: 'reconectando' }
  /** El respaldo: una foto cada tres segundos. */
  | { tipo: 'fotos' }
  | { tipo: 'falla'; que: string; corto: string; detalle: string | null; hacer: string; de: 'camara' | 'local' | 'red'; motivo?: MotivoSinSenal | null }

export function estadoDeBaldosa(op: {
  camara: CamaraUi
  puente: PuenteUi | null
  nombreSucursal: string
  zona: string
  conexion: EstadoConexion | null
  deAFotos: boolean
  vista: VistaCamara | null
  ahora: number
}): EstadoBaldosa {
  const { camara, puente, conexion, vista, ahora } = op
  if (!puente?.vinculado) return { tipo: 'falla', de: 'local', que: 'Sin compu vinculada', corto: 'Sin compu vinculada', detalle: null, hacer: `Vinculá una compu de ${op.nombreSucursal} para ver sus cámaras.` }

  // Con video, manda lo que dice el puente en vivo; sin video, lo último que se supo.
  const e = conexion === 'conectado' ? vista?.estado?.e : undefined
  if (e === 'sin_senal') {
    const motivo = vista?.estado?.m ?? null
    const ultima = vista?.ultimaImagen ? new Date(vista.ultimaImagen).toISOString() : camara.ultimoVivoAt
    const m = explicarMotivo(motivo, ultima !== null)
    return { tipo: 'falla', de: 'camara', que: m.que, corto: m.corto, detalle: desdeCuando(ultima, ahora, op.zona), hacer: m.hacer, motivo }
  }
  if (conexion === 'conectado') return vista?.conImagen ? { tipo: 'bien' } : { tipo: 'cargando' }

  // Si hace rato que no da señales, se dice ya; mientras tanto se sigue probando.
  if (conexion === 'sin_puente' || (!puente.enLinea && !vista?.foto && (conexion === null || conexion === 'conectando'))) {
    // Si el local late pero no contesta, es un bache: se sigue intentando.
    if (puente.enLinea) return vista?.conImagen ? { tipo: 'reconectando' } : { tipo: 'cargando' }
    return {
      tipo: 'falla',
      de: 'local',
      que: `La compu de ${op.nombreSucursal} no está conectada`,
      corto: 'La compu no está conectada',
      detalle: desdeCuando(puente.ultimoLatidoAt, ahora, op.zona),
      hacer: 'Fijate que esté prendida y con internet. Apenas vuelva, las cámaras vuelven solas.',
    }
  }
  // Una foto mientras se arma el video es una imagen como cualquiera; si el video
  // no pasa, se aclara que son fotos.
  if (vista?.foto) return { tipo: op.deAFotos ? 'fotos' : 'bien' }
  if (conexion === 'sin_camino') {
    return { tipo: 'falla', de: 'red', que: 'Tu red no deja pasar el video', corto: 'Tu red no deja pasar el video', detalle: null, hacer: 'Probá con otra conexión (wifi en vez de datos, o al revés).' }
  }
  return conexion === 'reconectando' ? { tipo: 'reconectando' } : { tipo: 'cargando' }
}
