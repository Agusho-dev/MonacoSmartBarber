// Lo justo de EventEmitter para los sockets de la tablet.
type Oyente = (...a: never[]) => void

export class Emisor {
  private oyentes = new Map<string, { f: Oyente; una: boolean }[]>()

  on(evento: string, f: Oyente): this {
    this.oyentes.set(evento, [...(this.oyentes.get(evento) ?? []), { f, una: false }])
    return this
  }

  once(evento: string, f: Oyente): this {
    this.oyentes.set(evento, [...(this.oyentes.get(evento) ?? []), { f, una: true }])
    return this
  }

  removeAllListeners(): this {
    this.oyentes.clear()
    return this
  }

  protected emitir(evento: string, ...a: unknown[]): void {
    const l = this.oyentes.get(evento)
    if (!l) return
    if (l.some((o) => o.una)) this.oyentes.set(evento, l.filter((o) => !o.una))
    for (const o of l) (o.f as (...x: unknown[]) => void)(...a)
  }
}
