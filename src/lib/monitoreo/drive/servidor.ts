// =============================================================================
// La conexión con Google Drive de cada organización, del lado del servidor: la
// app de Google (variables de entorno), los permisos guardados (cifrados), las
// carpetas y el aviso a los puentes cuando algo cambia.
//
// Todo con service role: monitoreo_ajustes, monitoreo_drive_* no tienen policies.
// =============================================================================

import 'server-only'
import { createHash, randomBytes } from 'crypto'
import { cifrarSecreto, descifrarSecreto } from '@/lib/crypto/secretos'
import { urlAppProduccion } from '@/lib/mercadopago/credenciales'
import { createAdminClient } from '@/lib/supabase/server'
import { mandarOrdenes } from '../servidor'
import * as api from './api'

type Admin = ReturnType<typeof createAdminClient>

/** El Google de verdad. En desarrollo, GOOGLE_DRIVE_URL_PRUEBAS apunta a uno de mentira. */
export function urlsGoogle(): api.UrlsGoogle {
  const prueba = process.env.NODE_ENV !== 'production' ? (process.env.GOOGLE_DRIVE_URL_PRUEBAS ?? '').trim() : ''
  return prueba ? api.urlsDePrueba(prueba) : api.GOOGLE
}

/** Es ESTÁTICA: Google la compara letra por letra con la que se cargó en la app. */
export function redirectUriDrive(): string {
  return (process.env.GOOGLE_DRIVE_REDIRECT_URI ?? '').trim() || `${urlAppProduccion()}/api/monitoreo/drive/vuelta`
}

/** La app de Google (una para toda la plataforma). Null = falta cargarla en Vercel. */
export function appDrive(): api.AppGoogle | null {
  const clientId = (process.env.GOOGLE_DRIVE_CLIENT_ID ?? '').trim()
  const clientSecret = (process.env.GOOGLE_DRIVE_CLIENT_SECRET ?? '').trim()
  return clientId && clientSecret ? { clientId, clientSecret, redirectUri: redirectUriDrive() } : null
}

// ── Lo guardado de cada organización ────────────────────────────────────────

export const COLUMNAS_DRIVE =
  'organization_id, grabacion_activa, grabacion_dias, drive_cuenta, drive_nombre, drive_refresh_cifrado, drive_acceso_cifrado, drive_acceso_vence_at, drive_carpeta_id, drive_estado, drive_error, drive_error_at, drive_conectado_at, drive_conectado_por, drive_confirmado_at, drive_espacio'

export interface FilaDrive {
  organization_id: string
  grabacion_activa: boolean
  grabacion_dias: number
  drive_cuenta: string | null
  drive_nombre: string | null
  drive_refresh_cifrado: string | null
  drive_acceso_cifrado: string | null
  drive_acceso_vence_at: string | null
  drive_carpeta_id: string | null
  drive_estado: 'conectado' | 'error' | 'revocado' | null
  drive_error: string | null
  drive_error_at: string | null
  drive_conectado_at: string | null
  drive_conectado_por: string | null
  drive_confirmado_at: string | null
  drive_espacio: { limite: number | null; usado: number; at: string } | null
}

/** Tira si la base no contesta: nunca «no está conectado» por un error. */
export async function leerFilaDrive(admin: Admin, orgId: string): Promise<FilaDrive | null> {
  const { data, error } = await admin.from('monitoreo_ajustes').select(COLUMNAS_DRIVE).eq('organization_id', orgId).maybeSingle()
  if (error) throw new Error(`[monitoreo] monitoreo_ajustes: ${error.message}`)
  return (data as FilaDrive | null) ?? null
}

/** Hay un Drive para subir (conectado y confirmado), aunque la grabación esté en pausa. */
export function hayDrive(f: FilaDrive | null): f is FilaDrive & { drive_cuenta: string; drive_refresh_cifrado: string; drive_carpeta_id: string } {
  return !!f && f.drive_estado === 'conectado' && !!f.drive_confirmado_at && !!f.drive_refresh_cifrado && !!f.drive_carpeta_id && !!f.drive_cuenta && appDrive() !== null
}

/** Los puentes graban: hay Drive y la grabación está prendida. */
export const grabaSegun = (f: FilaDrive | null): boolean => hayDrive(f) && f.grabacion_activa

export async function marcarErrorDrive(admin: Admin, orgId: string, estado: 'error' | 'revocado', detalle: string): Promise<void> {
  const ahora = new Date().toISOString()
  const { error } = await admin
    .from('monitoreo_ajustes')
    .update({ drive_estado: estado, drive_error: detalle.slice(0, 300), drive_error_at: ahora, ...(estado === 'revocado' ? { drive_acceso_cifrado: null, drive_acceso_vence_at: null } : {}), updated_at: ahora })
    .eq('organization_id', orgId)
  if (error) console.error('[monitoreo] marcar el Drive:', error.message)
}

/**
 * Un permiso de una hora para hablar con Drive. Se guarda (cifrado) y se renueva
 * cuando le quedan menos de 5 minutos: los puentes piden una subida cada pocos
 * minutos y no tiene sentido pedirle a Google uno nuevo cada vez.
 *
 * Si Google dice que el permiso duradero ya no vale (lo revocaron desde la cuenta,
 * o la app quedó «en prueba» y venció a los 7 días), marca la conexión como
 * revocada y tira: hay que volver a conectar.
 */
