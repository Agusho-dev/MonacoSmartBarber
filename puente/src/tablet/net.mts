// `node:net` en la tablet: las conexiones las abre la app (android/…/Red.java).
import { Buffer } from 'buffer'
import { aTexto, pedir, soltarNumero, tomarNumero } from './canal.mts'
import { Emisor } from './eventos.mts'

const error = (codigo: string) => Object.assign(new Error(codigo), { code: codigo })

export class Socket extends Emisor {
  destroyed = false
  private readonly id: number
  private conectado = false
  private reloj: ReturnType<typeof setTimeout> | null = null
  private inactividad: { ms: number; f: () => void } | null = null

  constructor(op: { host: string; port: number }) {
    super()
    this.id = tomarNumero({ datos: (d) => this.llego(d), aviso: (m) => this.aviso(m.t, m.codigo as string | undefined) })
    pedir({ t: 'abrir', id: this.id, host: op.host, puerto: op.port, espera: 8000 })
  }

  setNoDelay(): this {
    return this
  }
  setKeepAlive(): this {
    return this
  }

  setTimeout(ms: number, f: () => void): this {
    this.inactividad = { ms, f }
    this.contar()
    return this
  }

  write(d: string | Uint8Array): boolean {
    if (this.destroyed) return false
    pedir({ t: 'escribir', id: this.id, d: aTexto(d) })
    return true
  }

  /** Quien la usa la destruye enseguida después. */
  end(): this {
    return this
  }

  destroy(e?: Error): this {
    if (this.destroyed) return this
    this.terminar()
    pedir({ t: 'cerrar', id: this.id })
    queueMicrotask(() => {
      if (e) this.emitir('error', e)
      this.emitir('close')
    })
    return this
  }

  private llego(d: Buffer): void {
    if (this.destroyed) return
    this.contar()
    this.emitir('data', d)
  }

  private aviso(t: string, codigo?: string): void {
    if (this.destroyed) return
    if (t === 'conectado') {
      this.conectado = true
      this.contar()
      this.emitir('connect')
      return
    }
    this.terminar()
    if (t === 'error' || codigo) this.emitir('error', error(codigo ?? 'ECONNRESET'))
    else if (this.conectado) this.emitir('end')
    this.emitir('close')
  }

  private terminar(): void {
    this.destroyed = true
    if (this.reloj) clearTimeout(this.reloj)
    soltarNumero(this.id)
  }

  private contar(): void {
    if (this.reloj) clearTimeout(this.reloj)
    const i = this.inactividad
    this.reloj = i && !this.destroyed ? setTimeout(() => !this.destroyed && i.f(), i.ms) : null
  }
}

export const connect = (op: { host: string; port: number }): Socket => new Socket(op)
export default { connect, Socket }
