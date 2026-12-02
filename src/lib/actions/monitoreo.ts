'use server'

// Monitoreo: las acciones de la pantalla de cámaras. La puerta es una sola
// (accesoMonitoreo: permiso, módulo y sucursales de la persona) y cada id que
// llega del navegador se verifica contra ella. Lo demás vive en src/lib/monitoreo.

import { randomInt } from 'crypto'
import { z } from 'zod'
import { buildAppUrl } from '@/lib/app-url'
import { accesoMonitoreo, type AccesoMonitoreo } from '@/lib/monitoreo/acceso'
import { ALFABETO_CODIGO, LARGO_CODIGO, MINUTOS_CODIGO } from '@/lib/monitoreo/codigo'
import { leerConfiguracion, leerMonitoreo, leerPulso } from '@/lib/monitoreo/datos'
import { esDireccionDelLocal } from '@/lib/monitoreo/direccion'
import { comandoInstalar, esOrigenSeguro, type SistemaLocal } from '@/lib/monitoreo/instalador'
import { avisarCambioDeCamaras, cifrarSecreto, despedirPuente, huella, olvidarIntermediario, pedirCredencialesTurn } from '@/lib/monitoreo/servidor'
import type { CamaraConfigUi, DatosMonitoreo, Pulso, PuenteUi, Resultado } from '@/lib/monitoreo/tipos'
import { createAdminClient } from '@/lib/supabase/server'
import { isValidUUID } from '@/lib/validation'

const SIN_PERMISO = { ok: false as const, error: 'No tenés permiso para administrar las cámaras.' }

function fallo(donde: string, e: unknown, texto: string): { ok: false; error: string } {
  console.error(`[monitoreo] ${donde}:`, e instanceof Error ? e.message : e)
  return { ok: false, error: texto }
}

/** Quien administra cámaras, parado en una de SUS sucursales. */
async function administrar(sucursalId: string): Promise<AccesoMonitoreo | null> {
  const acceso = await accesoMonitoreo()
  return acceso?.permisos.gestionar && isValidUUID(sucursalId) && acceso.sucursales.includes(sucursalId) ? acceso : null
}

/** Lo mismo, a partir de una cámara. */
async function administrarCamara(camaraId: string): Promise<{ acceso: AccesoMonitoreo; sucursalId: string } | null> {
  const acceso = await accesoMonitoreo()
  if (!acceso?.permisos.gestionar || !isValidUUID(camaraId)) return null
  const { data } = await createAdminClient().from('monitoreo_camaras').select('branch_id').eq('id', camaraId).eq('organization_id', acceso.orgId).maybeSingle()
  return data && acceso.sucursales.includes(data.branch_id as string) ? { acceso, sucursalId: data.branch_id as string } : null
}

// ── Leer ────────────────────────────────────────────────────────────────────

export async function obtenerMonitoreo(): Promise<Resultado<{ datos: DatosMonitoreo }>> {
  try {
    const acceso = await accesoMonitoreo()
    if (!acceso) return { ok: false, error: 'No tenés permiso para ver las cámaras.' }
    return { ok: true, datos: await leerMonitoreo(acceso) }
  } catch (e) {
    return fallo('leer', e, 'No pudimos leer cómo están las cámaras.')
  }
}

export async function obtenerPulso(): Promise<Resultado<{ pulso: Pulso }>> {
  try {
    const acceso = await accesoMonitoreo()
    if (!acceso) return { ok: false, error: 'No tenés permiso para ver las cámaras.' }
    return { ok: true, pulso: await leerPulso(acceso) }
  } catch (e) {
    return fallo('pulso', e, 'No pudimos leer la fila.')
  }
}

export async function obtenerConfiguracion(sucursalId: string): Promise<Resultado<{ puente: PuenteUi | null; camaras: CamaraConfigUi[] }>> {
  try {
    const acceso = await administrar(sucursalId)
    if (!acceso) return SIN_PERMISO
    return { ok: true, ...(await leerConfiguracion(acceso, sucursalId)) }
  } catch (e) {
    return fallo('configuración', e, 'No pudimos leer la configuración.')
  }
}

// ── La tablet o la compu del local ──────────────────────────────────────────────────────

