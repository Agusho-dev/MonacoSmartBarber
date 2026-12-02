'use client'

// Una cámara a toda la pantalla. Crece desde su lugar en el mural: sólo se mueve
// la imagen, y el video que sigue es el mismo (la calidad sube sola a 2K).
//
// Compu: la imagen con el mando encima y, al costado, quién está en esa sucursal
// y todas las cámaras para saltar a otra. Celular: un control remoto, con la
// imagen arriba y el mando donde llega el pulgar.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Camera, ChevronLeft, ChevronRight, Minus, Plus, Settings2, Volume2, VolumeX } from 'lucide-react'
import { toast } from 'sonner'
import { usePantallaInmersiva } from '@/components/dashboard/pantalla-inmersiva'
import { Button } from '@/components/ui/button'
import { encajar } from '@/lib/monitoreo/acomodar'
import type { CamaraUi, PermisosMonitoreo, Pulso, SucursalUi } from '@/lib/monitoreo/tipos'
import type { ConexionLocal } from '@/lib/monitoreo/visor/conexion'
import { guardarArchivo, salioElArchivo } from '@/lib/guardar-archivo'
import { cn } from '@/lib/utils'
import { CartelDeEstado, useEstadoBaldosa } from './baldosa'
import { useAcostado, useConexion, useEstadoConexion, useMedicion, useOyendo, useTamano, useVistaCamara } from './hooks'
import { escribiendo, Mando } from './mando'
import { Posiciones } from './posiciones'
import { ListaPulso, ResumenPulso } from './pulso-local'
import { horarioDe } from './textos'
import { VideoCamara } from './video-camara'
import { useZoom, ZOOM_MAXIMO } from './zoom'

export interface DatosEscena {
  camara: CamaraUi
  sucursal: SucursalUi
  sucursales: SucursalUi[]
  pulso: Pulso | null
  ahora: number
  celular: boolean
  permisos: PermisosMonitoreo
  /** El video de una cámara en el mural: de ahí sale la primera imagen y desde dónde crece. */
  videoDe: (id: string) => HTMLVideoElement | null
  alCerrar: () => void
  alCambiar: (id: string) => void
  alAdministrar: ((sucursalId: string) => void) | null
}

const CURVA = 'cubic-bezier(0.22, 1, 0.36, 1)'
const quiereQuieto = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Perder más que esto en 2K se ve como cuadraditos: mejor la liviana y sin cortes. */
const PERDIDA_MAXIMA = 0.05

