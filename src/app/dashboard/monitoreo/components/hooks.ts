'use client'

import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import type { ConexionLocal, EstadoConexion, FotoConexion, Medicion, VistaCamara } from '@/lib/monitoreo/visor/conexion'
import { gestorMonitoreo } from '@/lib/monitoreo/visor/gestor'

const nada = () => () => {}

/** La conexión con un local (null hasta que exista). */
export function useConexion(sucursalId: string): ConexionLocal | null {
  const g = gestorMonitoreo()
  useSyncExternalStore(g.suscribir, g.leer, () => 0)
  return g.local(sucursalId)
}

/** Cambia cuando aparece o se va alguna conexión. */
export function useVersionConexiones(): number {
  const g = gestorMonitoreo()
  return useSyncExternalStore(g.suscribir, g.leer, () => 0)
}

/** Un pedazo del estado de la conexión: sólo redibuja si ESE pedazo cambió. */
function useDeConexion<T>(c: ConexionLocal | null, elegir: (f: FotoConexion) => T, sinConexion: T): T {
  const leer = () => (c ? elegir(c.leer()) : sinConexion)
  return useSyncExternalStore(c ? c.suscribir : nada, leer, () => sinConexion)
}

export const useEstadoConexion = (c: ConexionLocal | null): EstadoConexion | null => useDeConexion<EstadoConexion | null>(c, (f) => f.estado, null)
export const useVistaCamara = (c: ConexionLocal | null, id: string): VistaCamara | null => useDeConexion<VistaCamara | null>(c, (f) => f.camaras.get(id) ?? null, null)
export const useDeAFotos = (c: ConexionLocal | null): boolean => useDeConexion(c, (f) => f.deAFotos, false)
export const useMedicion = (c: ConexionLocal | null): Medicion | null => useDeConexion<Medicion | null>(c, (f) => f.medicion, null)
/** El video de una cámara: cambia de objeto cuando cambia de dónde viene. */
export const useStream = (c: ConexionLocal | null, id: string): MediaStream | null => useDeConexion<MediaStream | null>(c, () => c?.stream(id) ?? null, null)
export const useOyendo = (c: ConexionLocal | null): string | null => useDeConexion<string | null>(c, (f) => f.oyendo, null)

/** La hora, cada tanto. En el servidor y al hidratar, la que mandó el servidor. */
export function useAhora(inicial: number, cadaMs = 15_000): number {
  const [ahora, setAhora] = useState(inicial)
  useEffect(() => {
    const poner = () => setAhora(Date.now())
    const primero = setTimeout(poner, 0)
    const reloj = setInterval(poner, cadaMs)
    const volvio = () => document.visibilityState === 'visible' && poner()
    document.addEventListener('visibilitychange', volvio)
    return () => {
      clearTimeout(primero)
      clearInterval(reloj)
      document.removeEventListener('visibilitychange', volvio)
    }
  }, [cadaMs])
  return ahora
}

// Un teléfono acostado. Por la pantalla y no por el recuadro de la imagen: ese
// recuadro cambia de tamaño justamente según esta respuesta.
const ACOSTADO = '(orientation: landscape) and (max-height: 500px)'
const suscribirAcostado = (f: () => void) => {
  const m = window.matchMedia(ACOSTADO)
  m.addEventListener('change', f)
  return () => m.removeEventListener('change', f)
}
export const useAcostado = (): boolean => useSyncExternalStore(suscribirAcostado, () => window.matchMedia(ACOSTADO).matches, () => false)

export interface Tamano { w: number; h: number }

export function useTamano(ref: RefObject<HTMLElement | null>): Tamano {
  const [t, setT] = useState<Tamano>({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const o = new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width)
      const h = Math.round(e.contentRect.height)
      setT((x) => (x.w === w && x.h === h ? x : { w, h }))
    })
    o.observe(el)
    return () => o.disconnect()
  }, [ref])
  return t
}

// ── Qué se está mirando, en la dirección de la página ───────────────────────
//
// `#camara=<id>` o `#sucursal=<id>`. Así el «atrás» del teléfono cierra la cámara
// agrandada en vez de salir de la pantalla, y un enlace puede llevar a una cámara.
// En el hash y no en la ruta: no hay nada que pedirle al servidor.

export interface Vista { camara: string | null; sucursal: string | null }

const EVENTO = 'monitoreo:vista'

function suscribirVista(f: () => void): () => void {
  for (const e of ['popstate', 'hashchange', EVENTO]) window.addEventListener(e, f)
  return () => {
    for (const e of ['popstate', 'hashchange', EVENTO]) window.removeEventListener(e, f)
  }
}

export function leerVista(hash: string): Vista {
  const p = new URLSearchParams(hash.replace(/^#/, ''))
  return { camara: p.get('camara'), sucursal: p.get('sucursal') }
}

/** Cuántas entradas propias quedaron para volver con el «atrás». */
let entradas = 0

export function useVista(): { vista: Vista; abrirCamara: (id: string) => void; cerrarCamara: () => void; verSucursal: (id: string | null) => void } {
  const hash = useSyncExternalStore(suscribirVista, () => window.location.hash, () => '')
  const { camara, sucursal } = leerVista(hash)

  const ir = useCallback((v: Vista, reemplazar: boolean) => {
    const p = new URLSearchParams()
    if (v.sucursal) p.set('sucursal', v.sucursal)
    if (v.camara) p.set('camara', v.camara)
    const h = p.toString()
    const url = h ? `#${h}` : window.location.pathname + window.location.search
    // Las de la ventana son las que parchea Next: sin eso, el «atrás» recarga la página.
    if (reemplazar) window.history.replaceState(null, '', url)
    else {
      window.history.pushState(null, '', url)
      entradas++
    }
    window.dispatchEvent(new Event(EVENTO))
  }, [])

  return {
    vista: { camara, sucursal },
    abrirCamara: (id) => ir({ camara: id, sucursal }, camara !== null),
    cerrarCamara: () => {
      if (entradas > 0) {
        entradas--
        window.history.back()
      } else ir({ camara: null, sucursal }, true)
    },
    verSucursal: (id) => ir({ camara: null, sucursal: id }, true),
  }
}
