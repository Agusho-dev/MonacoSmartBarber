'use client'

// Lo que pasa en un local según la fila: quién corta y hace cuánto, quién está
// libre y cuántos esperan. Va pegado a las cámaras para comparar de un vistazo lo
// que se ve con lo que dice el sistema.
//
// Los colores son los de la Fila: el corte, ámbar desde 35 min y rojo desde 45;
// la espera, ámbar desde 40 y rojo desde 70.

import { Coffee } from 'lucide-react'
import { nivelEspera } from '@/components/barber/fila/espera'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import type { BarberoPulso, Pulso, PulsoSucursal, SucursalUi } from '@/lib/monitoreo/tipos'
import { cn } from '@/lib/utils'
import { horarioDe, nombreCorto, plural } from './textos'

const minutosDesde = (ms: number | null, ahora: number) => (ms === null ? 0 : Math.max(0, Math.floor((ahora - ms) / 60_000)))

const TONO_CORTE = (min: number) => (min >= 45 ? 'text-red-400' : min >= 35 ? 'text-amber-400' : 'text-foreground')
const TONO_ESPERA = { normal: 'text-foreground', demorado: 'text-amber-400', critico: 'text-red-400' } as const

/**
 * «2 cortan · 1 espera», para el título del bloque. `lugar` es lo que queda al lado
 * del nombre: si no entra todo, queda lo que más importa, que es si hay alguien
 * esperando.
 */
export function ResumenPulso({ pulso, ahora, abierto, abre, lugar = Infinity, className }: { pulso: PulsoSucursal | null; ahora: number; abierto: boolean; abre: string | null; lugar?: number; className?: string }) {
  if (!pulso) return null
  const angosto = lugar < 142
  const cortan = pulso.barberos.filter((b) => b.hace === 'cortando').length
  const hayGente = pulso.barberos.length > 0 || pulso.esperando > 0
  const clase = 'text-[13px] text-muted-foreground'
  if (!abierto && !hayGente) return <span className={cn('truncate', clase, className)}>Cerrado{abre && !angosto ? `, ${abre}` : ''}</span>
  if (!hayGente) return <span className={cn('truncate', clase, className)}>{angosto ? 'Sin fichar' : 'Todavía no fichó nadie'}</span>
  const espera = minutosDesde(pulso.esperaDesdeMs, ahora)
  const losQueCortan = (
    <span>
      <b className="font-mono font-medium text-foreground tabular-nums">{cortan}</b> {plural(cortan, 'corta', 'cortan')}
    </span>
  )
  const losQueEsperan = (
    <span>
      <b className={cn('font-mono font-medium tabular-nums', pulso.esperando > 0 ? TONO_ESPERA[nivelEspera(espera)] : 'text-foreground')}>{pulso.esperando}</b> {plural(pulso.esperando, 'espera', 'esperan')}
      {pulso.esperando > 0 && espera >= 40 && lugar >= 222 && <span className={TONO_ESPERA[nivelEspera(espera)]}> hace {espera} min</span>}
    </span>
  )
  return (
    <span className={cn('flex shrink-0 items-baseline gap-3 whitespace-nowrap', clase, className)}>
      {!angosto ? (
        <>
          {losQueCortan}
          {losQueEsperan}
        </>
      ) : pulso.esperando > 0 ? (
        losQueEsperan
      ) : cortan > 0 ? (
        losQueCortan
      ) : (
        'libre'
      )}
    </span>
  )
}

