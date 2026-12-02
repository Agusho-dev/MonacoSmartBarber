// POST /api/monitoreo/puente/latido   Authorization: Bearer <puente>.<secreto>
//
// Una vez por minuto, el puente de cada sucursal cuenta cómo están sus cámaras y
// se lleva la configuración si cambió (src/lib/monitoreo/latido.ts).
//
// 401 = ya no es de acá (lo desvincularon o vincularon otra compu): el puente
// deja de usar las cámaras. Por eso una base caída NUNCA contesta 401.

import { NextResponse } from 'next/server'
import { CuerpoLatido, procesarLatido } from '@/lib/monitoreo/latido'
import { autenticarPuente } from '@/lib/monitoreo/servidor'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: Request): Promise<Response> {
  try {
    const puente = await autenticarPuente(req)
    if (!puente) return NextResponse.json({ ok: false, error: 'Este aparato no está vinculado.' }, { status: 401 })
    const cuerpo = CuerpoLatido.safeParse(await req.json().catch(() => null))
    if (!cuerpo.success) {
      console.error('[monitoreo] latido inválido:', cuerpo.error.issues.slice(0, 3))
      return NextResponse.json({ ok: false, error: 'El latido no se entiende.' }, { status: 400 })
    }
    return NextResponse.json(await procesarLatido(puente, cuerpo.data))
  } catch (e) {
    console.error('[monitoreo] latido:', e instanceof Error ? e.message : e)
    return NextResponse.json({ ok: false, error: 'El panel no pudo leer la base. Se reintenta solo.' }, { status: 503 })
  }
}
