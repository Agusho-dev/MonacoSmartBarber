// =============================================================================
// Girar una cámara.
//
// El navegador manda «moviéndome hacia acá» muchas veces por segundo mientras
// alguien aprieta. A la cámara le llega lo justo: un movimiento continuo cuando
// cambia la dirección y un freno al soltar.
//
// Hombre muerto: si el navegador deja de hablar (se cortó, se cerró), la cámara
// frena sola. Nunca queda girando.
//
// No todos los firmwares de la familia aceptan el movimiento continuo. Si esta
// cámara dice que no, se gira de a pasos cortos, y se recuerda.
// =============================================================================

import { ErrorOnvif, bloques, texto, type ClienteOnvif } from './onvif.mts'
import type { PosicionGuardada } from '../../src/lib/monitoreo/protocolo.ts'

export interface ResultadoGiro { ok: boolean; motivo?: 'sin_giro' | 'credenciales' | 'sin_respuesta' }

const HOMBRE_MUERTO_MS = 900
/** Algunas cortan solas un movimiento largo: se renueva. */
const RENOVAR_MS = 2500
/** Cada cuánto va un paso cuando no hay movimiento continuo, y de qué tamaño. */
const PASO_MS = 380
const PASO_PAN = 0.09
const PASO_TILT = 0.16

type Modo = 'continuo' | 'pasos' | 'ninguno'

export class Giro {
  disponible = false
  invertirX = false
  invertirY = false
  private cliente: ClienteOnvif | null = null
  private perfil: string | null = null
  private preparando: Promise<void> | null = null
  private modo: Modo = 'continuo'
  private deseado: { x: number; y: number } | null = null
  private actual: { x: number; y: number } | null = null
  private ultimoEnvio = 0
  private muerto: NodeJS.Timeout | null = null
  private trabajando: Promise<ResultadoGiro> | null = null
  private version = 0
  private readonly alCambiar: () => void

  constructor(alCambiar: () => void) {
    this.alCambiar = alCambiar
  }

  /** La cámara es otra o cambió de dirección: se vuelve a averiguar todo. */
  conectar(cliente: ClienteOnvif | null): void {
    this.version++
    this.cliente = cliente
    this.perfil = null
    this.preparando = null
    this.modo = 'continuo'
    this.deseado = null
    this.actual = null
    if (this.disponible) {
      this.disponible = false
      this.alCambiar()
    }
    // Sin esperar a que alguien lo use: el botón tiene que saber si va.
    if (cliente) void this.preparar().catch(() => {})
  }

  /** Reintenta averiguar si se puede girar (la cámara volvió). */
  revisar(): void {
    if (this.cliente && !this.disponible && !this.preparando) void this.preparar().catch(() => {})
  }

  private preparar(): Promise<void> {
    if (this.perfil) return Promise.resolve()
    const cliente = this.cliente
    if (!cliente) return Promise.reject(new ErrorOnvif('no_soporta', 'Sin ONVIF.'))
    const version = this.version
    this.preparando ??= (async () => {
      const perfiles = await cliente.perfiles()
      if (version !== this.version) return
      const p = perfiles.find((x) => x.conGiro)
      if (!p) throw new ErrorOnvif('no_soporta', 'La cámara no se puede girar.')
      this.perfil = p.token
      this.disponible = true
      this.alCambiar()
    })().finally(() => {
      if (version === this.version) this.preparando = null
    })
    return this.preparando
  }

  /** Velocidad de −1 a 1 en cada eje (derecha y arriba son positivos). */
  mover(x: number, y: number): Promise<ResultadoGiro> {
    this.deseado = { x: this.invertirX ? -x : x, y: this.invertirY ? -y : y }
    if (this.muerto) clearTimeout(this.muerto)
    this.muerto = setTimeout(() => this.parar(), HOMBRE_MUERTO_MS)
    return this.trabajar()
  }

  parar(): void {
    if (this.muerto) clearTimeout(this.muerto)
    this.muerto = null
    this.deseado = null
    void this.trabajar()
  }

  /** Un movimiento corto y medido (las flechas del teclado, un toque). */
  async paso(x: number, y: number): Promise<ResultadoGiro> {
    const sx = this.invertirX ? -x : x
    const sy = this.invertirY ? -y : y
    return this.intentar(async () => {
      await this.preparar()
      if (this.modo !== 'ninguno') {
        try {
          return await this.relativo(sx * PASO_PAN, sy * PASO_TILT)
        } catch (e) {
          if (!(e instanceof ErrorOnvif) || e.codigo !== 'no_soporta') throw e
        }
      }
      // Sin movimiento relativo: un movimiento continuo muy corto.
      await this.continuo(sx * 0.6, sy * 0.6)
      await new Promise((r) => setTimeout(r, 260))
      await this.frenar()
    })
  }

