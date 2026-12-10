'use client'

// La grabación en Google Drive: conectar la cuenta, cuántos días se guarda, pausar,
// y cómo está grabando cada local. Lo de todas las sucursales, en una hoja.
//
// Conectar tiene que ser un solo botón: elegir la cuenta en Google, permitir, y
// volver acá (la ruta /api/monitoreo/drive/vuelta trae de vuelta con ?drive=…).

import { useCallback, useEffect, useState } from 'react'
import { Check, CircleAlert, Copy, ExternalLink, HardDrive, Loader2 } from 'lucide-react'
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
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { confirmarDrive, conectarDrive, desconectarDrive, guardarGrabacion, obtenerGrabacion } from '@/lib/actions/monitoreo'
import { DIAS_POSIBLES } from '@/lib/monitoreo/grabacion'
import type { EstadoGrabacionUi } from '@/lib/monitoreo/grabaciones'
import type { SucursalUi } from '@/lib/monitoreo/tipos'
import { cn } from '@/lib/utils'
import { estadoGrabacionLocal, haceCuanto, tamano } from './estado-grabacion'
import { plural } from './textos'

interface Props {
  abierta: boolean
  /** Para saber qué cámaras están en vivo ahora. */
  sucursales: SucursalUi[]
  ahora: number
  alCerrar: () => void
  /** Cambió la grabación: el mural también tiene que enterarse. */
  alCambiar: () => void
}

export function HojaGrabacion({ abierta, sucursales, ahora, alCerrar, alCambiar }: Props) {
  return (
    <Sheet open={abierta} onOpenChange={(a) => !a && alCerrar()}>
      <SheetContent className="w-full gap-0 sm:max-w-[540px] max-sm:border-l-0" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="border-b px-5 py-4 pr-12">
          <SheetTitle className="text-base">Grabación en Google Drive</SheetTitle>
          <SheetDescription className="sr-only">Dónde se guardan las grabaciones de las cámaras y por cuánto tiempo.</SheetDescription>
        </div>
        {abierta && <Contenido sucursales={sucursales} ahora={ahora} alCambiar={alCambiar} />}
      </SheetContent>
    </Sheet>
  )
}

