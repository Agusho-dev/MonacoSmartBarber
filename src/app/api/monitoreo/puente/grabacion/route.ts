// POST /api/monitoreo/puente/grabacion   Authorization: Bearer <puente>.<secreto>
//
// El puente de un local graba sus cámaras en archivos de 15 minutos y los sube a
// Google Drive (puente/src/grabador.mts). Para cada archivo pide acá:
//   { accion: 'subir', … }  → el panel abre la subida en Drive y le devuelve la
//                             dirección (sirve sólo para ESE archivo);
//   { accion: 'listo', … }  → terminó: el panel mira que esté en Drive y entero.
// Los bytes van del local a Google directo: no pasan por acá.
//
// 401 = el aparato ya no está vinculado. 503 = la base o Google no contestaron:
// el puente reintenta solo, y lo grabado espera en el local.

import { NextResponse } from 'next/server'
import { PedidoInvalido, procesarPedidoGrabacion } from '@/lib/monitoreo/grabaciones'
import { autenticarPuente } from '@/lib/monitoreo/servidor'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * La página de la tablet manda su Origin (es la nuestra). Google le contesta al
 * navegador sólo si la subida se abrió con ese mismo Origin. Una compu no manda
 * ninguno y no lo necesita.
 */
function origenPropio(req: Request): string | null {
  const o = req.headers.get('origin')
  if (!o) return null
  try {
    return new URL(o).host === new URL(req.url).host ? new URL(o).origin : null
  } catch {
    return null
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const puente = await autenticarPuente(req)
    if (!puente) return NextResponse.json({ ok: false, error: 'Este aparato no está vinculado.' }, { status: 401 })
    const cuerpo = await req.json().catch(() => null)
    return NextResponse.json(await procesarPedidoGrabacion(puente, cuerpo, origenPropio(req)))
  } catch (e) {
    if (e instanceof PedidoInvalido) return NextResponse.json({ ok: false, error: `El pedido no se entiende (${e.message}).` }, { status: 400 })
    console.error('[monitoreo] grabación:', e instanceof Error ? e.message : e)
    return NextResponse.json({ ok: false, error: 'El panel no pudo atender la grabación. Se reintenta solo.' }, { status: 503 })
  }
}