export async function crearCodigo(sucursalId: string): Promise<Resultado<{ codigo: string; enlace: string; venceEnMs: number; comandos: Record<SistemaLocal, string> }>> {
  try {
    const acceso = await administrar(sucursalId)
    if (!acceso) return SIN_PERMISO
    const servidor = await buildAppUrl()
    if (!esOrigenSeguro(servidor)) throw new Error(`origen raro: ${servidor}`)
    const codigo = Array.from({ length: LARGO_CODIGO }, () => ALFABETO_CODIGO[randomInt(ALFABETO_CODIGO.length)]).join('')
    const ahora = Date.now()
    // La compu que ya estaba sigue andando hasta que la nueva use el código.
    const { error } = await createAdminClient()
      .from('monitoreo_puentes')
      .upsert(
        {
          organization_id: acceso.orgId,
          branch_id: sucursalId,
          codigo_hash: huella(codigo),
          codigo_vence_at: new Date(ahora + MINUTOS_CODIGO * 60_000).toISOString(),
          creado_por: acceso.usuario,
          updated_at: new Date(ahora).toISOString(),
        },
        { onConflict: 'branch_id' },
      )
    if (error) throw new Error(error.message)
    const d = { codigo, servidor }
    return { ok: true, codigo, enlace: `${servidor}/puente/${codigo}`, venceEnMs: MINUTOS_CODIGO * 60_000, comandos: { windows: comandoInstalar('windows', d), mac: comandoInstalar('mac', d), linux: comandoInstalar('linux', d) } }
  } catch (e) {
    return fallo('código', e, 'No pudimos generar el código. Probá de nuevo.')
  }
}

export async function desvincularPuente(sucursalId: string): Promise<Resultado> {
  try {
    const acceso = await administrar(sucursalId)
    if (!acceso) return SIN_PERMISO
    const admin = createAdminClient()
    const { data: antes } = await admin.from('monitoreo_puentes').select('secreto_cifrado').eq('branch_id', sucursalId).eq('organization_id', acceso.orgId).maybeSingle()
    const { error } = await admin
      .from('monitoreo_puentes')
      .update({ secreto_cifrado: null, vinculado_at: null, codigo_hash: null, codigo_vence_at: null, updated_at: new Date().toISOString() })
      .eq('branch_id', sucursalId)
      .eq('organization_id', acceso.orgId)
    if (error) throw new Error(error.message)
    await despedirPuente(antes?.secreto_cifrado)
    return { ok: true }
  } catch (e) {
    return fallo('desvincular', e, 'No pudimos desvincularla. Probá de nuevo.')
  }
}

// ── Las cámaras ─────────────────────────────────────────────────────────────

const Nombre = z.string().trim().min(1, 'Ponele un nombre.').max(40, 'El nombre es muy largo.')
const Host = z.string().trim().refine(
  (h) => esDireccionDelLocal(h) || (process.env.NODE_ENV === 'development' && h === '127.0.0.1'),
  'La dirección tiene que ser la de la cámara en la red del local (por ejemplo 192.168.0.50).',
)
const Puerto = z.number().int().min(1).max(65535)
// Mercusys pide de 6 a 32; otras marcas aceptan otra cosa.
const Usuario = z.string().trim().min(1, 'Falta el usuario de la cámara.').max(64)
const Clave = z.string().min(1, 'Falta la clave de la cámara.').max(128)

const primerError = (e: z.ZodError) => e.issues[0]?.message ?? 'Hay un dato que no está bien.'

const NuevasCamaras = z.object({
  /** La cuenta que se creó en la app, o la misma de otra cámara ya cargada. */
  cuenta: z.union([z.object({ usuario: Usuario, clave: Clave }), z.object({ copiarDe: z.string().uuid() })]),
  camaras: z
    .array(
      z.object({
        nombre: Nombre,
        host: Host,
        puertoRtsp: Puerto.optional(),
        puertoOnvif: Puerto.optional(),
        identidad: z.string().max(120).nullable().optional(),
        marca: z.string().max(60).optional(),
        modelo: z.string().max(60).optional(),
      }),
    )
    .min(1)
    .max(16),
})

