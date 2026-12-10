'use client'

import { memo } from 'react'
import { Maximize2, MonitorOff, Plus, VideoOff, WifiOff } from 'lucide-react'
import type { CamaraUi, SucursalUi } from '@/lib/monitoreo/tipos'
import { cn } from '@/lib/utils'
import { estadoDeBaldosa, type EstadoBaldosa } from './estado-camara'
import { useConexion, useDeAFotos, useEstadoConexion, useVistaCamara } from './hooks'
import { VideoCamara } from './video-camara'

export function useEstadoBaldosa(camara: CamaraUi, sucursal: SucursalUi, ahora: number): EstadoBaldosa {
  const conexion = useConexion(sucursal.id)
  return estadoDeBaldosa({
    camara,
    puente: sucursal.puente,
    nombreSucursal: sucursal.nombre,
    zona: sucursal.zona,
    conexion: useEstadoConexion(conexion),
    deAFotos: useDeAFotos(conexion),
    vista: useVistaCamara(conexion, camara.id),
    ahora,
  })
}

const ICONO = { camara: VideoOff, local: MonitorOff, red: WifiOff } as const

/**
 * Cuánto lugar hay para explicarse. `mini` es una baldosa de celular (175 px): lo
 * justo, sin pisar el nombre de la cámara. Todo lo demás se dice al agrandarla.
 */
export type TalleCartel = 'mini' | 'chico' | 'entero'

/** Lo que va encima de la imagen cuando algo no está bien. */
export function CartelDeEstado({ estado, talle, eco, acciones }: { estado: EstadoBaldosa; talle: TalleCartel; /** Otra cámara del mismo local ya lo dijo: acá alcanza el ícono. */ eco?: boolean; acciones?: React.ReactNode }) {
  if (estado.tipo === 'bien') return null
  if (estado.tipo === 'cargando') {
    return (
      <div className="mon-cargando absolute inset-0 grid place-items-center overflow-hidden">
        <span className="mon-tarde text-[13px] text-muted-foreground">Conectando…</span>
      </div>
    )
  }
  if (estado.tipo === 'reconectando') {
    return (
      <div className="absolute inset-0 grid place-items-center bg-black/55">
        <span className="rounded-full bg-black/60 px-3 py-1 text-[13px] text-white">Reconectando…</span>
      </div>
    )
  }
  if (estado.tipo === 'fotos') {
    return <span className="absolute top-2 left-2 rounded-full bg-black/65 px-2.5 py-0.5 text-xs text-white">{talle === 'entero' ? 'Una foto cada 3 segundos' : 'Fotos'}</span>
  }
  const Icono = ICONO[estado.de]
  if (eco && estado.de !== 'camara') {
    return (
      <div className="absolute inset-0 grid place-items-center bg-[oklch(0.13_0_0/0.92)]">
        <Icono className="size-4 text-muted-foreground" aria-hidden />
      </div>
    )
  }
  if (talle === 'mini') {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 overflow-hidden bg-[oklch(0.13_0_0/0.92)] px-2 pb-5 text-center">
        <Icono className="size-4 shrink-0 text-amber-400" aria-hidden />
        <p className="line-clamp-2 text-xs leading-tight font-medium text-balance text-foreground">{estado.corto}</p>
        {estado.detalle && <p className="truncate text-[11px] leading-tight text-muted-foreground">{estado.detalle}</p>}
      </div>
    )
  }
  return (
    <div className="absolute inset-0 grid place-items-center overflow-hidden bg-[oklch(0.13_0_0/0.92)] p-3 text-center">
      <div className="flex max-w-sm flex-col items-center gap-1.5">
        <Icono className={cn('text-amber-400', talle === 'chico' ? 'size-4' : 'size-5')} aria-hidden />
        <p className={cn('font-medium text-balance text-foreground', talle === 'chico' ? 'text-xs leading-tight' : 'text-sm')}>{estado.que}</p>
        {estado.detalle && <p className="text-xs text-muted-foreground">Sin imagen {estado.detalle}</p>}
        {talle === 'entero' && <p className="mt-0.5 text-[13px] leading-snug text-pretty text-muted-foreground">{estado.hacer}</p>}
        {acciones}
      </div>
    </div>
  )
}

