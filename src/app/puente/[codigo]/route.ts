// GET /puente/<código> → el instalador del puente de cámaras (Monitoreo).
//
// Es pública y no toca la base: el código va adentro del texto y recién se usa
// cuando la compu del local lo cambia por su secreto (api/monitoreo/puente/vincular).
// Con PowerShell sale el de Windows; con curl, el de Mac y Linux. En un navegador
// no hay nada para ver: explica qué hacer.

import { limpiarCodigo } from '@/lib/monitoreo/codigo'
import { esOrigenSeguro, instaladorUnix, instaladorWindows } from '@/lib/monitoreo/instalador'
import { buildAppUrl } from '@/lib/app-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const texto = (cuerpo: string, status = 200) => new Response(cuerpo, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' } })

export async function GET(req: Request, { params }: { params: Promise<{ codigo: string }> }): Promise<Response> {
  const codigo = limpiarCodigo((await params).codigo)
  const servidor = await buildAppUrl()
  const agente = req.headers.get('user-agent') ?? ''
  const windows = /powershell/i.test(agente)
  if (!codigo || !esOrigenSeguro(servidor)) {
    // Un texto que, si llega a un intérprete, sólo dice qué pasó.
    const aviso = 'Ese codigo no es valido. Genera uno nuevo en Monitoreo y copia el comando entero.'
    return texto(windows ? `Write-Host '${aviso}'\n` : `echo '${aviso}'\n`, windows || /curl|wget/i.test(agente) ? 200 : 404)
  }
  if (windows) return texto(instaladorWindows({ codigo, servidor }))
  if (/curl|wget/i.test(agente)) return texto(instaladorUnix({ codigo, servidor }))
  return texto('Esta direccion no se abre en el navegador: es parte del comando que se pega en la compu del local.\nCopialo entero desde el panel, en Monitoreo.\n')
}
