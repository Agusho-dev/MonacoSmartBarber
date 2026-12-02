// GET /puente → la misma página para la tablet, sin código: se escribe en la app.

import { esOrigenSeguro } from '@/lib/monitoreo/instalador'
import { paginaTablet } from '@/lib/monitoreo/pagina-tablet'
import { buildAppUrl } from '@/lib/app-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const servidor = await buildAppUrl()
  if (!esOrigenSeguro(servidor)) return new Response(null, { status: 500 })
  return new Response(paginaTablet({ codigo: null, servidor }), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' } })
}
