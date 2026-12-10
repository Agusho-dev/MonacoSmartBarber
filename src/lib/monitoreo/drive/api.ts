// =============================================================================
// Google Drive y su OAuth, a mano con fetch: la librería de Google pesa mucho
// para lo poco que se usa. Módulo PURO (sin 'server-only'): las pruebas lo corren
// contra un Drive de mentira (puente/pruebas/drive-simulado.mts).
//
// El alcance es `drive.file`: la app sólo ve y toca los archivos y carpetas que
// creó ella. No puede leer nada más de ese Drive, y Google lo considera «no
// sensible»: no hace falta que verifique la app.
//
// Ni un token ni un code se loguean ni viajan en una URL nuestra.
// =============================================================================

export const ALCANCE_DRIVE = 'https://www.googleapis.com/auth/drive.file'
const CARPETA = 'application/vnd.google-apps.folder'

export interface UrlsGoogle {
  autorizacion: string
  token: string
  revocar: string
  /** …/drive/v3 */
  api: string
  /** …/upload/drive/v3 */
  subida: string
}

export const GOOGLE: UrlsGoogle = {
  autorizacion: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revocar: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3',
  subida: 'https://www.googleapis.com/upload/drive/v3',
}

/** Un Google de mentira en `base` (las pruebas). */
export function urlsDePrueba(base: string): UrlsGoogle {
  const b = base.replace(/\/$/, '')
  return { autorizacion: `${b}/auth`, token: `${b}/token`, revocar: `${b}/revoke`, api: `${b}/drive/v3`, subida: `${b}/upload/drive/v3` }
}

export interface AppGoogle {
  clientId: string
  clientSecret: string
  redirectUri: string
}

/** Lo que contestó Google cuando algo salió mal. `razon`: invalid_grant, storageQuotaExceeded, notFound… */
export class ErrorDrive extends Error {
  readonly estado: number
  readonly razon: string | null
  constructor(estado: number, razon: string | null, mensaje: string) {
    super(mensaje)
    this.name = 'ErrorDrive'
    this.estado = estado
    this.razon = razon
  }
  get revocado(): boolean {
    return this.razon === 'invalid_grant'
  }
  get lleno(): boolean {
    return this.razon === 'storageQuotaExceeded' || this.razon === 'quotaExceeded'
  }
  get noEsta(): boolean {
    return this.estado === 404
  }
}

const TIEMPO_MS = 10_000

async function leerError(r: Response): Promise<ErrorDrive> {
  const t = await r.text().catch(() => '')
  let razon: string | null = null
  let mensaje = `Google contestó ${r.status}`
  try {
    const j = JSON.parse(t) as { error?: string | { message?: string; errors?: { reason?: string }[] }; error_description?: string }
    if (typeof j.error === 'string') {
      // El OAuth: {"error":"invalid_grant","error_description":"…"}
      razon = j.error
      mensaje = `${mensaje}: ${j.error}`
    } else if (j.error) {
      razon = j.error.errors?.[0]?.reason ?? null
      mensaje = `${mensaje}: ${razon ?? ''} ${j.error.message ?? ''}`.trim()
    }
  } catch {
    // Una página de error: queda el código.
  }
  return new ErrorDrive(r.status, razon, mensaje.slice(0, 300))
}

