// =============================================================================
// Monitoreo: las señales por Supabase Realtime, en el tópico secreto que el
// servidor armó para esta sesión y este local.
//
// Sólo manda con el canal unido: el `send` de realtime-js, sin unir, cae a un
// POST por REST. Lo que se quiso mandar antes espera en una cola corta.
// =============================================================================

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'
import { leerSenalDelPuente, type SenalDelPuente, type SenalDelVisor } from '../protocolo'
import type { Transporte } from './conexion'

const EVENTO_VISOR = 'v'
const EVENTO_PUENTE = 'p'
const REUNIR_MS = [800, 2000, 5000, 10_000]
const VIEJO_MS = 8000

export class TransporteRealtime implements Transporte {
  alRecibir: ((m: SenalDelPuente) => void) | null = null
  private readonly supabase: SupabaseClient
  private readonly topico: string
  private canal: RealtimeChannel | null = null
  private unido = false
  private cola: { m: SenalDelVisor; t: number }[] = []
  private intento = 0
  private reloj: ReturnType<typeof setTimeout> | null = null
  private cerrado = false

  constructor(supabase: SupabaseClient, topico: string) {
    this.supabase = supabase
    this.topico = topico
    this.unir()
  }

  mandar = (m: SenalDelVisor): void => {
    if (this.cerrado) return
    if (this.unido && this.canal && this.supabase.realtime.isConnected()) {
      void this.canal.send({ type: 'broadcast', event: EVENTO_VISOR, payload: m as unknown as Record<string, unknown> })
      return
    }
    // De un intento viejo no sirve nada: al unirse sale sólo lo del último.
    if (m.t === 'oferta') this.cola = []
    if (m.t !== 'chau' && m.t !== 'fotos') this.cola.push({ m, t: performance.now() })
  }

  cerrar(): void {
    this.cerrado = true
    if (this.reloj) clearTimeout(this.reloj)
    const c = this.canal
    this.canal = null
    this.unido = false
    if (c) void this.supabase.removeChannel(c)
  }

  private unir(): void {
    if (this.cerrado) return
    const canal = this.supabase.channel(this.topico, { config: { broadcast: { self: false, ack: false } } })
    this.canal = canal
    canal.on('broadcast', { event: EVENTO_PUENTE }, (x: { payload?: unknown }) => {
      const m = this.canal === canal ? leerSenalDelPuente(x.payload) : null
      if (m) this.alRecibir?.(m)
    })
    canal.subscribe((estado) => {
      if (this.canal !== canal || this.cerrado) return
      this.unido = estado === 'SUBSCRIBED'
      if (this.unido) {
        this.intento = 0
        const pendiente = this.cola
        this.cola = []
        for (const { m, t } of pendiente) if (performance.now() - t < VIEJO_MS) this.mandar(m)
        // Puede estar atendiendo ya: que se anuncie.
        this.mandar({ t: 'hola' })
      } else if (estado === 'CLOSED') {
        // Lo cerró el servidor: realtime-js no vuelve a unirlo solo.
        this.canal = null
        this.reloj = setTimeout(() => this.unir(), REUNIR_MS[Math.min(this.intento++, REUNIR_MS.length - 1)])
      }
    })
  }
}
