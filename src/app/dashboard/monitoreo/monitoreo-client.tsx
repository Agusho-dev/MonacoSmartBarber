'use client'

import './monitoreo.css'

// Monitoreo: todas las barberías en una pantalla, divididas por sucursal.
//
// Esta pieza junta los datos, las conexiones y la vista; el dibujo está en
// components/. La pantalla va a sangre (absolute inset-0): es un lienzo y usa todo
// el lugar, sin los márgenes del dashboard ni su scroll.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleAlert, Maximize, Minimize, Settings2, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useEsCelular } from '@/hooks/use-es-celular'
import { useVisibilityRefresh } from '@/hooks/use-visibility-refresh'
import { obtenerMonitoreo, obtenerPulso } from '@/lib/actions/monitoreo'
import type { DatosMonitoreo, Pulso, SesionVisor, SucursalUi } from '@/lib/monitoreo/tipos'
import { gestorMonitoreo } from '@/lib/monitoreo/visor/gestor'
import type { Calidad } from '@/lib/monitoreo/protocolo'
import { cn } from '@/lib/utils'
import { Escena } from './components/escena'
import { HojaLocal } from './components/hoja-local'
import { estadoGrabacionLocal } from './components/estado-grabacion'
import { HojaGrabacion } from './components/hoja-grabacion'
import { DialogoIntermediario } from './components/hoja-intermediario'
import { useAhora, useConexion, useVersionConexiones, useVista } from './components/hooks'
import { escribiendo } from './components/mando'
import { Mural } from './components/mural'
import { plural } from './components/textos'

/** Cómo volvió de Google al conectar el Drive (/api/monitoreo/drive/vuelta). */
export type VueltaDrive = 'conectado' | 'confirmar' | 'vencido' | 'cancelado' | 'sin_permiso' | 'fallo'

const AVISO_VUELTA: Record<VueltaDrive, { ok: boolean; texto: string }> = {
  conectado: { ok: true, texto: 'Listo: Google Drive conectado. En un par de minutos sube el primer archivo de cada cámara.' },
  confirmar: { ok: true, texto: 'Se conectó la cuenta. Falta confirmar que es la correcta.' },
  vencido: { ok: false, texto: 'La conexión tardó demasiado. Probá de nuevo.' },
  cancelado: { ok: false, texto: 'No se conectó: se canceló en Google.' },
  sin_permiso: { ok: false, texto: 'Hay que dejar tildado el permiso de Google Drive. Probá de nuevo.' },
  fallo: { ok: false, texto: 'No pudimos conectar Google Drive. Probá de nuevo.' },
}

interface Props {
  inicial: { datos: DatosMonitoreo; pulso: Pulso | null; sesion: SesionVisor | null; ahora: number }
  /** Volvió de Google: se abre la hoja de la grabación con el aviso. */
  vueltaDrive?: VueltaDrive | null
}

const PULSO_CADA_MS = 20_000
const DATOS_CADA_MS = 45_000
/** Con cámaras así de grandes en pantalla (en píxeles de verdad), la liviana se ve blanda. */
const PIXELES_PARA_NITIDA = 1000

