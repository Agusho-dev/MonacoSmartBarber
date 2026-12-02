// =============================================================================
// Monitoreo: todas las conexiones de esta pestaña.
//
// Un solo gestor por página, fuera de React: ir a otra sección y volver enseguida
// no reconecta nada. Se ocupa de que el permiso para mirar no venza mientras se
// mira, y de no gastar red cuando nadie mira: con la pestaña atrás se corta el
// video, y al salir de Monitoreo se cierra todo a los pocos segundos.
// =============================================================================

import { createClient } from '@/lib/supabase/client'
import type { SesionVisor } from '../tipos'
import { ConexionLocal } from './conexion'
import { TransporteRealtime } from './transporte'

interface Local {
  sucursalId: string
  topico: string
  camaras: readonly string[]
  transporte: TransporteRealtime
  conexion: ConexionLocal
}

/** Pide el permiso para mirar, o renueva el que hay. */
async function pedirSesion(pase: string | null): Promise<SesionVisor | null> {
  const r = await fetch('/api/monitoreo/sesion', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pase }) })
  const d = (await r.json().catch(() => null)) as { ok?: boolean; sesion?: SesionVisor } | null
  return r.ok && d?.ok && d.sesion ? d.sesion : null
}

const RENOVAR_A_MS = 5 * 60_000
const ENTRE_RENOVACIONES_MS = 15_000
/** Si un local deja de contestar, se lo avisa antes: puede haberse reiniciado. */
const ENTRE_AVISOS_MS = 4000
const PAUSAR_TRAS_MS = 25_000
const CERRAR_TRAS_MS = 20_000

const mismas = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

export class GestorMonitoreo {
  private readonly locales = new Map<string, Local>()
  private readonly oyentes = new Set<() => void>()
  private version = 0
  private sesion: SesionVisor | null = null
  private renovadaEn = 0
  private renovando: Promise<void> | null = null
  private ritmo: ReturnType<typeof setInterval> | null = null
  private pausa: ReturnType<typeof setTimeout> | null = null
  private cierre: ReturnType<typeof setTimeout> | null = null
  private usos = 0

  suscribir = (f: () => void): (() => void) => {
    this.oyentes.add(f)
    return () => this.oyentes.delete(f)
  }
  /** Cambia cuando aparece o se va una conexión (no con cada cuadro ni con cada estado). */
  leer = (): number => this.version

  /** La pantalla está a la vista. Devuelve cómo soltarla. */
  usar(sesion: SesionVisor | null): () => void {
    this.usos++
    if (this.cierre) clearTimeout(this.cierre)
    this.cierre = null
    if (this.usos === 1) this.enchufar()
    // Al volver antes de que se cierre todo, siguen las conexiones que había.
    if (sesion && this.locales.size === 0) this.aplicar(sesion)
    else if (performance.now() - this.renovadaEn > ENTRE_RENOVACIONES_MS) void this.renovar()
    return () => {
      this.usos--
      if (this.usos > 0) return
      this.cierre = setTimeout(() => this.cerrar(), CERRAR_TRAS_MS)
    }
  }

  local(sucursalId: string): ConexionLocal | null {
    return this.locales.get(sucursalId)?.conexion ?? null
  }

  /** Se agregó o se quitó una cámara: el permiso tiene que incluirla. */
  async renovar(): Promise<void> {
    this.renovando ??= (async () => {
      try {
        const s = await pedirSesion(this.sesion?.pase ?? null)
        if (s) this.aplicar(s)
      } catch {
        // Sin red: el ritmo vuelve a probar.
      } finally {
        this.renovadaEn = performance.now()
        this.renovando = null
      }
    })()
    return this.renovando
  }

  private aplicar(s: SesionVisor): void {
    this.sesion = s
    this.renovadaEn = performance.now()
    let cambio = false
    for (const [id, l] of this.locales) {
      const n = s.locales.find((x) => x.sucursalId === id)
      if (n && n.topico === l.topico && mismas(n.camaras, l.camaras)) continue
      cambio = true
      l.conexion.cerrar()
      // Se agregó o se quitó una cámara: conexión nueva por el MISMO canal. Cerrarlo
      // y volver a abrirlo en el acto no anda: realtime-js devuelve el que se está
      // yendo, y ése ya no se une nunca.
      if (n?.topico === l.topico) this.armar(n, l.transporte)
      else {
        l.transporte.cerrar()
        this.locales.delete(id)
      }
    }
    for (const n of s.locales) {
      if (this.locales.has(n.sucursalId)) continue
      cambio = true
      this.armar(n, new TransporteRealtime(createClient(), n.topico))
    }
    if (cambio) {
      this.version++
      for (const f of [...this.oyentes]) f()
    }
  }

  private armar(n: SesionVisor['locales'][number], transporte: TransporteRealtime): void {
    const conexion = new ConexionLocal({ camaras: n.camaras, transporte, iceServers: () => this.sesion?.ice ?? [] })
    conexion.alPerderPuente = () => {
      if (performance.now() - this.renovadaEn > ENTRE_AVISOS_MS) void this.renovar()
    }
    this.locales.set(n.sucursalId, { sucursalId: n.sucursalId, topico: n.topico, camaras: n.camaras, transporte, conexion })
    conexion.empezar()
  }

  private enchufar(): void {
    document.addEventListener('visibilitychange', this.cambioVisible)
    window.addEventListener('online', this.volvioLaRed)
    window.addEventListener('pageshow', this.cambioVisible)
    window.addEventListener('pagehide', this.seVa)
    this.ritmo = setInterval(() => {
      if (document.visibilityState === 'visible' && performance.now() - this.renovadaEn > RENOVAR_A_MS) void this.renovar()
    }, 10_000)
  }

  private cambioVisible = (): void => {
    if (this.pausa) clearTimeout(this.pausa)
    this.pausa = null
    if (document.visibilityState === 'hidden') {
      this.pausa = setTimeout(() => {
        for (const l of this.locales.values()) l.conexion.pausar()
      }, PAUSAR_TRAS_MS)
      return
    }
    const seguir = () => {
      for (const l of this.locales.values()) {
        l.conexion.reanudar()
        l.conexion.apurar()
      }
    }
    // Si durmió más de lo que dura el permiso, primero el permiso.
    if (performance.now() - this.renovadaEn > RENOVAR_A_MS) void this.renovar().then(seguir)
    else seguir()
  }

  /**
   * La página se va: que el puente no siga mandando a nadie. Es una pausa y no un
   * cierre porque el navegador puede guardarla entera y traerla con «atrás».
   */
  private seVa = (): void => {
    for (const l of this.locales.values()) l.conexion.pausar()
  }

  private volvioLaRed = (): void => {
    for (const l of this.locales.values()) l.conexion.apurar()
  }

  private cerrar(): void {
    this.cierre = null
    if (this.ritmo) clearInterval(this.ritmo)
    if (this.pausa) clearTimeout(this.pausa)
    this.ritmo = this.pausa = null
    document.removeEventListener('visibilitychange', this.cambioVisible)
    window.removeEventListener('online', this.volvioLaRed)
    window.removeEventListener('pageshow', this.cambioVisible)
    window.removeEventListener('pagehide', this.seVa)
    for (const l of this.locales.values()) {
      l.conexion.cerrar()
      l.transporte.cerrar()
    }
    this.locales.clear()
    this.sesion = null
    this.version++
  }
}

let unico: GestorMonitoreo | null = null
export function gestorMonitoreo(): GestorMonitoreo {
  return (unico ??= new GestorMonitoreo())
}