export async function accesoDrive(admin: Admin, f: FilaDrive): Promise<string> {
  const app = appDrive()
  if (!app || !f.drive_refresh_cifrado) throw new api.ErrorDrive(0, 'sin_conexion', 'No hay un Drive conectado.')
  if (f.drive_acceso_cifrado && f.drive_acceso_vence_at && Date.parse(f.drive_acceso_vence_at) - Date.now() > 5 * 60_000) {
    return descifrarSecreto(f.drive_acceso_cifrado)
  }
  let t: api.Tokens
  try {
    t = await api.renovarAcceso(app, await descifrarSecreto(f.drive_refresh_cifrado), urlsGoogle())
  } catch (e) {
    if (e instanceof api.ErrorDrive && (e.revocado || e.razon === 'unauthorized_client' || e.razon === 'invalid_client')) {
      await marcarErrorDrive(admin, f.organization_id, 'revocado', e.revocado ? 'Google cortó el permiso: hay que volver a conectar el Drive.' : 'La app de Google cambió: hay que volver a conectar el Drive.')
    }
    throw e
  }
  const vence = new Date(Date.now() + (t.venceEnS - 60) * 1000).toISOString()
  const cifrado = await cifrarSecreto(t.acceso)
  const { error } = await admin
    .from('monitoreo_ajustes')
    .update({ drive_acceso_cifrado: cifrado, drive_acceso_vence_at: vence, ...(f.drive_estado === 'error' ? { drive_estado: 'conectado', drive_error: null } : {}) })
    .eq('organization_id', f.organization_id)
  if (error) console.error('[monitoreo] guardar el permiso de Drive:', error.message)
  f.drive_acceso_cifrado = cifrado
  f.drive_acceso_vence_at = vence
  return t.acceso
}

// ── Carpetas ─────────────────────────────────────────────────────────────────

/**
 * Una carpeta (raíz, sucursal o día): primero la recordada, después la que ya esté
 * en Drive con ese nombre, y si no, una nueva. Nunca dos con el mismo nombre.
 */
export async function asegurarCarpeta(
  admin: Admin,
  acceso: string,
  op: { orgId: string; cuenta: string; clave: string; nombre: string; padre: string; fecha?: string },
): Promise<string> {
  const { data, error } = await admin.from('monitoreo_drive_carpetas').select('drive_id').eq('organization_id', op.orgId).eq('cuenta', op.cuenta).eq('clave', op.clave).maybeSingle()
  if (error) throw new Error(`[monitoreo] monitoreo_drive_carpetas: ${error.message}`)
  if (data?.drive_id) return data.drive_id as string
  const urls = urlsGoogle()
  const id = (await api.buscarCarpeta(acceso, op.nombre, op.padre, urls)) ?? (await api.crearCarpeta(acceso, op.nombre, op.padre, urls))
  const { error: e2 } = await admin
    .from('monitoreo_drive_carpetas')
    .upsert({ organization_id: op.orgId, cuenta: op.cuenta, clave: op.clave, drive_id: id, fecha: op.fecha ?? null }, { onConflict: 'organization_id,cuenta,clave' })
  if (e2) console.error('[monitoreo] recordar la carpeta:', e2.message)
  return id
}

/** Alguien borró una carpeta en Drive: se olvidan las recordadas (salvo la raíz, que se revisa aparte). */
export async function olvidarCarpetas(admin: Admin, orgId: string, cuenta: string): Promise<void> {
  const { error } = await admin.from('monitoreo_drive_carpetas').delete().eq('organization_id', orgId).eq('cuenta', cuenta).neq('clave', 'raiz')
  if (error) console.error('[monitoreo] olvidar carpetas:', error.message)
}

// ── El OAuth ─────────────────────────────────────────────────────────────────

/** El state vive 10 minutos: lo que tarda alguien en elegir la cuenta y tocar Permitir. */
export const MINUTOS_STATE = 10

/** Arma la dirección de Google para conectar el Drive de una organización. */
export async function prepararConexion(orgId: string, usuario: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const app = appDrive()
  if (!app) return { ok: false, error: 'Falta habilitar la conexión con Google en el servidor (una sola vez).' }
  const state = `gdr_${randomBytes(32).toString('base64url')}`
  const verificador = randomBytes(32).toString('base64url')
  const desafio = createHash('sha256').update(verificador).digest('base64url')
  const { error } = await createAdminClient()
    .from('monitoreo_drive_estados')
    .insert({ state, organization_id: orgId, creado_por: usuario, code_verifier: verificador, expira_at: new Date(Date.now() + MINUTOS_STATE * 60_000).toISOString() })
  if (error) {
    console.error('[monitoreo] guardar el state de Google:', error.message)
    return { ok: false, error: 'No pudimos preparar la conexión. Probá de nuevo en un momento.' }
  }
  return { ok: true, url: api.urlAutorizacion(app, { state, desafio }, urlsGoogle()) }
}

// ── Los puentes ──────────────────────────────────────────────────────────────

/** Cambió la grabación de la organización: que todos sus puentes pregunten ya. */
export async function avisarPuentes(admin: Admin, orgId: string): Promise<void> {
  const { data, error } = await admin.from('monitoreo_puentes').select('secreto_cifrado').eq('organization_id', orgId).not('secreto_cifrado', 'is', null)
  if (error) return console.error('[monitoreo] monitoreo_puentes:', error.message)
  const envios = await Promise.all((data ?? []).map(async (p) => ({ secreto: await descifrarSecreto(p.secreto_cifrado as string), orden: { t: 'config' as const } })))
  await mandarOrdenes(envios)
}
