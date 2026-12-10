// Monitoreo: qué decir de la grabación de cada local. Módulo puro.
//
// Como en el mural, «silencio = todo bien» donde se mira poco (el renglón de arriba
// sólo habla si algo falla); en la hoja de la grabación cada local dice cómo está.

import type { EstadoGrabacionPuente } from '@/lib/monitoreo/grabacion'
import { plural } from './textos'

export interface LocalParaGrabacion {
  vinculado: boolean
  enLinea: boolean
  aparato: 'tablet' | 'compu'
  puente: EstadoGrabacionPuente | null
  camaras: { nombre: string; grabar: boolean; grabando: boolean; enVivo: boolean }[]
}

export type EstadoGrabacionLocal =
  | { tipo: 'bien'; texto: string }
  /** Recién prendida: todavía no subió nada. */
  | { tipo: 'empezando'; texto: string }
  | { tipo: 'falla'; texto: string; hacer: string | null }

/** Más que esto esperando para subir es que internet del local no da abasto. */
const ATRASO_MS = 50 * 60_000

/** «recién», «hace 3 min», «hace 2 h», «hace 3 días». */
export function haceCuanto(ms: number, ahora: number): string {
  const s = Math.max(0, Math.round((ahora - ms) / 1000))
  if (s < 90) return 'recién'
  const m = Math.round(s / 60)
  if (m < 60) return `hace ${m} min`
  const h = Math.round(m / 60)
  if (h < 36) return `hace ${h} h`
  const d = Math.round(h / 24)
  return `hace ${d} ${plural(d, 'día', 'días')}`
}

/** 39 GB, 1,2 TB, 450 MB. */
export function tamano(bytes: number): string {
  const unidades: [number, string][] = [
    [1e12, 'TB'],
    [1e9, 'GB'],
    [1e6, 'MB'],
  ]
  for (const [u, n] of unidades)
    if (bytes >= u * 0.95) {
      const v = bytes / u
      return `${new Intl.NumberFormat('es-AR', { maximumFractionDigits: v < 10 ? 1 : 0 }).format(v)} ${n}`
    }
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

export function estadoGrabacionLocal(l: LocalParaGrabacion, ahora: number): EstadoGrabacionLocal {
  const aparato = `la ${l.aparato}`
  if (!l.vinculado) return { tipo: 'falla', texto: 'No graba: falta vincular la tablet del local', hacer: 'Se hace desde la configuración de sus cámaras.' }
  if (!l.enLinea) return { tipo: 'falla', texto: `No graba: ${aparato} del local está desconectada`, hacer: 'Fijate que esté prendida y con internet. Apenas vuelva, sigue grabando sola.' }
  const p = l.puente
  // Todavía no contó nada: se está actualizando o recién se prendió.
  if (!p) return { tipo: 'empezando', texto: 'Empezando a grabar…' }
  const n = p.pendientes
  const esperando = `${n} ${plural(n, 'archivo espera', 'archivos esperan')} para subir`
  switch (p.error) {
    case 'drive_lleno':
      return { tipo: 'falla', texto: `El Drive está lleno: ${esperando}`, hacer: 'Liberá espacio en esa cuenta o elegí menos días.' }
    case 'sin_internet':
      if (n > 0) return { tipo: 'falla', texto: `Sin internet para subir: ${esperando}`, hacer: `Lo grabado se guarda en ${aparato} y sube solo cuando vuelve internet.` }
      break
    case 'almacen':
      return { tipo: 'falla', texto: `${aparato[0].toUpperCase()}${aparato.slice(1)} no pudo guardar lo grabado`, hacer: 'Si sigue así, reiniciala.' }
    case 'drive':
      return { tipo: 'falla', texto: `Google rechaza las subidas: ${esperando}`, hacer: 'Se reintenta solo. Si sigue, desconectá el Drive y conectalo de nuevo.' }
    case 'sin_drive':
      if (n > 0) return { tipo: 'falla', texto: `El Drive no está conectado: ${esperando}`, hacer: null }
      break
  }
  if (p.perdidos > 0) return { tipo: 'falla', texto: `Se perdieron ${p.perdidos} ${plural(p.perdidos, 'archivo', 'archivos')}: ${aparato} se quedó sin lugar mientras no había internet`, hacer: null }
  if (n > 0 && p.pendienteDesde && ahora - p.pendienteDesde > ATRASO_MS) {
    return { tipo: 'falla', texto: `Va atrasada: ${esperando}`, hacer: 'Internet del local sube más lento de lo que se graba.' }
  }
  const sinGrabar = l.camaras.filter((c) => c.grabar && c.enVivo && !c.grabando)
  if (sinGrabar.length) return { tipo: 'falla', texto: `${sinGrabar.map((c) => c.nombre).join(' y ')} no ${plural(sinGrabar.length, 'está', 'están')} grabando`, hacer: null }
  if (!p.ultimaSubida) return { tipo: 'empezando', texto: 'Grabando. El primer archivo sube en unos minutos.' }
  return { tipo: 'bien', texto: `Grabando · lo último subió ${haceCuanto(p.ultimaSubida, ahora)}` }
}