async function pedir<T>(url: string, init: RequestInit & { acceso?: string }, leer: (r: Response) => Promise<T>): Promise<T> {
  const { acceso, ...resto } = init
  let r: Response
  try {
    r = await fetch(url, {
      ...resto,
      headers: { ...(acceso ? { Authorization: `Bearer ${acceso}` } : {}), ...(resto.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(TIEMPO_MS),
      cache: 'no-store',
      redirect: 'manual',
    })
  } catch (e) {
    throw new ErrorDrive(0, 'red', `No se pudo llegar a Google (${e instanceof Error ? e.message : String(e)}).`)
  }
  if (!r.ok) throw await leerError(r)
  return leer(r)
}

const json = <T>(r: Response) => r.json() as Promise<T>

// ── El OAuth ────────────────────────────────────────────────────────────────

export function urlAutorizacion(app: AppGoogle, p: { state: string; desafio: string; pista?: string | null }, urls = GOOGLE): string {
  const u = new URL(urls.autorizacion)
  u.searchParams.set('client_id', app.clientId)
  u.searchParams.set('redirect_uri', app.redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', ALCANCE_DRIVE)
  // offline + consent: sin esto Google no da el permiso duradero (refresh token).
  u.searchParams.set('access_type', 'offline')
  // Que elija la cuenta: lo normal es tener abierta la personal y querer la de las cámaras.
  u.searchParams.set('prompt', 'select_account consent')
  u.searchParams.set('include_granted_scopes', 'false')
  u.searchParams.set('state', p.state)
  u.searchParams.set('code_challenge', p.desafio)
  u.searchParams.set('code_challenge_method', 'S256')
  if (p.pista) u.searchParams.set('login_hint', p.pista)
  return u.toString()
}

export interface Tokens {
  acceso: string
  venceEnS: number
  refresh: string | null
  alcances: string[]
}

interface RespuestaToken { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string }

function aTokens(j: RespuestaToken): Tokens {
  if (!j.access_token) throw new ErrorDrive(200, null, 'Google no devolvió el permiso.')
  return { acceso: j.access_token, venceEnS: Number(j.expires_in) || 3600, refresh: j.refresh_token ?? null, alcances: (j.scope ?? '').split(/\s+/).filter(Boolean) }
}

export async function canjearCodigo(app: AppGoogle, code: string, verificador: string, urls = GOOGLE): Promise<Tokens> {
  const cuerpo = new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: app.redirectUri, grant_type: 'authorization_code', code_verifier: verificador })
  return aTokens(await pedir(urls.token, { method: 'POST', body: cuerpo, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, json<RespuestaToken>))
}

/** Un permiso de una hora a partir del duradero. Un `invalid_grant` = lo revocaron (o venció). */
export async function renovarAcceso(app: AppGoogle, refresh: string, urls = GOOGLE): Promise<Tokens> {
  const cuerpo = new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, refresh_token: refresh, grant_type: 'refresh_token' })
  return aTokens(await pedir(urls.token, { method: 'POST', body: cuerpo, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, json<RespuestaToken>))
}

/** Le avisa a Google que ya no se usa. Si falla, no importa: el permiso se borra igual. */
export async function revocar(token: string, urls = GOOGLE): Promise<void> {
  await pedir(urls.revocar, { method: 'POST', body: new URLSearchParams({ token }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, async () => undefined).catch(() => undefined)
}

// ── La cuenta ───────────────────────────────────────────────────────────────

export interface Cuenta {
  email: string
  nombre: string
  /** Bytes. Null = sin límite (Workspace). */
  limite: number | null
  usado: number
}

export async function leerCuenta(acceso: string, urls = GOOGLE): Promise<Cuenta> {
  const j = await pedir(`${urls.api}/about?fields=${encodeURIComponent('user(emailAddress,displayName),storageQuota(limit,usage)')}`, { acceso }, json<{ user?: { emailAddress?: string; displayName?: string }; storageQuota?: { limit?: string; usage?: string } }>)
  return {
    email: j.user?.emailAddress ?? '',
    nombre: j.user?.displayName ?? '',
    limite: j.storageQuota?.limit ? Number(j.storageQuota.limit) : null,
    usado: Number(j.storageQuota?.usage ?? 0),
  }
}

// ── Carpetas y archivos ─────────────────────────────────────────────────────

/** Para meter un texto entre comillas en una consulta de Drive. */
const literal = (t: string) => `'${t.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/** Una carpeta (de las nuestras) con ese nombre adentro de `padre`. */
export async function buscarCarpeta(acceso: string, nombre: string, padre: string, urls = GOOGLE): Promise<string | null> {
  const q = `name = ${literal(nombre)} and mimeType = '${CARPETA}' and ${literal(padre)} in parents and trashed = false`
  const j = await pedir(`${urls.api}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id)')}&pageSize=10&spaces=drive`, { acceso }, json<{ files?: { id: string }[] }>)
  return j.files?.[0]?.id ?? null
}

export async function crearCarpeta(acceso: string, nombre: string, padre: string, urls = GOOGLE): Promise<string> {
  const j = await pedir(
    `${urls.api}/files?fields=id`,
    { acceso, method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ name: nombre, mimeType: CARPETA, parents: [padre] }) },
    json<{ id?: string }>,
  )
  if (!j.id) throw new ErrorDrive(200, null, 'Google no devolvió la carpeta.')
  return j.id
}

