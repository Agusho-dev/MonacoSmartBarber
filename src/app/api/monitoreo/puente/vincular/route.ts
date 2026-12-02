// POST /api/monitoreo/puente/vincular  { codigo, equipo }
//
// Lo llama el instalador, una sola vez, desde la compu de una sucursal. Cambia
// el código (que se generó en el panel y vence en 30 minutos) por el secreto con
// que ese puente se va a identificar siempre. El código no sirve dos veces.

import { after, NextResponse } from 'next/server'
import { RateLimitMonitoreo } from '@/lib/monitoreo/limites'
import { limpiarCodigo } from '@/lib/monitoreo/codigo'
import { cifrarSecreto, despedirPuente, huella, nuevoSecreto } from '@/lib/monitoreo/servidor'
import { createAdminClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const falla = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status })

export async function POST(req: Request): Promise<Response> {
  if (!(await RateLimitMonitoreo.vincular())) return falla(429, 'Demasiados intentos. Esperá unos minutos y probá de nuevo.')
  const cuerpo = (await req.json().catch(() => null)) as { codigo?: unknown; equipo?: Record<string, unknown> } | null
  const codigo = limpiarCodigo(cuerpo?.codigo)
  if (!codigo) return falla(400, 'Ese código no es válido. Generá uno nuevo en Monitoreo.')

  const admin = createAdminClient()
  const secreto = nuevoSecreto()
  const ahora = new Date().toISOString()
  const e = cuerpo?.equipo ?? {}
  const corto = (v: unknown, n: number) => String(v ?? '').slice(0, n)

  // La que estaba hasta ahora, si la había: se le avisa que ya no es.
  const { data: antes } = await admin.from('monitoreo_puentes').select('secreto_cifrado').eq('codigo_hash', huella(codigo)).maybeSingle()

  // El UPDATE con el hash en el WHERE es el candado: dos compus con el mismo
  // código, y sólo una se lleva el secreto.
  const { data, error } = await admin
    .from('monitoreo_puentes')
    .update({
      codigo_hash: null,
      codigo_vence_at: null,
      secreto_cifrado: await cifrarSecreto(secreto),
      vinculado_at: ahora,
      ultimo_latido_at: ahora,
      version: null,
      equipo: { nombre: corto(e.nombre, 60), so: corto(e.so, 60), plataforma: corto(e.plataforma, 30), node: corto(e.node, 20), ip: corto(e.ip, 45) },
      updated_at: ahora,
    })
    .eq('codigo_hash', huella(codigo))
    .gt('codigo_vence_at', ahora)
    .select('id, branch:branches(name, organizations(name))')
    .maybeSingle()
  if (error) {
    console.error('[monitoreo] vincular:', error.message)
    return falla(500, 'No pudimos vincular la compu. Probá de nuevo en un minuto.')
  }
  if (!data) return falla(404, 'El código venció o ya se usó. Generá uno nuevo en Monitoreo.')
  after(() => despedirPuente(antes?.secreto_cifrado))
  const s = data.branch as unknown as { name: string; organizations: { name: string } | null } | null
  return NextResponse.json({ ok: true, id: data.id, secreto, sucursal: s?.name ?? '', organizacion: s?.organizations?.name ?? '' })
}