interface Props {
  camara: CamaraUi
  sucursal: SucursalUi
  ahora: number
  ancho: number
  /** El número de tecla que la abre (1 a 9). */
  tecla: number | null
  alAbrir: (id: string) => void
  registrar: (id: string, v: HTMLVideoElement | null) => void
  /** En el mosaico no hay título por local: la baldosa dice de cuál es. */
  conSucursal?: boolean
}

/** Una cámara del mural. Toda la baldosa es el botón que la agranda. */
export const Baldosa = memo(function Baldosa({ camara, sucursal, ahora, ancho, tecla, alAbrir, registrar, conSucursal = false }: Props) {
  const conexion = useConexion(sucursal.id)
  const estado = useEstadoBaldosa(camara, sucursal, ahora)
  const chica = ancho < 330
  return (
    <button
      type="button"
      onClick={() => alAbrir(camara.id)}
      aria-label={`Agrandar ${camara.nombre}, ${sucursal.nombre}${estado.tipo === 'falla' ? `. ${estado.que}` : ''}`}
      data-camara={camara.id}
      className="group relative block size-full cursor-zoom-in overflow-hidden rounded-[10px] bg-[oklch(0.155_0_0)] text-left outline-none focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <VideoCamara conexion={conexion} camaraId={camara.id} alMontar={useRegistro(camara.id, registrar)} />
      <CartelDeEstado estado={estado} talle={ancho < 230 ? 'mini' : chica ? 'chico' : 'entero'} eco={sucursal.camaras[0]?.id !== camara.id} />
      {/* El nombre va siempre, chico: con dos cámaras parecidas hace falta. */}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-linear-to-t from-black/60 to-transparent px-2.5 pt-6 pb-1.5">
        <span className={cn('truncate font-medium text-white', chica ? 'text-xs' : 'text-[13px]')}>
          {conSucursal && <span className="font-semibold">{sucursal.nombre}</span>}
          {conSucursal && <span className="text-white/60"> · </span>}
          <span className={cn(conSucursal && 'text-white/85')}>{camara.nombre}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-white/80 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 max-lg:hidden">
          {tecla !== null && <kbd className="rounded bg-black/50 px-1.5 font-mono text-[11px] leading-4">{tecla}</kbd>}
          <Maximize2 className="size-3.5" aria-hidden />
        </span>
      </span>
    </button>
  )
})

/** La misma función mientras no cambie la cámara: si no, el registro parpadea en cada render. */
function useRegistro(id: string, registrar: Props['registrar']) {
  return (v: HTMLVideoElement | null) => registrar(id, v)
}

/** El lugar de una cámara que todavía no se conectó. `invita`: dice qué pasa si se toca. */
export function Hueco({ numero, sucursal, invita, alTocar }: { numero: number; sucursal: string; invita?: boolean; alTocar?: () => void }) {
  const clase = 'grid size-full place-items-center rounded-[10px] border border-dashed border-white/15 text-[13px] text-muted-foreground'
  if (!alTocar) return <div className={clase}>Cámara {numero}</div>
  return (
    <button
      type="button"
      onClick={alTocar}
      aria-label={`Conectar las cámaras de ${sucursal}`}
      className={cn(clase, 'outline-none transition-colors hover:border-white/35 hover:text-foreground focus-visible:ring-2 focus-visible:ring-white/80', invita && 'border-white/30 font-medium text-foreground')}
    >
      {invita ? (
        <span className="inline-flex items-center gap-1.5">
          <Plus className="size-3.5" aria-hidden /> Conectar
        </span>
      ) : (
        <>Cámara {numero}</>
      )}
    </button>
  )
}