export function Escena(d: DatosEscena) {
  const { camara, sucursal, celular, alCerrar, alCambiar } = d
  const conexion = useConexion(sucursal.id)
  const vista = useVistaCamara(conexion, camara.id)
  const estado = useEstadoBaldosa(camara, sucursal, d.ahora)
  const raiz = useRef<HTMLDivElement>(null)
  const lugar = useRef<HTMLDivElement>(null)
  const marco = useRef<HTMLDivElement>(null)
  const contenido = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement | null>(null)
  const { w, h } = useTamano(lugar)
  const r = encajar(w, h)
  const apaisado = useAcostado() && celular

  usePantallaInmersiva(celular)

  // El foco entra con la cámara (y al cerrar vuelve a su baldosa: monitoreo-client).
  useEffect(() => raiz.current?.focus({ preventScroll: true }), [])

  const orden = d.sucursales.flatMap((s) => s.camaras.map((c) => c.id))
  const puesto = orden.indexOf(camara.id)
  const vecina = useCallback(
    (sentido: 1 | -1) => {
      const otra = orden[(puesto + sentido + orden.length) % orden.length]
      if (otra && otra !== camara.id) alCambiar(otra)
    },
    [orden, puesto, camara.id, alCambiar],
  )

  const zoom = useZoom(marco, contenido, { clave: camara.id, alDeslizar: celular ? vecina : undefined })
  useCalidad(conexion, camara.id)
  const cerrar = useCrecerDesdeElMural(marco, camara.id, d.videoDe, r.w > 0, alCerrar)

  // Un giro que no anda se dice una vez, con palabras.
  useEffect(
    () =>
      conexion?.alFallarGiro((_, motivo) =>
        toast.error(motivo === 'sin_giro' ? 'Esta cámara no deja que la giremos.' : motivo === 'credenciales' ? 'La cámara rechazó la cuenta al girar.' : 'La cámara no contestó al girar.', { id: 'giro' }),
      ),
    [conexion],
  )

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || escribiendo(e.target)) return
      if (e.key === 'Escape' && !document.fullscreenElement) cerrar()
      else if (e.key === '+' || e.key === '=') zoom.acercar(1.5)
      else if (e.key === '-') zoom.acercar(1 / 1.5)
      else if (e.key === '0') zoom.entera()
      else if (e.key === ',' || e.key === 'PageUp') vecina(-1)
      else if (e.key === '.' || e.key === 'PageDown') vecina(1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', tecla)
    return () => window.removeEventListener('keydown', tecla)
  })

  const foto = async () => {
    const v = video.current
    if (!v?.videoWidth) return toast.error('Todavía no hay imagen para guardar.')
    const c = document.createElement('canvas')
    c.width = v.videoWidth
    c.height = v.videoHeight
    c.getContext('2d')!.drawImage(v, 0, 0)
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.92))
    if (!blob) return toast.error('No se pudo armar la foto.')
    const limpio = (t: string) => t.normalize('NFD').replace(/[^\w ]/g, '').trim().replace(/\s+/g, '-').toLowerCase()
    const cuando = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium', timeZone: sucursal.zona }).format(new Date()).replace(' ', '_').replaceAll(':', '-')
    if (salioElArchivo(await guardarArchivo(blob, `${limpio(sucursal.nombre)}-${limpio(camara.nombre)}-${cuando}.jpg`))) toast.success('Foto guardada')
  }

  const alMontarVideo = useCallback((v: HTMLVideoElement | null) => {
    video.current = v
  }, [])
  const arrancarDe = () => d.videoDe(camara.id)

  const gira = !!conexion && vista?.estado?.g === true && estado.tipo === 'bien'
  const pulso = d.pulso?.sucursales[sucursal.id] ?? null
  const horario = horarioDe(sucursal, d.ahora)

  const botones = (
    <>
      <Button variant="ghost" size={celular ? 'icon-lg' : 'sm'} onClick={foto} aria-label="Guardar una foto" className={celular ? 'size-11' : undefined}>
        <Camera /> {!celular && 'Foto'}
      </Button>
      {conexion && vista?.estado?.s && <BotonSonido conexion={conexion} camaraId={camara.id} celular={celular} />}
      {d.alAdministrar && (
        <Button variant="ghost" size="icon-sm" onClick={() => d.alAdministrar!(sucursal.id)} aria-label={`Configurar las cámaras de ${sucursal.nombre}`} className={celular ? 'size-11' : undefined}>
          <Settings2 />
        </Button>
      )}
    </>
  )

  return (
    <div
      ref={raiz}
      role="dialog"
      aria-label={`${camara.nombre}, ${sucursal.nombre}`}
      tabIndex={-1}
      data-escena
      data-sin-swipe
      className="flex flex-col outline-none max-lg:fixed max-lg:inset-0 max-lg:z-[41] lg:absolute lg:inset-0 lg:z-10"
    >
      <div aria-hidden className="mon-escena-fondo absolute inset-0 bg-background max-lg:bg-black" />

      <header className={cn('relative z-10 flex h-12 shrink-0 items-center gap-1 px-2 lg:h-13 lg:gap-2 lg:px-4', apaisado && 'absolute inset-x-0 top-0 bg-linear-to-b from-black/70 to-transparent')}>
        <Button variant="ghost" size={celular ? 'icon-lg' : 'sm'} onClick={cerrar} aria-label="Volver a todas las cámaras" className={celular ? 'size-11' : '-ml-1'}>
          <ChevronLeft className={celular ? 'size-6!' : undefined} /> {!celular && 'Todas'}
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-[15px] lg:pl-1">
          <span className="font-semibold">{camara.nombre}</span> <span className="text-muted-foreground">{sucursal.nombre}</span>
        </h2>
        <TextoMedicion conexion={conexion} camaraId={camara.id} />
        {(!celular || apaisado) && botones}
      </header>

      <div className="relative flex min-h-0 flex-1 max-lg:flex-col">
        <div ref={lugar} className={cn('relative min-w-0 lg:mb-6 lg:ml-6 lg:flex-1', celular && (apaisado ? 'flex-1' : 'aspect-video w-full shrink-0'))}>
          <div
            ref={marco}
            className={cn('absolute touch-none overflow-hidden bg-black select-none', !celular && 'rounded-xl')}
            style={{ left: r.x, top: celular ? r.y : 0, width: r.w, height: r.h, transformOrigin: '0 0' }}
          >
            <div ref={contenido} className="absolute inset-0">
              <VideoCamara key={camara.id} conexion={conexion} camaraId={camara.id} ajuste="entera" arrancarDe={arrancarDe} alMontar={alMontarVideo} />
            </div>
            <CartelDeEstado
              estado={estado}
              talle="entero"
              acciones={
                d.alAdministrar && estado.tipo === 'falla' && estado.de !== 'red' ? (
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => d.alAdministrar!(sucursal.id)}>
                    Revisar la conexión
                  </Button>
                ) : null
              }
            />
            {!celular && (
              <div className="absolute bottom-3 left-3 flex items-center rounded-full bg-black/50 p-0.5 text-white">
                <BotonZoom nombre="Alejar" desactivado={zoom.nivel <= 1} alTocar={() => zoom.acercar(1 / 1.5)}>
                  <Minus className="size-4" aria-hidden />
                </BotonZoom>
                <button type="button" onClick={zoom.entera} aria-label="Ver la imagen entera" className="min-w-11 rounded-full px-1 font-mono text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-white">
                  {zoom.nivel.toLocaleString('es-AR', { minimumFractionDigits: 1 })}×
                </button>
                <BotonZoom nombre="Acercar" desactivado={zoom.nivel >= ZOOM_MAXIMO} alTocar={() => zoom.acercar(1.5)}>
                  <Plus className="size-4" aria-hidden />
                </BotonZoom>
              </div>
            )}
            {gira && (!celular || apaisado) && <Mando conexion={conexion} camaraId={camara.id} medida={celular ? 112 : 104} className="absolute right-3 bottom-3" />}
            {celular && zoom.nivel > 1 && (
              <button type="button" onClick={zoom.entera} className="absolute bottom-2 left-2 rounded-full bg-black/60 px-2.5 py-1 font-mono text-xs text-white tabular-nums">
                {zoom.nivel.toLocaleString('es-AR', { minimumFractionDigits: 1 })}×
              </button>
            )}
          </div>
        </div>

        {celular ? (
          !apaisado && (
            <div className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-2" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1">{botones}</div>
                {orden.length > 1 && (
                  <div className="flex items-center">
                    <Button variant="ghost" size="icon-lg" className="size-11" onClick={() => vecina(-1)} aria-label="Cámara anterior">
                      <ChevronLeft />
                    </Button>
                    <span className="min-w-12 text-center font-mono text-[13px] text-muted-foreground tabular-nums">
                      {puesto + 1} / {orden.length}
                    </span>
                    <Button variant="ghost" size="icon-lg" className="size-11" onClick={() => vecina(1)} aria-label="Cámara siguiente">
                      <ChevronRight />
                    </Button>
                  </div>
                )}
              </div>
              {gira && (
                <>
                  <Mando conexion={conexion} camaraId={camara.id} medida={168} className="mx-auto" />
                  <Posiciones key={camara.id} conexion={conexion} camaraId={camara.id} className="justify-center" />
                </>
              )}
              <section className="border-t border-white/10 pt-3">
                <ResumenPulso pulso={pulso} ahora={d.ahora} abierto={horario.abierto} abre={horario.abre} className="pb-1.5" />
                <ListaPulso pulso={pulso} ahora={d.ahora} />
              </section>
            </div>
          )
        ) : (
          <aside className="relative flex w-72 shrink-0 flex-col gap-6 overflow-y-auto overscroll-contain px-6 pb-6 xl:w-80">
            <section>
              <h3 className="flex h-8 items-center justify-between gap-3 text-[13px]">
                <span className="truncate font-semibold">En {sucursal.nombre}</span>
                <ResumenPulso pulso={pulso} ahora={d.ahora} abierto={horario.abierto} abre={horario.abre} lugar={240 - 12 - (sucursal.nombre.length + 3) * 7.4} />
              </h3>
              <ListaPulso pulso={pulso} ahora={d.ahora} columnas={false} />
            </section>
            {gira && (
              <section>
                <h3 className="flex h-8 items-center text-[13px] font-semibold">Posiciones</h3>
                <Posiciones key={camara.id} conexion={conexion} camaraId={camara.id} />
              </section>
            )}
            {orden.length > 1 && <MiniMural {...d} />}
          </aside>
        )}
      </div>
    </div>
  )
}

