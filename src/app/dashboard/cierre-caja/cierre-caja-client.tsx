'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  ChevronDown,
  Coins,
  Loader2,
  Minus,
  Plus,
  Receipt,
  RefreshCw,
  Undo2,
  Wallet,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useVisibilityRefresh } from '@/hooks/use-visibility-refresh'
import { cn } from '@/lib/utils'
import { formatCurrency } from '@/lib/format'
import {
  BILLETES_ARS,
  resultadoDeDiferencia,
  totalDelArqueo,
  type CierreCaja,
  type EstadoCajaEfectivo,
  type ResultadoArqueo,
} from '@/lib/caja-efectivo'
import {
  anularCierreCaja,
  cerrarCajaEfectivo,
  obtenerCajaEfectivo,
  type ResultadoCajaEfectivo,
} from '@/lib/actions/cierre-caja'
import { avisarYRecargarPorVersion, esErrorDeVersion, TEXTO_RECARGA_MANUAL } from '@/lib/recarga-version'

interface Props {
  sucursales: { id: string; name: string }[]
  sucursalInicial: string | null
  inicial: ResultadoCajaEfectivo | null
}

/** Sólo dígitos: los montos de la caja van en pesos enteros. */
function aPesos(texto: string): number {
  const digitos = texto.replace(/\D/g, '')
  return digitos ? Number(digitos) : 0
}

