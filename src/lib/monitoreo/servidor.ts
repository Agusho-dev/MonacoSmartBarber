// =============================================================================
// Monitoreo, lado servidor: identidad de los puentes, sesiones y órdenes.
//
// El servidor nunca ve un cuadro de video. Hace tres cosas: decide quién puede
// mirar qué, le avisa al puente de cada local (con una orden firmada, por
// Realtime) y guarda cómo está cada cámara.
//
// Todo con service role: las tablas monitoreo_* no tienen policies (mig 242).
// =============================================================================

import 'server-only'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { claveMaestra, cifrarSecreto, descifrarSecreto } from '@/lib/crypto/secretos'
import { createAdminClient } from '@/lib/supabase/server'
import { isValidUUID } from '@/lib/validation'
import { firmarOrden, nuevoTopicoDeSesion, topicoBuzon, type Orden, type PermisoDeCamara } from './firma'
import type { PermisosMonitoreo, SesionVisor } from './tipos'

type Admin = ReturnType<typeof createAdminClient>

export const huella = (t: string) => createHash('sha256').update(t).digest('hex')

// ── El puente: quién es ─────────────────────────────────────────────────────

export interface PuenteAutenticado {
  id: string
  organizationId: string
  branchId: string
  secreto: string
  ultimoLatidoAt: string | null
}

export function nuevoSecreto(): string {
  return randomBytes(32).toString('base64url')
}

/** `Authorization: Bearer <id>.<secreto>`. Null = no es nadie. Tira si la base no contesta. */
export async function autenticarPuente(req: Request): Promise<PuenteAutenticado | null> {
  const m = /^Bearer ([0-9a-f-]{36})\.([\w-]{43})$/.exec(req.headers.get('authorization') ?? '')
  if (!m || !isValidUUID(m[1])) return null
  const { data, error } = await createAdminClient()
    .from('monitoreo_puentes')
    .select('id, organization_id, branch_id, secreto_cifrado, ultimo_latido_at')
    .eq('id', m[1])
    .maybeSingle()
  if (error) throw new Error(`[monitoreo] monitoreo_puentes: ${error.message}`)
  if (!data?.secreto_cifrado) return null
  const guardado = Buffer.from(await descifrarSecreto(data.secreto_cifrado as string))
  const recibido = Buffer.from(m[2])
  if (guardado.length !== recibido.length || !timingSafeEqual(guardado, recibido)) return null
  return {
    id: data.id as string,
    organizationId: data.organization_id as string,
    branchId: data.branch_id as string,
    secreto: m[2],
    ultimoLatidoAt: data.ultimo_latido_at as string | null,
  }
}

// ── Las órdenes: del servidor al puente, por Realtime ───────────────────────

export interface Envio { secreto: string; orden: Orden }

/**
 * Publica por REST (una sola llamada para todos los locales). Devuelve si
 * Realtime las aceptó: que el puente las reciba se ve porque contesta.
 */
