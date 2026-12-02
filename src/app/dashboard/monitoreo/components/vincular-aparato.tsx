'use client'

// Lo que conecta las cámaras de un local: la tablet de la entrada (con una app) o una
// compu que quede prendida. Vincularlo, ver si está y cambiarlo por otro.
//
// Es el único paso que se hace AHÍ, en la sucursal, así que tiene que ser corto: en la
// tablet, abrir una dirección; en una compu, pegar un comando. La pantalla se da cuenta
// sola cuando se vinculó.

import { Fragment, useEffect, useState } from 'react'
import { Check, Copy, Loader2, Monitor, MonitorOff, MoreHorizontal, Share2, Tablet } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { crearCodigo, desvincularPuente } from '@/lib/actions/monitoreo'
import type { PuenteUi } from '@/lib/monitoreo/tipos'
import { cn } from '@/lib/utils'
import { aparatoDe, desdeCuando } from './textos'

type Sistema = 'windows' | 'mac' | 'linux'
const COMPUS: { id: Sistema; nombre: string; pasos: string[] }[] = [
  {
    id: 'windows',
    nombre: 'Windows',
    pasos: ['En esa compu apretá la tecla Windows y la R, pegá esto y dale Enter.', 'Aceptá cuando Windows pida permiso de administrador.', 'Esperá un par de minutos, hasta que diga «Terminado».'],
  },
  {
    id: 'mac',
    nombre: 'Mac',
    pasos: ['En esa Mac abrí la app Terminal, pegá esto y dale Enter.', 'Esperá un par de minutos, hasta que diga «Terminado».', 'Si la Mac pregunta si «node» puede buscar dispositivos en tu red, permitilo.'],
  },
  { id: 'linux', nombre: 'Linux', pasos: ['En esa compu abrí una terminal, pegá esto y dale Enter. Te va a pedir la clave.', 'Esperá un par de minutos, hasta que diga «Terminado».'] },
]
const PASOS_TABLET = [
  'En la tablet de la entrada abrí Chrome y escribí la dirección de abajo, o apuntale al código con su cámara.',
  'Seguí los dos pasos que aparecen: instalar la app y conectarla.',
  'Volvé al kiosko. La app queda trabajando de fondo.',
]

interface Codigo { codigo: string; enlace: string; comandos: Record<Sistema, string>; desde: number; vence: number }

interface Props {
  sucursalId: string
  nombre: string
  zona: string
  puente: PuenteUi | null
  ahora: number
  /** Volver a leer cómo está (lo llama mientras espera). */
  alRefrescar: () => void
  /** Se desvinculó: el mural también tiene que enterarse. */
  alCambiar: () => void
}