/**
 * Abre la subida de UN archivo y devuelve su dirección (vale una semana). Quien
 * la tenga puede mandar los bytes de ese archivo y nada más: es lo que se le da
 * al puente del local.
 *
 * `origen`: la página que va a mandar los bytes (la tablet). Google le contesta
 * al navegador (CORS) sólo si la sesión se abrió con ese Origin.
 */
export async function abrirSubida(
  acceso: string,
  p: { nombre: string; padre: string; bytes: number; propiedades: Record<string, string>; descripcion?: string; origen?: string | null },
  urls = GOOGLE,
): Promise<string> {
  const r = await pedir(
    `${urls.subida}/files?uploadType=resumable&fields=${encodeURIComponent('id,size')}`,
    {
      acceso,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'video/mp4',
        'X-Upload-Content-Length': String(p.bytes),
        ...(p.origen ? { Origin: p.origen } : {}),
      },
      body: JSON.stringify({ name: p.nombre, parents: [p.padre], mimeType: 'video/mp4', appProperties: p.propiedades, ...(p.descripcion ? { description: p.descripcion } : {}) }),
    },
    async (r) => r,
  )
  const sesion = r.headers.get('location')
  if (!sesion || !/^https?:\/\//.test(sesion)) throw new ErrorDrive(r.status, null, 'Google no devolvió la dirección de la subida.')
  return sesion
}

export interface ArchivoDrive {
  id: string
  bytes: number
  propiedades: Record<string, string>
}

/** Null si no existe (o está en la papelera). */
export async function leerArchivo(acceso: string, id: string, urls = GOOGLE): Promise<ArchivoDrive | null> {
  try {
    const j = await pedir(`${urls.api}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent('id,size,trashed,appProperties')}`, { acceso }, json<{ id: string; size?: string; trashed?: boolean; appProperties?: Record<string, string> }>)
    return j.trashed ? null : { id: j.id, bytes: Number(j.size ?? 0), propiedades: j.appProperties ?? {} }
  } catch (e) {
    if (e instanceof ErrorDrive && e.noEsta) return null
    throw e
  }
}

/** El archivo de una grabación, por la marca que se le puso al subirlo. */
export async function buscarGrabacion(acceso: string, grabacionId: string, urls = GOOGLE): Promise<ArchivoDrive | null> {
  const q = `appProperties has { key='grabacion' and value=${literal(grabacionId)} } and trashed = false`
  const j = await pedir(`${urls.api}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,size,appProperties)')}&pageSize=5&spaces=drive`, { acceso }, json<{ files?: { id: string; size?: string; appProperties?: Record<string, string> }[] }>)
  const a = j.files?.[0]
  return a ? { id: a.id, bytes: Number(a.size ?? 0), propiedades: a.appProperties ?? {} } : null
}

/** ¿Tiene algo adentro? */
export async function tieneAlgo(acceso: string, carpeta: string, urls = GOOGLE): Promise<boolean> {
  const q = `${literal(carpeta)} in parents and trashed = false`
  const j = await pedir(`${urls.api}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id)')}&pageSize=1&spaces=drive`, { acceso }, json<{ files?: unknown[] }>)
  return (j.files?.length ?? 0) > 0
}

/** Borra para siempre (no a la papelera: la papelera también ocupa lugar). */
export async function borrar(acceso: string, id: string, urls = GOOGLE): Promise<'borrado' | 'no_estaba'> {
  try {
    await pedir(`${urls.api}/files/${encodeURIComponent(id)}`, { acceso, method: 'DELETE' }, async () => undefined)
    return 'borrado'
  } catch (e) {
    if (e instanceof ErrorDrive && e.noEsta) return 'no_estaba'
    throw e
  }
}

export const enlaceCarpeta = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`