function Contenido({ sucursales, ahora, alCambiar }: Omit<Props, 'abierta' | 'alCerrar'>) {
  const [g, setG] = useState<EstadoGrabacionUi | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [desconectar, setDesconectar] = useState(false)

  const refrescar = useCallback(async () => {
    const r = await obtenerGrabacion().catch(() => null)
    if (r?.ok) {
      setG(r.grabacion)
      setError(null)
    } else setError(r?.ok === false ? r.error : 'No pudimos leer cómo está la grabación.')
  }, [])

  useEffect(() => {
    const primero = setTimeout(refrescar, 0)
    const reloj = setInterval(refrescar, 20_000)
    return () => {
      clearTimeout(primero)
      clearInterval(reloj)
    }
  }, [refrescar])

  /** Corre una acción, avisa y vuelve a leer. */
  const correr = async (cual: string, f: () => Promise<{ ok: true } | { ok: false; error: string }>, listo?: string) => {
    setOcupado(cual)
    try {
      const r = await f()
      if (!r.ok) return void toast.error(r.error)
      if (listo) toast.success(listo)
      await refrescar()
      alCambiar()
    } catch {
      toast.error('No pudimos guardar. Probá de nuevo.')
    } finally {
      setOcupado(null)
    }
  }

  const conectar = async () => {
    setOcupado('conectar')
    try {
      const r = await conectarDrive()
      if (!r.ok) {
        toast.error(r.error)
        return setOcupado(null)
      }
      // A Google, en esta misma pestaña: al volver, la pantalla se abre en esta hoja.
      window.location.assign(r.url)
    } catch {
      toast.error('No pudimos preparar la conexión. Probá de nuevo.')
      setOcupado(null)
    }
  }

  if (error && !g) {
    return (
      <div className="flex flex-col items-start gap-3 px-5 py-6 text-sm">
        <p>{error}</p>
        <Button size="sm" variant="outline" onClick={refrescar}>
          Reintentar
        </Button>
      </div>
    )
  }
  if (!g) {
    return (
      <div className="flex flex-col gap-3 px-5 py-6">
        <Skeleton className="h-24 rounded-lg" />
        <Skeleton className="h-16 rounded-lg" />
        <Skeleton className="h-16 rounded-lg" />
      </div>
    )
  }

  const c = g.conexion
  const camaras = g.sucursales.reduce((n, s) => n + s.camaras.filter((x) => x.grabar).length, 0)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto overscroll-contain px-5 py-6" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom, 0px))' }}>
      {!c ? (
        <SinConectar g={g} camaras={camaras} ocupado={ocupado === 'conectar'} alConectar={conectar} />
      ) : (
        <>
          <Cuenta g={g} ahora={ahora} />

          {c.estado === 'revocado' && (
            <Aviso
              titulo={`Google cortó el acceso a ${c.cuenta}`}
              texto="Puede pasar si alguien sacó el permiso desde esa cuenta. Mientras tanto, lo grabado espera en cada local."
              accion={
                g.puedeConfigurar && (
                  <Button size="sm" onClick={conectar} disabled={ocupado !== null}>
                    {ocupado === 'conectar' && <Loader2 className="animate-spin" />} Conectar de nuevo
                  </Button>
                )
              }
            />
          )}
          {c.estado === 'error' && c.error && <Aviso titulo="Google no está contestando" texto={`${c.error} Se reintenta solo.`} />}

          {!c.confirmada && c.estado === 'conectado' ? (
            <Aviso
              titulo={`Se conectó ${c.cuenta}`}
              texto="¿Es la cuenta donde se tienen que guardar las grabaciones? Hasta que lo confirmes, no se graba."
              accion={
                g.puedeConfigurar && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => correr('confirmar', confirmarDrive, 'Listo: en un par de minutos sube el primer archivo de cada cámara.')} disabled={ocupado !== null}>
                      {ocupado === 'confirmar' && <Loader2 className="animate-spin" />} Sí, empezar a grabar
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setDesconectar(true)} disabled={ocupado !== null}>
                      No, desconectar
                    </Button>
                  </div>
                )
              }
            />
          ) : (
            <section className="flex flex-col gap-4">
              <label className="flex items-start justify-between gap-4">
                <span className="min-w-0 text-sm">
                  Grabar las cámaras
                  <span className="block text-[13px] text-pretty text-muted-foreground">Apagada, se siguen viendo en vivo pero no se guarda nada.</span>
                </span>
                <Switch
                  checked={g.activa}
                  disabled={!g.puedeConfigurar || ocupado !== null}
                  onCheckedChange={(v) => correr('activa', () => guardarGrabacion({ activa: v }), v ? 'Se vuelve a grabar.' : 'La grabación quedó en pausa.')}
                  className="mt-0.5"
                />
              </label>
              <div className="flex items-center justify-between gap-4">
                <span className="min-w-0 text-sm">
                  Se guarda
                  <span className="block text-[13px] text-pretty text-muted-foreground">Lo más viejo se borra solo.</span>
                </span>
                <Select value={String(g.dias)} disabled={!g.puedeConfigurar || ocupado !== null} onValueChange={(v) => correr('dias', () => guardarGrabacion({ dias: Number(v) }))}>
                  <SelectTrigger className="w-[220px] shrink-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DIAS_POSIBLES.map((d) => {
                      const ocupa = g.bytesPorDia * d
                      const limite = c.espacio?.limite ?? null
                      return (
                        <SelectItem key={d} value={String(d)}>
                          {d} días · {tamano(ocupa)}
                          {limite && ocupa > limite * 0.9 ? ' (no entra)' : ''}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              </div>
            </section>
          )}

          <section className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold">Cada local</h3>
            <ul className="flex flex-col gap-2">
              {g.sucursales.map((s) => (
                <Local key={s.id} s={s} enVivo={sucursales.find((x) => x.id === s.id)} graba={g.graba} ahora={ahora} />
              ))}
            </ul>
          </section>

          <p className="text-[13px] leading-relaxed text-pretty text-muted-foreground">
            Al grabar, el cartel de cada local tiene que decir que las cámaras graban y por cuánto tiempo se guarda lo grabado.{' '}
            <a href="https://www.argentina.gob.ar/aaip/datospersonales/responsables/videovigilancia" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-4">
              Lo que pide la ley <ExternalLink className="size-3" aria-hidden />
            </a>
          </p>

          {g.puedeConfigurar && (
            <div className="-ml-3">
              <Button variant="ghost" size="sm" className="text-red-400 hover:text-red-300" onClick={() => setDesconectar(true)} disabled={ocupado !== null}>
                Desconectar Google Drive
              </Button>
            </div>
          )}
        </>
      )}

      <AlertDialog open={desconectar} onOpenChange={setDesconectar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Desconectar Google Drive?</AlertDialogTitle>
            <AlertDialogDescription>
              Las cámaras dejan de grabarse. Lo que ya está en {c?.cuenta ?? 'esa cuenta'} queda ahí, pero ya no se va a borrar solo: lo vas a tener que borrar a mano.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => correr('desconectar', desconectarDrive, 'Se desconectó Google Drive.')}>Desconectar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

