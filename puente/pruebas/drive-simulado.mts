// =============================================================================
// Un Google Drive de mentira, para probar la grabación sin cuenta de Google.
//
// Imita lo que importa, con las mañas de Google:
//   - La subida por partes (resumable): POST que devuelve una sesión en Location,
//     PUT con Content-Range, 308 + Range mientras falta, 200 con el archivo al
//     final, «bytes */total» para preguntar hasta dónde llegó. Guarda sólo bloques
//     enteros de 256 KiB de un pedazo que no es el último, como Google.
//   - CORS: la sesión responde al navegador sólo si se abrió con su Origin.
//   - Las fallas, a pedido: cortar la conexión a mitad, 503, sesión vencida, lleno.
//   - Lo justo de la API de Drive y del OAuth para las pruebas del panel: token,
//     about, carpetas, files.get / list / delete.
//
//   const d = new DriveSimulado(); await d.abrir()
//   d.url                         → http://127.0.0.1:<puerto>
//   d.abrirSesion({ bytes, ... }) → la dirección para mandar los bytes
// =============================================================================

import { randomBytes } from 'node:crypto'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Falla = 'cortar' | '503' | '404' | 'lleno' | '500-al-final'

export interface ArchivoSimulado {
  id: string
  nombre: string
  carpeta: boolean
  padres: string[]
  propiedades: Record<string, string>
  datos: Buffer
  borrado: boolean
}

interface Sesion { id: string; total: number; datos: Buffer[]; recibido: number; origen: string | null; meta: { nombre: string; padres: string[]; propiedades: Record<string, string> }; terminada: ArchivoSimulado | null }

const BLOQUE = 256 * 1024

export class DriveSimulado {
  url = ''
  readonly archivos = new Map<string, ArchivoSimulado>()
  readonly sesiones = new Map<string, Sesion>()
  /** Las fallas que vienen, en orden, para los PUT de las sesiones. */
  fallas: Falla[] = []
  /** O decidir la falla según el pedido (manda sobre `fallas`). */
  alPut: ((p: { desde: number; hasta: number; total: number; recibido: number; preguntar: boolean }) => Falla | undefined) | null = null
  /** Cuántos PUT con datos llegaron (para ver que se retomó y no se empezó de nuevo). */
  puts = 0
  bytesRecibidos = 0
  /** Los access token válidos (los da /token). */
  readonly tokens = new Set<string>()
  refreshValidos = new Set<string>(['refresh-bueno'])
  limite = 2 * 1024 ** 4
  private servidor: http.Server | null = null
  private n = 0

  async abrir(): Promise<void> {
    this.servidor = http.createServer((q, r) => void this.atender(q, r).catch((e: unknown) => this.json(r, 500, { error: { message: String(e) } })))
    await new Promise<void>((ok) => this.servidor!.listen(0, '127.0.0.1', ok))
    this.url = `http://127.0.0.1:${(this.servidor!.address() as AddressInfo).port}`
  }

  async cerrar(): Promise<void> {
    this.servidor?.closeAllConnections()
    await new Promise<void>((ok) => this.servidor?.close(() => ok()) ?? ok())
  }

  private nuevoId(): string {
    return `a${++this.n}${randomBytes(6).toString('hex')}`
  }

  /** Lo que hace el panel con su token: abrir la subida de un archivo. */
  abrirSesion(op: { bytes: number; origen?: string | null; nombre?: string; padres?: string[]; propiedades?: Record<string, string> }): string {
    const id = randomBytes(12).toString('hex')
    this.sesiones.set(id, { id, total: op.bytes, datos: [], recibido: 0, origen: op.origen ?? null, meta: { nombre: op.nombre ?? 'archivo.mp4', padres: op.padres ?? [], propiedades: op.propiedades ?? {} }, terminada: null })
    return `${this.url}/upload/drive/v3/files?uploadType=resumable&upload_id=${id}`
  }

