'use client'

// Pestaña Cartelera de APP Móvil: los banners del inicio de la app, en el orden
// en que salen. Todo se escribe por `src/lib/actions/cartelera.ts` (mig 240).

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ChevronDown, ChevronUp, ImageIcon, Loader2, Megaphone, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { borrarBanner, ordenarBanners, publicarBanner } from '@/lib/actions/cartelera'
import {
  describirDestino,
  estadoDelBanner,
  fechaLocalDe,
  type BannerCartelera,
  type EstadoDelBanner,
} from '@/lib/app-movil/cartelera'
import { BannerEditorSheet } from './banner-editor-sheet'
import { BannerEnElInicio } from './vista-previa-banner'

export interface CarteleraProps {
  /** null = no se pudo leer (no es lo mismo que una cartelera vacía). */
  banners: BannerCartelera[] | null
  sucursales: { id: string; name: string }[]
  timezone: string
  puedeEditar: boolean
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/** "2026-12-15" → "15 dic" (con el año si no es el actual). Sin Date: no corre de día. */
function diaCorto(fecha: string, anioActual: string): string {
  const [y, m, d] = fecha.split('-')
  if (!y || !m || !d) return fecha
  const base = `${Number(d)} ${MESES[Number(m) - 1] ?? m}`
  return y === anioActual ? base : `${base} ${y}`
}

const ESTILO_ESTADO: Record<EstadoDelBanner, string> = {
  visible: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  pausado: 'border-white/10 bg-white/[0.04] text-muted-foreground',
  programado: 'border-sky-500/30 bg-sky-500/10 text-sky-400',
  vencido: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
}

function textoDelEstado(b: BannerCartelera, estado: EstadoDelBanner, tz: string, anio: string): string {
  if (estado === 'pausado') return 'Pausado'
  if (estado === 'programado' && b.starts_at) return `Se ve desde el ${diaCorto(fechaLocalDe(b.starts_at, tz), anio)}`
  if (estado === 'vencido' && b.ends_at) return `Terminó el ${diaCorto(fechaLocalDe(b.ends_at, tz), anio)}`
  if (b.ends_at) return `Se ve hasta el ${diaCorto(fechaLocalDe(b.ends_at, tz), anio)}`
  return 'Se ve en la app'
}

/** Miniatura: la tarjeta real del inicio, achicada a la mitad. */
function Miniatura({ banner }: { banner: BannerCartelera }) {
  return (
    <div className="relative h-[90px] w-[130px] shrink-0 overflow-hidden rounded-[11px]">
      <div className="absolute left-0 top-0 origin-top-left scale-50">
        <BannerEnElInicio titulo={banner.title} subtitulo={banner.subtitle ?? ''} imagenUrl={banner.image_url} />
      </div>
    </div>
  )
}

export function CarteleraTab({ banners: iniciales, sucursales, timezone, puedeEditar }: CarteleraProps) {
  const router = useRouter()
  const [banners, setBanners] = useState<BannerCartelera[]>(iniciales ?? [])
  const [editor, setEditor] = useState<{ abierto: boolean; banner: BannerCartelera | null; clave: number }>({
    abierto: false,
    banner: null,
    clave: 0,
  })
  const [aBorrar, setABorrar] = useState<BannerCartelera | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [recargando, startRecarga] = useTransition()

  const ahora = new Date()
  const anioActual = fechaLocalDe(ahora.toISOString(), timezone).slice(0, 4)
  const nombreDeSucursal = (id: string) => sucursales.find(s => s.id === id)?.name
  const visiblesHoy = banners.filter(b => estadoDelBanner(b, ahora) === 'visible').length

  function abrirEditor(banner: BannerCartelera | null) {
    setEditor(e => ({ abierto: true, banner, clave: e.clave + 1 }))
  }

  function alGuardar(b: BannerCartelera) {
    setBanners(lista => (lista.some(x => x.id === b.id) ? lista.map(x => (x.id === b.id ? b : x)) : [...lista, b]))
  }

  async function cambiarPublicado(b: BannerCartelera, activo: boolean) {
    setOcupado(b.id)
    const r = await publicarBanner(b.id, activo)
    setOcupado(null)
    if ('error' in r) {
      toast.error(r.error)
      return
    }
    alGuardar(r.data)
    toast.success(activo ? 'Banner publicado' : 'Banner pausado')
  }

  async function mover(indice: number, delta: -1 | 1) {
    const destino = indice + delta
    if (destino < 0 || destino >= banners.length) return
    const anterior = banners
    const nueva = [...banners]
    ;[nueva[indice], nueva[destino]] = [nueva[destino], nueva[indice]]
    setBanners(nueva.map((b, i) => ({ ...b, sort_order: i })))
    setOcupado('orden')
    const r = await ordenarBanners(nueva.map(b => b.id))
    setOcupado(null)
    if ('error' in r) {
      setBanners(anterior)
      toast.error(r.error)
    }
  }

  async function confirmarBorrado() {
    const b = aBorrar
    if (!b) return
    setOcupado(b.id)
    const r = await borrarBanner(b.id)
    setOcupado(null)
    setABorrar(null)
    if ('error' in r) {
      toast.error(r.error)
      return
    }
    setBanners(lista => lista.filter(x => x.id !== b.id))
    toast.success('Banner borrado')
  }

  if (iniciales === null) {
    return (
      <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-6">
        <h2 className="font-semibold">No pudimos leer la cartelera</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          No es que esté vacía: falló la consulta. Probá de nuevo en un momento.
        </p>
        <Button variant="outline" size="sm" className="mt-4" disabled={recargando} onClick={() => startRecarga(() => router.refresh())}>
          {recargando ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Reintentar
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">Cartelera</h2>
          <p className="text-sm text-muted-foreground">
            Los banners del inicio de la app, en este orden. Los ven todos los clientes, tengan cuenta o no.
            {banners.length > 0 && (
              <>
                {' '}
                <span className="text-foreground">
                  {visiblesHoy === 0
                    ? 'Hoy no se ve ninguno.'
                    : visiblesHoy === 1
                      ? 'Hoy se ve 1.'
                      : `Hoy se ven ${visiblesHoy}.`}
                </span>
              </>
            )}
          </p>
        </div>
        {puedeEditar && banners.length > 0 && (
          <Button onClick={() => abrirEditor(null)} className="w-full sm:w-auto">
            <Plus className="size-4" />
            Nuevo banner
          </Button>
        )}
      </div>

      {!puedeEditar && (
        <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-xs text-muted-foreground">
          Tu rol puede ver la cartelera pero no cambiarla (hace falta el permiso de modificar premios).
        </p>
      )}

      {banners.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-10 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-white/[0.05]">
            <Megaphone className="size-6 text-muted-foreground" />
          </div>
          <div className="max-w-md space-y-1">
            <p className="font-semibold">Todavía no hay banners</p>
            <p className="text-sm text-muted-foreground">
              Una promo, una novedad o un aviso, con foto. Aparece en el inicio de la app, debajo de los premios; mientras no haya
              ninguno, esa sección no se muestra.
            </p>
          </div>
          {puedeEditar && (
            <Button onClick={() => abrirEditor(null)}>
              <ImageIcon className="size-4" />
              Crear el primer banner
            </Button>
          )}
        </div>
      ) : (
        <ol className="space-y-2">
          {banners.map((b, i) => {
            const estado = estadoDelBanner(b, ahora)
            const destino = describirDestino(b.link_type, b.link_value, nombreDeSucursal)
            const enCurso = ocupado === b.id
            return (
              <li
                key={b.id}
                className={cn(
                  'flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-card p-3 sm:flex-row sm:items-center',
                  estado !== 'visible' && 'opacity-80',
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                  onClick={() => abrirEditor(b)}
                  disabled={!puedeEditar}
                  aria-label={puedeEditar ? `Editar el banner «${b.title}»` : undefined}
                >
                  <Miniatura banner={b} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="truncate font-medium">{b.title}</p>
                    {b.subtitle && <p className="line-clamp-1 text-sm text-muted-foreground">{b.subtitle}</p>}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className={cn('rounded-full border px-2 py-0.5 font-medium', ESTILO_ESTADO[estado])}>
                        {textoDelEstado(b, estado, timezone, anioActual)}
                      </span>
                      {destino && <span className="text-muted-foreground">{destino}</span>}
                      {!b.image_url && <span className="text-muted-foreground">Sin foto</span>}
                    </div>
                  </div>
                </button>

                {puedeEditar && (
                  <div className="flex items-center justify-end gap-1 border-t border-white/[0.06] pt-2 sm:border-0 sm:pt-0">
                    <div className="mr-1 flex items-center gap-2 pr-1">
                      <Switch
                        checked={b.is_active}
                        disabled={enCurso}
                        onCheckedChange={v => void cambiarPublicado(b, v)}
                        aria-label={b.is_active ? `Pausar «${b.title}»` : `Publicar «${b.title}»`}
                      />
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={i === 0 || ocupado !== null}
                      onClick={() => void mover(i, -1)}
                      aria-label="Subir en la cartelera"
                    >
                      <ChevronUp className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={i === banners.length - 1 || ocupado !== null}
                      onClick={() => void mover(i, 1)}
                      aria-label="Bajar en la cartelera"
                    >
                      <ChevronDown className="size-4" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={() => abrirEditor(b)} aria-label={`Editar «${b.title}»`}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={enCurso}
                      onClick={() => setABorrar(b)}
                      aria-label={`Borrar «${b.title}»`}
                      className="text-muted-foreground hover:text-red-400"
                    >
                      {enCurso ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {puedeEditar && (
        <BannerEditorSheet
          key={editor.clave}
          open={editor.abierto}
          onOpenChange={abierto => setEditor(e => ({ ...e, abierto }))}
          banner={editor.banner}
          sucursales={sucursales}
          timezone={timezone}
          onSaved={alGuardar}
        />
      )}

      <AlertDialog open={aBorrar !== null} onOpenChange={abierto => !abierto && setABorrar(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Borrar «{aBorrar?.title}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Deja de verse en la app y no se puede recuperar. Si sólo querés sacarlo por un tiempo, pausalo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmarBorrado()} className="bg-red-600 text-white hover:bg-red-600/90">
              Borrar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