function nuevaClave(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(16).padStart(12, '0')}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`
}

function horaCorta(iso: string, tz: string): string {
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz })
}

/** «hoy 21:34», «ayer 21:34» o «mar 2/12 21:34». */
function momento(iso: string, tz: string): string {
  const dia = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d)
  const fecha = new Date(iso)
  const clave = dia(fecha)
  const h = horaCorta(iso, tz)
  if (clave === dia(new Date())) return `hoy ${h}`
  if (clave === dia(new Date(Date.now() - 86_400_000))) return `ayer ${h}`
  return `${fecha.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: tz })} ${h}`
}

const TONO_RESULTADO: Record<ResultadoArqueo, { caja: string; texto: string; icono: string }> = {
  cuadra: { caja: 'border-emerald-400/25 bg-emerald-500/10', texto: 'text-emerald-300', icono: 'text-emerald-400' },
  faltan: { caja: 'border-rose-400/30 bg-rose-500/10', texto: 'text-rose-300', icono: 'text-rose-400' },
  sobran: { caja: 'border-amber-400/30 bg-amber-500/10', texto: 'text-amber-300', icono: 'text-amber-400' },
}

function etiquetaResultado(diferencia: number): string {
  const r = resultadoDeDiferencia(diferencia)
  if (r === 'cuadra') return 'La caja cuadra'
  return `${r === 'faltan' ? 'Faltan' : 'Sobran'} ${formatCurrency(Math.abs(diferencia))}`
}

export function CierreCajaClient({ sucursales, sucursalInicial, inicial }: Props) {
  const [sucursalId, setSucursalId] = useState<string | null>(sucursalInicial)
  const [datos, setDatos] = useState<ResultadoCajaEfectivo | null>(inicial)
  const [refrescando, setRefrescando] = useState(false)

  const [cantidades, setCantidades] = useState<Record<number, string>>({})
  const [otros, setOtros] = useState('')
  const [fondo, setFondo] = useState<string | null>(null)
  const [notas, setNotas] = useState('')
  const [clave, setClave] = useState(nuevaClave)

  const [confirmando, setConfirmando] = useState(false)
  const [preparando, setPreparando] = useState(false)
  const [guardando, setGuardando] = useState(false)
  const [recienCerrado, setRecienCerrado] = useState<CierreCaja | null>(null)
  const [verMovimientos, setVerMovimientos] = useState(false)

  const [aAnular, setAAnular] = useState<CierreCaja | null>(null)
  const [motivo, setMotivo] = useState('')
  const [anulando, setAnulando] = useState(false)

  const pedidoRef = useRef(0)

  const estado: EstadoCajaEfectivo | null = datos?.ok ? datos.estado : null
  const tz = estado?.timezone ?? 'America/Argentina/Buenos_Aires'
  const nombreSucursal = sucursales.find((s) => s.id === sucursalId)?.name ?? ''

  const avisarFallo = useCallback((e: unknown, texto: string) => {
    if (esErrorDeVersion(e)) {
      if (!avisarYRecargarPorVersion()) toast.error(TEXTO_RECARGA_MANUAL, { id: 'recarga-manual' })
      return
    }
    toast.error(texto)
  }, [])

  const refrescar = useCallback(
    async (id: string | null = sucursalId): Promise<ResultadoCajaEfectivo | null> => {
      if (!id) return null
      const numero = ++pedidoRef.current
      setRefrescando(true)
      try {
        const r = await obtenerCajaEfectivo(id)
        if (numero !== pedidoRef.current) return null
        // Un fallo al refrescar no borra lo que ya se ve: se avisa y se sigue.
        if (!r.ok && datos?.ok) {
          toast.error(r.error, { id: 'cierre-caja-refresco' })
          return r
        }
        setDatos(r)
        return r
      } catch (e: unknown) {
        if (numero === pedidoRef.current) avisarFallo(e, 'No pudimos actualizar la caja. Revisá la conexión.')
        return null
      } finally {
        if (numero === pedidoRef.current) setRefrescando(false)
      }
    },
    [sucursalId, datos?.ok, avisarFallo],
  )

  // Lo que se espera en el cajón cambia con cada cobro en efectivo: se refresca
  // al volver a la pantalla y cada minuto. El conteo cargado no se toca.
  useVisibilityRefresh(() => {
    if (!guardando && !confirmando) void refrescar()
  }, 60_000)

  const arqueo = useMemo(
    () => ({
      billetes: BILLETES_ARS.map((valor) => ({ valor, cantidad: aPesos(cantidades[valor] ?? '') })),
      otros: aPesos(otros),
    }),
    [cantidades, otros],
  )
  const contado = totalDelArqueo(arqueo)
  const esperado = estado?.esperado ?? 0
  const diferencia = contado - esperado
  const resultado = resultadoDeDiferencia(diferencia)
  const fondoSugerido = Math.min(estado?.fondoSucursal ?? 0, contado)
  const fondoNum = fondo === null ? fondoSugerido : aPesos(fondo)
  const retiro = contado - fondoNum
  const tocoElConteo = arqueo.billetes.some((b) => b.cantidad > 0) || arqueo.otros > 0

  const errorFondo = fondoNum > contado ? 'No podés dejar de cambio más de lo que contaste.' : null
  const faltaNota = resultado !== 'cuadra' && notas.trim().length < 3
  const puedeCerrar = Boolean(estado) && tocoElConteo && !errorFondo && !faltaNota && !guardando

  function cambiarCantidad(valor: number, texto: string) {
    setCantidades((prev) => ({ ...prev, [valor]: texto.replace(/\D/g, '').slice(0, 5) }))
  }
  function sumar(valor: number, delta: number) {
    setCantidades((prev) => {
      const actual = aPesos(prev[valor] ?? '')
      const siguiente = Math.max(0, actual + delta)
      return { ...prev, [valor]: siguiente === 0 ? '' : String(siguiente) }
    })
  }

  function limpiarFormulario() {
    setCantidades({})
    setOtros('')
    setFondo(null)
    setNotas('')
    setClave(nuevaClave())
  }

  async function cambiarSucursal(id: string) {
    if (id === sucursalId) return
    setSucursalId(id)
    setDatos(null)
    setRecienCerrado(null)
    limpiarFormulario()
    await refrescar(id)
  }

  /** Antes de confirmar se vuelve a leer lo esperado: entre el conteo y el toque pudo entrar un cobro. */
  async function pedirConfirmacion() {
    if (!puedeCerrar) return
    setPreparando(true)
    try {
      await refrescar()
    } finally {
      setPreparando(false)
    }
    setConfirmando(true)
  }

  async function cerrar() {
    if (!sucursalId || !estado) return
    setGuardando(true)
    try {
      const r = await cerrarCajaEfectivo({
        branchId: sucursalId,
        clave,
        billetes: arqueo.billetes.filter((b) => b.cantidad > 0),
        otros: arqueo.otros,
        fondoSiguiente: fondoNum,
        notas: notas.trim() || null,
      })
      if (!r.ok) {
        toast.error(r.error)
        return
      }
      setConfirmando(false)
      setRecienCerrado(r.cierre)
      limpiarFormulario()
      setVerMovimientos(false)
      toast.success(r.yaRegistrado ? 'Ese cierre ya estaba guardado.' : 'Caja cerrada.')
      await refrescar()
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e: unknown) {
      avisarFallo(e, 'No pudimos cerrar la caja. Revisá la conexión y probá de nuevo: no se duplica.')
    } finally {
      setGuardando(false)
    }
  }

  async function anular() {
    if (!aAnular) return
    setAnulando(true)
    try {
      const r = await anularCierreCaja({ cierreId: aAnular.id, motivo })
      if (!r.ok) {
        toast.error(r.error)
        return
      }
      toast.success('Cierre anulado. La caja vuelve a contar desde el cierre anterior.')
      setAAnular(null)
      setMotivo('')
      if (recienCerrado?.id === aAnular.id) setRecienCerrado(null)
      await refrescar()
    } catch (e: unknown) {
      avisarFallo(e, 'No pudimos anular el cierre. Probá de nuevo.')
    } finally {
      setAnulando(false)
    }
  }

  const cierres = datos?.ok ? datos.cierres : []
  const ultimoVigenteId = cierres.find((c) => !c.anulado)?.id ?? null
  const movimientos = datos?.ok ? datos.movimientos : []
  const gastos = datos?.ok ? datos.gastos : []

  if (sucursales.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10 text-center text-sm text-muted-foreground">
        No tenés sucursales asignadas para cerrar la caja.
      </div>
    )
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 px-4 py-5">
      {/* ── Encabezado ── */}
      <header className="space-y-3">
        <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-zinc-50">
            <Wallet className="size-5 text-amber-400" aria-hidden />
            Cierre de caja
            {sucursales.length === 1 && <span className="font-normal text-zinc-400">· {nombreSucursal}</span>}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Sólo el efectivo: contá la plata del cajón y dejá registrado el arqueo.
          </p>
        </div>
          <Button
            variant="outline"
            size="icon"
            className="shrink-0"
            onClick={() => void refrescar()}
            disabled={refrescando || !sucursalId}
            aria-label="Actualizar"
          >
            <RefreshCw className={cn('size-4', refrescando && 'animate-spin')} />
          </Button>
        </div>
          {sucursales.length > 1 && (
            <div className="inline-flex flex-wrap rounded-lg border bg-muted/30 p-1" role="group" aria-label="Sucursal">
              {sucursales.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => void cambiarSucursal(s.id)}
                  aria-pressed={s.id === sucursalId}
                  className={cn(
                    'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                    s.id === sucursalId ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
      </header>

      {datos && !datos.ok && (
        <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-5 text-sm text-rose-200">
          <p>{datos.error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void refrescar()}>
            Reintentar
          </Button>
        </div>
      )}

      {!datos && (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="size-6 animate-spin" />
        </div>
      )}

      {/* ── Recién cerrada ── */}
      {recienCerrado && (
        <div className={cn('rounded-2xl border p-5', TONO_RESULTADO[resultadoDeDiferencia(recienCerrado.diferencia)].caja)}>
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-400" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-base font-semibold text-zinc-50">
                Caja cerrada {momento(recienCerrado.hasta, tz)}
              </p>
              <p className="mt-1 text-sm text-zinc-300">
                Contaste {formatCurrency(recienCerrado.contado)} de {formatCurrency(recienCerrado.esperado)} esperados ·{' '}
                <span className={TONO_RESULTADO[resultadoDeDiferencia(recienCerrado.diferencia)].texto}>
                  {etiquetaResultado(recienCerrado.diferencia)}
                </span>
              </p>
              <p className="mt-1 text-sm text-zinc-400">
                Quedan {formatCurrency(recienCerrado.fondoSiguiente)} de cambio · se retiran {formatCurrency(recienCerrado.retiro)}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setRecienCerrado(null)}>
              Listo
            </Button>
          </div>
        </div>
      )}

      {estado && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          {/* ── Lo que debería haber ── */}
          <section className="min-w-0 space-y-4">
            <div className="relative overflow-hidden rounded-3xl border border-white/[0.08] bg-gradient-to-br from-zinc-900/90 via-zinc-900/60 to-zinc-950 p-5 shadow-2xl shadow-black/40 md:p-6">
              <div className="pointer-events-none absolute -right-20 -top-24 size-64 rounded-full bg-amber-500/10 blur-3xl" />
              <p className="relative text-[10px] font-semibold uppercase tracking-[0.18em] text-amber-200/70">
                Debería haber en el cajón
              </p>
              <p className="relative mt-2 text-4xl font-bold tabular-nums leading-none tracking-tight text-amber-200 md:text-5xl">
                {formatCurrency(esperado)}
              </p>
              <p className="relative mt-3 text-xs text-muted-foreground">
                {estado.cierreAnterior
                  ? `Cuenta desde el cierre de ${estado.cierreAnterior.cerradoPor || 'alguien'} (${momento(estado.cierreAnterior.hasta, tz)}).`
                  : 'Primer cierre: cuenta desde las 00:00 de hoy, con el cambio de la sucursal.'}
              </p>

              <dl className="relative mt-5 space-y-2.5 text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-zinc-400">
                    Cambio al empezar
                    <span className="block text-[11px] text-zinc-500">
                      {estado.fondoOrigen === 'cierre_anterior' ? 'Lo que quedó en el cierre anterior' : 'El fondo de la sucursal'}
                    </span>
                  </dt>
                  <dd className="tabular-nums text-zinc-200">{formatCurrency(estado.fondoInicial)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-zinc-400">
                    + Cobros en efectivo
                    <span className="ml-1 text-[11px] text-zinc-500">({estado.cantidadCobros})</span>
                  </dt>
                  <dd className="tabular-nums text-emerald-300">{formatCurrency(estado.cobrosEfectivo)}</dd>
                </div>
                {estado.propinasEfectivo > 0 && (
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-zinc-400">+ Propinas en efectivo</dt>
                    <dd className="tabular-nums text-emerald-300">{formatCurrency(estado.propinasEfectivo)}</dd>
                  </div>
                )}
                {estado.gastosEfectivo > 0 && (
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-zinc-400">− Gastos pagados en efectivo</dt>
                    <dd className="tabular-nums text-rose-300">{formatCurrency(estado.gastosEfectivo)}</dd>
                  </div>
                )}
              </dl>

              {(movimientos.length > 0 || gastos.length > 0) && (
                <button
                  type="button"
                  onClick={() => setVerMovimientos((v) => !v)}
                  className="relative mt-5 inline-flex items-center gap-1 text-xs font-medium text-amber-200/80 hover:text-amber-100"
                  aria-expanded={verMovimientos}
                >
                  <ChevronDown className={cn('size-3.5 transition-transform', verMovimientos && 'rotate-180')} aria-hidden />
                  {verMovimientos ? 'Ocultar' : 'Ver'} los movimientos en efectivo
                </button>
              )}
            </div>

            {verMovimientos && (
              <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-zinc-900/40">
                <ul className="max-h-[22rem] divide-y divide-white/[0.05] overflow-y-auto">
                  {movimientos.map((m) => (
                    <li key={m.visitId} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                      <span className="w-11 shrink-0 text-xs tabular-nums text-muted-foreground">{horaCorta(m.hora, tz)}</span>
                      <Receipt className="size-4 shrink-0 text-zinc-500" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-zinc-300">
                        {m.cliente} <span className="text-zinc-500">· {m.barbero}</span>
                      </span>
                      <span className="shrink-0 text-right tabular-nums text-zinc-200">
                        {m.monto > 0 && formatCurrency(m.monto)}
                        {m.propina > 0 && (
                          <span className="block text-[11px] text-zinc-400">+ {formatCurrency(m.propina)} propina</span>
                        )}
                      </span>
                    </li>
                  ))}
                  {gastos.map((g) => (
                    <li key={g.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                      <span className="w-11 shrink-0 text-xs tabular-nums text-muted-foreground">{horaCorta(g.hora, tz)}</span>
                      <AlertTriangle className="size-4 shrink-0 text-rose-400/70" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-zinc-300">
                        {g.categoria}
                        {g.descripcion && <span className="text-zinc-500"> · {g.descripcion}</span>}
                      </span>
                      <span className="shrink-0 tabular-nums text-rose-300">− {formatCurrency(g.monto)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* ── El arqueo ── */}
          <section className="min-w-0 space-y-4">
            <div className="rounded-3xl border border-white/[0.08] bg-zinc-900/50 p-4 md:p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 text-base font-semibold text-zinc-100">
                  <Banknote className="size-5 text-emerald-400" aria-hidden />
                  Contá la plata del cajón
                </h2>
                {tocoElConteo && (
                  <Button variant="ghost" size="sm" className="h-8 shrink-0 px-2 text-xs text-muted-foreground" onClick={limpiarFormulario}>
                    Empezar de nuevo
                  </Button>
                )}
              </div>

              <ul className="mt-4 space-y-2">
                {BILLETES_ARS.map((valor) => {
                  const cantidad = aPesos(cantidades[valor] ?? '')
                  return (
                    <li
                      key={valor}
                      className={cn(
                        'flex items-center gap-2 rounded-2xl border px-2 py-1.5 transition-colors sm:gap-3 sm:px-3',
                        cantidad > 0 ? 'border-emerald-400/20 bg-emerald-500/[0.06]' : 'border-white/[0.05] bg-zinc-950/40',
                      )}
                    >
                      <span className="w-[4.25rem] shrink-0 text-sm font-semibold tabular-nums text-zinc-100 sm:w-24">
                        {formatCurrency(valor)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-10 rounded-xl sm:size-11"
                          onClick={() => sumar(valor, -1)}
                          disabled={cantidad === 0}
                          aria-label={`Un billete de ${formatCurrency(valor)} menos`}
                        >
                          <Minus className="size-4" />
                        </Button>
                        <Input
                          inputMode="numeric"
                          pattern="[0-9]*"
                          value={cantidades[valor] ?? ''}
                          onChange={(e) => cambiarCantidad(valor, e.target.value)}
                          placeholder="0"
                          className="h-10 w-12 rounded-xl px-1 text-center text-base font-semibold tabular-nums sm:h-11 sm:w-16"
                          aria-label={`Billetes de ${formatCurrency(valor)}`}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="size-10 rounded-xl sm:size-11"
                          onClick={() => sumar(valor, 1)}
                          aria-label={`Un billete de ${formatCurrency(valor)} más`}
                        >
                          <Plus className="size-4" />
                        </Button>
                      </div>
                      <span
                        className={cn(
                          'ml-auto min-w-0 truncate text-right text-sm tabular-nums',
                          cantidad > 0 ? 'text-zinc-100' : 'text-zinc-600',
                        )}
                      >
                        {formatCurrency(valor * cantidad)}
                      </span>
                    </li>
                  )
                })}
                <li className="flex items-center gap-2 rounded-2xl border border-white/[0.05] bg-zinc-950/40 px-2 py-1.5 sm:gap-3 sm:px-3">
                  <span className="flex w-[4.25rem] shrink-0 items-center gap-1.5 text-sm font-semibold text-zinc-100 sm:w-24">
                    <Coins className="size-4 text-zinc-400" aria-hidden />
                    Otros
                  </span>
                  <div className="relative min-w-0 flex-1">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                    <Input
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={otros}
                      onChange={(e) => setOtros(e.target.value.replace(/\D/g, '').slice(0, 9))}
                      placeholder="Monedas y sueltos"
                      className="h-10 w-full rounded-xl pl-7 tabular-nums sm:h-11"
                      aria-label="Monedas y otros billetes, en pesos"
                    />
                  </div>
                </li>
              </ul>

              <div className="mt-4 flex items-baseline justify-between gap-3 border-t border-white/[0.06] pt-4">
                <span className="text-sm text-zinc-400">Contaste</span>
                <span className="text-3xl font-bold tabular-nums tracking-tight text-zinc-50">{formatCurrency(contado)}</span>
              </div>
            </div>

            {/* ── Resultado y cierre ── */}
            {tocoElConteo && (
              <div className={cn('space-y-4 rounded-3xl border p-4 md:p-5', TONO_RESULTADO[resultado].caja)}>
                <div className="flex items-center gap-3">
                  {resultado === 'cuadra' ? (
                    <CheckCircle2 className={cn('size-7 shrink-0', TONO_RESULTADO[resultado].icono)} aria-hidden />
                  ) : (
                    <AlertTriangle className={cn('size-7 shrink-0', TONO_RESULTADO[resultado].icono)} aria-hidden />
                  )}
                  <div>
                    <p className={cn('text-xl font-bold tabular-nums', TONO_RESULTADO[resultado].texto)}>
                      {etiquetaResultado(diferencia)}
                    </p>
                    <p className="text-xs text-zinc-400">
                      Contaste {formatCurrency(contado)} · esperado {formatCurrency(esperado)}
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1.5">
                    <span className="text-xs font-medium text-zinc-300">Queda de cambio para el próximo turno</span>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                      <Input
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={fondo ?? String(fondoSugerido)}
                        onChange={(e) => setFondo(e.target.value.replace(/\D/g, '').slice(0, 9))}
                        className="h-11 rounded-xl pl-7 tabular-nums"
                        aria-invalid={Boolean(errorFondo)}
                      />
                    </div>
                    {errorFondo && <span className="block text-xs text-rose-300">{errorFondo}</span>}
                  </label>
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-zinc-300">Se retira</span>
                    <p className="flex h-11 items-center rounded-xl border border-white/[0.06] bg-zinc-950/40 px-3 text-lg font-semibold tabular-nums text-zinc-50">
                      {formatCurrency(Math.max(0, retiro))}
                    </p>
                  </div>
                </div>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-zinc-300">
                    {resultado === 'cuadra' ? 'Notas (opcional)' : 'Contá qué pasó con la diferencia'}
                  </span>
                  <Textarea
                    value={notas}
                    onChange={(e) => setNotas(e.target.value.slice(0, 1000))}
                    placeholder={
                      resultado === 'cuadra'
                        ? 'Algo para dejar anotado'
                        : 'Por ejemplo: se pagó la luz en efectivo, un cliente pagó con transferencia y se cargó como efectivo…'
                    }
                    rows={3}
                    className="rounded-xl"
                  />
                </label>

                <Button
                  size="lg"
                  className="h-14 w-full rounded-2xl text-base font-semibold"
                  onClick={() => void pedirConfirmacion()}
                  disabled={!puedeCerrar || preparando}
                >
                  {preparando ? <Loader2 className="size-5 animate-spin" /> : <Wallet className="size-5" />}
                  Cerrar la caja
                </Button>
                {faltaNota && (
                  <p className="text-center text-xs text-zinc-400">Para cerrar con diferencia, escribí qué pasó.</p>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── Cierres anteriores ── */}
      {datos?.ok && cierres.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Cierres anteriores</h2>
          <ol className="divide-y divide-white/[0.05] overflow-hidden rounded-2xl border border-white/[0.06] bg-zinc-900/40">
            {cierres.map((c) => {
              const r = resultadoDeDiferencia(c.diferencia)
              return (
                <li key={c.id} className={cn('flex items-start gap-3 px-4 py-3', c.anulado && 'opacity-60')}>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-zinc-200">
                      <span className="font-semibold text-zinc-50">{momento(c.hasta, tz)}</span> · {c.cerradoPor}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Contó {formatCurrency(c.contado)} de {formatCurrency(c.esperado)} · quedó {formatCurrency(c.fondoSiguiente)} de cambio · se retiró{' '}
                      {formatCurrency(c.retiro)}
                    </p>
                    {c.notas && <p className="mt-1 text-xs italic text-zinc-400">«{c.notas}»</p>}
                    {c.anulado && (
                      <p className="mt-1 text-xs text-amber-300">
                        Anulado por {c.anulado.por ?? 'alguien'} ({momento(c.anulado.at, tz)})
                        {c.anulado.motivo ? `: «${c.anulado.motivo}»` : ''}
                      </p>
                    )}
                    {c.id === ultimoVigenteId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="-ml-2 mt-1 h-8 px-2 text-xs text-muted-foreground"
                        onClick={() => {
                          setMotivo('')
                          setAAnular(c)
                        }}
                      >
                        <Undo2 className="size-3.5" />
                        Anular este cierre
                      </Button>
                    )}
                  </div>
                  <div className="shrink-0">
                    <span
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums',
                        c.anulado ? 'border-white/10 text-zinc-500 line-through' : TONO_RESULTADO[r].caja,
                        !c.anulado && TONO_RESULTADO[r].texto,
                      )}
                    >
                      {r === 'cuadra' ? 'Cuadró' : `${r === 'faltan' ? '−' : '+'}${formatCurrency(Math.abs(c.diferencia))}`}
                    </span>
                  </div>
                </li>
              )
            })}
          </ol>
        </section>
      )}

      {/* ── Confirmar el cierre ── */}
      <AlertDialog open={confirmando} onOpenChange={(abierto) => !guardando && setConfirmando(abierto)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cerrar la caja{nombreSucursal ? ` de ${nombreSucursal}` : ''}?</AlertDialogTitle>
            <AlertDialogDescription>
              Queda registrado a tu nombre y no se puede editar. Si te equivocaste, se anula y se hace otro.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="space-y-2 rounded-xl border bg-muted/30 p-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Debería haber</dt>
              <dd className="tabular-nums">{formatCurrency(esperado)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Contaste</dt>
              <dd className="font-semibold tabular-nums">{formatCurrency(contado)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Resultado</dt>
              <dd className={cn('font-semibold tabular-nums', TONO_RESULTADO[resultado].texto)}>{etiquetaResultado(diferencia)}</dd>
            </div>
            <div className="flex justify-between gap-3 border-t pt-2">
              <dt className="text-muted-foreground">Queda de cambio</dt>
              <dd className="tabular-nums">{formatCurrency(fondoNum)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Se retira</dt>
              <dd className="font-semibold tabular-nums">{formatCurrency(Math.max(0, retiro))}</dd>
            </div>
          </dl>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={guardando}>Volver</AlertDialogCancel>
            <Button onClick={() => void cerrar()} disabled={guardando || Boolean(errorFondo)}>
              {guardando && <Loader2 className="size-4 animate-spin" />}
              Cerrar la caja
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Anular el último cierre ── */}
      <AlertDialog open={aAnular !== null} onOpenChange={(abierto) => !anulando && !abierto && setAAnular(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Anular el cierre de {aAnular ? momento(aAnular.hasta, tz) : ''}?</AlertDialogTitle>
            <AlertDialogDescription>
              El cierre queda a la vista como anulado, con tu nombre y el motivo. La caja vuelve a contar desde el cierre anterior.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea
            value={motivo}
            onChange={(e) => setMotivo(e.target.value.slice(0, 500))}
            placeholder="¿Por qué se anula? Por ejemplo: conté mal los billetes de $10.000"
            rows={3}
            autoFocus
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={anulando}>Volver</AlertDialogCancel>
            <Button variant="destructive" onClick={() => void anular()} disabled={anulando || motivo.trim().length < 3}>
              {anulando && <Loader2 className="size-4 animate-spin" />}
              Anular el cierre
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
