'use client'

import { useState, type ComponentProps } from 'react'
import Link from 'next/link'
import { ArrowRight, BellRing, Gift, Lock, Megaphone, Smartphone } from 'lucide-react'
import { NotificacionesClient } from '@/app/dashboard/notificaciones/notificaciones-client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { CarteleraTab, type CarteleraProps } from './cartelera-tab'

interface Props {
  /** `?tab=`: `cartelera | notificaciones`. Los viejos `puntos` y `catalogo` caen en la Cartelera. */
  initialTab?: string
  /** `null` cuando el usuario no tiene `rewards.view`. */
  cartelera: CarteleraProps | null
  /**
   * Datos de la pestaña Notificaciones (push a la app). `null` cuando el
   * usuario no tiene `notifications.view`: la pestaña se muestra bloqueada en
   * vez de desaparecer, para que se entienda que existe y qué permiso falta.
   */
  notificaciones: Omit<ComponentProps<typeof NotificacionesClient>, 'embedded'> | null
}

type Pestania = 'cartelera' | 'notificaciones'

function PermisoFaltante({ titulo, permiso, texto }: { titulo: string; permiso: string; texto: string }) {
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-card p-6">
      <h2 className="flex items-center gap-2 font-semibold">
        <Lock className="size-4 text-muted-foreground" />
        {titulo}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Tu rol no tiene el permiso <span className="font-mono">{permiso}</span>. {texto}
      </p>
    </div>
  )
}

export function AppMovilClient({ initialTab, cartelera, notificaciones }: Props) {
  const [pestania, setPestania] = useState<Pestania>(() =>
    initialTab === 'notificaciones' || (!cartelera && notificaciones) ? 'notificaciones' : 'cartelera',
  )

  function elegir(p: Pestania) {
    setPestania(p)
    // La pestaña queda en la dirección (para recargar o compartir el link) sin
    // navegar: Next integra el replaceState de la ventana con su router.
    const url = new URL(window.location.href)
    url.searchParams.set('tab', p)
    window.history.replaceState(null, '', url)
  }

  const pestanias: { id: Pestania; etiqueta: string; icono: typeof Megaphone; bloqueada: boolean }[] = [
    { id: 'cartelera', etiqueta: 'Cartelera', icono: Megaphone, bloqueada: !cartelera },
    { id: 'notificaciones', etiqueta: 'Notificaciones', icono: BellRing, bloqueada: !notificaciones },
  ]

  return (
    <div className="mx-auto max-w-6xl space-y-4 lg:space-y-6">
      <div className="flex items-center gap-2.5 sm:gap-3">
        <Smartphone className="size-5 shrink-0 text-primary sm:size-6 lg:size-7" />
        <div>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl lg:text-3xl">APP Móvil</h1>
          <p className="hidden text-xs text-muted-foreground sm:block sm:text-sm lg:text-base">
            Lo que ven y reciben los clientes en la app: la cartelera del inicio y las notificaciones push.
          </p>
        </div>
      </div>

      {/* Los puntos y los premios no se cargan acá. Hasta el 27/nov/2026 la
          primera pestaña era «Puntos» y guardaba en un sistema que ya nadie
          lee (`rewards_config`): esta tarjeta es la que manda al lugar real. */}
      {cartelera && (
        <section className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05]">
              <Gift className="size-4 text-muted-foreground" />
            </div>
            <div className="min-w-0">
              <p className="font-medium">Puntos, premios y categorías se cargan en Fidelización</p>
              <p className="text-sm text-muted-foreground">
                Cuántos puntos da cada visita, el catálogo con sus fotos y las tarjetas de categoría: la app los muestra tal cual quedan
                ahí.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button asChild variant="outline" size="sm" className="flex-1 sm:flex-none">
              <Link href="/dashboard/fidelizacion?tab=puntos">
                Puntos <ArrowRight className="size-3.5" />
              </Link>
            </Button>
            <Button asChild size="sm" className="flex-1 sm:flex-none">
              <Link href="/dashboard/fidelizacion?tab=premios">
                Premios <ArrowRight className="size-3.5" />
              </Link>
            </Button>
          </div>
        </section>
      )}

      {/* Pestañas de SEGUNDO nivel (contenedor gris, la activa en relieve): el
          subrayado es de las pestañas del grupo, en el encabezado del shell. */}
      <nav className="flex w-fit max-w-full gap-1 rounded-lg border bg-muted/30 p-1" aria-label="Secciones de la app">
        {pestanias.map(p => {
          const activa = pestania === p.id
          const Icono = p.bloqueada ? Lock : p.icono
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => elegir(p.id)}
              aria-current={activa ? 'page' : undefined}
              className={cn(
                'flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-all sm:gap-2 sm:px-3 sm:py-2 sm:text-sm',
                activa ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icono className="size-3.5 shrink-0 sm:size-4" />
              {p.etiqueta}
            </button>
          )
        })}
      </nav>

      {pestania === 'cartelera' &&
        (cartelera ? (
          <CarteleraTab {...cartelera} />
        ) : (
          <PermisoFaltante
            titulo="Cartelera"
            permiso="rewards.view"
            texto="Pedile al dueño que lo habilite en Equipo › Roles para ver y cargar los banners de la app."
          />
        ))}

      {pestania === 'notificaciones' &&
        (notificaciones ? (
          <NotificacionesClient {...notificaciones} embedded />
        ) : (
          <PermisoFaltante
            titulo="Notificaciones push"
            permiso="notifications.view"
            texto="Pedile al dueño que lo habilite en Equipo › Roles para ver las campañas, las notificaciones automáticas y los dispositivos con la app."
          />
        ))}
    </div>
  )
}
