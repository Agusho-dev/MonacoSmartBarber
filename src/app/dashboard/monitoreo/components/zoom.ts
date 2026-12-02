'use client'

// Acercarse a una imagen: la rueda o los dos dedos acercan sobre el punto que se
// mira, arrastrar mueve la parte que se ve y el doble toque va y vuelve. Todo por
// estilos: ni un render por cuadro. Con la imagen entera, deslizar de costado
// (celular) pasa a la cámara de al lado.

import { useEffect, useRef, useState, type RefObject } from 'react'

export const ZOOM_MAXIMO = 6
const TOQUE_DOBLE_MS = 300

interface Opciones {
  /** Cambia con la cámara: se vuelve a la imagen entera. */
  clave: string
  alDeslizar?: (sentido: 1 | -1) => void
}

export interface Zoom {
  nivel: number
  acercar: (factor: number) => void
  entera: () => void
}

export function useZoom(marco: RefObject<HTMLElement | null>, contenido: RefObject<HTMLElement | null>, { clave, alDeslizar }: Opciones): Zoom {
  const [nivel, setNivel] = useState(1)
  const control = useRef<{ acercar: (f: number, x?: number, y?: number) => void; entera: () => void } | null>(null)
  const deslizar = useRef(alDeslizar)
  useEffect(() => {
    deslizar.current = alDeslizar
  })

  const [claveVista, setClaveVista] = useState(clave)
  if (claveVista !== clave) {
    setClaveVista(clave)
    setNivel(1)
  }

  useEffect(() => {
    const m = marco.current
    const c = contenido.current
    if (!m || !c) return
    let z = 1
    let x = 0
    let y = 0
    const dedos = new Map<number, { x: number; y: number }>()
    let pinza: { d: number; z: number } | null = null
    let inicio: { x: number; y: number; t: number; movio: boolean } | null = null
    let ultimoToque = { t: 0, x: 0, y: 0 }

    const pintar = (suave = false) => {
      const maxX = (m.clientWidth * (z - 1)) / 2
      const maxY = (m.clientHeight * (z - 1)) / 2
      x = Math.max(-maxX, Math.min(maxX, x))
      y = Math.max(-maxY, Math.min(maxY, y))
      c.style.transition = suave ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
      c.style.transform = z === 1 && x === 0 ? '' : `translate(${x}px, ${y}px) scale(${z})`
      m.style.cursor = z > 1 ? 'grab' : ''
      setNivel(Math.round(z * 10) / 10)
    }
    /** Acerca dejando quieto el punto (px, py), medido desde el centro. */
    const hasta = (nuevo: number, px: number, py: number, suave = false) => {
      const n = Math.max(1, Math.min(ZOOM_MAXIMO, nuevo))
      x = px - ((px - x) * n) / z
      y = py - ((py - y) * n) / z
      z = n
      pintar(suave)
    }
    const desdeCentro = (cx: number, cy: number) => {
      const r = m.getBoundingClientRect()
      return { px: cx - r.left - r.width / 2, py: cy - r.top - r.height / 2 }
    }
    control.current = {
      acercar: (f, cx, cy) => {
        const p = cx === undefined || cy === undefined ? { px: 0, py: 0 } : desdeCentro(cx, cy)
        hasta(z * f, p.px, p.py, true)
      },
      entera: () => {
        z = 1
        x = y = 0
        pintar(true)
      },
    }

    const rueda = (e: WheelEvent) => {
      e.preventDefault()
      const { px, py } = desdeCentro(e.clientX, e.clientY)
      // El trackpad manda pasos chicos (y la pinza llega como ctrl + rueda).
      hasta(z * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0022)), px, py)
    }
    const baja = (e: PointerEvent) => {
      if ((e.target as Element).closest('button, [role="group"], a')) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      m.setPointerCapture(e.pointerId)
      dedos.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (dedos.size === 2) {
        const [a, b] = [...dedos.values()]
        pinza = { d: Math.hypot(a.x - b.x, a.y - b.y), z }
        inicio = null
      } else if (dedos.size === 1) inicio = { x: e.clientX, y: e.clientY, t: performance.now(), movio: false }
    }
    const mueve = (e: PointerEvent) => {
      const antes = dedos.get(e.pointerId)
      if (!antes) return
      dedos.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pinza && dedos.size === 2) {
        const [a, b] = [...dedos.values()]
        const { px, py } = desdeCentro((a.x + b.x) / 2, (a.y + b.y) / 2)
        hasta((pinza.z * Math.hypot(a.x - b.x, a.y - b.y)) / pinza.d, px, py)
        return
      }
      if (inicio && Math.hypot(e.clientX - inicio.x, e.clientY - inicio.y) > 6) inicio.movio = true
      if (z > 1) {
        x += e.clientX - antes.x
        y += e.clientY - antes.y
        pintar()
      }
    }
    const sube = (e: PointerEvent) => {
      if (!dedos.delete(e.pointerId)) return
      if (pinza) {
        if (dedos.size < 2) pinza = null
        inicio = null
        if (z < 1.08) control.current?.entera()
        return
      }
      const g = inicio
      inicio = null
      if (!g || e.type === 'pointercancel') return
      const dx = e.clientX - g.x
      const dy = e.clientY - g.y
      const dt = performance.now() - g.t
      if (g.movio) {
        if (z === 1 && e.pointerType !== 'mouse' && Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.6 && dt < 600) deslizar.current?.(dx < 0 ? 1 : -1)
        return
      }
      const t = performance.now()
      if (t - ultimoToque.t < TOQUE_DOBLE_MS && Math.hypot(e.clientX - ultimoToque.x, e.clientY - ultimoToque.y) < 30) {
        ultimoToque = { t: 0, x: 0, y: 0 }
        if (z > 1) control.current?.entera()
        else control.current?.acercar(2.5, e.clientX, e.clientY)
      } else ultimoToque = { t, x: e.clientX, y: e.clientY }
    }
    m.addEventListener('wheel', rueda, { passive: false })
    m.addEventListener('pointerdown', baja)
    m.addEventListener('pointermove', mueve)
    m.addEventListener('pointerup', sube)
    m.addEventListener('pointercancel', sube)
    return () => {
      m.removeEventListener('wheel', rueda)
      m.removeEventListener('pointerdown', baja)
      m.removeEventListener('pointermove', mueve)
      m.removeEventListener('pointerup', sube)
      m.removeEventListener('pointercancel', sube)
      c.style.transform = c.style.transition = m.style.cursor = ''
      control.current = null
    }
  }, [marco, contenido, clave])

  return { nivel, acercar: (f) => control.current?.acercar(f), entera: () => control.current?.entera() }
}
