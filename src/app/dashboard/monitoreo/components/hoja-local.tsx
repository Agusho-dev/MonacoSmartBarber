'use client'

// La configuración de UNA sucursal, en el orden en que se hace: la tablet y después
// las cámaras. Con todo andando es el lugar donde se mira qué le pasa a cada una.

import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { obtenerConfiguracion, ordenarCamaras } from '@/lib/actions/monitoreo'
import type { CamaraConfigUi, PuenteUi, SucursalUi } from '@/lib/monitoreo/tipos'
import { AgregarCamaras } from './agregar-camaras'
import { FilaCamara } from './fila-camara'
import { useConexion } from './hooks'
import { aparatoDe } from './textos'
import { AparatoDelLocal } from './vincular-aparato'

interface Props {
  sucursal: SucursalUi | null
  ahora: number
  /** Una cámara de cualquier local que ya anda: se ofrece usar su misma cuenta. */
  modelo: { id: string; nombre: string } | null
  alCerrar: () => void
  /** Cambió algo de las cámaras o de la tablet: el mural tiene que enterarse. */
  alCambiar: () => void
}

export function HojaLocal({ sucursal, ahora, modelo, alCerrar, alCambiar }: Props) {
  // La última sucursal se sigue dibujando mientras la hoja se va.
  const [ultima, setUltima] = useState(sucursal)
  if (sucursal && sucursal !== ultima) setUltima(sucursal)
  return (
    <Sheet open={sucursal !== null} onOpenChange={(a) => !a && alCerrar()}>
      <SheetContent className="w-full gap-0 sm:max-w-[540px] max-sm:border-l-0" onOpenAutoFocus={(e) => e.preventDefault()}>
        {ultima && <Contenido key={ultima.id} sucursal={ultima} ahora={ahora} modelo={modelo} alCambiar={alCambiar} />}
      </SheetContent>
    </Sheet>
  )
}

