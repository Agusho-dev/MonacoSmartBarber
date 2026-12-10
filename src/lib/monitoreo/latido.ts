// =============================================================================
// El latido de un puente: qué cuenta de sus cámaras y qué hay que contestarle.
//
// Llega una vez por minuto por sucursal (y enseguida si cambió algo), así que
// escribe sólo lo que cambió: el estado cuando cambia, la medición cada tanto.
// =============================================================================

import 'server-only'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { esDireccionDelLocal } from './direccion'
import { grabaSegun, leerFilaDrive } from './drive/servidor'
import { SEGUNDOS_POR_ARCHIVO, DIAS_POR_DEFECTO, type OrdenGrabacion } from './grabacion'
import { EstadoGrabacionLatido } from './grabaciones'
import { programaPara } from './programa'
import { descifrarSecreto, huella, type PuenteAutenticado } from './servidor'

// Tolerante a propósito: el puente y el panel se actualizan por separado, y un
// dato accesorio raro no puede dejar a una sucursal sin su configuración. Lo que
// no se entiende vale su valor por defecto; sólo es obligatorio saber qué cámara.
const texto = (max: number) => z.string().transform((t) => t.slice(0, max))
const numero = z.number().finite().nonnegative().catch(0)

const Camara = z.object({
  id: z.string().uuid(),
  estado: z.enum(['en_vivo', 'conectando', 'sin_senal']),
  motivo: z.enum(['sin_respuesta', 'rechazada', 'credenciales', 'sin_video', 'codec', 'ocupada', 'protocolo', 'cortada']).nullable().catch(null),
  detalle: texto(200).nullable().catch(null),
  host: texto(253).catch(''),
  ancho: numero,
  alto: numero,
  cps: numero,
  kbps: numero,
  giro: z.boolean().catch(false),
  conexiones: numero,
  hace: z.number().finite().nonnegative().nullable().catch(null),
  quien: z
    .object({ identidad: texto(120).nullable().catch(null), marca: texto(60).catch(''), modelo: texto(60).catch(''), firmware: texto(80).catch('') })
    .nullable()
    .catch(null),
})

export const CuerpoLatido = z.object({
  version: texto(40).catch(''),
  rev: texto(80).nullable().catch(null),
  equipo: z
    .record(z.string(), z.unknown())
    .catch({})
    .transform((e) => {
      const t = (v: unknown, n: number) => String(v ?? '').slice(0, n)
      return {
        nombre: t(e.nombre, 60),
        so: t(e.so, 60),
        plataforma: t(e.plataforma, 30),
        node: t(e.node, 20),
        ip: t(e.ip, 45),
        // Sólo una tablet.
        ...(e.app ? { app: t(e.app, 20) } : {}),
        ...(e.bateria ? { bateria: t(e.bateria, 12) } : {}),
        ...(e.salud ? { salud: t(e.salud, 900) } : {}),
      }
    }),
  // Lo que cuenta de la grabación (mig 244). Un puente viejo no lo manda.
  grabacion: EstadoGrabacionLatido,
  camaras: z
    .array(z.unknown())
    .catch([])
    .transform((l) =>
      l.slice(0, 32).flatMap((x) => {
        const c = Camara.safeParse(x)
        return c.success ? [c.data] : []
      }),
    ),
})
export type CuerpoLatido = z.infer<typeof CuerpoLatido>

/** Un bache más corto que esto no fue un corte de la compu del local. */
const PUENTE_CAIDO_MS = 4 * 60_000
const MEDICION_CADA_MS = 10 * 60_000

const COLUMNAS =
  'id, nombre, host, puerto_rtsp, puerto_onvif, ruta_nitida, ruta_fluida, usuario, clave_cifrada, identidad, marca, modelo, firmware, con_sonido, invertir_x, invertir_y, grabar, config_at, estado, motivo, ultimo_vivo_at, medicion, updated_at'

