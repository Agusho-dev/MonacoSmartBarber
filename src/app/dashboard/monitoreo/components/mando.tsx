'use client'

// El mando para girar una cámara. Se empuja hacia donde se quiere mirar; más
// lejos del centro, más rápido; al soltar, frena. Un toque corto en una flecha es
// un pasito. Con el teclado, las flechas.
//
// La imagen NO se arrastra para girar: arrastrar, en todos los teléfonos, es
// acercarse y moverse por la foto. La imagen se mira; el mando mueve la cámara.

import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react'
import type { ConexionLocal } from '@/lib/monitoreo/visor/conexion'
import { cn } from '@/lib/utils'

/** Cada cuánto se repite «sigo apretando». El puente frena solo a los 900 ms de silencio. */
const RITMO_MS = 180
const TOQUE_MS = 220
const ZONA_MUERTA = 0.16

const FLECHAS = [
  { x: 0, y: 1, Icono: ChevronUp, clase: 'top-1 left-1/2 -translate-x-1/2', nombre: 'arriba' },
  { x: 1, y: 0, Icono: ChevronRight, clase: 'right-1 top-1/2 -translate-y-1/2', nombre: 'la derecha' },
  { x: 0, y: -1, Icono: ChevronDown, clase: 'bottom-1 left-1/2 -translate-x-1/2', nombre: 'abajo' },
  { x: -1, y: 0, Icono: ChevronLeft, clase: 'left-1 top-1/2 -translate-y-1/2', nombre: 'la izquierda' },
] as const

export function Mando({ conexion, camaraId, medida, className }: { conexion: ConexionLocal; camaraId: string; medida: number; className?: string }) {
  const raiz = useRef<HTMLDivElement>(null)
  const perilla = useRef<HTMLSpanElement>(null)
  const gesto = useRef<{ id: number; x: number; y: number; desde: number; moviendo: boolean; reloj: ReturnType<typeof setInterval> | null } | null>(null)

  // Si la cámara cambia o la pantalla se cierra con el dedo puesto, se frena.
  useEffect(
    () => () => {
      const g = gesto.current
      if (g?.reloj) clearInterval(g.reloj)
      if (g?.moviendo) conexion.parar(camaraId)
      gesto.current = null
    },
    [conexion, camaraId],
  )

  useFlechasDelTeclado(conexion, camaraId)

  const apuntar = (e: React.PointerEvent) => {
    const r = raiz.current!.getBoundingClientRect()
    const radio = r.width / 2
    let x = (e.clientX - r.left - radio) / radio
    let y = -(e.clientY - r.top - radio) / radio
    const largo = Math.hypot(x, y)
    if (largo > 1) {
      x /= largo
      y /= largo
    }
    if (perilla.current) perilla.current.style.translate = `${x * radio * 0.45}px ${-y * radio * 0.45}px`
    // De frente a una flecha se gira derecho: nadie empuja en ángulo perfecto.
    if (Math.abs(x) < Math.abs(y) * 0.32) x = 0
    if (Math.abs(y) < Math.abs(x) * 0.32) y = 0
    const fuerza = Math.min(1, largo)
    // Cerca del centro, fino; en el borde, a fondo.
    const curva = fuerza < ZONA_MUERTA ? 0 : 0.18 + 0.82 * ((fuerza - ZONA_MUERTA) / (1 - ZONA_MUERTA)) ** 1.5
    const n = Math.hypot(x, y) || 1
    return { x: (x / n) * curva, y: (y / n) * curva }
  }

  const alBajar = (e: React.PointerEvent) => {
    if (gesto.current || (e.pointerType === 'mouse' && e.button !== 0)) return
    e.currentTarget.setPointerCapture(e.pointerId)
    raiz.current!.toggleAttribute('data-girando', true)
    const v = apuntar(e)
    const g = { id: e.pointerId, ...v, desde: performance.now(), moviendo: false, reloj: null as ReturnType<typeof setInterval> | null }
    gesto.current = g
    // Recién si se mantiene: un toque corto es un paso, no un arranque y un freno.
    g.reloj = setInterval(() => {
      if (performance.now() - g.desde < TOQUE_MS) return
      if (g.x === 0 && g.y === 0) {
        if (g.moviendo) conexion.parar(camaraId)
        g.moviendo = false
        return
      }
      g.moviendo = true
      conexion.mover(camaraId, g.x, g.y)
    }, RITMO_MS)
  }

  const alMover = (e: React.PointerEvent) => {
    const g = gesto.current
    if (!g || g.id !== e.pointerId) return
    const antes = { x: g.x, y: g.y }
    Object.assign(g, apuntar(e))
    // Un cambio grande de dirección no espera al próximo latido.
    if (g.moviendo && Math.hypot(g.x - antes.x, g.y - antes.y) > 0.35) conexion.mover(camaraId, g.x, g.y)
  }

  const alSoltar = (e: React.PointerEvent) => {
    const g = gesto.current
    if (!g || g.id !== e.pointerId) return
    if (g.reloj) clearInterval(g.reloj)
    gesto.current = null
    raiz.current?.toggleAttribute('data-girando', false)
    if (perilla.current) perilla.current.style.translate = '0px 0px'
    if (g.moviendo) conexion.parar(camaraId)
    else if (e.type === 'pointerup' && (g.x !== 0 || g.y !== 0)) conexion.paso(camaraId, Math.abs(g.x) >= Math.abs(g.y) ? Math.sign(g.x) : 0, Math.abs(g.y) > Math.abs(g.x) ? Math.sign(g.y) : 0)
  }

  return (
    <div
      ref={raiz}
      role="group"
      aria-label="Girar la cámara"
      data-sin-swipe
      onPointerDown={alBajar}
      onPointerMove={alMover}
      onPointerUp={alSoltar}
      onPointerCancel={alSoltar}
      className={cn('mon-mando relative shrink-0 cursor-grab rounded-full text-white active:cursor-grabbing', className)}
      style={{ width: medida, height: medida }}
    >
      {FLECHAS.map(({ x, y, Icono, clase, nombre }) => (
        // Con el dedo o el mouse decide el gesto de la raíz; el botón es para el
        // teclado y el lector de pantalla.
        <button
          key={nombre}
          type="button"
          aria-label={`Girar un poco hacia ${nombre}`}
          onClick={(e) => e.detail === 0 && conexion.paso(camaraId, x, y)}
          className={cn('absolute z-10 grid size-7 place-items-center rounded-full text-white/80 outline-none focus-visible:ring-2 focus-visible:ring-white', clase)}
        >
          <Icono className="size-4.5" aria-hidden />
        </button>
      ))}
      <span ref={perilla} aria-hidden className="mon-mando-perilla absolute inset-[30%] rounded-full" />
    </div>
  )
}