function BotonZoom({ nombre, desactivado, alTocar, children }: { nombre: string; desactivado: boolean; alTocar: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={nombre} disabled={desactivado} onClick={alTocar} className="grid size-8 place-items-center rounded-full outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-35">
      {children}
    </button>
  )
}

/** Todas las cámaras, en el mismo orden que el mural, para saltar de una a otra. */
function MiniMural({ sucursales, camara, alCambiar }: DatosEscena) {
  return (
    <nav aria-label="Otras cámaras" className="flex flex-col gap-3">
      {sucursales.map((s) =>
        s.camaras.length === 0 ? null : (
          <section key={s.id}>
            <h3 className="pb-1 text-xs text-muted-foreground">{s.nombre}</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {s.camaras.map((c) => (
                <MiniCamara key={c.id} camara={c} sucursalId={s.id} actual={c.id === camara.id} alCambiar={alCambiar} />
              ))}
            </div>
          </section>
        ),
      )}
    </nav>
  )
}

function MiniCamara({ camara, sucursalId, actual, alCambiar }: { camara: CamaraUi; sucursalId: string; actual: boolean; alCambiar: (id: string) => void }) {
  const conexion = useConexion(sucursalId)
  return (
    <button
      type="button"
      onClick={() => alCambiar(camara.id)}
      aria-current={actual ? 'true' : undefined}
      aria-label={`Ver ${camara.nombre}`}
      title={camara.nombre}
      className={cn('relative aspect-video overflow-hidden rounded-md bg-[oklch(0.155_0_0)] outline-none focus-visible:ring-2 focus-visible:ring-white', actual ? 'ring-2 ring-white' : 'opacity-80 hover:opacity-100')}
    >
      <VideoCamara conexion={conexion} camaraId={camara.id} />
    </button>
  )
}