interface FilaCamara {
  id: string
  nombre: string
  host: string
  puerto_rtsp: number
  puerto_onvif: number
  ruta_nitida: string
  ruta_fluida: string
  usuario: string
  clave_cifrada: string
  identidad: string | null
  marca: string | null
  modelo: string | null
  firmware: string | null
  con_sonido: boolean
  invertir_x: boolean
  invertir_y: boolean
  grabar: boolean
  config_at: string
  estado: string
  motivo: string | null
  ultimo_vivo_at: string | null
  medicion: Record<string, unknown>
  updated_at: string
}

export async function procesarLatido(puente: PuenteAutenticado, cuerpo: CuerpoLatido) {
  const admin = createAdminClient()
  const ahora = new Date()
  const iso = ahora.toISOString()

  const [camaras, sucursal, drive] = await Promise.all([
    admin.from('monitoreo_camaras').select(COLUMNAS).eq('branch_id', puente.branchId).order('orden').order('created_at'),
    admin.from('branches').select('name, organizations(name)').eq('id', puente.branchId).maybeSingle(),
    // Si la base no contesta, tira como las otras: el puente sigue como estaba (no deja de grabar por un error).
    leerFilaDrive(admin, puente.organizationId),
  ])
  if (camaras.error) throw new Error(`[monitoreo] monitoreo_camaras: ${camaras.error.message}`)
  if (sucursal.error) throw new Error(`[monitoreo] branches: ${sucursal.error.message}`)
  const filas = (camaras.data ?? []) as unknown as FilaCamara[]

  const rev = huella(filas.map((f) => `${f.id}:${f.config_at}`).join('|')).slice(0, 24)
  const escrituras: PromiseLike<{ error: { message: string } | null }>[] = []
  // Las que pueden chocar con un índice único sin que sea un problema.
  const conChoque: typeof escrituras = []
  const evento = { organization_id: puente.organizationId, branch_id: puente.branchId }

  for (const c of cuerpo.camaras) {
    const f = filas.find((x) => x.id === c.id)
    if (!f) continue
    const cambios: Record<string, unknown> = {}
    if (c.estado !== f.estado || (c.motivo ?? null) !== f.motivo) {
      if (c.estado !== f.estado) cambios.estado_at = iso
      cambios.estado = c.estado
      cambios.motivo = c.motivo
      cambios.detalle = c.detalle
      if (c.estado === 'sin_senal' && f.estado !== 'sin_senal') {
        // El puente sabe el segundo de la última imagen; lo guardado es de cada tanto.
        const ultima = c.hace !== null ? new Date(ahora.getTime() - c.hace * 1000).toISOString() : f.ultimo_vivo_at
        if (ultima) cambios.ultimo_vivo_at = ultima
        // Dos latidos seguidos pueden contar el mismo corte.
        conChoque.push(
          admin.from('monitoreo_eventos').insert({ ...evento, camara_id: c.id, tipo: 'camara_sin_senal', empezo_at: ultima ?? iso, datos: { motivo: c.motivo } }),
        )
      }
      if (c.estado === 'en_vivo') {
        escrituras.push(admin.from('monitoreo_eventos').update({ termino_at: iso }).eq('camara_id', c.id).eq('tipo', 'camara_sin_senal').is('termino_at', null))
      }
    }
    if (c.estado === 'en_vivo') {
      const vieja = ahora.getTime() - Date.parse(f.updated_at) > MEDICION_CADA_MS
      const m = f.medicion as { ancho?: number; giro?: boolean }
      if (vieja || cambios.estado || m.ancho !== c.ancho || m.giro !== c.giro) {
        cambios.ultimo_vivo_at = iso
        cambios.medicion = { ancho: c.ancho, alto: c.alto, cps: c.cps, kbps: c.kbps, giro: c.giro, conexiones: c.conexiones }
      }
      // El router le cambió la dirección y el puente la reencontró. Vale sólo si
      // el puente está al día: si no, pisaría lo que se acaba de corregir a mano.
      if (cuerpo.rev === rev && c.host !== f.host && esDireccionDelLocal(c.host)) cambios.host = c.host
      if (c.quien) {
        // Aparte: la misma cámara cargada dos veces (con su dirección vieja y la
        // nueva) choca acá, y eso no puede frenar que se guarde cómo está.
        if (!f.identidad && c.quien.identidad) conChoque.push(admin.from('monitoreo_camaras').update({ identidad: c.quien.identidad }).eq('id', c.id))
        for (const k of ['marca', 'modelo', 'firmware'] as const) if (c.quien[k] && c.quien[k] !== f[k]) cambios[k] = c.quien[k]
      }
    }
    if (Object.keys(cambios).length) escrituras.push(admin.from('monitoreo_camaras').update({ ...cambios, updated_at: iso }).eq('id', c.id))
  }

  const antes = puente.ultimoLatidoAt ? Date.parse(puente.ultimoLatidoAt) : null
  if (antes && ahora.getTime() - antes > PUENTE_CAIDO_MS) {
    escrituras.push(admin.from('monitoreo_eventos').insert({ ...evento, tipo: 'puente_desconectado', empezo_at: puente.ultimoLatidoAt, termino_at: iso }))
  }
  // Los cortes viejos se van solos, de vez en cuando: un wifi flojo anota muchos.
  if (Math.random() < 0.003) {
    const desde = new Date(ahora.getTime() - 180 * 86_400_000).toISOString()
    escrituras.push(admin.from('monitoreo_eventos').delete().eq('branch_id', puente.branchId).in('tipo', ['camara_sin_senal', 'puente_desconectado']).lt('empezo_at', desde))
  }
  escrituras.push(admin.from('monitoreo_puentes').update({ ultimo_latido_at: iso, version: cuerpo.version, equipo: cuerpo.equipo, grabacion: cuerpo.grabacion ?? {}, updated_at: iso }).eq('id', puente.id))

  const [firmes, choques] = await Promise.all([Promise.all(escrituras), Promise.all(conChoque)])
  for (const { error } of firmes) if (error) console.error('[monitoreo] latido:', error.message)
  for (const { error } of choques) if (error && !/duplicate key/.test(error.message)) console.error('[monitoreo] latido:', error.message)

  const s = sucursal.data as unknown as { name: string; organizations: { name: string } | null } | null
  const programa = programaPara(cuerpo.equipo.plataforma)
  const grabacion: OrdenGrabacion = { activa: grabaSegun(drive), dias: drive?.grabacion_dias ?? DIAS_POR_DEFECTO, segundos: SEGUNDOS_POR_ARCHIVO }
  return {
    ok: true as const,
    ahora: Date.now(),
    organizacion: s?.organizations?.name ?? '',
    sucursal: s?.name ?? '',
    realtime: { url: process.env.NEXT_PUBLIC_SUPABASE_URL!, clave: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY! },
    rev,
    ...(cuerpo.rev === rev ? {} : { camaras: await Promise.all(filas.map(aConfig)) }),
    programa: { version: programa.version, sha256: programa.sha256, ruta: programa.ruta },
    proximoMs: 60_000,
    grabacion,
  }
}

/** La forma la define el puente (ConfigCamara en puente/src/camara.mts). */
async function aConfig(f: FilaCamara) {
  return {
    id: f.id,
    nombre: f.nombre,
    host: f.host,
    puertoRtsp: f.puerto_rtsp,
    puertoOnvif: f.puerto_onvif,
    usuario: f.usuario,
    clave: await descifrarSecreto(f.clave_cifrada),
    rutaFluida: f.ruta_fluida,
    rutaNitida: f.ruta_nitida,
    identidad: f.identidad,
    conSonido: f.con_sonido,
    invertirX: f.invertir_x,
    invertirY: f.invertir_y,
    grabar: f.grabar,
  }
}
