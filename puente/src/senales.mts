// =============================================================================
// El oído del puente: Supabase Realtime.
//
// Está siempre unido a su buzón y, mientras alguien mira, al tópico de esa
// sesión. Es una conexión que sale desde el local hacia internet: por eso no hay
// que abrir ningún puerto en el router.
//
// La conexión puede quedar «abierta» y muerta (el router la olvidó, la compu
// durmió). Por eso el puente se manda un eco a sí mismo cada minuto: si no
// vuelve, rehace todo. Sin eso, la sucursal parecería conectada y nadie podría
// mirar.
// =============================================================================

import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js'
import { abrirOrden, topicoBuzon, type Orden } from '../../src/lib/monitoreo/firma.ts'
import type { DatosRealtime } from './panel.mts'
import { log } from './registro.mts'

const ECO_CADA_MS = 60_000
const ECO_ESPERA_MS = 12_000
/** Sin el buzón unido por este tiempo, se rehace la conexión entera. */
const SIN_BUZON_MS = 35_000

/** El evento de lo que manda el navegador y el de lo que manda el puente. */
export const EVENTO_VISOR = 'v'
export const EVENTO_PUENTE = 'p'

export interface Entrada {
  mandar: (m: unknown) => void
  salir: () => void
}

interface Topico { alMensaje: (m: unknown) => void; alUnirse: () => void; canal: RealtimeChannel | null }

export class Senales {
  unido = false
  private readonly datos: DatosRealtime
  private readonly secreto: string
  private readonly ahora: () => number
  private readonly alOrden: (o: Orden) => void
  private cliente: RealtimeClient | null = null
  private buzon: RealtimeChannel | null = null
  private readonly topicos = new Map<string, Topico>()
  private readonly vistas = new Map<string, number>()
  private sinBuzonDesde = performance.now()
  private ecoPendiente: string | null = null
  private ecosPerdidos = 0
  private proximoEco = 0
  private rehechas = 0
  private reloj: NodeJS.Timeout | null = null
  private cerrada = false

  constructor(op: { datos: DatosRealtime; secreto: string; ahora: () => number; alOrden: (o: Orden) => void }) {
    this.datos = op.datos
    this.secreto = op.secreto
    this.ahora = op.ahora
    this.alOrden = op.alOrden
  }

  conectar(): void {
    this.armar()
    this.reloj = setInterval(() => this.vigilar(), 5000)
  }

  cerrar(): void {
    this.cerrada = true
    if (this.reloj) clearInterval(this.reloj)
    this.topicos.clear()
    this.desarmar()
  }

  entrar(topico: string, alMensaje: (m: unknown) => void, alUnirse: () => void): Entrada {
    const t: Topico = { alMensaje, alUnirse, canal: null }
    this.topicos.set(topico, t)
    this.unir(topico, t)
    return {
      mandar: (m) => {
        const c = t.canal
        if (c && c.state === 'joined' && this.cliente?.isConnected()) void c.send({ type: 'broadcast', event: EVENTO_PUENTE, payload: m as Record<string, unknown> })
      },
      salir: () => {
        if (this.topicos.get(topico) !== t) return
        this.topicos.delete(topico)
        const c = t.canal
        t.canal = null
        if (c) void this.cliente?.removeChannel(c)
      },
    }
  }

  // ── Conexión ──────────────────────────────────────────────────────────────

  private armar(): void {
    const cliente = new RealtimeClient(`${this.datos.url.replace(/^http/, 'ws')}/realtime/v1`, {
      params: { apikey: this.datos.clave },
      heartbeatIntervalMs: 20_000,
      reconnectAfterMs: (n: number) => [1000, 2000, 5000, 10_000][n - 1] ?? 15_000,
    })
    this.cliente = cliente
    this.ecoPendiente = null
    const buzon = cliente.channel(topicoBuzon(this.secreto), { config: { broadcast: { self: true, ack: false } } })
    this.buzon = buzon
    buzon.on('broadcast', { event: 'orden' }, (m: { payload?: unknown }) => this.llegoOrden(m.payload))
    buzon.on('broadcast', { event: 'eco' }, (m: { payload?: { i?: string } }) => {
      if (m.payload?.i === this.ecoPendiente) {
        this.ecoPendiente = null
        this.ecosPerdidos = 0
      }
    })
    buzon.subscribe((estado, e) => {
      if (this.cerrada || this.buzon !== buzon) return
      const antes = this.unido
      this.unido = estado === 'SUBSCRIBED'
      if (this.unido) {
        this.rehechas = 0
        this.proximoEco = performance.now() + ECO_CADA_MS
        if (!antes) log('Conectado: ya se puede mirar desde el panel.')
      } else {
        if (antes) {
          this.sinBuzonDesde = performance.now()
          log('Se cortó la conexión con el panel; vuelve sola.', e?.message ?? '')
        }
      }
    })
    for (const [nombre, t] of this.topicos) this.unir(nombre, t)
  }

  private desarmar(): void {
    const c = this.cliente
    this.cliente = null
    this.buzon = null
    this.unido = false
    for (const t of this.topicos.values()) t.canal = null
    if (!c) return
    void c.removeAllChannels().catch(() => {})
    void c.disconnect()
  }

  private unir(nombre: string, t: Topico): void {
    if (!this.cliente) return
    const canal = this.cliente.channel(nombre, { config: { broadcast: { self: false, ack: false } } })
    t.canal = canal
    canal.on('broadcast', { event: EVENTO_VISOR }, (m: { payload?: unknown }) => {
      if (t.canal === canal) t.alMensaje(m.payload)
    })
    canal.subscribe((estado) => {
      if (estado === 'SUBSCRIBED' && t.canal === canal) t.alUnirse()
    })
  }

  private llegoOrden(v: unknown): void {
    const r = abrirOrden(v, this.secreto, this.ahora())
    if (!r || this.vistas.has(r.i)) return
    this.vistas.set(r.i, performance.now())
    this.alOrden(r.orden)
  }

  private vigilar(): void {
    const t = performance.now()
    for (const [i, cuando] of this.vistas) if (t - cuando > 180_000) this.vistas.delete(i)

    // Cada vez que no alcanza con esperar, se espera un poco más antes de rehacer.
    const paciencia = SIN_BUZON_MS * Math.min(4, 1 + this.rehechas)
    const zombi = this.ecosPerdidos >= 2
    if (zombi || (!this.unido && t - this.sinBuzonDesde > paciencia)) {
      if (zombi) log('La conexión con el panel quedó muda; la rehago.')
      this.rehechas++
      this.ecosPerdidos = 0
      this.sinBuzonDesde = t
      this.desarmar()
      this.armar()
      return
    }
    if (this.unido && t > this.proximoEco && this.buzon) {
      this.proximoEco = t + ECO_CADA_MS
      const i = Math.random().toString(36).slice(2)
      this.ecoPendiente = i
      void this.buzon.send({ type: 'broadcast', event: 'eco', payload: { i } })
      setTimeout(() => {
        if (this.ecoPendiente !== i) return
        this.ecosPerdidos++
        // El segundo intento, enseguida: un eco solo se puede perder.
        this.proximoEco = 0
      }, ECO_ESPERA_MS).unref()
    }
  }
}