/** «2K · 38 ms», chico: está para cuando algo se ve raro. */
function TextoMedicion({ conexion, camaraId }: { conexion: ConexionLocal | null; camaraId: string }) {
  const m = useMedicion(conexion)
  const v = useVistaCamara(conexion, camaraId)
  if (!m || m.demora === null || !v?.alto) return null
  const calidad = v.alto >= 1200 ? '2K' : `${v.alto}p`
  const camino = m.camino === 'local' ? 'Estás en la misma red que la cámara' : m.camino === 'intermediario' ? 'El video pasa por un intermediario' : 'El video viene directo del local'
  return (
    <span title={`${camino}. ${v.ancho}×${v.alto}, ${(m.kbps / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} Mbps entre todas las de este local.`} className="shrink-0 px-2 text-xs text-muted-foreground tabular-nums">
      {calidad} · {m.demora} ms
    </span>
  )
}

function BotonSonido({ conexion, camaraId, celular }: { conexion: ConexionLocal; camaraId: string; celular: boolean }) {
  const audio = useRef<HTMLAudioElement>(null)
  const oyendo = useOyendo(conexion) === camaraId
  const estado = useEstadoConexion(conexion)
  // Al cambiar de cámara o salir, se calla: escuchar es siempre a propósito.
  useEffect(() => () => conexion.oir(null), [conexion, camaraId])
  // Si la conexión se cortó y volvió, el sonido viene por una pista nueva.
  useEffect(() => {
    const a = audio.current
    const s = conexion.streamDeAudio()
    if (!a || !oyendo || estado !== 'conectado' || a.srcObject === s) return
    a.srcObject = s
    a.play().catch(() => conexion.oir(null))
  }, [conexion, estado, oyendo])
  const alternar = () => {
    const a = audio.current
    if (!a) return
    if (oyendo) {
      conexion.oir(null)
      a.pause()
      return
    }
    const s = conexion.streamDeAudio()
    if (a.srcObject !== s) a.srcObject = s
    conexion.oir(camaraId)
    a.play().catch(() => toast.error('El navegador no dejó poner el sonido. Probá de nuevo.'))
  }
  return (
    <>
      <audio ref={audio} />
      <Button variant={oyendo ? 'secondary' : 'ghost'} size={celular ? 'icon-lg' : 'sm'} onClick={alternar} aria-pressed={oyendo} aria-label={oyendo ? 'Silenciar' : 'Escuchar'} className={celular ? 'size-11' : undefined}>
        {oyendo ? <Volume2 /> : <VolumeX />} {!celular && (oyendo ? 'Silenciar' : 'Escuchar')}
      </Button>
    </>
  )
}