export async function agregarCamaras(sucursalId: string, entrada: z.input<typeof NuevasCamaras>): Promise<Resultado<{ ids: string[] }>> {
  try {
    const acceso = await administrar(sucursalId)
    if (!acceso) return SIN_PERMISO
    const d = NuevasCamaras.safeParse(entrada)
    if (!d.success) return { ok: false, error: primerError(d.error) }
    const admin = createAdminClient()

    let usuario: string
    let clave: string
    if ('copiarDe' in d.data.cuenta) {
      const { data, error } = await admin.from('monitoreo_camaras').select('usuario, clave_cifrada, branch_id').eq('id', d.data.cuenta.copiarDe).eq('organization_id', acceso.orgId).maybeSingle()
      if (error) throw new Error(error.message)
      if (!data || !acceso.sucursales.includes(data.branch_id as string)) return { ok: false, error: 'Esa cámara ya no está. Escribí la cuenta a mano.' }
      usuario = data.usuario as string
      clave = data.clave_cifrada as string
    } else {
      usuario = d.data.cuenta.usuario
      clave = await cifrarSecreto(d.data.cuenta.clave)
    }

    const { data: hay, error: e1 } = await admin.from('monitoreo_camaras').select('id, orden, host, identidad').eq('branch_id', sucursalId).limit(100)
    if (e1) throw new Error(e1.message)
    const ya = (hay ?? []).filter((c) => d.data.camaras.some((n) => (n.identidad && n.identidad === c.identidad) || (n.host === c.host && n.host !== '127.0.0.1')))
    if (ya.length) return { ok: false, error: 'Una de esas cámaras ya está cargada en esta sucursal.' }
    const desde = Math.max(-1, ...(hay ?? []).map((c) => c.orden as number)) + 1

    const { data, error } = await admin
      .from('monitoreo_camaras')
      .insert(
        d.data.camaras.map((c, i) => ({
          organization_id: acceso.orgId,
          branch_id: sucursalId,
          nombre: c.nombre,
          orden: desde + i,
          host: c.host,
          ...(c.puertoRtsp ? { puerto_rtsp: c.puertoRtsp } : {}),
          ...(c.puertoOnvif ? { puerto_onvif: c.puertoOnvif } : {}),
          usuario,
          clave_cifrada: clave,
          identidad: c.identidad || null,
          marca: c.marca || null,
          modelo: c.modelo || null,
          creada_por: acceso.usuario,
        })),
      )
      .select('id')
    if (error) throw new Error(error.message)
    await avisarCambioDeCamaras(admin, sucursalId)
    return { ok: true, ids: (data ?? []).map((c) => c.id as string) }
  } catch (e) {
    return fallo('agregar', e, 'No pudimos agregar las cámaras. Probá de nuevo.')
  }
}

const CambiosCamara = z
  .object({
    nombre: Nombre,
    host: Host,
    puertoRtsp: Puerto,
    puertoOnvif: Puerto,
    usuario: Usuario,
    clave: Clave,
    conSonido: z.boolean(),
    invertirX: z.boolean(),
    invertirY: z.boolean(),
  })
  .partial()
  .strict()

export async function editarCamara(camaraId: string, entrada: z.input<typeof CambiosCamara>): Promise<Resultado> {
  try {
    const r = await administrarCamara(camaraId)
    if (!r) return SIN_PERMISO
    const d = CambiosCamara.safeParse(entrada)
    if (!d.success) return { ok: false, error: primerError(d.error) }
    const c = d.data
    const ahora = new Date().toISOString()
    const cambios: Record<string, unknown> = {}
    if (c.nombre !== undefined) cambios.nombre = c.nombre
    if (c.host !== undefined) cambios.host = c.host
    if (c.puertoRtsp !== undefined) cambios.puerto_rtsp = c.puertoRtsp
    if (c.puertoOnvif !== undefined) cambios.puerto_onvif = c.puertoOnvif
    if (c.usuario !== undefined) cambios.usuario = c.usuario
    if (c.clave !== undefined) cambios.clave_cifrada = await cifrarSecreto(c.clave)
    if (c.conSonido !== undefined) cambios.con_sonido = c.conSonido
    if (c.invertirX !== undefined) cambios.invertir_x = c.invertirX
    if (c.invertirY !== undefined) cambios.invertir_y = c.invertirY
    if (Object.keys(cambios).length === 0) return { ok: true }
    // Otra dirección puede ser otra cámara: se vuelve a averiguar cuál es.
    if (c.host !== undefined) cambios.identidad = null
    const admin = createAdminClient()
    const { error } = await admin.from('monitoreo_camaras').update({ ...cambios, config_at: ahora, updated_at: ahora }).eq('id', camaraId)
    if (error) throw new Error(error.message)
    await avisarCambioDeCamaras(admin, r.sucursalId)
    return { ok: true }
  } catch (e) {
    return fallo('editar', e, 'No pudimos guardar el cambio. Probá de nuevo.')
  }
}