  async posiciones(): Promise<PosicionGuardada[]> {
    await this.preparar()
    const xml = await this.cliente!.giro(this.perfil!, 'GetPresets', '')
    return bloques(xml, 'Preset')
      .map((b, i) => ({ id: b.atributos.token ?? '', nombre: texto(b.interior, 'Name') || `Posición ${i + 1}` }))
      .filter((p) => p.id)
      .slice(0, 12)
  }

  irA(token: string): Promise<ResultadoGiro> {
    return this.intentar(async () => {
      await this.preparar()
      await this.cliente!.giro(this.perfil!, 'GotoPreset', `<tptz:PresetToken>${escaparToken(token)}</tptz:PresetToken>`)
    })
  }

  guardar(nombre: string): Promise<ResultadoGiro> {
    return this.intentar(async () => {
      await this.preparar()
      await this.cliente!.giro(this.perfil!, 'SetPreset', `<tptz:PresetName>${escaparToken(nombre)}</tptz:PresetName>`)
    })
  }

  olvidar(token: string): Promise<ResultadoGiro> {
    return this.intentar(async () => {
      await this.preparar()
      await this.cliente!.giro(this.perfil!, 'RemovePreset', `<tptz:PresetToken>${escaparToken(token)}</tptz:PresetToken>`)
    })
  }

  destruir(): void {
    if (this.deseado || this.actual) this.parar()
    if (this.muerto) clearTimeout(this.muerto)
    this.version++
    this.cliente = null
  }

  // ── El bucle: un pedido por vez, siempre hacia lo último que se quiso ──────

  private trabajar(): Promise<ResultadoGiro> {
    this.trabajando ??= this.intentar(() => this.bucle()).finally(() => {
      this.trabajando = null
      // Pudo cambiar lo que se quiere justo al terminar.
      if (this.faltaAlgo()) void this.trabajar()
    })
    return this.trabajando
  }

  private faltaAlgo(): boolean {
    if (this.modo === 'ninguno') return false
    if (!this.deseado) return this.actual !== null
    return this.modo === 'pasos' || !this.actual || Math.abs(this.deseado.x - this.actual.x) > 0.06 || Math.abs(this.deseado.y - this.actual.y) > 0.06
  }

  private async bucle(): Promise<void> {
    await this.preparar()
    while (this.faltaAlgo() || (this.deseado && performance.now() - this.ultimoEnvio > RENOVAR_MS)) {
      const d = this.deseado
      if (!d) {
        this.actual = null
        await this.frenar()
        continue
      }
      if (this.modo === 'continuo') {
        try {
          await this.continuo(d.x, d.y)
          this.actual = { ...d }
          this.ultimoEnvio = performance.now()
          continue
        } catch (e) {
          if (!(e instanceof ErrorOnvif) || e.codigo !== 'no_soporta') throw e
          this.modo = 'pasos'
        }
      }
      const desde = performance.now()
      await this.relativo(d.x * PASO_PAN, d.y * PASO_TILT)
      await new Promise((r) => setTimeout(r, Math.max(0, PASO_MS - (performance.now() - desde))))
    }
  }

  private async intentar(f: () => Promise<void>): Promise<ResultadoGiro> {
    try {
      await f()
      return { ok: true }
    } catch (e) {
      this.deseado = null
      this.actual = null
      const codigo = e instanceof ErrorOnvif ? e.codigo : 'sin_respuesta'
      if (codigo === 'no_soporta') {
        this.modo = 'ninguno'
        if (this.disponible) {
          this.disponible = false
          this.alCambiar()
        }
        return { ok: false, motivo: 'sin_giro' }
      }
      return { ok: false, motivo: codigo === 'credenciales' ? 'credenciales' : 'sin_respuesta' }
    }
  }

  private async continuo(x: number, y: number): Promise<void> {
    await this.cliente!.giro(this.perfil!, 'ContinuousMove', `<tptz:Velocity><tt:PanTilt x="${x.toFixed(3)}" y="${y.toFixed(3)}"/></tptz:Velocity>`)
  }

  private async relativo(x: number, y: number): Promise<void> {
    await this.cliente!.giro(this.perfil!, 'RelativeMove', `<tptz:Translation><tt:PanTilt x="${x.toFixed(3)}" y="${y.toFixed(3)}"/></tptz:Translation>`)
  }

  /** El freno se insiste: es el único pedido que no puede perderse. */
  private async frenar(): Promise<void> {
    if (this.modo === 'pasos') return
    for (let i = 0; ; i++) {
      try {
        await this.cliente!.giro(this.perfil!, 'Stop', '<tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>false</tptz:Zoom>')
        return
      } catch (e) {
        if (i >= 2) throw e
        await new Promise((r) => setTimeout(r, 150))
      }
    }
  }
}

const escaparToken = (t: string) => t.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)
