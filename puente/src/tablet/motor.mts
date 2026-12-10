// =============================================================================
// El motor de la tablet: el mismo puente de las compus, adentro de una página que la
// app mantiene abierta de fondo (android/…/Motor.java). No tiene nada para ver.
//
// Se actualiza solo: cuando el panel publica otra versión y nadie está mirando, la
// página se recarga. La app de Android casi nunca cambia.
// =============================================================================

import { Puente } from '../puente.mts'
import { AlmacenEnPagina } from './almacen.mts'
import { vincular, type Credencial } from '../panel.mts'
import { VERSION } from '../version.mts'
import { aparato, alLlegar, esperarCanal, pedir, type Hola } from './canal.mts'
import { log } from './registro.mts'

interface Guardado extends Credencial { sucursal: string; organizacion: string }

/** Lo que la pantalla de la app muestra. */
export interface EstadoDeTablet {
  t: 'estado'
  /** Una línea, para el aviso fijo de Android. */
  resumen: string
  fase: 'sin_vincular' | 'vinculando' | 'vinculada'
  error: string | null
  organizacion: string
  sucursal: string
  desvinculada: boolean
  conectada: boolean
  mirando: number
  camaras: { nombre: string; estado: string; motivo: string | null }[]
  version: string
  /** Si fuera true, Android la estaría frenando. */
  escondida: boolean
}

const DIA_MS = 24 * 3600_000

// Si la página bloquea una conexión (la regla de connect-src de tablet.html), que
// quede escrito: si no, una subida bloqueada se ve como «sin internet».
document.addEventListener('securitypolicyviolation', (e) => log(`La página bloqueó una conexión a ${e.blockedURI} (${e.violatedDirective}).`))

/** Lo más que se trabó esta página desde el último latido (ms): si es mucho, la tablet no da abasto. */
let traba = 0
let pulso = performance.now()
setInterval(() => {
  const t = performance.now()
  traba = Math.max(traba, t - pulso - 200)
  pulso = t
}, 200)

/** Para saber desde lejos qué pasa en esta tablet. Queda en la base, en `monitoreo_puentes.equipo`. */
function salud(): string {
  const s = { visible: document.visibilityState === 'visible', traba: Math.round(traba), huecos: [...(puente?.camaras.values() ?? [])].map((c) => c.fluida.peorHueco()), miran: puente?.saludes.slice(0, 4) ?? [] }
  traba = 0
  return JSON.stringify(s)
}

let guardado: Guardado | null = null
let puente: Puente | null = null
let vinculando = false
let error: string | null = null
let ultimo = ''

function resumir(e: Omit<EstadoDeTablet, 't' | 'resumen'>): string {
  if (e.fase !== 'vinculada') return e.fase === 'vinculando' ? 'Conectando…' : 'Falta vincular esta tablet'
  if (e.desvinculada) return 'El panel ya no la reconoce: tocá para vincularla'
  if (!e.conectada) return `${e.sucursal}: sin conexión con el panel, vuelve sola`
  const n = e.camaras.length
  const vivas = e.camaras.filter((c) => c.estado === 'en_vivo').length
  if (n === 0) return `${e.sucursal}: lista, faltan las cámaras`
  return `${e.sucursal}: ${vivas === n ? n : `${vivas} de ${n}`} ${n === 1 ? 'cámara' : 'cámaras'} en vivo`
}

function contar(): void {
  const s = puente?.situacion
  const e = {
    fase: vinculando ? ('vinculando' as const) : guardado ? ('vinculada' as const) : ('sin_vincular' as const),
    error,
    organizacion: s?.organizacion || guardado?.organizacion || '',
    sucursal: s?.sucursal || guardado?.sucursal || '',
    desvinculada: s?.desvinculado ?? false,
    conectada: s?.conectado ?? false,
    mirando: s?.mirando ?? 0,
    camaras: s?.camaras ?? [],
    version: VERSION,
    escondida: document.visibilityState !== 'visible',
  }
  const m: EstadoDeTablet = { t: 'estado', resumen: resumir(e), ...e }
  const texto = JSON.stringify(m)
  if (texto === ultimo) return
  ultimo = texto
  pedir(m)
}

function arrancar(): void {
  if (!guardado) return
  puente = new Puente({
    servidor: location.origin,
    credencial: guardado,
    alLatir: contar,
    almacen: new AlmacenEnPagina(),
    topeGrabacion: 3 * 1024 ** 3,
    masDelEquipo: () => ({ app: aparato.app, bateria: aparato.exceptuada ? 'libre' : 'limitada', salud: salud() }),
    alActualizar: async (p) => {
      log(`Hay otra versión (${p.version}): se recarga.`)
      location.reload()
    },
  })
  puente.empezar()
}

async function conectar(codigo: string): Promise<void> {
  if (vinculando) return
  vinculando = true
  error = null
  contar()
  try {
    const r = await vincular(location.origin, codigo)
    await puente?.parar()
    puente = null
    guardado = { id: r.id, secreto: r.secreto, sucursal: r.sucursal, organizacion: r.organizacion }
    pedir({ t: 'guardar', config: JSON.stringify(guardado) })
    log(`Vinculada con ${r.organizacion} · ${r.sucursal}.`)
    arrancar()
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
    log('No se pudo vincular:', error)
  } finally {
    vinculando = false
    contar()
  }
}

async function desvincular(): Promise<void> {
  await puente?.parar()
  puente = null
  guardado = null
  pedir({ t: 'guardar', config: null })
  log('Se desvinculó desde la tablet.')
  contar()
}

async function empezar(): Promise<void> {
  // El canal llega con el primer mensaje de la app: quién es y qué había guardado.
  const hola = new Promise<Hola>((ok) => alLlegar('hola', (m) => ok(m as unknown as Hola)))
  await esperarCanal()
  const h = await hola
  Object.assign(aparato, { equipo: h.equipo, android: h.android, app: h.app, exceptuada: h.exceptuada !== false, red: h.red })
  log(`Motor ${VERSION} · app ${h.app} · ${h.equipo}, ${h.android}${document.visibilityState === 'visible' ? '' : ' · la página arrancó escondida'}`)
  try {
    const g = h.config ? (JSON.parse(h.config) as Guardado) : null
    guardado = g?.id && g.secreto ? g : null
  } catch {
    guardado = null
  }
  alLlegar('vincular', (m) => void conectar(String(m.codigo ?? '')))
  alLlegar('desvincular', () => void desvincular())
  alLlegar('red', () => puente?.latirPronto(1500))
  alLlegar('ajustes', (m) => {
    if (aparato.exceptuada === (m.exceptuada !== false)) return
    aparato.exceptuada = m.exceptuada !== false
    puente?.latirPronto(1500)
  })
  arrancar()
  contar()
  setInterval(contar, 2000)
  setInterval(() => pedir({ t: 'senal' }), 30_000)

  // Una vez por día, de madrugada y si nadie mira, empieza de cero: una página abierta
  // semanas junta cosas.
  const desde = Date.now()
  setInterval(() => {
    const hora = new Date().getHours()
    if (Date.now() - desde > DIA_MS * 0.8 && hora === 5 && (puente?.mirando ?? 0) === 0) location.reload()
  }, 10 * 60_000)
}

void empezar()
