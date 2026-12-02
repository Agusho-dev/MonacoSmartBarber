// `node:http` en la tablet: un pedido POST a una cámara (ONVIF) sobre una conexión
// propia. La página no puede usar fetch para esto: es otra red y sin cifrar.
import { Buffer } from 'buffer'
import { Emisor } from './eventos.mts'
import { connect, type Socket } from './net.mts'

export class Agent {}

class Respuesta extends Emisor {
  readonly statusCode: number
  constructor(codigo: number) {
    super()
    this.statusCode = codigo
  }
  dar(d: Buffer): void {
    this.emitir('data', d)
  }
  terminar(): void {
    this.emitir('end')
  }
}

interface Opciones { method: string; headers: Record<string, string | number>; timeout?: number }

class Pedido extends Emisor {
  private readonly s: Socket
  private readonly url: URL
  private readonly op: Opciones
  private readonly alContestar: (r: Respuesta) => void
  private pendiente = Buffer.alloc(0)
  private hecho = false

  constructor(url: URL, op: Opciones, alContestar: (r: Respuesta) => void) {
    super()
    this.url = url
    this.op = op
    this.alContestar = alContestar
    this.s = connect({ host: url.hostname, port: Number(url.port || 80) })
    if (op.timeout) this.s.setTimeout(op.timeout, () => this.emitir('timeout'))
    this.s.on('data', (d: Buffer) => {
      this.pendiente = Buffer.concat([this.pendiente, d])
      this.leer(false)
    })
    this.s.on('error', (e: Error) => this.fallar(e))
    this.s.on('close', () => {
      if (!this.leer(true)) this.fallar(new Error('La cámara cerró la conexión.'))
    })
  }

  end(cuerpo: string): void {
    const u = this.url
    const cabeceras = { Host: u.host, Connection: 'close', ...this.op.headers }
    const texto = `${this.op.method} ${u.pathname}${u.search} HTTP/1.1\r\n${Object.entries(cabeceras).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n${cuerpo}`
    this.s.once('connect', () => void this.s.write(texto))
  }

  destroy(e: Error): void {
    this.s.destroy()
    this.fallar(e)
  }

  private fallar(e: Error): void {
    if (this.hecho) return
    this.hecho = true
    this.emitir('error', e)
  }

  /** ¿Ya está entera? Con largo, en pedazos o hasta que cierre. */
  private leer(cerro: boolean): boolean {
    if (this.hecho) return true
    const b = this.pendiente
    const fin = b.indexOf('\r\n\r\n')
    if (fin < 0) return false
    const cabecera = b.subarray(0, fin).toString('latin1')
    const codigo = Number(/^HTTP\/1\.\d (\d{3})/.exec(cabecera)?.[1] ?? 0)
    if (codigo === 100) {
      this.pendiente = b.subarray(fin + 4)
      return this.leer(cerro)
    }
    const resto = b.subarray(fin + 4)
    const largo = /\r\ncontent-length:\s*(\d+)/i.exec(cabecera)?.[1]
    let cuerpo: Buffer | null = null
    if (/\r\ntransfer-encoding:[^\r]*chunked/i.test(cabecera)) cuerpo = juntarPedazos(resto)
    else if (largo !== undefined) cuerpo = resto.length >= Number(largo) ? resto.subarray(0, Number(largo)) : null
    else if (cerro) cuerpo = resto
    if (!cuerpo) return false
    this.hecho = true
    const r = new Respuesta(codigo)
    this.alContestar(r)
    if (cuerpo.length) r.dar(cuerpo)
    r.terminar()
    this.s.destroy()
    return true
  }
}

/** Null si todavía falta. */
export function juntarPedazos(b: Buffer): Buffer | null {
  const partes: Buffer[] = []
  let o = 0
  for (;;) {
    const fin = b.indexOf('\r\n', o)
    if (fin < 0) return null
    const n = parseInt(b.subarray(o, fin).toString('latin1'), 16)
    if (!Number.isFinite(n)) return Buffer.concat(partes)
    if (n === 0) return Buffer.concat(partes)
    if (b.length < fin + 2 + n + 2) return null
    partes.push(b.subarray(fin + 2, fin + 2 + n))
    o = fin + 2 + n + 2
  }
}

export const request = (url: URL, op: Opciones, f: (r: Respuesta) => void): Pedido => new Pedido(url, op, f)
export default { Agent, request }
