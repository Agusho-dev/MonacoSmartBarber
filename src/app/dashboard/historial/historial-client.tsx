'use client'

import { useMemo, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  ArrowUpDown,
  Ban,
  Banknote,
  CalendarDays,
  Coffee,
  History,
  KeyRound,
  Loader2,
  MessageCircleQuestionMark,
  MonitorSmartphone,
  Play,
  RefreshCw,
  Tablet,
  Undo2,
  UserCheck,
  UserCog,
  UserMinus,
  UserPlus,
  UserX,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import {
  describirAccion,
  GRUPOS_HISTORIAL,
  type GrupoHistorial,
  type TonoHistorial,
} from '@/lib/historial/acciones'
import { obtenerHistorial, type CursorHistorial, type FilaHistorial, type FiltrosHistorial } from '@/lib/actions/historial'
import { avisarYRecargarPorVersion, esErrorDeVersion, TEXTO_RECARGA_MANUAL } from '@/lib/recarga-version'

type Resultado = Awaited<ReturnType<typeof obtenerHistorial>>

interface Props {
  sucursales: { id: string; name: string }[]
  personas: { id: string; nombre: string }[]
  inicial: Resultado
  timezone: string
}

const ICONO_DE_ACCION: Record<string, LucideIcon> = {
  cliente_agregado: UserPlus,
  cliente_movido: ArrowRightLeft,
  cliente_reordenado: ArrowUpDown,
  cliente_quitado: UserX,
  corte_iniciado: Play,
  corte_cancelado: Ban,
  corte_cobrado: Banknote,
  asesoria_cerrada: MessageCircleQuestionMark,
  descanso_asignado: Coffee,
  descanso_movido: ArrowRightLeft,
  descanso_cancelado: X,
  descanso_aprobado: Coffee,
  descanso_rechazado: X,
  caja_cerrada: Wallet,
  caja_cierre_anulado: Undo2,
  equipo_alta: UserCheck,
  equipo_editado: UserCog,
  equipo_acceso: KeyRound,
  equipo_baja: UserMinus,
}

const CLASE_DEL_TONO: Record<TonoHistorial, string> = {
  neutro: 'bg-zinc-800 text-zinc-300 ring-white/[0.06]',
  bien: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/20',
  aviso: 'bg-amber-500/15 text-amber-300 ring-amber-400/20',
  peligro: 'bg-rose-500/15 text-rose-300 ring-rose-400/25',
}

const TODAS = 'todas'

function claveDelDia(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(iso))
}

function tituloDelDia(clave: string, timezone: string): string {
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
  const ayer = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(Date.now() - 86_400_000))
  // Mediodía UTC del día: el nombre del día no se corre por la zona.
  const fecha = new Date(`${clave}T12:00:00Z`)
  const largo = fecha.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
  if (clave === hoy) return `Hoy · ${largo}`
  if (clave === ayer) return `Ayer · ${largo}`
  return largo.charAt(0).toUpperCase() + largo.slice(1)
}

function hora(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone })
}

