/**
 * /api/cron/monitoreo-grabaciones — el mantenimiento de las grabaciones de las
 * cámaras en Google Drive (mig 244). pg_cron le pega cada hora (244b, que va
 * DESPUÉS del deploy).
 *
 * Por cada organización con el Drive conectado: borra lo que pasó los días
 * elegidos (para siempre, no a la papelera), mide el espacio y, si está casi
 * lleno, borra lo más viejo antes de tiempo; cierra lo que quedó «subiendo»; y
 * borra las carpetas de días vacíos. Ver src/lib/monitoreo/grabaciones.ts.
 *
 * SIN `CRON_SECRET`, como las demás rutas de cron del repo: es idempotente
 * (pegarle a mano sólo adelanta lo que iba a hacer) y contesta contadores, sin
 * nombres ni ids.
 */
import { NextResponse } from 'next/server'
import { mantenerGrabaciones } from '@/lib/monitoreo/grabaciones'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(): Promise<Response> {
  try {
    return NextResponse.json({ ok: true, ...(await mantenerGrabaciones()) })
  } catch (e) {
    console.error('[cron monitoreo-grabaciones]', e instanceof Error ? e.message : e)
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
