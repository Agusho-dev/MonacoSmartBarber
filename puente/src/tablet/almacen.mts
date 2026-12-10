// =============================================================================
// En la tablet, los tramos esperan en la base del navegador (IndexedDB).
//
// Cada pedazo (~2 s de video, ver grabador.mts) es UN registro con sus cuadros
// y su índice juntos: si Android corta la página a la mitad, lo que quedó guardado
// está entero. Los cuadros van como Blob: Chrome los guarda en disco y, al subir,
// un Blob armado con los pedazos se lee de a partes sin pasar por la memoria.
// =============================================================================

import type { Almacen, MetaTramo } from '../almacen.mts'

const BASE = 'monaco-grabaciones'
const TRAMOS = 'tramos'
const TROZOS = 'trozos'

interface Trozo {
  id: string
  n: number
  datos: Blob
  indice: Uint8Array
  bytes: number
}

function pedido<T>(p: IDBRequest<T>): Promise<T> {
  return new Promise((ok, mal) => {
    p.onsuccess = () => ok(p.result)
    p.onerror = () => mal(p.error ?? new Error('IndexedDB'))
  })
}

function terminada(t: IDBTransaction): Promise<void> {
  return new Promise((ok, mal) => {
    t.oncomplete = () => ok()
    t.onerror = () => mal(t.error ?? new Error('IndexedDB'))
    t.onabort = () => mal(t.error ?? new Error('IndexedDB: transacción abortada'))
  })
}

const rango = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])

export class AlmacenEnPagina implements Almacen {
  private base: Promise<IDBDatabase> | null = null
  /** El próximo número de pedazo de cada tramo abierto. */
  private readonly proximo = new Map<string, number>()
  /** Los pedazos del tramo que se está subiendo, ya juntos. */
  private juntos: { id: string; blob: Blob } | null = null

  private abrir(): Promise<IDBDatabase> {
    this.base ??= new Promise<IDBDatabase>((ok, mal) => {
      const p = indexedDB.open(BASE, 1)
      p.onupgradeneeded = () => {
        const db = p.result
        if (!db.objectStoreNames.contains(TRAMOS)) db.createObjectStore(TRAMOS, { keyPath: 'id' })
        if (!db.objectStoreNames.contains(TROZOS)) db.createObjectStore(TROZOS, { keyPath: ['id', 'n'] })
      }
      p.onsuccess = () => {
        const db = p.result
        // Otra versión de la página quiere cambiar la base: ésta la suelta.
        db.onversionchange = () => db.close()
        ok(db)
      }
      p.onerror = () => mal(p.error ?? new Error('No se pudo abrir IndexedDB'))
      p.onblocked = () => mal(new Error('IndexedDB bloqueada por otra pestaña'))
    }).catch((e: unknown) => {
      this.base = null
      throw e
    })
    // Que Android no la borre si se queda sin lugar (si lo permite).
    void navigator.storage?.persist?.().catch(() => false)
    return this.base
  }

  async listar(): Promise<MetaTramo[]> {
    const db = await this.abrir()
    return pedido(db.transaction(TRAMOS, 'readonly').objectStore(TRAMOS).getAll() as IDBRequest<MetaTramo[]>)
  }

  async crear(meta: MetaTramo): Promise<void> {
    this.proximo.set(meta.id, 0)
    await this.guardarMeta(meta)
  }

  async agregar(id: string, datos: Uint8Array, indice: Uint8Array): Promise<void> {
    const db = await this.abrir()
    let n = this.proximo.get(id)
    if (n === undefined) n = await pedido(db.transaction(TROZOS, 'readonly').objectStore(TROZOS).count(rango(id)))
    const t = db.transaction(TROZOS, 'readwrite')
    const trozo: Trozo = { id, n, datos: new Blob([datos as Uint8Array<ArrayBuffer>]), indice: indice.slice(), bytes: datos.length }
    t.objectStore(TROZOS).put(trozo)
    await terminada(t)
    this.proximo.set(id, n + 1)
  }

  async guardarMeta(meta: MetaTramo): Promise<void> {
    const db = await this.abrir()
    const t = db.transaction(TRAMOS, 'readwrite')
    t.objectStore(TRAMOS).put(meta)
    await terminada(t)
  }

  private async trozos(id: string): Promise<Trozo[]> {
    const db = await this.abrir()
    const lista = await pedido(db.transaction(TROZOS, 'readonly').objectStore(TROZOS).getAll(rango(id)) as IDBRequest<Trozo[]>)
    return lista.sort((a, b) => a.n - b.n)
  }

  async leerIndice(id: string): Promise<Uint8Array> {
    const lista = await this.trozos(id)
    const total = lista.reduce((s, t) => s + t.indice.length, 0)
    const b = new Uint8Array(total)
    let o = 0
    for (const t of lista) {
      b.set(t.indice, o)
      o += t.indice.length
    }
    return b
  }

  async tamanoDatos(id: string): Promise<number> {
    return (await this.trozos(id)).reduce((s, t) => s + t.bytes, 0)
  }

  async leerDatos(id: string, desde: number, hasta: number): Promise<Blob> {
    if (this.juntos?.id !== id) this.juntos = { id, blob: new Blob((await this.trozos(id)).map((t) => t.datos)) }
    if (hasta > this.juntos.blob.size) throw new Error(`faltan datos del tramo ${id}`)
    return this.juntos.blob.slice(desde, hasta)
  }

  async borrar(id: string): Promise<void> {
    const db = await this.abrir()
    const t = db.transaction([TRAMOS, TROZOS], 'readwrite')
    t.objectStore(TRAMOS).delete(id)
    t.objectStore(TROZOS).delete(rango(id))
    await terminada(t)
    this.proximo.delete(id)
    if (this.juntos?.id === id) this.juntos = null
  }

  async libre(): Promise<number | null> {
    try {
      const e = await navigator.storage?.estimate?.()
      return e?.quota !== undefined && e.usage !== undefined ? Math.max(0, e.quota - e.usage) : null
    } catch {
      return null
    }
  }
}