// ── Sin conectar ────────────────────────────────────────────────────────────

function SinConectar({ g, camaras, ocupado, alConectar }: { g: EstadoGrabacionUi; camaras: number; ocupado: boolean; alConectar: () => void }) {
  return (
    <>
      <section className="flex flex-col gap-3">
        <p className="text-sm leading-relaxed text-pretty">
          Cada cámara se graba en archivos de 15 minutos que quedan en una carpeta de Google Drive, ordenados por sucursal y por día. Se borran solos pasados los días que elijas (30, si no cambiás nada).
        </p>
        {camaras > 0 && (
          <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
            Con {camaras === 1 ? 'la cámara' : `las ${camaras} cámaras`}: unos {tamano(g.bytesPorDia)} por día, {tamano(g.bytesPorDia * 30)} en 30 días. El plan de 2 TB alcanza.
          </p>
        )}
        <p className="text-sm leading-relaxed text-pretty text-muted-foreground">
          Usá una cuenta de Google sólo para las cámaras: si se llena el Drive de una cuenta personal, esa cuenta deja de recibir mails. Las tablets de los locales suben directo a Drive y no ven nada más de esa cuenta.
        </p>
      </section>

      {!g.servidorListo ? (
        <PasoDelServidor redirectUri={g.redirectUri} puedeConfigurar={g.puedeConfigurar} />
      ) : g.puedeConfigurar ? (
        <Button className="self-start" onClick={alConectar} disabled={ocupado}>
          {ocupado ? <Loader2 className="animate-spin" /> : <HardDrive />} Conectar Google Drive
        </Button>
      ) : (
        <p className="text-[13px] text-pretty text-muted-foreground">Lo conecta quien administra las cámaras de todas las sucursales.</p>
      )}
    </>
  )
}

/** La app de Google, una sola vez por plataforma. Sin esto no hay botón de conectar. */
function PasoDelServidor({ redirectUri, puedeConfigurar }: { redirectUri: string; puedeConfigurar: boolean }) {
  const [copiado, setCopiado] = useState(false)
  if (!puedeConfigurar) return <p className="text-[13px] text-pretty text-amber-400">Falta habilitar la conexión con Google en el servidor. Avisale a quien administra el sistema.</p>
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri)
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2000)
    } catch {
      toast.error('No se pudo copiar: seleccioná el texto y copialo a mano.')
    }
  }
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-sm font-medium">Antes, una sola vez: habilitar Google</p>
      <ol className="mt-2 flex list-decimal flex-col gap-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
        <li className="pl-1">
          En Google Cloud, en un proyecto (puede ser el mismo del «Entrar con Google» de la app), activá la <span className="text-foreground">Google Drive API</span>.
        </li>
        <li className="pl-1">
          En la pantalla de consentimiento (público externo) agregá el permiso <span className="font-mono text-[12px] text-foreground">…/auth/drive.file</span> y publicala: tiene que quedar <span className="text-foreground">En producción</span>. Si queda «En prueba», Google corta la conexión cada 7 días.
        </li>
        <li className="pl-1">
          En Credenciales, creá un ID de cliente de OAuth de tipo <span className="text-foreground">Aplicación web</span> con esta dirección de redireccionamiento:
        </li>
      </ol>
      <div className="mt-2 flex items-center gap-2 pl-6">
        <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-[12px]">{redirectUri}</code>
        <Button size="icon" variant="outline" className="size-8 shrink-0" onClick={copiar} aria-label="Copiar la dirección">
          {copiado ? <Check /> : <Copy />}
        </Button>
      </div>
      <ol start={4} className="mt-2 flex list-decimal flex-col gap-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
        <li className="pl-1">
          En Vercel cargá <span className="font-mono text-[12px] text-foreground">GOOGLE_DRIVE_CLIENT_ID</span> y <span className="font-mono text-[12px] text-foreground">GOOGLE_DRIVE_CLIENT_SECRET</span> y volvé a publicar. Acá aparece el botón para conectar.
        </li>
      </ol>
    </div>
  )
}

// ── Conectado ───────────────────────────────────────────────────────────────