export function HistorialClient({ sucursales, personas, inicial, timezone }: Props) {
  const [filas, setFilas] = useState<FilaHistorial[]>(inicial.ok ? inicial.filas : [])
  const [siguiente, setSiguiente] = useState<CursorHistorial | null>(inicial.ok ? inicial.siguiente : null)
  const [error, setError] = useState<string | null>(inicial.ok ? null : inicial.error)
  const [cargando, setCargando] = useState(false)
  const [cargandoMas, setCargandoMas] = useState(false)

  const [grupo, setGrupo] = useState<GrupoHistorial | null>(null)
  const [sucursal, setSucursal] = useState<string>(TODAS)
  const [persona, setPersona] = useState<string>(TODAS)
  const [dia, setDia] = useState<string>('')

  // Cada pedido lleva un número: si el usuario cambia de filtro dos veces
  // seguidas, la respuesta vieja no pisa a la nueva.
  const pedidoRef = useRef(0)

  const nombreDeSucursal = useMemo(() => new Map(sucursales.map((s) => [s.id, s.name])), [sucursales])

  function filtrosCon(cambios: Partial<{ grupo: GrupoHistorial | null; sucursal: string; persona: string; dia: string }>): FiltrosHistorial {
    const g = 'grupo' in cambios ? cambios.grupo ?? null : grupo
    const s = cambios.sucursal ?? sucursal
    const p = cambios.persona ?? persona
    const d = cambios.dia ?? dia
    return {
      grupo: g,
      branchId: s === TODAS ? null : s,
      actorStaffId: p === TODAS ? null : p,
      dia: d || null,
    }
  }

  async function recargar(filtros: FiltrosHistorial) {
    const numero = ++pedidoRef.current
    setCargando(true)
    try {
      const r = await obtenerHistorial({ filtros })
      if (numero !== pedidoRef.current) return
      if (!r.ok) {
        setError(r.error)
        return
      }
      setError(null)
      setFilas(r.filas)
      setSiguiente(r.siguiente)
    } catch (e: unknown) {
      if (numero !== pedidoRef.current) return
      if (esErrorDeVersion(e)) {
        if (!avisarYRecargarPorVersion()) toast.error(TEXTO_RECARGA_MANUAL, { id: 'recarga-manual' })
        return
      }
      setError('No pudimos leer el historial. Revisá la conexión y probá de nuevo.')
    } finally {
      if (numero === pedidoRef.current) setCargando(false)
    }
  }

  function cambiar(cambios: Partial<{ grupo: GrupoHistorial | null; sucursal: string; persona: string; dia: string }>) {
    if ('grupo' in cambios) setGrupo(cambios.grupo ?? null)
    if (cambios.sucursal !== undefined) setSucursal(cambios.sucursal)
    if (cambios.persona !== undefined) setPersona(cambios.persona)
    if (cambios.dia !== undefined) setDia(cambios.dia)
    void recargar(filtrosCon(cambios))
  }

  async function verMas() {
    if (!siguiente || cargandoMas) return
    const numero = pedidoRef.current
    setCargandoMas(true)
    try {
      const r = await obtenerHistorial({ filtros: filtrosCon({}), cursor: siguiente })
      if (numero !== pedidoRef.current) return
      if (!r.ok) {
        toast.error(r.error)
        return
      }
      setFilas((prev) => {
        const vistos = new Set(prev.map((f) => f.id))
        return [...prev, ...r.filas.filter((f) => !vistos.has(f.id))]
      })
      setSiguiente(r.siguiente)
    } catch (e: unknown) {
      if (esErrorDeVersion(e)) {
        if (!avisarYRecargarPorVersion()) toast.error(TEXTO_RECARGA_MANUAL, { id: 'recarga-manual' })
        return
      }
      toast.error('No pudimos traer más. Probá de nuevo.')
    } finally {
      setCargandoMas(false)
    }
  }

  const porDia = useMemo(() => {
    const grupos: { clave: string; filas: FilaHistorial[] }[] = []
    for (const f of filas) {
      const clave = claveDelDia(f.creadoAt, timezone)
      const ultimo = grupos[grupos.length - 1]
      if (ultimo && ultimo.clave === clave) ultimo.filas.push(f)
      else grupos.push({ clave, filas: [f] })
    }
    return grupos
  }, [filas, timezone])

  const hayFiltros = grupo !== null || sucursal !== TODAS || persona !== TODAS || dia !== ''

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 px-4 py-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-zinc-50">
            <History className="size-5 text-amber-400" aria-hidden />
            Historial
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Quién hizo qué en la fila, los descansos, la caja y el equipo. El registro no se puede editar ni borrar.
          </p>
        </div>
        <Button
          variant="outline"
          size="icon"
          className="shrink-0"
          onClick={() => void recargar(filtrosCon({}))}
          disabled={cargando}
          aria-label="Actualizar"
        >
          <RefreshCw className={cn('size-4', cargando && 'animate-spin')} />
        </Button>
      </header>

      {/* ── Filtros ── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border bg-muted/30 p-1" role="group" aria-label="Tipo de acción">
          {([null, 'fila', 'descansos', 'caja', 'equipo'] as const).map((g) => (
            <button
              key={g ?? 'todo'}
              type="button"
              onClick={() => cambiar({ grupo: g })}
              aria-pressed={grupo === g}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                grupo === g ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {g ? GRUPOS_HISTORIAL[g] : 'Todo'}
            </button>
          ))}
        </div>

        {sucursales.length > 1 && (
          <Select value={sucursal} onValueChange={(v) => cambiar({ sucursal: v })}>
            <SelectTrigger className="h-9 w-auto min-w-40" aria-label="Sucursal">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TODAS}>Todas las sucursales</SelectItem>
              {sucursales.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Select value={persona} onValueChange={(v) => cambiar({ persona: v })}>
          <SelectTrigger className="h-9 w-auto min-w-44" aria-label="Persona">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TODAS}>Todo el equipo</SelectItem>
            {personas.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.nombre}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1">
          <label className="relative flex items-center">
            <CalendarDays className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground" aria-hidden />
            <Input
              type="date"
              value={dia}
              onChange={(e) => cambiar({ dia: e.target.value })}
              className="h-9 w-auto pl-8"
              aria-label="Día"
            />
          </label>
          {dia && (
            <Button variant="ghost" size="sm" className="h-9 px-2 text-muted-foreground" onClick={() => cambiar({ dia: '' })}>
              Todos los días
            </Button>
          )}
        </div>
      </div>

      {/* ── Lista ── */}
      {error ? (
        <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-5 text-sm text-rose-200">
          <p>{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void recargar(filtrosCon({}))}>
            Reintentar
          </Button>
        </div>
      ) : filas.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/[0.06] bg-zinc-900/40 px-6 py-14 text-center">
          {cargando ? (
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          ) : (
            <>
              <History className="size-8 text-zinc-600" aria-hidden />
              <p className="text-sm font-medium text-zinc-300">
                {hayFiltros ? 'No hay nada con estos filtros.' : 'Todavía no hay nada registrado.'}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                Acá aparece cada cliente que se agrega, se mueve o se saca de la fila, cada descanso, cada cierre de caja y cada cambio en el equipo.
              </p>
            </>
          )}
        </div>
      ) : (
        <div className={cn('space-y-6 transition-opacity', cargando && 'opacity-60')}>
          {porDia.map((d) => (
            <section key={d.clave} aria-label={tituloDelDia(d.clave, timezone)}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                {tituloDelDia(d.clave, timezone)}
              </h2>
              <ol className="divide-y divide-white/[0.05] overflow-hidden rounded-2xl border border-white/[0.06] bg-zinc-900/40">
                {d.filas.map((f) => {
                  const { texto, tono } = describirAccion(f.accion, f.detalle)
                  const Icono = ICONO_DE_ACCION[f.accion] ?? History
                  return (
                    <li key={f.id} className="flex items-start gap-3 px-3.5 py-3 sm:px-4">
                      <span className="w-11 shrink-0 pt-1.5 text-xs tabular-nums text-muted-foreground">
                        {hora(f.creadoAt, timezone)}
                      </span>
                      <span
                        className={cn('flex size-8 shrink-0 items-center justify-center rounded-full ring-1', CLASE_DEL_TONO[tono])}
                        aria-hidden
                      >
                        <Icono className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1 pt-0.5">
                        <p className="text-sm leading-snug text-zinc-300 [overflow-wrap:anywhere]">
                          <span className="font-semibold text-zinc-50">{f.actorNombre}</span> {texto}
                        </p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            {f.origen === 'panel' ? (
                              <Tablet className="size-3" aria-hidden />
                            ) : (
                              <MonitorSmartphone className="size-3" aria-hidden />
                            )}
                            {f.origen === 'panel' ? 'Tablet del barbero' : 'Dashboard'}
                          </span>
                          {sucursales.length > 1 && f.branchId && nombreDeSucursal.get(f.branchId) && (
                            <>
                              <span className="size-0.5 rounded-full bg-zinc-600" aria-hidden />
                              <span>{nombreDeSucursal.get(f.branchId)}</span>
                            </>
                          )}
                        </p>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </section>
          ))}

          {siguiente && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={() => void verMas()} disabled={cargandoMas}>
                {cargandoMas && <Loader2 className="size-4 animate-spin" />}
                Ver más
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