export function MonitoreoClient({ inicial, vueltaDrive = null }: Props) {
  const [datos, setDatos] = useState(inicial.datos)
  const [pulso, setPulso] = useState(inicial.pulso)
  const ahora = useAhora(inicial.ahora)
  const celular = useEsCelular()
  const { vista, abrirCamara, cerrarCamara, verSucursal } = useVista()
  const [administrando, setAdministrando] = useState<string | null>(null)
  const [intermediario, setIntermediario] = useState(false)
  const [grabacion, setGrabacion] = useState(vueltaDrive !== null)
  const raiz = useRef<HTMLDivElement>(null)

  // Volvió de Google: el aviso, una vez, y la dirección queda limpia.
  useEffect(() => {
    if (!vueltaDrive) return
    const a = AVISO_VUELTA[vueltaDrive]
    if (a.ok) toast.success(a.texto)
    else toast.error(a.texto)
    const url = new URL(window.location.href)
    url.searchParams.delete('drive')
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  }, [vueltaDrive])

  // ── Conexiones ──
  const sesionInicial = useRef(inicial.sesion)
  useEffect(() => gestorMonitoreo().usar(sesionInicial.current), [])

  // ── Datos: lo que pasa en la fila y cómo está cada local ──
  const refrescarPulso = useCallback(async () => {
    const r = await obtenerPulso().catch(() => null)
    // Si falla, queda el último: mejor un dato de hace un minuto que un hueco.
    if (r?.ok) setPulso(r.pulso)
  }, [])
  const refrescarDatos = useCallback(async () => {
    const r = await obtenerMonitoreo().catch(() => null)
    if (r?.ok) setDatos(r.datos)
  }, [])
  useVisibilityRefresh(refrescarPulso, PULSO_CADA_MS)
  useVisibilityRefresh(refrescarDatos, DATOS_CADA_MS)
  useEffect(() => {
    if (inicial.pulso) return
    const r = setTimeout(refrescarPulso, 0)
    return () => clearTimeout(r)
  }, [inicial.pulso, refrescarPulso])

  /** Se agregó o se quitó una cámara, o se vinculó una tablet: también cambia el permiso para mirar. */
  const cambioLaConfiguracion = useCallback(() => {
    void refrescarDatos()
    void gestorMonitoreo().renovar()
  }, [refrescarDatos])

  // ── Qué se ve ──
  const { sucursales, permisos } = datos
  const conCamaras = useMemo(() => sucursales.filter((s) => s.camaras.length > 0), [sucursales])
  const todas = useMemo(() => sucursales.flatMap((s) => s.camaras.map((c) => ({ camara: c, sucursal: s }))), [sucursales])
  const abierta = todas.find((x) => x.camara.id === vista.camara) ?? null
  const sola = sucursales.some((s) => s.id === vista.sucursal) ? vista.sucursal : null
  const teclas = useMemo(() => new Map(todas.slice(0, 9).map((x, i) => [x.camara.id, i + 1])), [todas])

  const videos = useRef(new Map<string, HTMLVideoElement>())
  const registrar = useCallback((id: string, v: HTMLVideoElement | null) => {
    if (v) videos.current.set(id, v)
    else videos.current.delete(id)
  }, [])
  const videoDe = useCallback((id: string) => videos.current.get(id) ?? null, [])

  const [anchoCamara, setAnchoCamara] = useState(0)
  useCalidades({ sucursales, sola, camaraAbierta: abierta?.camara.id ?? null, anchoCamara, celular })

  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || escribiendo(e.target)) return
      const n = /^[1-9]$/.test(e.key) ? Number(e.key) : 0
      const elegida = n ? todas[n - 1] : undefined
      if (elegida) abrirCamara(elegida.camara.id)
      else if (e.key === 'Escape' && !vista.camara && sola && !document.fullscreenElement) verSucursal(null)
    }
    window.addEventListener('keydown', tecla)
    return () => window.removeEventListener('keydown', tecla)
  }, [todas, abrirCamara, vista.camara, sola, verSucursal])

  // Al cerrar la agrandada, el foco vuelve a su baldosa.
  const ultimaAbierta = useRef<string | null>(null)
  const idAbierta = abierta?.camara.id ?? null
  useEffect(() => {
    const antes = ultimaAbierta.current
    ultimaAbierta.current = idAbierta
    if (antes && !idAbierta) raiz.current?.querySelector<HTMLElement>(`[data-camara="${CSS.escape(antes)}"]`)?.focus({ preventScroll: true })
  }, [idAbierta])

  const { completa, alternar: alternarCompleta, posible } = usePantallaCompleta()
  const administrar = permisos.gestionar ? setAdministrando : null
  const primerModelo = todas.find((x) => x.camara.estado === 'en_vivo') ?? todas[0]

  return (
    <div ref={raiz} className={cn('inset-0 flex flex-col overflow-hidden text-foreground', completa ? 'fixed z-[45] bg-black' : 'absolute bg-background')}>
      <div className="flex min-h-0 flex-1 flex-col" inert={abierta !== null}>
        {sucursales.length > 0 && (
          <div className={cn('flex h-11 shrink-0 items-center gap-3 px-3 lg:h-15 lg:px-6', completa && 'lg:h-12')}>
            {sucursales.length > 1 && (
              <div role="tablist" aria-label="Sucursal" className="mon-sin-barra hidden min-w-0 overflow-x-auto rounded-lg border bg-muted/30 p-1 lg:flex">
                <Chip puesto={sola === null} alTocar={() => verSucursal(null)}>
                  Todas
                </Chip>
                {sucursales.map((s) => (
                  <Chip key={s.id} puesto={sola === s.id} alTocar={() => verSucursal(s.id)}>
                    {s.nombre}
                  </Chip>
                ))}
              </div>
            )}
            <Resumen sucursales={conCamaras} alAbrirCamara={abrirCamara} grabacion={datos.grabacion} ahora={ahora} alAbrirGrabacion={() => setGrabacion(true)} />
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {permisos.gestionar && !completa && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label="Configurar las cámaras" title="Configurar las cámaras">
                      <Settings2 />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Cámaras de cada sucursal</DropdownMenuLabel>
                    {sucursales.map((s) => (
                      <DropdownMenuItem key={s.id} onSelect={() => setAdministrando(s.id)} className="justify-between">
                        <span className="truncate">{s.nombre}</span>
                        <span className="text-xs text-muted-foreground">{s.camaras.length ? `${s.camaras.length} ${plural(s.camaras.length, 'cámara', 'cámaras')}` : 'Sin conectar'}</span>
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setGrabacion(true)}>Grabación en Google Drive</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setIntermediario(true)}>Ver desde cualquier red</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {posible && (
                <Button variant="ghost" size="icon" onClick={alternarCompleta} aria-label={completa ? 'Salir de pantalla completa' : 'Pantalla completa'} title={completa ? 'Salir de pantalla completa' : 'Pantalla completa'} className="max-lg:hidden">
                  {completa ? <Minimize /> : <Maximize />}
                </Button>
              )}
            </div>
          </div>
        )}

        {sucursales.length === 0 ? (
          <div className="grid flex-1 place-items-center p-6 text-center">
            <p className="max-w-sm text-sm leading-relaxed text-pretty text-muted-foreground">Todavía no hay cámaras en tus sucursales. Cuando las conecten, se ven acá.</p>
          </div>
        ) : (
          <>
            {conCamaras.length === 0 && permisos.gestionar && <PrimerosPasos />}
            <div className="flex min-h-0 flex-1 px-3 pb-3 lg:px-6 lg:pb-6" style={{ paddingBottom: 'max(0.75rem, calc(var(--alto-barra-inferior, 0px) + 0.5rem))' }}>
              <Mural
                sucursales={conCamaras.length === 0 || permisos.gestionar ? enElMural(sucursales) : conCamaras}
                pulso={pulso}
                ahora={ahora}
                celular={celular}
                soloSucursal={sola}
                alAbrirCamara={abrirCamara}
                alElegirSucursal={verSucursal}
                alConectar={administrar}
                registrar={registrar}
                alMedir={setAnchoCamara}
                teclas={teclas}
              />
            </div>
          </>
        )}
      </div>

      {abierta && (
        <Escena
          camara={abierta.camara}
          sucursal={abierta.sucursal}
          sucursales={conCamaras}
          pulso={pulso}
          ahora={ahora}
          celular={celular}
          permisos={permisos}
          videoDe={videoDe}
          alCerrar={cerrarCamara}
          alCambiar={abrirCamara}
          alAdministrar={administrar}
        />
      )}

      {permisos.gestionar && (
        <>
          <HojaLocal
            sucursal={sucursales.find((s) => s.id === administrando) ?? null}
            ahora={ahora}
            modelo={primerModelo ? { id: primerModelo.camara.id, nombre: `${primerModelo.camara.nombre} de ${primerModelo.sucursal.nombre}` } : null}
            alCerrar={() => setAdministrando(null)}
            alCambiar={cambioLaConfiguracion}
          />
          <DialogoIntermediario abierto={intermediario} puesto={datos.conIntermediario} alCerrar={() => setIntermediario(false)} alCambiar={cambioLaConfiguracion} />
          <HojaGrabacion abierta={grabacion} sucursales={sucursales} ahora={ahora} alCerrar={() => setGrabacion(false)} alCambiar={refrescarDatos} />
        </>
      )}
    </div>
  )
}

/** La sucursal de pruebas ocupa lugar en el mural sólo si tiene cámaras. */
const enElMural = (s: SucursalUi[]) => s.filter((x) => x.camaras.length > 0 || !x.dePrueba)

function Chip({ puesto, alTocar, children }: { puesto: boolean; alTocar: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={puesto}
      onClick={alTocar}
      className={cn('h-7 shrink-0 rounded-md px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring', puesto ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
    >
      {children}
    </button>
  )
}

function PrimerosPasos() {
  return (
    <div className="px-3 pb-5 lg:px-6">
      <h1 className="text-lg font-semibold">Conectá las cámaras de cada local</h1>
      <p className="mt-1 max-w-[68ch] text-sm leading-relaxed text-pretty text-muted-foreground">
        Elegí una sucursal y seguí los pasos: vincular la tablet de la entrada (o una compu que quede prendida) y elegir las cámaras, que aparecen solas. Son unos diez minutos por local, y hay que hacerlo una sola vez.
      </p>
    </div>
  )
}

// ── El renglón de arriba: cómo está todo ────────────────────────────────────

function Resumen({
  sucursales,
  alAbrirCamara,
  grabacion,
  ahora,
  alAbrirGrabacion,
}: {
  sucursales: SucursalUi[]
  alAbrirCamara: (id: string) => void
  grabacion: DatosMonitoreo['grabacion']
  ahora: number
  alAbrirGrabacion: () => void
}) {
  const total = sucursales.reduce((n, s) => n + s.camaras.length, 0)
  /** Null = ese local todavía se está conectando por primera vez. */
  const [vivas, setVivas] = useState<Record<string, number | null>>({})
  const contar = useCallback((id: string, n: number | null) => setVivas((v) => (v[id] === n ? v : { ...v, [id]: n })), [])
  if (total === 0) return null
  const bien = sucursales.reduce((n, s) => n + (vivas[s.id] ?? 0), 0)
  // «0 de 8» en el primer segundo parece una falla.
  const abriendo = bien === 0 && sucursales.some((s) => (vivas[s.id] ?? null) === null)
  const mala = sucursales.flatMap((s) => s.camaras).find((c) => c.estado === 'sin_senal')
  // La grabación habla sólo si algo falla (y si no hay ya una cámara sin señal, que es lo primero).
  const problemaGrabacion = mala ? null : problemaDeGrabacion(sucursales, grabacion, ahora)
  return (
    <p className="min-w-0 truncate text-[13px] text-muted-foreground" aria-live="polite">
      {sucursales.map((s) => (
        <ContarVivas key={s.id} sucursal={s} alContar={contar} />
      ))}
      {abriendo ? (
        'Conectando…'
      ) : (
        <>
          <span className="text-foreground tabular-nums">{bien === total ? total : `${bien} de ${total}`}</span> {plural(total, 'cámara', 'cámaras')} en vivo
        </>
      )}
      {mala && (
        <button type="button" onClick={() => alAbrirCamara(mala.id)} className="ml-3 inline-flex items-center gap-1.5 rounded-sm text-amber-400 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <WifiOff className="size-3.5" aria-hidden />
          {mala.nombre} de {sucursales.find((s) => s.id === mala.sucursalId)?.nombre} sin señal
        </button>
      )}
      {problemaGrabacion && (
        <button type="button" onClick={alAbrirGrabacion} className="ml-3 inline-flex items-center gap-1.5 rounded-sm text-amber-400 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <CircleAlert className="size-3.5" aria-hidden />
          {problemaGrabacion}
        </button>
      )}
    </p>
  )
}

/** Lo primero que falla de la grabación, en pocas palabras. Null = todo bien (o no se graba). */
function problemaDeGrabacion(sucursales: SucursalUi[], g: DatosMonitoreo['grabacion'], ahora: number): string | null {
  if (!g) return null
  if (g.problemaDrive) return g.problemaDrive
  if (!g.graba) return null
  for (const s of sucursales) {
    if (s.camaras.length === 0) continue
    const e = estadoGrabacionLocal(
      {
        vinculado: s.puente?.vinculado === true,
        enLinea: s.puente?.enLinea === true,
        aparato: s.puente?.equipo.esTablet === false ? 'compu' : 'tablet',
        puente: s.puente?.grabacion ?? null,
        camaras: s.camaras.map((c) => ({ nombre: c.nombre, grabar: !g.sinGrabar.includes(c.id), grabando: s.puente?.grabacion?.grabando.includes(c.id) ?? false, enVivo: c.estado === 'en_vivo' })),
      },
      ahora,
    )
    // Una tablet desconectada ya se ve en el mural: acá se dice sólo lo de la grabación.
    if (e.tipo === 'falla' && s.puente?.enLinea) return `${s.nombre}: ${e.texto[0].toLowerCase()}${e.texto.slice(1)}`
  }
  return null
}

/** Cuenta las de un local con lo que dice su conexión. Sin dibujo: cada local tiene la suya. */
function ContarVivas({ sucursal, alContar }: { sucursal: SucursalUi; alContar: (id: string, n: number | null) => void }) {
  const conexion = useConexion(sucursal.id)
  const vinculada = sucursal.puente?.vinculado === true
  const enLinea = sucursal.puente?.enLinea === true
  useEffect(() => {
    if (!conexion || !vinculada) return alContar(sucursal.id, enLinea ? null : 0)
    const contar = () => {
      const f = conexion.leer()
      const camaras = [...f.camaras.values()]
      if (f.estado === 'conectado') return alContar(sucursal.id, camaras.filter((c) => c.conImagen && c.estado?.e !== 'sin_senal').length)
      // Las fotos valen mientras se arma el video y cuando el video no pasa.
      const conFoto = f.deAFotos || f.estado === 'conectando' ? camaras.filter((c) => c.foto > 0).length : 0
      alContar(sucursal.id, conFoto === 0 && enLinea && f.estado === 'conectando' ? null : conFoto)
    }
    contar()
    return conexion.suscribir(contar)
  }, [conexion, vinculada, enLinea, sucursal.id, alContar])
  return null
}

// ── Qué calidad hace falta de cada cámara ───────────────────────────────────

function useCalidades({ sucursales, sola, camaraAbierta, anchoCamara, celular }: { sucursales: SucursalUi[]; sola: string | null; camaraAbierta: string | null; anchoCamara: number; celular: boolean }): void {
  const version = useVersionConexiones()
  useEffect(() => {
    const g = gestorMonitoreo()
    const visibles = sucursales.filter((s) => !sola || s.id === sola)
    const cuantas = visibles.reduce((n, s) => n + s.camaras.length, 0)
    const grandes = !celular && cuantas <= 2 && anchoCamara * (window.devicePixelRatio || 1) >= PIXELES_PARA_NITIDA
    const orden = sucursales.flatMap((s) => s.camaras.map((c) => c.id))
    const puesto = camaraAbierta ? orden.indexOf(camaraAbierta) : -1
    // En el celular, con una agrandada, sólo las de al lado: deslizar es instantáneo.
    const vecinas = new Set([orden[(puesto + 1) % orden.length], orden[(puesto - 1 + orden.length) % orden.length]])
    for (const s of sucursales) {
      const conexion = g.local(s.id)
      if (!conexion) continue
      for (const c of s.camaras) {
        // La agrandada la maneja la escena.
        if (c.id === camaraAbierta) continue
        let q: Calidad | null = !sola || s.id === sola ? (grandes ? 'nitida' : 'fluida') : null
        if (camaraAbierta) q = celular && !vecinas.has(c.id) ? null : 'fluida'
        conexion.ver(c.id, q)
      }
    }
  }, [version, sucursales, sola, camaraAbierta, anchoCamara, celular])
}

// ── Pantalla completa ───────────────────────────────────────────────────────

/**
 * Se agranda el documento entero y el mural tapa al menú: si se agrandara sólo el
 * mural, los avisos y los paneles (que viven en el body) quedarían afuera.
 */
function usePantallaCompleta() {
  const [completa, setCompleta] = useState(false)
  const [posible, setPosible] = useState(false)
  useEffect(() => {
    const cambio = () => setCompleta(document.fullscreenElement !== null)
    const primero = setTimeout(() => setPosible(document.fullscreenEnabled === true), 0)
    document.addEventListener('fullscreenchange', cambio)
    return () => {
      clearTimeout(primero)
      document.removeEventListener('fullscreenchange', cambio)
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    }
  }, [])
  // Un monitor que queda mostrando las cámaras no se tiene que apagar solo.
  useEffect(() => {
    if (!completa || !('wakeLock' in navigator)) return
    let candado: WakeLockSentinel | null = null
    const pedir = () => {
      if (document.visibilityState === 'visible') navigator.wakeLock.request('screen').then((c) => (candado = c)).catch(() => {})
    }
    pedir()
    document.addEventListener('visibilitychange', pedir)
    return () => {
      document.removeEventListener('visibilitychange', pedir)
      candado?.release().catch(() => {})
    }
  }, [completa])
  return {
    completa,
    posible,
    alternar: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
  }
}