export async function mandarOrdenes(envios: Envio[]): Promise<boolean> {
  if (envios.length === 0) return true
  const clave = process.env.SUPABASE_SERVICE_ROLE_KEY!
  try {
    const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { apikey: clave, Authorization: `Bearer ${clave}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: envios.map((e) => ({ topic: topicoBuzon(e.secreto), event: 'orden', payload: firmarOrden(e.orden, e.secreto) })) }),
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
    })
    if (!r.ok) console.error('[monitoreo] Realtime rechazó las órdenes:', r.status, (await r.text()).slice(0, 200))
    return r.ok
  } catch (e) {
    console.error('[monitoreo] no se pudieron mandar las órdenes:', e instanceof Error ? e.message : e)
    return false
  }
}

/** Cambió algo de las cámaras de una sucursal: que su puente lo baje ya. */
export async function avisarCambioDeCamaras(admin: Admin, branchId: string): Promise<void> {
  const { data, error } = await admin.from('monitoreo_puentes').select('secreto_cifrado').eq('branch_id', branchId).maybeSingle()
  if (error) return console.error('[monitoreo] monitoreo_puentes:', error.message)
  if (data?.secreto_cifrado) await mandarOrdenes([{ secreto: await descifrarSecreto(data.secreto_cifrado as string), orden: { t: 'config' } }])
}

/**
 * A la compu que dejó de ser la de una sucursal: que pregunte ya. Se le contesta que
 * no la conocemos y suelta las cámaras en el momento, sin esperar a su próximo latido.
 */
export async function despedirPuente(secretoCifrado: unknown): Promise<void> {
  if (typeof secretoCifrado !== 'string') return
  await mandarOrdenes([{ secreto: await descifrarSecreto(secretoCifrado), orden: { t: 'config' } }])
}

// ── Las sesiones: una persona con Monitoreo abierto ─────────────────────────

/** Cuánto vale un permiso para mirar. La pantalla lo renueva a la mitad. */
export const SESION_MS = 10 * 60_000

interface ContenidoPase { u: string; o: string; l: [string, string][]; e: number }

async function claveDelPase(): Promise<Buffer> {
  return createHmac('sha256', await claveMaestra()).update('monitoreo-pase-v1').digest()
}

async function firmarPase(c: ContenidoPase): Promise<string> {
  const cuerpo = Buffer.from(JSON.stringify(c)).toString('base64url')
  return `${cuerpo}.${createHmac('sha256', await claveDelPase()).update(cuerpo).digest('base64url')}`
}

/** Un pase vencido hace poco sirve igual: la compu durmió un rato. */
async function leerPase(pase: string, usuario: string, orgId: string): Promise<Map<string, string> | null> {
  const [cuerpo, firma] = pase.split('.')
  if (!cuerpo || !firma || pase.length > 8000) return null
  const esperada = createHmac('sha256', await claveDelPase()).update(cuerpo).digest()
  const recibida = Buffer.from(firma, 'base64url')
  if (esperada.length !== recibida.length || !timingSafeEqual(esperada, recibida)) return null
  try {
    const c = JSON.parse(Buffer.from(cuerpo, 'base64url').toString()) as ContenidoPase
    return c.u === usuario && c.o === orgId && c.e > Date.now() - 12 * 3600_000 ? new Map(c.l) : null
  } catch {
    return null
  }
}

/**
 * Abre (o renueva, con el `pase` de la anterior) el permiso de una persona para
 * mirar las cámaras de sus sucursales, y les avisa a los puentes.
 *
 * Los permisos se vuelven a mirar en CADA renovación: a quien se le saca el
 * acceso se le corta el video a lo sumo en diez minutos.
 */
export async function abrirSesion(op: {
  usuario: string
  orgId: string
  sucursales: string[]
  permisos: PermisosMonitoreo
  pase?: string | null
}): Promise<{ sesion: SesionVisor; avisar: () => Promise<boolean> }> {
  const admin = createAdminClient()
  const [puentes, camaras, ice] = await Promise.all([
    op.sucursales.length
      ? admin.from('monitoreo_puentes').select('branch_id, secreto_cifrado').eq('organization_id', op.orgId).in('branch_id', op.sucursales).not('secreto_cifrado', 'is', null)
      : Promise.resolve({ data: [], error: null }),
    op.sucursales.length
      ? admin.from('monitoreo_camaras').select('id, branch_id, con_sonido').eq('organization_id', op.orgId).in('branch_id', op.sucursales).order('orden').order('created_at')
      : Promise.resolve({ data: [], error: null }),
    servidoresIce(admin, op.orgId),
  ])
  if (puentes.error) throw new Error(`[monitoreo] monitoreo_puentes: ${puentes.error.message}`)
  if (camaras.error) throw new Error(`[monitoreo] monitoreo_camaras: ${camaras.error.message}`)

  const previos = op.pase ? await leerPase(op.pase, op.usuario, op.orgId) : null
  const vence = Date.now() + SESION_MS
  const locales: SesionVisor['locales'] = []
  const envios: Envio[] = []
  for (const p of puentes.data ?? []) {
    const sucursalId = p.branch_id as string
    const suyas = (camaras.data ?? []).filter((c) => c.branch_id === sucursalId)
    // Sin cámaras sólo hace falta sesión para buscarlas.
    if (suyas.length === 0 && !op.permisos.gestionar) continue
    const topico = previos?.get(sucursalId) ?? nuevoTopicoDeSesion()
    const permisos: PermisoDeCamara[] = suyas.map((c) => ({ id: c.id as string, mover: op.permisos.mover, oir: op.permisos.mover && c.con_sonido === true }))
    locales.push({ sucursalId, topico, camaras: suyas.map((c) => c.id as string) })
    envios.push({ secreto: await descifrarSecreto(p.secreto_cifrado as string), orden: { t: 'sesion', topico, vence, camaras: permisos, gestionar: op.permisos.gestionar } })
  }
  return {
    sesion: {
      pase: await firmarPase({ u: op.usuario, o: op.orgId, l: locales.map((l) => [l.sucursalId, l.topico]), e: vence }),
      venceEnMs: SESION_MS,
      locales,
      ice,
    },
    avisar: () => mandarOrdenes(envios),
  }
}

// ── El intermediario (TURN) ─────────────────────────────────────────────────

/** Para saber la dirección pública de cada uno. Gratis y sin datos nuestros. */
const STUN: RTCIceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]

const cacheTurn = new Map<string, { ice: RTCIceServer[]; vence: number }>()

export async function pedirCredencialesTurn(keyId: string, token: string): Promise<RTCIceServer[]> {
  const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: 6 * 3600 }),
    signal: AbortSignal.timeout(4000),
    cache: 'no-store',
  })
  if (!r.ok) throw new Error(`Cloudflare contestó ${r.status}`)
  const { iceServers } = (await r.json()) as { iceServers?: RTCIceServer | RTCIceServer[] }
  const lista = (Array.isArray(iceServers) ? iceServers : iceServers ? [iceServers] : []).filter((s) => s?.urls)
  if (!lista.some((s) => s.username && s.credential)) throw new Error('Cloudflare no devolvió credenciales')
  return lista
}

export async function servidoresIce(admin: Admin, orgId: string): Promise<RTCIceServer[]> {
  const guardado = cacheTurn.get(orgId)
  if (guardado && guardado.vence > Date.now()) return guardado.ice
  const { data, error } = await admin.from('monitoreo_ajustes').select('turn_key_id, turn_token_cifrado').eq('organization_id', orgId).maybeSingle()
  if (error) console.error('[monitoreo] monitoreo_ajustes:', error.message)
  if (!data?.turn_key_id || !data.turn_token_cifrado) return STUN
  try {
    const ice = await pedirCredencialesTurn(data.turn_key_id as string, await descifrarSecreto(data.turn_token_cifrado as string))
    cacheTurn.set(orgId, { ice, vence: Date.now() + 2 * 3600_000 })
    return ice
  } catch (e) {
    // Sin intermediario casi todas las redes andan igual: se sigue sin él.
    console.error('[monitoreo] no se pudo pedir el intermediario:', e instanceof Error ? e.message : e)
    return STUN
  }
}

export function olvidarIntermediario(orgId: string): void {
  cacheTurn.delete(orgId)
}

export { cifrarSecreto, descifrarSecreto }
