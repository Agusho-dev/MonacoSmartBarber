// Lo que en Node está siempre y en una página no. Lo mete esbuild donde haga falta
// (inject, en armar.mjs).
import { Buffer } from 'buffer'

/** En Node, un reloj se puede marcar para que no mantenga vivo al programa (`unref`). */
class Reloj {
  private readonly id: number
  constructor(id: number) {
    this.id = id
  }
  unref(): this {
    return this
  }
  ref(): this {
    return this
  }
  // clearTimeout y clearInterval lo convierten a número solos.
  [Symbol.toPrimitive](): number {
    return this.id
  }
}

const relojDePagina = globalThis.setTimeout.bind(globalThis) as (f: () => void, ms?: number) => number
const repetirDePagina = globalThis.setInterval.bind(globalThis) as (f: () => void, ms?: number) => number

const unaVez = (f: () => void, ms?: number): Reloj => new Reloj(relojDePagina(f, ms))
const cadaTanto = (f: () => void, ms?: number): Reloj => new Reloj(repetirDePagina(f, ms))

const proceso = {
  platform: 'android',
  arch: 'web',
  version: `Chrome ${/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? '?'}`,
  // Lo pone la tablet simulada de las pruebas. En una de verdad no hay nada.
  env: (globalThis as { __entorno?: Record<string, string | undefined> }).__entorno ?? {},
}

export { Buffer, unaVez as setTimeout, cadaTanto as setInterval, proceso as process }
