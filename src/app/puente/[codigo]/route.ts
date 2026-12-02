// GET /puente/<código> → cómo se conecta un local con Monitoreo.
//
// Es pública y no toca la base: el código va adentro del texto y recién se usa
// cuando la tablet o la compu lo cambia por su secreto (api/monitoreo/puente/vincular).
// Con PowerShell sale el instalador de Windows; con curl, el de Mac y Linux; en un
// navegador, la página para instalar la app en la tablet.

import { limpiarCodigo } from '@/lib/monitoreo/codigo'
import { esOrigenSeguro, instaladorUnix, instaladorWindows } from '@/lib/monitoreo/instalador'
import { paginaTablet } from '@/lib/monitoreo/pagina-tablet'
import { buildAppUrl } from '@/lib/app-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const responder = (cuerpo: string, tipo: 'plain' | 'html', status = 200) =>
  new Response(cuerpo, { status, headers: { 'Content-Type': `text/${tipo}; charset=utf-8`, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' } })

export async function GET(req: Request, { params }: { params: Promise<{ codigo: string }> }): Promise<Response> {
  const codigo = limpiarCodigo((await params).codigo)
  const servidor = await buildAppUrl()
  const agente = req.headers.get('user-agent') ?? ''
  const windows = /powershell/i.test(agente)
  const unix = /curl|wget/i.test(agente)
  if (!esOrigenSeguro(servidor)) return responder('', 'plain', 500)
  if (!windows && !unix) return responder(paginaTablet({ codigo, servidor, invalido: !codigo }), 'html', codigo ? 200 : 404)
  if (!codigo) {
    // Un texto que, si llega a un intérprete, sólo dice qué pasó.
    const aviso = 'Ese codigo no es valido. Genera uno nuevo en Monitoreo y copia el comando entero.'
    return responder(windows ? `Write-Host '${aviso}'\n` : `echo '${aviso}'\n`, 'plain')
  }
  return responder(windows ? instaladorWindows({ codigo, servidor }) : instaladorUnix({ codigo, servidor }), 'plain')
}