  usado(): number {
    let n = 0
    for (const a of this.archivos.values()) if (!a.borrado) n += a.datos.length
    return n
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  private json(r: ServerResponse, estado: number, cuerpo: unknown, cabeceras: Record<string, string> = {}): void {
    r.writeHead(estado, { 'Content-Type': 'application/json', ...cabeceras })
    r.end(JSON.stringify(cuerpo))
  }

  private async leer(q: IncomingMessage): Promise<Buffer> {
    const partes: Buffer[] = []
    for await (const p of q) partes.push(p as Buffer)
    return Buffer.concat(partes)
  }

  private autorizado(q: IncomingMessage): boolean {
    const t = /^Bearer (.+)$/.exec(q.headers.authorization ?? '')?.[1]
    return !!t && this.tokens.has(t)
  }

  private async atender(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const u = new URL(q.url ?? '/', this.url)
    // ── La sesión de subida (lo único que toca el puente) ──
    const subida = u.searchParams.get('upload_id')
    if (u.pathname === '/upload/drive/v3/files' && subida) return this.atenderSesion(q, r, subida)

    if (u.pathname === '/token' && q.method === 'POST') {
      const p = new URLSearchParams((await this.leer(q)).toString())
      if (p.get('grant_type') === 'authorization_code') {
        if (p.get('code') !== 'codigo-bueno' || !p.get('code_verifier')) return this.json(r, 400, { error: 'invalid_grant', error_description: 'Bad Request' })
        const acceso = `acceso-${randomBytes(8).toString('hex')}`
        this.tokens.add(acceso)
        return this.json(r, 200, { access_token: acceso, expires_in: 3599, refresh_token: 'refresh-bueno', scope: p.get('alcance') ?? 'https://www.googleapis.com/auth/drive.file', token_type: 'Bearer' })
      }
      if (p.get('grant_type') === 'refresh_token') {
        if (!this.refreshValidos.has(p.get('refresh_token') ?? '')) return this.json(r, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
        const acceso = `acceso-${randomBytes(8).toString('hex')}`
        this.tokens.add(acceso)
        return this.json(r, 200, { access_token: acceso, expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive.file', token_type: 'Bearer' })
      }
      return this.json(r, 400, { error: 'unsupported_grant_type' })
    }
    if (u.pathname === '/revoke') {
      // Como el RFC 7009: el token en el cuerpo (o, como muestra Google, en la dirección).
      const token = new URLSearchParams((await this.leer(q)).toString()).get('token') ?? u.searchParams.get('token') ?? ''
      this.refreshValidos.delete(token)
      return this.json(r, 200, {})
    }

    if (!this.autorizado(q)) return this.json(r, 401, { error: { code: 401, message: 'Request had invalid authentication credentials.', errors: [{ reason: 'authError' }] } })

    if (u.pathname === '/upload/drive/v3/files' && q.method === 'POST' && u.searchParams.get('uploadType') === 'resumable') {
      const meta = JSON.parse((await this.leer(q)).toString() || '{}') as { name?: string; parents?: string[]; appProperties?: Record<string, string> }
      const total = Number(q.headers['x-upload-content-length'])
      if (!Number.isFinite(total)) return this.json(r, 400, { error: { message: 'falta X-Upload-Content-Length' } })
      for (const p of meta.parents ?? []) if (p !== 'root' && (!this.archivos.get(p) || this.archivos.get(p)!.borrado)) return this.json(r, 404, { error: { code: 404, message: `File not found: ${p}.`, errors: [{ reason: 'notFound' }] } })
      if (this.usado() + total > this.limite) return this.json(r, 403, { error: { code: 403, message: 'The user does not have sufficient storage', errors: [{ reason: 'storageQuotaExceeded' }] } })
      const sesion = this.abrirSesion({ bytes: total, origen: (q.headers.origin as string | undefined) ?? null, nombre: meta.name, padres: meta.parents, propiedades: meta.appProperties })
      r.writeHead(200, { Location: sesion })
      return void r.end()
    }
    if (u.pathname === '/drive/v3/about') {
      return this.json(r, 200, { user: { emailAddress: 'camaras.prueba@gmail.com', displayName: 'Cámaras Prueba' }, storageQuota: { limit: String(this.limite), usage: String(this.usado()) } })
    }
    if (u.pathname === '/drive/v3/files' && q.method === 'POST') {
      const meta = JSON.parse((await this.leer(q)).toString()) as { name: string; mimeType: string; parents?: string[] }
      const a: ArchivoSimulado = { id: this.nuevoId(), nombre: meta.name, carpeta: meta.mimeType === 'application/vnd.google-apps.folder', padres: meta.parents ?? ['root'], propiedades: {}, datos: Buffer.alloc(0), borrado: false }
      this.archivos.set(a.id, a)
      return this.json(r, 200, { id: a.id })
    }
    if (u.pathname === '/drive/v3/files' && q.method === 'GET') {
      // Lo justo de «q» para lo que pregunta el panel.
      const consulta = u.searchParams.get('q') ?? ''
      const nombre = /name = '((?:[^'\\]|\\.)*)'/.exec(consulta)?.[1]?.replace(/\\(.)/g, '$1')
      const padre = /'([^']+)' in parents/.exec(consulta)?.[1]
      const propiedad = /appProperties has \{ key='(\w+)' and value='([^']*)' \}/.exec(consulta)
      const lista = [...this.archivos.values()].filter(
        (a) => !a.borrado && (nombre === undefined || a.nombre === nombre) && (padre === undefined || a.padres.includes(padre)) && (!propiedad || a.propiedades[propiedad[1]] === propiedad[2]) && (!/mimeType = 'application\/vnd.google-apps.folder'/.test(consulta) || a.carpeta),
      )
      return this.json(r, 200, { files: lista.map((a) => ({ id: a.id, name: a.nombre, size: a.carpeta ? undefined : String(a.datos.length), appProperties: a.propiedades })) })
    }
    const archivo = /^\/drive\/v3\/files\/([\w-]+)$/.exec(u.pathname)?.[1]
    if (archivo) {
      const a = this.archivos.get(archivo)
      if (!a || a.borrado) return this.json(r, 404, { error: { code: 404, message: `File not found: ${archivo}.`, errors: [{ reason: 'notFound' }] } })
      if (q.method === 'DELETE') {
        a.borrado = true
        // Borrar una carpeta borra lo de adentro.
        for (const x of this.archivos.values()) if (x.padres.includes(a.id)) x.borrado = true
        r.writeHead(204)
        return void r.end()
      }
      return this.json(r, 200, { id: a.id, name: a.nombre, size: String(a.datos.length), trashed: false, appProperties: a.propiedades })
    }
    return this.json(r, 404, { error: { message: `no simulado: ${q.method} ${u.pathname}` } })
  }

  private cors(q: IncomingMessage, s: Sesion): Record<string, string> | null {
    const origen = q.headers.origin as string | undefined
    if (!origen) return {}
    // Como Google: la sesión le contesta al navegador del Origin con que se abrió.
    if (s.origen !== origen) return null
    return { 'Access-Control-Allow-Origin': origen, 'Access-Control-Expose-Headers': 'Range, Location, X-Range-MD5', Vary: 'Origin' }
  }

  private async atenderSesion(q: IncomingMessage, r: ServerResponse, id: string): Promise<void> {
    const s = this.sesiones.get(id)
    if (q.method === 'OPTIONS') {
      const cors = s ? this.cors(q, s) : null
      if (!cors) {
        r.writeHead(403)
        return void r.end()
      }
      r.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'PUT, POST, GET', 'Access-Control-Allow-Headers': 'content-range, content-type', 'Access-Control-Max-Age': '3600' })
      return void r.end()
    }
    if (!s) return this.json(r, 404, { error: { code: 404, message: 'Not Found' } })
    const cors = this.cors(q, s)
    if (!cors) {
      // Sin los encabezados de CORS: el navegador lo ve como un error de red.
      r.writeHead(200)
      return void r.end()
    }
    if (q.method !== 'PUT') return this.json(r, 405, {}, cors)
    const rangoPedido = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(q.headers['content-range'] ?? '')
    const falla = this.alPut
      ? this.alPut({ desde: Number(rangoPedido?.[1] ?? -1), hasta: Number(rangoPedido?.[2] ?? -1), total: s.total, recibido: s.recibido, preguntar: !rangoPedido })
      : this.fallas.shift()
    if (falla === '404') {
      this.sesiones.delete(id)
      return this.json(r, 404, { error: { code: 404, message: 'Not Found' } }, cors)
    }
    if (falla === '503') return this.json(r, 503, { error: { code: 503, message: 'Service Unavailable' } }, cors)
    if (falla === 'lleno') return this.json(r, 403, { error: { code: 403, errors: [{ reason: 'storageQuotaExceeded' }], message: 'The user does not have sufficient storage' } }, cors)
    if (falla === 'cortar') {
      // Recibe un poco y corta: como un wifi que se cae a mitad.
      q.once('data', () => q.socket.destroy())
      return
    }
    const cuerpo = await this.leer(q)
    const rango = q.headers['content-range'] ?? ''
    const preguntar = /^bytes \*\/(\d+)$/.exec(rango)
    const conRango = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(rango)
    const estado = () => (s.recibido > 0 ? { Range: `bytes=0-${s.recibido - 1}` } : {})
    if (s.terminada) return this.json(r, 200, { id: s.terminada.id, name: s.terminada.nombre, size: String(s.terminada.datos.length) }, cors)
    if (preguntar) {
      r.writeHead(308, { ...cors, ...estado() })
      return void r.end()
    }
    if (!conRango) return this.json(r, 400, { error: { message: 'Content-Range' } }, cors)
    const [desde, hasta, total] = [Number(conRango[1]), Number(conRango[2]), Number(conRango[3])]
    if (total !== s.total || hasta - desde + 1 !== cuerpo.length || desde > s.recibido) return this.json(r, 400, { error: { message: `rango raro: ${rango} (recibido ${s.recibido}, cuerpo ${cuerpo.length})` } }, cors)
    this.puts++
    this.bytesRecibidos += cuerpo.length
    // Lo que ya tenía, se ignora.
    const nuevo = cuerpo.subarray(s.recibido - desde)
    const fin = desde + cuerpo.length
    const ultimo = fin === s.total
    // Un pedazo que no es el último sólo cuenta en bloques enteros de 256 KiB.
    const guardar = ultimo ? nuevo : nuevo.subarray(0, Math.max(0, Math.floor(fin / BLOQUE) * BLOQUE - s.recibido))
    s.datos.push(Buffer.from(guardar))
    s.recibido += guardar.length
    if (s.recibido === s.total) {
      if (falla === '500-al-final') {
        // Google guardó todo pero la respuesta se perdió: al preguntar, ya está.
        s.terminada = this.crearArchivo(s)
        return this.json(r, 500, { error: { code: 500, message: 'Backend Error' } }, cors)
      }
      s.terminada = this.crearArchivo(s)
      return this.json(r, 200, { id: s.terminada.id, name: s.terminada.nombre, size: String(s.terminada.datos.length) }, cors)
    }
    r.writeHead(308, { ...cors, ...estado() })
    r.end()
  }

  private crearArchivo(s: Sesion): ArchivoSimulado {
    const a: ArchivoSimulado = { id: this.nuevoId(), nombre: s.meta.nombre, carpeta: false, padres: s.meta.padres, propiedades: s.meta.propiedades, datos: Buffer.concat(s.datos), borrado: false }
    this.archivos.set(a.id, a)
    return a
  }
}
