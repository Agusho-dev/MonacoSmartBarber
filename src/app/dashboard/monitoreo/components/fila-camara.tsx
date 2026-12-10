'use client'

// Una cámara en la configuración: se ve en vivo ahí mismo (es la mejor prueba de
// que quedó bien), dice qué le pasa si algo falla y se edita sin salir.

import { useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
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
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { borrarCamara, editarCamara } from '@/lib/actions/monitoreo'
import type { CamaraConfigUi, SucursalUi } from '@/lib/monitoreo/tipos'
import { cn } from '@/lib/utils'
import { useEstadoBaldosa } from './baldosa'
import { useConexion } from './hooks'
import { plural } from './textos'
import { VideoCamara } from './video-camara'

const ANCHO_DE_LA_LIVIANA = 720

interface Props {
  camara: CamaraConfigUi
  sucursal: SucursalUi
  ahora: number
  abierta: boolean
  alAbrir: () => void
  alCambiar: () => void
  /** Null si ya es la primera. */
  alPonerPrimera: (() => Promise<void>) | null
  /** Hay un Drive conectado: se puede elegir si esta cámara se graba. */
  conGrabacion: boolean
}

export function FilaCamara({ camara, sucursal, ahora, abierta, alAbrir, alCambiar, alPonerPrimera, conGrabacion }: Props) {
  const conexion = useConexion(sucursal.id)
  const estado = useEstadoBaldosa(camara, sucursal, ahora)
  const texto = estado.tipo === 'falla' ? estado.que : estado.tipo === 'bien' || estado.tipo === 'fotos' ? 'En vivo' : 'Conectando…'
  return (
    <li className="overflow-hidden rounded-lg border bg-card">
      <button type="button" aria-expanded={abierta} onClick={alAbrir} className="flex w-full items-center gap-3 p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        <span className="relative h-13.5 w-24 shrink-0 overflow-hidden rounded-md bg-[oklch(0.155_0_0)]">
          <VideoCamara conexion={conexion} camaraId={camara.id} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{camara.nombre}</span>
          <span className={cn('line-clamp-2 text-[13px]', estado.tipo === 'falla' ? 'text-amber-400' : 'text-muted-foreground')}>{texto}</span>
        </span>
        <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-200', abierta && 'rotate-180')} aria-hidden />
      </button>
      {abierta && (
        <div className="flex flex-col gap-5 border-t p-4">
          {estado.tipo === 'falla' && <p className="text-[13px] leading-relaxed text-pretty">{estado.hacer}</p>}
          <Edicion key={camara.id} camara={camara} alCambiar={alCambiar} cuentaPrimero={estado.tipo === 'falla' && estado.motivo === 'credenciales'} alPonerPrimera={alPonerPrimera} conGrabacion={conGrabacion} />
        </div>
      )}
    </li>
  )
}

function Edicion({
  camara,
  alCambiar,
  cuentaPrimero: alAbrir,
  alPonerPrimera,
  conGrabacion,
}: {
  camara: CamaraConfigUi
  alCambiar: () => void
  cuentaPrimero: boolean
  alPonerPrimera: Props['alPonerPrimera']
  conGrabacion: boolean
}) {
  // Se decide al abrir: los campos no se mueven mientras alguien escribe.
  const [cuentaPrimero] = useState(alAbrir)
  const [nombre, setNombre] = useState(camara.nombre)
  const [host, setHost] = useState(camara.host)
  const [usuario, setUsuario] = useState(camara.usuario)
  const [clave, setClave] = useState('')
  const [ocupada, setOcupada] = useState(false)
  const [quitar, setQuitar] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const cambios = {
    ...(nombre.trim() !== camara.nombre ? { nombre } : {}),
    ...(host.trim() !== camara.host ? { host } : {}),
    ...(usuario.trim() !== camara.usuario ? { usuario } : {}),
    ...(clave ? { clave } : {}),
  }
  const hay = Object.keys(cambios).length > 0

  const guardar = async (c: Parameters<typeof editarCamara>[1]) => {
    setOcupada(true)
    setError(null)
    try {
      const r = await editarCamara(camara.id, c)
      if (!r.ok) return setError(r.error)
      setClave('')
      alCambiar()
    } catch {
      setError('No pudimos guardar el cambio. Probá de nuevo.')
    } finally {
      setOcupada(false)
    }
  }

  const borrar = async () => {
    const r = await borrarCamara(camara.id).catch(() => null)
    if (r?.ok) {
      toast.success(`Se quitó ${camara.nombre}.`)
      alCambiar()
    } else toast.error(r?.ok === false ? r.error : 'No pudimos quitarla.')
  }

  const campo = (id: string, etiqueta: string, input: React.ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`${id}-${camara.id}`}>{etiqueta}</Label>
      {input}
    </div>
  )
  const cuenta = (
    <div className="grid grid-cols-2 gap-3">
      {campo('usuario', 'Usuario de la cámara', <Input id={`usuario-${camara.id}`} value={usuario} onChange={(e) => setUsuario(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />)}
      {campo('clave', 'Clave', <Input id={`clave-${camara.id}`} type="password" value={clave} onChange={(e) => setClave(e.target.value)} placeholder="Sin cambios" autoComplete="new-password" />)}
    </div>
  )

  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (hay) void guardar(cambios)
        }}
      >
        {cuentaPrimero && cuenta}
        <div className="grid grid-cols-2 gap-3">
          {campo('nombre', 'Nombre', <Input id={`nombre-${camara.id}`} value={nombre} onChange={(e) => setNombre(e.target.value)} maxLength={40} />)}
          {campo('host', 'Dirección en la red', <Input id={`host-${camara.id}`} value={host} onChange={(e) => setHost(e.target.value)} inputMode="decimal" autoComplete="off" spellCheck={false} />)}
        </div>
        {!cuentaPrimero && cuenta}
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}
        {hay && (
          <Button type="submit" size="sm" className="self-start" disabled={ocupada}>
            {ocupada && <Loader2 className="animate-spin" />} Guardar cambios
          </Button>
        )}
      </form>

      <div className="flex flex-col gap-3">
        {conGrabacion && <Interruptor titulo="Grabar esta cámara" detalle="Se guarda en Google Drive, sin sonido." puesto={camara.grabar} alCambiar={(v) => guardar({ grabar: v })} desactivado={ocupada} />}
        <Interruptor titulo="Permitir escuchar" detalle="Quien pueda girar la cámara va a poder oír el local. El sonido nunca se graba." puesto={camara.conSonido} alCambiar={(v) => guardar({ conSonido: v })} desactivado={ocupada} />
        {camara.conGiro && (
          <>
            <Interruptor titulo="Gira al revés de costado" puesto={camara.invertirX} alCambiar={(v) => guardar({ invertirX: v })} desactivado={ocupada} />
            <Interruptor titulo="Gira al revés de arriba abajo" detalle="Pasa si está colgada cabeza abajo." puesto={camara.invertirY} alCambiar={(v) => guardar({ invertirY: v })} desactivado={ocupada} />
          </>
        )}
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        <Dato nombre="Modelo">{[camara.marca, camara.modelo].filter(Boolean).join(' ') || 'Sin datos'}</Dato>
        {/* Hasta que alguien la agranda sólo se conoce la liviana, y esa medida confunde. */}
        {camara.ancho > ANCHO_DE_LA_LIVIANA && (
          <Dato nombre="Imagen">
            {camara.ancho}×{camara.alto}
          </Dato>
        )}
        {camara.cps >= 1 && <Dato nombre="Fluidez">{Math.round(camara.cps)} cuadros por segundo</Dato>}
        {camara.firmware && <Dato nombre="Versión">{camara.firmware}</Dato>}
        <Dato nombre="Cortes en 7 días">
          {camara.cortes.cantidad === 0 ? 'Ninguno' : `${camara.cortes.cantidad} ${plural(camara.cortes.cantidad, 'corte', 'cortes')}, el más largo de ${camara.cortes.masLargoMin < 1 ? 'menos de un minuto' : `${camara.cortes.masLargoMin} min`}`}
        </Dato>
      </dl>

      <div className="-ml-3 flex flex-wrap items-center gap-1">
        {alPonerPrimera && (
          <Button
            variant="ghost"
            size="sm"
            disabled={ocupada}
            onClick={async () => {
              setOcupada(true)
              await alPonerPrimera()
              setOcupada(false)
            }}
          >
            Poner primera
          </Button>
        )}
        <Button variant="ghost" size="sm" className="text-red-400 hover:text-red-300" onClick={() => setQuitar(true)}>
          Quitar esta cámara
        </Button>
      </div>
      <AlertDialog open={quitar} onOpenChange={setQuitar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Quitar {camara.nombre}?</AlertDialogTitle>
            <AlertDialogDescription>Deja de verse acá y se borra su historial de cortes. La cámara sigue andando en la app de Mercusys.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={borrar}>Quitar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function Dato({ nombre, children }: { nombre: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{nombre}</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </>
  )
}

function Interruptor({ titulo, detalle, puesto, alCambiar, desactivado }: { titulo: string; detalle?: string; puesto: boolean; alCambiar: (v: boolean) => void; desactivado: boolean }) {
  return (
    <label className="flex items-start justify-between gap-4">
      <span className="min-w-0 text-sm">
        {titulo}
        {detalle && <span className="block text-[13px] text-pretty text-muted-foreground">{detalle}</span>}
      </span>
      <Switch checked={puesto} onCheckedChange={alCambiar} disabled={desactivado} className="mt-0.5" />
    </label>
  )
}
