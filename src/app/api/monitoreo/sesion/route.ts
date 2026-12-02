// POST /api/monitoreo/sesion  { pase?: string | null }
//
// El permiso temporal para mirar. La primera sesión la arma la página; esta ruta
// la renueva cada pocos minutos y la vuelve a anunciar si el puente se reinició.
// Es una ruta y no una server action porque las actions van de a una por vez, y
// ésta no puede quedar esperando atrás de otra.

import { NextResponse } from 'next/server'
import { accesoMonitoreo } from '@/lib/monitoreo/acceso'
import { abrirSesion } from '@/lib/monitoreo/servidor'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: Request): Promise<Response> {
  try {
    const acceso = await accesoMonitoreo()
    if (!acceso) return NextResponse.json({ ok: false, error: 'No tenés permiso para ver las cámaras.' }, { status: 403 })
    const cuerpo = (await req.json().catch(() => null)) as { pase?: unknown } | null
    const { sesion, avisar } = await abrirSesion({ ...acceso, pase: typeof cuerpo?.pase === 'string' ? cuerpo.pase : null })
    const avisado = await avisar()
    if (!avisado) return NextResponse.json({ ok: false, error: 'No pudimos avisarles a los locales. Reintentamos solos.' }, { status: 502 })
    return NextResponse.json({ ok: true, sesion })
  } catch (e) {
    console.error('[monitoreo] sesión:', e instanceof Error ? e.message : e)
    return NextResponse.json({ ok: false, error: 'No pudimos abrir las cámaras.' }, { status: 503 })
  }
}