// ── Calidad ─────────────────────────────────────────────────────────────────

/** Pide 2K mientras está agrandada; si la conexión no da, baja y lo dice. */
function useCalidad(conexion: ConexionLocal | null, camaraId: string): void {
  const medicion = useMedicion(conexion)
  const vista = useVistaCamara(conexion, camaraId)
  const malas = useRef(0)
  const bajada = useRef<string | null>(null)

  useEffect(() => {
    malas.current = 0
    bajada.current = null
    conexion?.ver(camaraId, 'nitida')
  }, [conexion, camaraId])

  const calidad = vista?.calidad
  useEffect(() => {
    if (!conexion || !medicion || calidad !== 'nitida' || bajada.current === camaraId) return
    malas.current = medicion.perdida > PERDIDA_MAXIMA ? malas.current + 1 : 0
    if (malas.current < 3) return
    bajada.current = camaraId
    conexion.ver(camaraId, 'fluida')
    toast('Bajamos la calidad: tu conexión no llega a 2K.', {
      id: 'calidad',
      action: {
        label: 'Volver a 2K',
        onClick: () => {
          malas.current = 0
          bajada.current = null
          conexion.ver(camaraId, 'nitida')
        },
      },
    })
  }, [conexion, camaraId, medicion, calidad])
}

// ── Crecer desde el mural ───────────────────────────────────────────────────

/** Anima el marco desde (y hacia) el lugar de la cámara en el mural. Devuelve cómo cerrar. */
function useCrecerDesdeElMural(marco: React.RefObject<HTMLDivElement | null>, camaraId: string, videoDe: (id: string) => HTMLVideoElement | null, medido: boolean, alCerrar: () => void): () => void {
  const hecho = useRef(false)
  const cerrando = useRef(false)
  const desde = useCallback(
    (m: HTMLElement): string | null => {
      const o = videoDe(camaraId)?.closest('[data-camara]')?.getBoundingClientRect()
      const r = m.getBoundingClientRect()
      if (!o?.width || !r.width) return null
      return `translate(${o.left - r.left}px, ${o.top - r.top}px) scale(${o.width / r.width}, ${o.height / r.height})`
    },
    [camaraId, videoDe],
  )

  useLayoutEffect(() => {
    const m = marco.current
    if (!m || !medido || hecho.current) return
    hecho.current = true
    const t = quiereQuieto() ? null : desde(m)
    if (t) m.animate([{ transform: t }, { transform: 'none' }], { duration: 360, easing: CURVA })
  }, [marco, medido, desde])

  const [fin, setFin] = useState(false)
  useEffect(() => {
    if (fin) alCerrar()
  }, [fin, alCerrar])

  return () => {
    const m = marco.current
    if (cerrando.current) return
    cerrando.current = true
    const t = !m || quiereQuieto() ? null : desde(m)
    if (!m || !t) return setFin(true)
    m.animate([{ transform: 'none' }, { transform: t }], { duration: 240, easing: CURVA, fill: 'forwards' }).finished.then(
      () => setFin(true),
      () => setFin(true),
    )
    m.closest('[role="dialog"]')?.querySelector('.mon-escena-fondo')?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' })
  }
}