function Cuenta({ g, ahora }: { g: EstadoGrabacionUi; ahora: number }) {
  const c = g.conexion!
  const e = c.espacio
  const pct = e?.limite ? Math.min(100, (e.usado / e.limite) * 100) : null
  const necesita = g.bytesPorDia * g.dias
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex items-start gap-3">
        <HardDrive className={cn('mt-0.5 size-5 shrink-0', c.estado === 'conectado' ? 'text-foreground' : 'text-amber-400')} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{c.cuenta}</p>
          <p className="text-[13px] text-pretty text-muted-foreground">
            {!c.confirmada ? 'Falta confirmar' : !g.graba ? (c.estado === 'conectado' ? 'En pausa: no se graba' : 'No se graba') : `Grabando ${g.sucursales.reduce((n, s) => n + s.camaras.filter((x) => x.grabar).length, 0)} cámaras`}
            {c.conectadaAt ? ` · conectada ${haceCuanto(Date.parse(c.conectadaAt), ahora)}` : ''}
          </p>
        </div>
        {c.carpetaUrl && (
          <a href={c.carpetaUrl} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-[13px] underline underline-offset-4">
            Abrir en Drive <ExternalLink className="size-3" aria-hidden />
          </a>
        )}
      </div>
      {e && (
        <div className="flex flex-col gap-1.5">
          {pct !== null && <Progress value={pct} className={cn('h-1.5', pct > 90 && '[&>[data-slot=progress-indicator]]:bg-amber-400')} aria-label="Espacio usado del Drive" />}
          <p className="text-[13px] text-pretty text-muted-foreground">
            {e.limite ? `Usado ${tamano(e.usado)} de ${tamano(e.limite)}` : `Usado ${tamano(e.usado)}`}. Con {g.dias} días se llegan a ocupar unos {tamano(necesita)}
            {e.limite && necesita > e.limite * 0.9 ? <span className="text-amber-400">: no entra, elegí menos días o un plan más grande</span> : ''}.
            {e.recortadoAt ? <span className="text-amber-400"> Se llenó y se borró lo más viejo antes de tiempo.</span> : null}
          </p>
        </div>
      )}
    </section>
  )
}

function Local({ s, enVivo, graba, ahora }: { s: EstadoGrabacionUi['sucursales'][number]; enVivo: SucursalUi | undefined; graba: boolean; ahora: number }) {
  const sinGrabar = s.camaras.filter((c) => !c.grabar)
  const estado = graba
    ? estadoGrabacionLocal(
        {
          vinculado: s.aparato !== null,
          enLinea: s.enLinea,
          aparato: s.aparato ?? 'tablet',
          puente: s.puente,
          camaras: s.camaras.map((c) => ({ nombre: c.nombre, grabar: c.grabar, grabando: c.grabando, enVivo: enVivo?.camaras.find((x) => x.id === c.id)?.estado === 'en_vivo' })),
        },
        ahora,
      )
    : null
  return (
    <li className="rounded-lg border bg-card p-3">
      <div className="flex items-start gap-3">
        <span
          className={cn('mt-1.5 size-2 shrink-0 rounded-full', !estado ? 'bg-muted-foreground/40' : estado.tipo === 'bien' ? 'bg-emerald-500' : estado.tipo === 'empezando' ? 'bg-sky-400' : 'bg-amber-400')}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{s.nombre}</p>
          <p className={cn('text-[13px] text-pretty', estado?.tipo === 'falla' ? 'text-amber-400' : 'text-muted-foreground')}>
            {estado ? estado.texto : s.camaras.length ? 'No se graba' : 'Sin cámaras'}
          </p>
          {estado?.tipo === 'falla' && estado.hacer && <p className="text-[13px] text-pretty text-muted-foreground">{estado.hacer}</p>}
          {sinGrabar.length > 0 && (
            <p className="text-[13px] text-pretty text-muted-foreground">
              {sinGrabar.map((c) => c.nombre).join(' y ')} no se {plural(sinGrabar.length, 'graba', 'graban')} (se cambia en la configuración de la cámara).
            </p>
          )}
        </div>
      </div>
    </li>
  )
}

function Aviso({ titulo, texto, accion }: { titulo: string; texto: string; accion?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-amber-400/30 bg-amber-400/5 p-4">
      <CircleAlert className="mt-0.5 size-5 shrink-0 text-amber-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{titulo}</p>
        <p className="mt-1 text-[13px] leading-relaxed text-pretty text-muted-foreground">{texto}</p>
        {accion && <div className="mt-3">{accion}</div>}
      </div>
    </div>
  )
}
