// `node:dgram` en la tablet, para preguntarle a la red qué cámaras hay.
import { aBytes, aTexto, pedir, soltarNumero, tomarNumero } from './canal.mts'
import { Emisor } from './eventos.mts'

export class Socket extends Emisor {
  private readonly id: number
  private listo = false
  private abierto = false
  private cerrado = false
  private cola: (() => void)[] = []
  private alUnirse: (() => void) | null = null

  constructor() {
    super()
    this.id = tomarNumero({
      aviso: (m) => {
        if (m.t === 'udp') return this.emitir('message', aBytes(m.d as string), { address: m.host as string, port: m.puerto as number })
        if (m.t === 'udp_error') return this.emitir('error', new Error(String(m.codigo)))
        if (m.t !== 'udp_listo') return
        this.listo = true
        this.alUnirse?.()
        for (const f of this.cola.splice(0)) f()
      },
    })
  }

  bind(_puerto: number, desde: string, alUnirse?: () => void): this {
    this.alUnirse = alUnirse ?? null
    this.abrir(desde)
    return this
  }

  // La app ya sale por la placa de la dirección con que se unió, con alcance 2.
  setMulticastInterface(): void {}
  setMulticastTTL(): void {}

  send(d: Uint8Array, puerto: number, host: string, f?: (e: Error | null) => void): void {
    if (this.cerrado) throw new Error('cerrado')
    this.abrir('')
    const mandar = () => {
      pedir({ t: 'udp_mandar', id: this.id, host, puerto, d: aTexto(d) })
      f?.(null)
    }
    if (this.listo) mandar()
    else this.cola.push(mandar)
  }

  close(): void {
    if (this.cerrado) return
    this.cerrado = true
    this.cola = []
    pedir({ t: 'udp_cerrar', id: this.id })
    soltarNumero(this.id)
  }

  private abrir(desde: string): void {
    if (this.abierto) return
    this.abierto = true
    pedir({ t: 'udp_abrir', id: this.id, desde })
  }
}

export const createSocket = (): Socket => new Socket()
export default { createSocket, Socket }