/** Las flechas del teclado: un toque, un paso; apretada, gira hasta soltar. */
function useFlechasDelTeclado(conexion: ConexionLocal, camaraId: string): void {
  useEffect(() => {
    const apretadas = new Map<string, number>()
    let reloj: ReturnType<typeof setInterval> | null = null
    let moviendo = false
    const DIR: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }
    const hacia = () => {
      let x = 0
      let y = 0
      for (const k of apretadas.keys()) {
        x += DIR[k][0]
        y += DIR[k][1]
      }
      return { x: x * 0.65, y: y * 0.65 }
    }
    const frenar = () => {
      if (reloj) clearInterval(reloj)
      reloj = null
      if (moviendo) conexion.parar(camaraId)
      moviendo = false
    }
    const baja = (e: KeyboardEvent) => {
      if (!(e.key in DIR) || e.metaKey || e.ctrlKey || e.altKey || escribiendo(e.target)) return
      e.preventDefault()
      if (e.repeat || apretadas.has(e.key)) return
      apretadas.set(e.key, performance.now())
      reloj ??= setInterval(() => {
        if (Math.min(...apretadas.values()) > performance.now() - TOQUE_MS) return
        const v = hacia()
        if (v.x === 0 && v.y === 0) return
        moviendo = true
        conexion.mover(camaraId, v.x, v.y)
      }, RITMO_MS)
    }
    const sube = (e: KeyboardEvent) => {
      const desde = apretadas.get(e.key)
      if (desde === undefined) return
      apretadas.delete(e.key)
      if (!moviendo && performance.now() - desde < TOQUE_MS + RITMO_MS) conexion.paso(camaraId, DIR[e.key][0], DIR[e.key][1])
      if (apretadas.size === 0) frenar()
    }
    const perdio = () => {
      apretadas.clear()
      frenar()
    }
    window.addEventListener('keydown', baja)
    window.addEventListener('keyup', sube)
    window.addEventListener('blur', perdio)
    return () => {
      perdio()
      window.removeEventListener('keydown', baja)
      window.removeEventListener('keyup', sube)
      window.removeEventListener('blur', perdio)
    }
  }, [conexion, camaraId])
}

/** ¿El teclado es de otro? (un campo, un menú, un panel). La cámara agrandada no cuenta: sus teclas son éstas. */
export function escribiendo(t: EventTarget | null): boolean {
  return t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]:not([data-escena]), [role="alertdialog"]') !== null
}