function Contenido({ sucursal, ahora, modelo, alCambiar }: { sucursal: SucursalUi; ahora: number; modelo: Props['modelo']; alCambiar: () => void }) {
  const conexion = useConexion(sucursal.id)
  const [config, setConfig] = useState<{ puente: PuenteUi | null; camaras: CamaraConfigUi[]; grabacion: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [agregando, setAgregando] = useState(false)
  const [abierta, setAbierta] = useState<string | null>(null)

  const refrescar = useCallback(async () => {
    const r = await obtenerConfiguracion(sucursal.id).catch(() => null)
    if (r?.ok) {
      setConfig({ puente: r.puente, camaras: r.camaras, grabacion: r.grabacion })
      setError(null)
    } else setError(r?.ok === false ? r.error : 'No pudimos leer la configuración.')
  }, [sucursal.id])

  useEffect(() => {
    const primero = setTimeout(refrescar, 0)
    const r = setInterval(refrescar, 15_000)
    return () => {
      clearTimeout(primero)
      clearInterval(r)
    }
  }, [refrescar])

  const enLinea = config?.puente?.enLinea === true
  const aparato = aparatoDe(config?.puente)
  // El mural también tiene que saber que hay quien las conecte: sin eso no arma la conexión.
  const enLineaEnElMural = sucursal.puente?.enLinea === true
  useEffect(() => {
    if (enLinea && !enLineaEnElMural) alCambiar()
  }, [enLinea, enLineaEnElMural, alCambiar])

  const cambio = useCallback(() => {
    void refrescar()
    alCambiar()
  }, [refrescar, alCambiar])

  /** El orden de acá es el del mural. */
  const ponerPrimera = async (id: string) => {
    const r = await ordenarCamaras(sucursal.id, [id, ...(config?.camaras ?? []).flatMap((c) => (c.id === id ? [] : [c.id]))]).catch(() => null)
    if (r?.ok) cambio()
    else toast.error(r?.ok === false ? r.error : 'No pudimos cambiar el orden.')
  }

  return (
    <>
      <div className="border-b px-5 py-4 pr-12">
        <SheetTitle className="text-base">Cámaras de {sucursal.nombre}</SheetTitle>
        <SheetDescription className="sr-only">Lo que conecta el local y sus cámaras.</SheetDescription>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto overscroll-contain px-5 py-6" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))' }}>
        {error && !config ? (
          <div className="flex flex-col items-start gap-3 text-sm">
            <p>{error}</p>
            <Button size="sm" variant="outline" onClick={refrescar}>
              Reintentar
            </Button>
          </div>
        ) : !config ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-20 rounded-lg" />
            <Skeleton className="h-20 rounded-lg" />
            <Skeleton className="h-20 rounded-lg" />
          </div>
        ) : (
          <>
            <section className="flex flex-col gap-3">
              <h3 className="text-sm font-semibold">La {aparato} del local</h3>
              <AparatoDelLocal sucursalId={sucursal.id} nombre={sucursal.nombre} zona={sucursal.zona} puente={config.puente} ahora={ahora} alRefrescar={refrescar} alCambiar={cambio} />
            </section>

            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold">Cámaras</h3>
                {config.camaras.length > 0 && enLinea && !agregando && (
                  <Button size="sm" variant="outline" onClick={() => setAgregando(true)}>
                    <Plus /> Agregar
                  </Button>
                )}
              </div>
              {agregando && (
                <AgregarCamaras
                  sucursalId={sucursal.id}
                  nombre={sucursal.nombre}
                  aparato={aparato}
                  conexion={conexion}
                  cargadas={config.camaras}
                  modelo={modelo}
                  alTerminar={(agregadas) => {
                    setAgregando(false)
                    if (agregadas) cambio()
                  }}
                />
              )}
              {config.camaras.length > 0 && (
                <ul className="flex flex-col gap-2">
                  {config.camaras.map((c, i) => (
                    <FilaCamara
                      key={c.id}
                      camara={c}
                      sucursal={{ ...sucursal, puente: config.puente }}
                      ahora={ahora}
                      abierta={abierta === c.id}
                      alAbrir={() => setAbierta(abierta === c.id ? null : c.id)}
                      alCambiar={cambio}
                      alPonerPrimera={i > 0 ? () => ponerPrimera(c.id) : null}
                      conGrabacion={config.grabacion}
                    />
                  ))}
                </ul>
              )}
              {config.camaras.length === 0 && !agregando && (
                <div className="rounded-lg border bg-card p-4">
                  <p className="text-sm font-medium">Antes, en la app de Mercusys</p>
                  <ol className="mt-2 flex list-decimal flex-col gap-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
                    <li className="pl-1">Sumá cada cámara al wifi del local, el mismo de la {aparato} (2,4 GHz).</li>
                    <li className="pl-1">En la cámara: Configuración → Configuración avanzada → Cuenta de la cámara. Creá un usuario y una clave. Usá los mismos en todas.</li>
                    <li className="pl-1">Poné la calidad de video en la mejor.</li>
                  </ol>
                  <Button className="mt-4" disabled={!enLinea} onClick={() => setAgregando(true)}>
                    Buscar las cámaras
                  </Button>
                  {!enLinea && <p className="mt-2 text-[13px] text-muted-foreground">{config.puente?.vinculado ? `La ${aparato} del local tiene que estar conectada.` : 'Primero vinculá la tablet del local.'}</p>}
                </div>
              )}
            </section>

            <p className="text-[13px] leading-relaxed text-pretty text-muted-foreground">
              Donde hay cámaras, la ley pide un cartel a la vista que avise{config.grabacion ? ' y que diga que se graba y por cuánto tiempo se guarda' : ''}.{' '}
              <a href="https://www.argentina.gob.ar/aaip/datospersonales/responsables/videovigilancia" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-4">
                El modelo oficial <ExternalLink className="size-3" aria-hidden />
              </a>
            </p>
          </>
        )}
      </div>
    </>
  )
}
