'use client'

// Agregar cámaras: la compu del local busca en su red y las muestra a medida que
// aparecen. Se eligen, se les pone nombre y se escribe UNA vez la cuenta (o se usa
// la de una cámara que ya anda: lo normal es que sea la misma en todas).

import { useCallback, useEffect, useState } from 'react'
import { Cctv, Check, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { agregarCamaras } from '@/lib/actions/monitoreo'
import type { CamaraConfigUi } from '@/lib/monitoreo/tipos'
import type { ConexionLocal } from '@/lib/monitoreo/visor/conexion'
import type { CamaraHallada } from '@/lib/monitoreo/protocolo'
import { cn } from '@/lib/utils'
import type { Aparato } from './textos'

const NOMBRES = ['Entrada', 'Sillones', 'Caja', 'Espera', 'Lavado']

const clave = (c: CamaraHallada) => `${c.host}:${c.puertoOnvif}`

interface Props {
  sucursalId: string
  nombre: string
  /** Quién las busca en la red del local. */
  aparato: Aparato
  conexion: ConexionLocal | null
  cargadas: CamaraConfigUi[]
  /** Una cámara que ya anda, para usar su misma cuenta. */
  modelo: { id: string; nombre: string } | null
  alTerminar: (agregadas: boolean) => void
}

export function AgregarCamaras({ sucursalId, nombre, aparato, conexion, cargadas, modelo, alTerminar }: Props) {
  const [halladas, setHalladas] = useState<CamaraHallada[]>([])
  const [buscando, setBuscando] = useState(true)
  const [sinPermiso, setSinPermiso] = useState(false)
  const [vuelta, setVuelta] = useState(0)
  const [elegidas, setElegidas] = useState<ReadonlyMap<string, string>>(new Map())
  const [aMano, setAMano] = useState(false)
  const [host, setHost] = useState('')
  const [nombreAMano, setNombreAMano] = useState('')
  const [mismaCuenta, setMismaCuenta] = useState(modelo !== null)
  const [usuario, setUsuario] = useState('')
  const [pass, setPass] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!conexion) return
    const parar = conexion.buscar((b) => {
      setHalladas(b.lista)
      setSinPermiso(b.sinPermiso)
      if (b.fin) setBuscando(false)
    })
    // Contesta seguro en unos segundos; si no, que no quede girando.
    const limite = setTimeout(() => setBuscando(false), 20_000)
    return () => {
      parar()
      clearTimeout(limite)
    }
  }, [conexion, vuelta])

  const buscarDeNuevo = () => {
    setHalladas([])
    setBuscando(true)
    setVuelta((v) => v + 1)
  }

  const yaEsta = (c: CamaraHallada) => cargadas.some((x) => (c.identidad !== null && x.identidad === c.identidad) || (x.host === c.host && x.puertoOnvif === c.puertoOnvif))
  const nuevas = halladas.filter((c) => !yaEsta(c))

  const sugerido = useCallback(
    (usados: Iterable<string>) => {
      const tomados = new Set([...usados, ...cargadas.map((c) => c.nombre)])
      return NOMBRES.find((n) => !tomados.has(n)) ?? `Cámara ${tomados.size + 1}`
    },
    [cargadas],
  )

  const alternar = (c: CamaraHallada) =>
    setElegidas((m) => {
      const n = new Map(m)
      if (!n.delete(clave(c))) n.set(clave(c), sugerido(n.values()))
      return n
    })

  const cantidad = elegidas.size + (aMano && host.trim() ? 1 : 0)
  const cuentaLista = mismaCuenta || (usuario.trim() !== '' && pass !== '')

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault()
    setGuardando(true)
    setError(null)
    try {
      const r = await agregarCamaras(sucursalId, {
        cuenta: mismaCuenta && modelo ? { copiarDe: modelo.id } : { usuario: usuario.trim(), clave: pass },
        camaras: [
          ...halladas.flatMap((c) => {
            const n = elegidas.get(clave(c))
            return n === undefined ? [] : [{ nombre: n, host: c.host, puertoOnvif: c.puertoOnvif, identidad: c.identidad, marca: c.marca, modelo: c.modelo }]
          }),
          ...(aMano && host.trim() ? [{ nombre: nombreAMano.trim() || sugerido(elegidas.values()), host: host.trim() }] : []),
        ],
      })
      if (!r.ok) return setError(r.error)
      toast.success(r.ids.length === 1 ? 'Cámara agregada. Conectando…' : `${r.ids.length} cámaras agregadas. Conectando…`)
      alTerminar(true)
    } catch {
      setError('No pudimos agregarlas. Fijate tu conexión y probá de nuevo.')
    } finally {
      setGuardando(false)
    }
  }

  return (
    <form onSubmit={guardar} className="flex flex-col gap-5 rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2 text-sm" aria-live="polite">
        {buscando ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden /> : null}
        <span className="flex-1">
          {buscando
            ? `Buscando cámaras en la red de ${nombre}…`
            : nuevas.length > 0
              ? `${nuevas.length === 1 ? 'Apareció 1 cámara' : `Aparecieron ${nuevas.length} cámaras`}. Elegí cuáles agregar.`
              : halladas.length > 0
                ? 'Las que hay en esta red ya están cargadas.'
                : 'No apareció ninguna.'}
        </span>
        {!buscando && (
          <Button type="button" variant="ghost" size="sm" onClick={buscarDeNuevo}>
            <RefreshCw /> Buscar otra vez
          </Button>
        )}
      </div>

      {nuevas.length > 0 && (
        <ul className="flex flex-col gap-2">
          {nuevas.map((c) => {
            const puesta = elegidas.get(clave(c))
            const marcada = puesta !== undefined
            return (
              <li key={clave(c)} className={cn('rounded-md border transition-colors', marcada ? 'border-white/40 bg-white/5' : 'border-border')}>
                <button type="button" role="checkbox" aria-checked={marcada} onClick={() => alternar(c)} className="flex w-full items-center gap-3 rounded-md p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Cctv className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{[c.marca, c.modelo].filter(Boolean).join(' ') || 'Cámara'}</span>
                    <span className="block font-mono text-xs text-muted-foreground">{c.host}</span>
                  </span>
                  <span className={cn('grid size-5 place-items-center rounded border', marcada ? 'border-primary bg-primary text-primary-foreground' : 'border-white/30')}>{marcada && <Check className="size-3.5" aria-hidden />}</span>
                </button>
                {marcada && (
                  <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3">
                    <Input
                      value={puesta}
                      maxLength={40}
                      aria-label={`Nombre de la cámara ${c.host}`}
                      onChange={(e) => setElegidas((m) => new Map(m).set(clave(c), e.target.value))}
                      className="h-8 w-40 text-[13px]"
                    />
                    {NOMBRES.filter((n) => ![...elegidas.values()].includes(n) && !cargadas.some((x) => x.nombre === n)).slice(0, 3).map((n) => (
                      <button key={n} type="button" onClick={() => setElegidas((m) => new Map(m).set(clave(c), n))} className="h-8 rounded-full border border-white/15 px-3 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                        {n}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {!buscando && sinPermiso && (
        <p className="text-[13px] leading-relaxed text-pretty text-amber-400">
          La Mac no dejó que el programa mire la red. En esa Mac: Ajustes del Sistema → Privacidad y seguridad → Red local, y prendé «node». Después buscá otra vez.
        </p>
      )}

      {!buscando && !sinPermiso && nuevas.length === 0 && halladas.length === 0 && (
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13px] leading-relaxed text-muted-foreground">
          <li>¿Está enchufada y en el mismo wifi que la {aparato} de {nombre}? La MC210 usa sólo wifi de 2,4 GHz.</li>
          <li>¿Tiene creada la «cuenta de la cámara»? Sin eso no comparte el video.</li>
          <li>Si el wifi es «de invitados», la {aparato} no la ve: pasala al wifi principal.</li>
        </ul>
      )}

      {aMano ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mon-host">Dirección en la red</Label>
            <Input id="mon-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.0.50" inputMode="decimal" autoComplete="off" spellCheck={false} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mon-nombre">Nombre</Label>
            <Input id="mon-nombre" value={nombreAMano} onChange={(e) => setNombreAMano(e.target.value)} placeholder={sugerido(elegidas.values())} maxLength={40} />
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => setAMano(true)} className="self-start rounded-sm text-[13px] text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          Cargar una a mano con su dirección
        </button>
      )}

      {cantidad > 0 && (
        <fieldset className="flex flex-col gap-3 border-t pt-5">
          <legend className="sr-only">La cuenta de la cámara</legend>
          <p className="text-sm font-medium">La cuenta de la cámara</p>
          {modelo && (
            <div className="flex flex-col gap-2">
              <Opcion marcada={mismaCuenta} alElegir={() => setMismaCuenta(true)}>
                La misma que {modelo.nombre}
              </Opcion>
              <Opcion marcada={!mismaCuenta} alElegir={() => setMismaCuenta(false)}>
                Otra
              </Opcion>
            </div>
          )}
          {!mismaCuenta && (
            <>
              <p className="text-[13px] leading-relaxed text-pretty text-muted-foreground">Es la que se crea en la app de Mercusys para que otros programas puedan ver el video. No es tu cuenta de Mercusys.</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="mon-usuario">Usuario</Label>
                  <Input id="mon-usuario" value={usuario} onChange={(e) => setUsuario(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="mon-clave">Clave</Label>
                  <Input id="mon-clave" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" />
                </div>
              </div>
            </>
          )}
        </fieldset>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={cantidad === 0 || !cuentaLista || guardando}>
          {guardando && <Loader2 className="animate-spin" />}
          {cantidad > 1 ? `Conectar ${cantidad} cámaras` : 'Conectar'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => alTerminar(false)}>
          Cancelar
        </Button>
      </div>
    </form>
  )
}

function Opcion({ marcada, alElegir, children }: { marcada: boolean; alElegir: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={marcada} onClick={alElegir} className="flex items-center gap-2.5 self-start rounded-sm text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className={cn('grid size-4 place-items-center rounded-full border', marcada ? 'border-primary' : 'border-white/30')}>{marcada && <span className="size-2 rounded-full bg-primary" />}</span>
      {children}
    </button>
  )
}
