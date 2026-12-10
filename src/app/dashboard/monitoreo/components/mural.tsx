'use client'

// El mural: un bloque por sucursal, acomodado por el motor (src/lib/monitoreo/
// acomodar.ts). Cada cámara es UN elemento que se queda siempre montado y cambia
// de lugar: pasar de todas las sucursales a una no corta el video de ninguna.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { acomodar, MEDIDAS_CELULAR, MEDIDAS_COMPU, type Rect } from '@/lib/monitoreo/acomodar'
import type { Pulso, SucursalUi } from '@/lib/monitoreo/tipos'
import { cn } from '@/lib/utils'
import { Baldosa, Hueco } from './baldosa'
import { useTamano } from './hooks'
import { ListaPulso, RenglonPulso, ResumenPulso, TableroPulso } from './pulso-local'
import { horarioDe } from './textos'

interface Props {
  sucursales: SucursalUi[]
  pulso: Pulso | null
  ahora: number
  celular: boolean
  /** Una sucursal sola, a toda la pantalla. */
  soloSucursal: string | null
  alAbrirCamara: (id: string) => void
  alElegirSucursal: (id: string | null) => void
  /** Sólo para quien administra. */
  alConectar: ((sucursalId: string) => void) | null
  registrar: (id: string, v: HTMLVideoElement | null) => void
  /** Avisa cuánto miden las cámaras en pantalla: decide la calidad. */
  alMedir: (anchoCamara: number) => void
  teclas: ReadonlyMap<string, number>
}

const HUECOS = [1, 2] as const
const idHueco = (sucursalId: string, n: number) => `hueco:${sucursalId}:${n}`

/** Lo que ocupa el nombre en el título, a ojo: alcanza para decidir qué más entra. */
const PX_POR_LETRA = 8.6

const estiloDe = (r: Rect): React.CSSProperties => ({ translate: `${r.x}px ${r.y}px`, width: r.w, height: r.h })