function Barbero({ b, todos, ahora }: { b: BarberoPulso; todos: readonly string[]; ahora: number }) {
  const min = minutosDesde(b.desdeMs, ahora)
  return (
    <li className="flex h-7 min-w-0 items-center gap-2 text-[13px]">
      <Avatar className={cn('size-5', b.hace !== 'cortando' && 'opacity-60')}>
        {b.avatar && <AvatarImage src={b.avatar} alt="" />}
        <AvatarFallback className="text-[9px]">{b.nombre.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className={cn('min-w-0 flex-1 truncate', b.hace === 'cortando' ? 'text-foreground' : 'text-muted-foreground')}>{nombreCorto(b.nombre, todos)}</span>
      {b.hace === 'cortando' ? (
        <span className={cn('shrink-0', TONO_CORTE(min))}>
          <span className="font-mono tabular-nums">{min}</span> <span className="text-muted-foreground">min</span>
        </span>
      ) : b.hace === 'descanso' ? (
        <span className="flex shrink-0 items-center gap-1 text-amber-400">
          <Coffee className="size-3.5" aria-hidden />
          <span className="sr-only">En descanso hace</span>
          <span className="font-mono tabular-nums">{min}</span> <span className="text-amber-400/70">min</span>
        </span>
      ) : (
        <span className="shrink-0 text-muted-foreground">libre</span>
      )}
    </li>
  )
}

/** Un barbero por renglón, en tantas columnas como entren. */
export function ListaPulso({ pulso, ahora, columnas = true, className }: { pulso: PulsoSucursal | null; ahora: number; columnas?: boolean; className?: string }) {
  if (!pulso || pulso.barberos.length === 0) return null
  const todos = pulso.barberos.map((b) => b.nombre)
  return (
    <ul aria-label="El equipo ahora" className={cn('grid content-start gap-x-6', columnas ? 'grid-cols-[repeat(auto-fill,minmax(min(100%,156px),1fr))]' : 'grid-cols-1', className)}>
      {pulso.barberos.map((b) => (
        <Barbero key={b.id} b={b} todos={todos} ahora={ahora} />
      ))}
    </ul>
  )
}

/** Todo en una línea, cuando abajo de las cámaras no hay más lugar. */
export function RenglonPulso({ pulso, ahora }: { pulso: PulsoSucursal | null; ahora: number }) {
  if (!pulso || pulso.barberos.length === 0) return null
  const todos = pulso.barberos.map((b) => b.nombre)
  return (
    <p className="mon-sin-barra flex h-full items-center gap-4 overflow-x-auto text-[13px] whitespace-nowrap">
      {pulso.barberos.map((b) => {
        const min = minutosDesde(b.desdeMs, ahora)
        return (
          <span key={b.id} className="text-muted-foreground">
            {nombreCorto(b.nombre, todos)}{' '}
            {b.hace === 'libre' ? 'libre' : <b className={cn('font-mono font-medium tabular-nums', b.hace === 'descanso' ? 'text-amber-400' : TONO_CORTE(min))}>{min}</b>}
          </span>
        )
      })}
    </p>
  )
}

/** Lo que ocupa un local en el tablero con su equipo en lista (título y dos renglones). */
const ALTO_LOCAL_EN_LISTA = 104

/**
 * El equipo de todos los locales, en la casilla que sobra del mosaico (ver
 * acomodar.ts). Si entra, cada local con su equipo en lista; si no, en un renglón.
 */
export function TableroPulso({ sucursales, pulso, ahora, alto, alElegirSucursal }: { sucursales: SucursalUi[]; pulso: Pulso | null; ahora: number; alto: number; alElegirSucursal: (id: string) => void }) {
  const enLista = alto >= sucursales.length * ALTO_LOCAL_EN_LISTA
  return (
    <div className="mon-sin-barra flex size-full flex-col gap-3 overflow-y-auto rounded-[10px] border border-white/8 bg-white/[0.03] px-3.5 py-3">
      {sucursales.map((s) => {
        const p = pulso?.sucursales[s.id] ?? null
        const horario = horarioDe(s, ahora)
        return (
          <section key={s.id} aria-label={s.nombre} className="min-w-0">
            <header className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => alElegirSucursal(s.id)}
                title={`Ver sólo ${s.nombre}`}
                className="-mx-1.5 min-w-0 rounded-md px-1.5 text-[14px] font-semibold outline-none hover:bg-white/8 focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <span className="block truncate">{s.nombre}</span>
              </button>
              <ResumenPulso pulso={p} ahora={ahora} abierto={horario.abierto} abre={horario.abre} className="ml-auto" />
            </header>
            {enLista ? <ListaPulso pulso={p} ahora={ahora} /> : <div className="h-7"><RenglonPulso pulso={p} ahora={ahora} /></div>}
          </section>
        )
      })}
    </div>
  )
}