export async function borrarCamara(camaraId: string): Promise<Resultado> {
  try {
    const r = await administrarCamara(camaraId)
    if (!r) return SIN_PERMISO
    const admin = createAdminClient()
    const { error } = await admin.from('monitoreo_camaras').delete().eq('id', camaraId).eq('organization_id', r.acceso.orgId)
    if (error) throw new Error(error.message)
    await avisarCambioDeCamaras(admin, r.sucursalId)
    return { ok: true }
  } catch (e) {
    return fallo('borrar', e, 'No pudimos quitar la cámara. Probá de nuevo.')
  }
}

export async function ordenarCamaras(sucursalId: string, ids: string[]): Promise<Resultado> {
  try {
    const acceso = await administrar(sucursalId)
    if (!acceso) return SIN_PERMISO
    if (!Array.isArray(ids) || ids.length > 50 || !ids.every(isValidUUID)) return { ok: false, error: 'El orden no se entiende.' }
    const admin = createAdminClient()
    const r = await Promise.all(ids.map((id, orden) => admin.from('monitoreo_camaras').update({ orden }).eq('id', id).eq('branch_id', sucursalId)))
    const error = r.find((x) => x.error)?.error
    if (error) throw new Error(error.message)
    return { ok: true }
  } catch (e) {
    return fallo('ordenar', e, 'No pudimos guardar el orden.')
  }
}

// ── El intermediario, para las redes que no dejan pasar el video ────────────

export async function guardarIntermediario(entrada: { keyId: string; token: string }): Promise<Resultado> {
  try {
    const acceso = await accesoMonitoreo()
    if (!acceso?.permisos.gestionar) return SIN_PERMISO
    const keyId = String(entrada?.keyId ?? '').trim()
    const token = String(entrada?.token ?? '').trim()
    if (!/^[\w-]{16,128}$/.test(keyId) || !/^[\w-]{16,256}$/.test(token)) return { ok: false, error: 'Copiá los dos datos tal como los muestra Cloudflare.' }
    try {
      // Se prueba ANTES de guardar: una credencial mala se descubriría recién el día que haga falta.
      await pedirCredencialesTurn(keyId, token)
    } catch (e) {
      return { ok: false, error: `Cloudflare no aceptó esos datos (${e instanceof Error ? e.message : 'sin respuesta'}).` }
    }
    const { error } = await createAdminClient()
      .from('monitoreo_ajustes')
      .upsert({ organization_id: acceso.orgId, turn_key_id: keyId, turn_token_cifrado: await cifrarSecreto(token), actualizado_por: acceso.usuario, updated_at: new Date().toISOString() })
    if (error) throw new Error(error.message)
    olvidarIntermediario(acceso.orgId)
    return { ok: true }
  } catch (e) {
    return fallo('intermediario', e, 'No pudimos guardar. Probá de nuevo.')
  }
}

export async function quitarIntermediario(): Promise<Resultado> {
  try {
    const acceso = await accesoMonitoreo()
    if (!acceso?.permisos.gestionar) return SIN_PERMISO
    const { error } = await createAdminClient()
      .from('monitoreo_ajustes')
      .update({ turn_key_id: null, turn_token_cifrado: null, actualizado_por: acceso.usuario, updated_at: new Date().toISOString() })
      .eq('organization_id', acceso.orgId)
    if (error) throw new Error(error.message)
    olvidarIntermediario(acceso.orgId)
    return { ok: true }
  } catch (e) {
    return fallo('intermediario', e, 'No pudimos quitarlo. Probá de nuevo.')
  }
}