export function Mural({ sucursales, pulso, ahora, celular, soloSucursal, alAbrirCamara, alElegirSucursal, alConectar, registrar, alMedir, teclas }: Props) {
  const marco = useRef<HTMLDivElement>(null)
  const { w, h } = useTamano(marco)
  const medidas = celular ? MEDIDAS_CELULAR : MEDIDAS_COMPU

  const visibles = useMemo(() => (soloSucursal ? sucursales.filter((s) => s.id === soloSucursal) : sucursales), [sucursales, soloSucursal])
  const mural = useMemo(
    () => acomodar(w, h, visibles.map((s) => ({ id: s.id, camaras: s.camaras.length ? s.camaras.map((c) => c.id) : HUECOS.map((n) => idHueco(s.id, n)), vacio: s.camaras.length === 0 })), medidas),
    [w, h, visibles, medidas],
  )
  useEffect(() => {
    if (mural.anchoCamara > 0) alMedir(mural.anchoCamara)
  }, [mural.anchoCamara, alMedir])

  // Mover se anima; medir no: al abrir y al cambiar el tamaño de la ventana las
  // piezas aparecen directamente en su lugar.
  const [quieto, setQuieto] = useState(true)
  const [medido, setMedido] = useState({ w: 0, h: 0 })
  if (medido.w !== w || medido.h !== h) {
    setMedido({ w, h })
    setQuieto(true)
  }
  useEffect(() => {
    if (!w) return
    const r = setTimeout(() => setQuieto(false), 180)
    return () => clearTimeout(r)
  }, [w, h])

  // Las que salen de la vista se esfuman donde estaban, y vuelven desde ahí.
  const [ultimos, setUltimos] = useState<ReadonlyMap<string, Rect>>(new Map())
  const [muralVisto, setMuralVisto] = useState(mural)
  if (muralVisto !== mural) {
    setMuralVisto(mural)
    setUltimos((m) => new Map([...m, ...mural.camaras]))
  }

  const lugar = (id: string): { r: Rect; fuera: boolean } => {
    const r = mural.camaras.get(id)
    return r ? { r, fuera: false } : { r: ultimos.get(id) ?? { x: 0, y: 0, w: medidas.minimo, h: (medidas.minimo * 9) / 16 }, fuera: true }
  }

  return (
    <div ref={marco} className="relative min-h-0 flex-1">
      <div className={cn('mon-sin-barra absolute inset-0', mural.alto > h + 2 && 'overflow-y-auto overscroll-contain')}>
        <div className="mon-lienzo relative" data-quieto={quieto || undefined} style={{ height: Math.max(0, mural.alto) }}>
          {w > 0 &&
            sucursales.map((s) => {
              const bloque = mural.bloques.find((b) => b.id === s.id)
              const p = pulso?.sucursales[s.id] ?? null
              const horario = horarioDe(s, ahora)
              return (
                <section key={s.id} aria-label={s.nombre}>
                  {bloque && (
                    <header className="mon-pieza flex items-center gap-3" style={estiloDe(bloque.titulo)}>
                      {sucursales.length > 1 ? (
                        <button
                          type="button"
                          onClick={() => alElegirSucursal(soloSucursal ? null : s.id)}
                          title={soloSucursal ? 'Volver a todas' : `Ver sólo ${s.nombre}`}
                          className="-mx-1.5 min-w-0 rounded-md px-1.5 text-[15px] font-semibold outline-none hover:bg-white/8 focus-visible:ring-2 focus-visible:ring-white/70 max-lg:min-h-8"
                        >
                          <span className="block truncate">{s.nombre}</span>
                        </button>
                      ) : (
                        <h2 className="min-w-0 truncate text-[15px] font-semibold">{s.nombre}</h2>
                      )}
                      <ResumenPulso pulso={p} ahora={ahora} abierto={horario.abierto} abre={horario.abre} lugar={bloque.titulo.w - 12 - s.nombre.length * PX_POR_LETRA} className="ml-auto" />
                    </header>
                  )}
                  {s.camaras.map((c) => {
                    const { r, fuera } = lugar(c.id)
                    return (
                      <div key={c.id} className="mon-pieza" style={estiloDe(r)} data-fuera={fuera || undefined} inert={fuera}>
                        <Baldosa camara={c} sucursal={s} ahora={ahora} ancho={r.w} tecla={teclas.get(c.id) ?? null} alAbrir={alAbrirCamara} registrar={registrar} conSucursal={mural.mosaico !== null} />
                      </div>
                    )
                  })}
                  {s.camaras.length === 0 &&
                    bloque &&
                    HUECOS.map((n) => {
                      const r = mural.camaras.get(idHueco(s.id, n))
                      return r ? (
                        <div key={n} className="mon-pieza" style={estiloDe(r)}>
                          {/* Sin lugar para el botón de abajo, invita el primer hueco. */}
                          <Hueco numero={n} sucursal={s.nombre} invita={n === 1 && bloque.pulso.h <= 0} alTocar={alConectar ? () => alConectar(s.id) : undefined} />
                        </div>
                      ) : null
                    })}
                  {bloque && (bloque.pulso.h > 0 || s.camaras.length === 0) && (
                    <div className="mon-pieza overflow-hidden" style={estiloDe(bloque.pulso)}>
                      {s.camaras.length === 0 ? (
                        alConectar && bloque.pulso.h > 0 && (
                          <button
                            type="button"
                            onClick={() => alConectar(s.id)}
                            className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-md border border-white/15 px-3 text-[13px] font-medium outline-none transition-colors hover:bg-white/8 focus-visible:ring-2 focus-visible:ring-white/70"
                          >
                            <Plus className="size-3.5" aria-hidden /> Conectar cámaras
                          </button>
                        )
                      ) : bloque.forma === 'lista' ? (
                        <ListaPulso pulso={p} ahora={ahora} className="pt-1" />
                      ) : (
                        <RenglonPulso pulso={p} ahora={ahora} />
                      )}
                    </div>
                  )}
                </section>
              )
            })}
          {/* El mosaico: el equipo de todos los locales en la casilla que sobra. */}
          {w > 0 && mural.mosaico?.panel && (
            <div className="mon-pieza" style={estiloDe(mural.mosaico.panel)}>
              <TableroPulso sucursales={visibles} pulso={pulso} ahora={ahora} alto={mural.mosaico.panel.h} alElegirSucursal={alElegirSucursal} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