export function AparatoDelLocal({ sucursalId, nombre, zona, puente, ahora, alRefrescar, alCambiar }: Props) {
  const [codigo, setCodigo] = useState<Codigo | null>(null)
  const [pidiendo, setPidiendo] = useState(false)
  const [desvincular, setDesvincular] = useState(false)
  const [vinculadoAntes, setVinculadoAntes] = useState(puente?.vinculadoAt ?? null)

  // Usaron el código: se terminó este paso.
  const vinculadoAhora = puente?.vinculadoAt ?? null
  if (vinculadoAhora !== vinculadoAntes) {
    setVinculadoAntes(vinculadoAhora)
    if (vinculadoAhora) setCodigo(null)
  }

  useEffect(() => {
    if (!codigo) return
    const r = setInterval(alRefrescar, 3000)
    return () => clearInterval(r)
  }, [codigo, alRefrescar])

  const pedir = async () => {
    setPidiendo(true)
    try {
      const r = await crearCodigo(sucursalId)
      if (r.ok) setCodigo({ codigo: r.codigo, enlace: r.enlace, comandos: r.comandos, desde: Date.now(), vence: Date.now() + r.venceEnMs })
      else toast.error(r.error)
    } catch {
      toast.error('No pudimos generar el código. Probá de nuevo.')
    } finally {
      setPidiendo(false)
    }
  }

  const aparato = aparatoDe(puente)
  const quitar = async () => {
    const r = await desvincularPuente(sucursalId).catch(() => null)
    if (r?.ok) {
      toast.success(`La ${aparato} de ${nombre} ya no está vinculada.`)
      alCambiar()
    } else toast.error(r?.ok === false ? r.error : 'No pudimos desvincularla.')
  }

  if (codigo) return <ComoVincular codigo={codigo} nombre={nombre} ahora={ahora} alCancelar={() => setCodigo(null)} alRenovar={pedir} />

  if (!puente?.vinculado) {
    return (
      <div className="rounded-lg border bg-card p-4">
        <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
          Estas cámaras sólo se ven adentro del wifi del local. La tablet de la entrada las trae hasta acá y sigue siendo el kiosko: no hay que tocar el router ni contratar nada. También sirve una compu que quede prendida.
        </p>
        <Button className="mt-4" onClick={pedir} disabled={pidiendo}>
          {pidiendo && <Loader2 className="animate-spin" />} Vincular la tablet
        </Button>
      </div>
    )
  }

  const Icono = aparato === 'tablet' ? Tablet : puente.enLinea ? Monitor : MonitorOff
  return (
    <div className="flex items-start gap-3 rounded-lg border bg-card p-4">
      <Icono className={cn('mt-0.5 size-5 shrink-0', puente.enLinea ? 'text-foreground' : 'text-amber-400')} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{puente.equipo.nombre || `La ${aparato} del local`}</p>
        <p className="truncate text-[13px] text-muted-foreground">{[puente.equipo.so, puente.equipo.ip].filter(Boolean).join(', ')}</p>
        {puente.enLinea ? (
          <p className="mt-1 text-[13px] text-muted-foreground">Conectada{puente.alDia ? '' : '. Se está actualizando sola'}</p>
        ) : (
          <p className="mt-1 text-[13px] text-pretty text-amber-400">
            Sin conexión {desdeCuando(puente.ultimoLatidoAt, ahora, zona)}. Fijate que esté prendida y con internet.
            {aparato === 'tablet' && ' Si lo está, abrí en ella la app «Cámaras Monaco».'}
          </p>
        )}
        {puente.enLinea && puente.equipo.limitada && (
          <p className="mt-1 text-[13px] text-pretty text-amber-400">Android puede cortarla para ahorrar batería. En la tablet, abrí «Cámaras Monaco» y tocá «Permitir».</p>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Opciones de la ${aparato}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={pedir}>Pasar a otra tablet o compu</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDesvincular(true)}>Desvincular</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={desvincular} onOpenChange={setDesvincular}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              ¿Desvincular la {aparato} de {nombre}?
            </AlertDialogTitle>
            <AlertDialogDescription>Las cámaras de esta sucursal dejan de verse. Quedan guardadas: al vincular otra vuelven solas.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={quitar}>Desvincular</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function ComoVincular({ codigo, nombre, ahora, alCancelar, alRenovar }: { codigo: Codigo; nombre: string; ahora: number; alCancelar: () => void; alRenovar: () => void }) {
  const [en, setEn] = useState<'tablet' | Sistema>('tablet')
  const [copiado, setCopiado] = useState(false)
  const compu = COMPUS.find((s) => s.id === en)
  const texto = compu ? codigo.comandos[compu.id] : codigo.enlace
  // `ahora` avanza a saltos: recién generado puede estar unos segundos atrás.
  const minutos = Math.ceil((codigo.vence - Math.max(ahora, codigo.desde)) / 60_000)
  const vencido = minutos <= 0

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(texto)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2000)
    } catch {
      toast.error('No se pudo copiar. Seleccionalo y copialo a mano.')
    }
  }
  const compartir = () => navigator.share({ text: texto }).catch(() => {})

  return (
    <div className="rounded-lg border bg-card p-4">
      <div role="tablist" aria-label="Con qué se conecta el local" className="inline-flex rounded-lg border bg-muted/30 p-1">
        {[{ id: 'tablet' as const, nombre: 'Tablet' }, ...COMPUS].map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={en === s.id}
            onClick={() => setEn(s.id)}
            className={cn('h-7 rounded-md px-3 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring', en === s.id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          >
            {s.nombre}
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:gap-5">
        {!compu && (
          <div className={cn('shrink-0 self-start rounded-lg bg-white p-2.5', vencido && 'opacity-20')}>
            <QRCodeSVG value={codigo.enlace} size={124} bgColor="#ffffff" fgColor="#000000" level="M" title={`Dirección para la tablet de ${nombre}`} />
          </div>
        )}
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm leading-relaxed marker:text-muted-foreground">
          {(compu?.pasos ?? PASOS_TABLET).map((p) => (
            <li key={p} className="pl-1">
              {p}
            </li>
          ))}
        </ol>
      </div>
      <div className={cn('mt-4 flex items-center gap-2 rounded-md bg-black/50 p-2 pl-3', vencido && 'opacity-40')}>
        <code className="min-w-0 flex-1 font-mono text-[13px] wrap-anywhere text-foreground select-all">
          {compu
            ? texto
            : // Para copiarla a mano en la tablet: si no entra, que corte en una barra.
              texto
                .replace(/^https?:\/\//, '')
                .split('/')
                .map((parte, i) => (
                  <Fragment key={parte}>
                    {i > 0 && (
                      <>
                        /<wbr />
                      </>
                    )}
                    {parte}
                  </Fragment>
                ))}
        </code>
        {typeof navigator !== 'undefined' && 'share' in navigator && (
          <Button variant="ghost" size="icon-sm" onClick={compartir} disabled={vencido} aria-label={compu ? 'Mandar el comando' : 'Mandar la dirección'}>
            <Share2 />
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={copiar} disabled={vencido}>
          {copiado ? <Check /> : <Copy />} {copiado ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      {!compu && !vencido && (
        <p className="mt-3 text-[13px] text-pretty text-muted-foreground">
          ¿Ya tiene la app «Cámaras Monaco»? Abrila y escribí <span className="font-mono whitespace-nowrap text-foreground">{`${codigo.codigo.slice(0, 4)} ${codigo.codigo.slice(4)}`}</span>.
        </p>
      )}
      <div className="mt-4 flex items-center gap-2 text-[13px] text-muted-foreground" aria-live="polite">
        {vencido ? (
          <>
            <span className="flex-1">El código venció.</span>
            <Button size="sm" onClick={alRenovar}>
              Generar otro
            </Button>
          </>
        ) : (
          <>
            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
            <span className="flex-1 text-pretty">
              Esperando a la {compu ? 'compu' : 'tablet'} de {nombre}. Vale una sola vez y vence en {minutos} min.
            </span>
            <Button variant="ghost" size="sm" onClick={alCancelar}>
              Cancelar
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
