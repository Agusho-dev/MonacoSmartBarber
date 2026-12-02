// `node:crypto` en la tablet, lo que usa el puente: Digest (MD5 y SHA-256), WS-Security
// (SHA-1) y la firma de las órdenes (HMAC). Sincrónico, como el de Node.
import { Buffer } from 'buffer'
import { hmac } from '@noble/hashes/hmac'
import { md5, sha1 } from '@noble/hashes/legacy'
import { sha256 } from '@noble/hashes/sha2'

const ALGORITMOS = { md5, sha1, sha256 } as const
type Dato = string | Uint8Array
const bytes = (d: Dato): Uint8Array => (typeof d === 'string' ? Buffer.from(d, 'utf8') : d)

class Cuenta {
  private readonly h: { update: (d: Uint8Array) => unknown; digest: () => Uint8Array }
  constructor(h: Cuenta['h']) {
    this.h = h
  }
  update(d: Dato): this {
    this.h.update(bytes(d))
    return this
  }
  digest(): Buffer
  digest(formato: 'hex' | 'base64' | 'base64url'): string
  digest(formato?: 'hex' | 'base64' | 'base64url'): Buffer | string {
    const b = Buffer.from(this.h.digest())
    if (!formato) return b
    return formato === 'base64url' ? b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : b.toString(formato)
  }
}

const elegir = (nombre: string) => {
  const a = ALGORITMOS[nombre.toLowerCase().replace('-', '') as keyof typeof ALGORITMOS]
  if (!a) throw new Error(`Sin ${nombre}`)
  return a
}

export const createHash = (nombre: string): Cuenta => new Cuenta(elegir(nombre).create())
export const createHmac = (nombre: string, clave: Dato): Cuenta => new Cuenta(hmac.create(elegir(nombre), bytes(clave)))
export const randomBytes = (n: number): Buffer => Buffer.from(crypto.getRandomValues(new Uint8Array(n)))

export function randomUUID(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new Error('Largos distintos')
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]
  return d === 0
}
