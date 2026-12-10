// =============================================================================
// Dónde espera cada tramo de video hasta subir a Drive. En una compu, una
// carpeta; en la tablet, la base del navegador (src/tablet/almacen.mts). Los dos
// cumplen lo mismo:
//
//   - Se escribe SÓLO agregando al final. Un corte de luz deja, a lo sumo, el
//     último pedazo a medias, y ése se descarta al volver (el índice manda).
//   - Lo que se guarda de cada tramo: su ficha (MetaTramo), los cuadros tal como
//     van en el MP4 y el índice (9 bytes por cuadro, ver mp4.mts).
// =============================================================================

import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface MetaTramo {
  /** Lo inventa el puente: es también el id del renglón en el panel. */
  id: string
  camara: string
  /** El nombre de la cámara cuando se grabó. */
  nombre: string
  /** ms, hora del servidor. */
  empezo: number
  termino: number
  /** grabando = todavía abierto (o se cortó la luz con él abierto). */
  estado: 'grabando' | 'cerrado'
  cuadros: number
  /** Lo que ocupan los cuadros (sin la cabecera del MP4). */
  bytes: number
  ancho: number
  alto: number
  /** Los parámetros del video (base64), para la cabecera del MP4. */
  sps: string
  pps: string

  // ── La subida ──
  /** La dirección de Google para mandar los bytes de este archivo. Vale una semana. */
  sesion: string | null
  /** El largo del MP4 entero con que se abrió la sesión. */
  total: number
  /** Lo que Google ya confirmó. -1 = no se sabe: hay que preguntarle. */
  subido: number
  /** El id del archivo en Drive, cuando terminó de subir (falta avisarle al panel). */
  archivo: string | null
  intentos: number
  /** No reintentar antes de esto (Date.now()). */
  noAntesDe: number
}

export interface Almacen {
  /** Todos los tramos guardados: así se retoma después de un reinicio. */
  listar(): Promise<MetaTramo[]>
  crear(meta: MetaTramo): Promise<void>
  /** Agrega cuadros (como van en el MP4) y su índice. Las llamadas de un tramo van de a una. */
  agregar(id: string, datos: Uint8Array, indice: Uint8Array): Promise<void>
  guardarMeta(meta: MetaTramo): Promise<void>
  leerIndice(id: string): Promise<Uint8Array>
  /** Cuántos bytes de cuadros hay de verdad (pueden ser menos que los del índice si se cortó la luz). */
  tamanoDatos(id: string): Promise<number>
  /** Los bytes [desde, hasta) de los cuadros. */
  leerDatos(id: string, desde: number, hasta: number): Promise<Uint8Array | Blob>
  borrar(id: string): Promise<void>
  /** Cuánto lugar queda para guardar (bytes). Null = no se sabe. */
  libre(): Promise<number | null>
}

/** En una compu: tres archivos por tramo en <carpeta del puente>/grabaciones. */
export class AlmacenEnCarpeta implements Almacen {
  private readonly carpeta: string
  private hecha = false

  constructor(carpeta: string) {
    this.carpeta = carpeta
  }

  private ruta(id: string, extension: 'json' | 'datos' | 'indice'): string {
    // El id lo inventa el puente, pero igual: nada de rutas raras.
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`id de tramo raro: ${id}`)
    return join(this.carpeta, `${id}.${extension}`)
  }

  private async crearCarpeta(): Promise<void> {
    if (this.hecha) return
    await mkdir(this.carpeta, { recursive: true })
    this.hecha = true
  }

  async listar(): Promise<MetaTramo[]> {
    await this.crearCarpeta()
    const lista: MetaTramo[] = []
    for (const nombre of await readdir(this.carpeta)) {
      if (!nombre.endsWith('.json')) continue
      try {
        const m = JSON.parse(await readFile(join(this.carpeta, nombre), 'utf8')) as MetaTramo
        if (m?.id && m.camara) lista.push(m)
      } catch {
        // Una ficha rota (no debería pasar: se escribe entera de una): se ignora.
      }
    }
    return lista
  }

  async crear(meta: MetaTramo): Promise<void> {
    await this.crearCarpeta()
    await writeFile(this.ruta(meta.id, 'datos'), new Uint8Array(0))
    await writeFile(this.ruta(meta.id, 'indice'), new Uint8Array(0))
    await this.guardarMeta(meta)
  }

  async agregar(id: string, datos: Uint8Array, indice: Uint8Array): Promise<void> {
    // Primero los cuadros y después su índice: si se corta en el medio, el índice no
    // anota nada que no esté.
    await appendFile(this.ruta(id, 'datos'), datos)
    await appendFile(this.ruta(id, 'indice'), indice)
  }

  async guardarMeta(meta: MetaTramo): Promise<void> {
    const destino = this.ruta(meta.id, 'json')
    await writeFile(`${destino}.tmp`, JSON.stringify(meta))
    await rename(`${destino}.tmp`, destino)
  }

  async leerIndice(id: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.ruta(id, 'indice')))
  }

  async tamanoDatos(id: string): Promise<number> {
    return (await stat(this.ruta(id, 'datos'))).size
  }

  async leerDatos(id: string, desde: number, hasta: number): Promise<Uint8Array> {
    const f = await open(this.ruta(id, 'datos'), 'r')
    try {
      const b = Buffer.allocUnsafe(hasta - desde)
      const { bytesRead } = await f.read(b, 0, b.length, desde)
      if (bytesRead !== b.length) throw new Error(`faltan datos del tramo ${id}`)
      return b
    } finally {
      await f.close()
    }
  }

  async borrar(id: string): Promise<void> {
    await Promise.all((['json', 'datos', 'indice'] as const).map((e) => rm(this.ruta(id, e), { force: true })))
    await rm(`${this.ruta(id, 'json')}.tmp`, { force: true })
  }

  async libre(): Promise<number | null> {
    try {
      await this.crearCarpeta()
      const s = await statfs(this.carpeta)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      return null
    }
  }
}
