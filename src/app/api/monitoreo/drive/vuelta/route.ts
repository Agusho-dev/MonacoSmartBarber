// =============================================================================
// GET /api/monitoreo/drive/vuelta — el regreso de Google al conectar el Drive
// donde se guardan las grabaciones de las cámaras (Monitoreo → Grabación).
//
// Candados (como el OAuth de la conciliación con Mercado Pago):
//   1. El `state` se QUEMA con un UPDATE condicional antes de canjear el code
//      (que también es de un solo uso): la fila que vuelve prueba que este pedido,
//      y no otro, lo consumió. Vive 10 minutos.
//   2. El `code` se canjea acá, con el client_secret y el code_verifier (PKCE)
//      guardado con el state: un code interceptado no sirve sin él.
//   3. La conexión queda CONFIRMADA sólo si vuelve la misma sesión del dashboard
//      que la pidió y todavía puede configurarla. Si no (la app instalada en el
//      iPhone abre Google en otra hoja, sin la sesión), queda guardada pero sin
//      grabar hasta que alguien confirme en la pantalla que la cuenta es la correcta.
//   4. Si en la pantalla de Google destildaron el permiso de Drive, no se guarda.
//
// Nunca pone un token ni un mensaje de Google en la URL: sólo un motivo corto.
// =============================================================================

import { NextResponse, type NextRequest } from 'next/server'
import { accesoMonitoreo } from '@/lib/monitoreo/acceso'
import * as api from '@/lib/monitoreo/drive/api'
import { appDrive, avisarPuentes, redirectUriDrive, urlsGoogle } from '@/lib/monitoreo/drive/servidor'
import { nombreDeRaiz } from '@/lib/monitoreo/grabacion'
import { puedeConfigurarGrabacion } from '@/lib/monitoreo/grabaciones'
import { cifrarSecreto, descifrarSecreto } from '@/lib/crypto/secretos'
import { createAdminClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Resultado = 'conectado' | 'confirmar' | 'vencido' | 'cancelado' | 'sin_permiso' | 'fallo'

/** Las redirecciones salen del dominio del redirect configurado, nunca del header del pedido. */
function volver(r: Resultado): NextResponse {
  const url = new URL('/dashboard/monitoreo', new URL(redirectUriDrive()).origin)
  url.searchParams.set('drive', r)
  return NextResponse.redirect(url)
}

interface FilaState { organization_id: string; creado_por: string | null; code_verifier: string; expira_at: string }

export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams
  const state = p.get('state')
  const code = p.get('code')
  if (!state || !state.startsWith('gdr_') || state.length > 120) return volver('vencido')

  const admin = createAdminClient()
  const ahora = new Date()
  const { data: fila, error: errState } = await admin
    .from('monitoreo_drive_estados')
    .update({ usado_at: ahora.toISOString() })
    .eq('state', state)
    .is('usado_at', null)
    .select('organization_id, creado_por, code_verifier, expira_at')
    .maybeSingle<FilaState>()
  if (errState) {
    console.error('[monitoreo-drive] quemar el state:', errState.message)
    return volver('fallo')
  }
  if (!fila || Date.parse(fila.expira_at) < ahora.getTime()) return volver('vencido')
  // Tocó «Cancelar» en Google (o volvió sin code).
  if (p.get('error') || !code) return volver('cancelado')

  const app = appDrive()
  if (!app) return volver('fallo')
  const urls = urlsGoogle()

  let tokens: api.Tokens
  try {
    tokens = await api.canjearCodigo(app, code, fila.code_verifier, urls)
  } catch (e) {
    console.error('[monitoreo-drive] canje:', e instanceof Error ? e.message : e)
    return volver(e instanceof api.ErrorDrive && e.revocado ? 'vencido' : 'fallo')
  }
  // Google deja destildar cada permiso: sin el de Drive no hay dónde guardar.
  if (!tokens.alcances.includes(api.ALCANCE_DRIVE)) {
    await api.revocar(tokens.acceso, urls)
    return volver('sin_permiso')
  }
  if (!tokens.refresh) {
    console.error('[monitoreo-drive] Google no devolvió el permiso duradero')
    return volver('fallo')
  }

  try {
    const cuenta = await api.leerCuenta(tokens.acceso, urls)
    if (!cuenta.email) throw new Error('Google no dijo de qué cuenta es')
    const { data: org } = await admin.from('organizations').select('name').eq('id', fila.organization_id).maybeSingle()
    const nombre = nombreDeRaiz((org?.name as string | null) ?? '')
    // La carpeta de todo: si ya estaba (se vuelve a conectar la misma cuenta), la misma.
    const raiz = (await api.buscarCarpeta(tokens.acceso, nombre, 'root', urls)) ?? (await api.crearCarpeta(tokens.acceso, nombre, 'root', urls))

    // ¿Volvió quien la pidió, y todavía puede configurarla?
    let confirmada = false
    try {
      const acceso = await accesoMonitoreo()
      confirmada = !!acceso && acceso.usuario === fila.creado_por && acceso.orgId === fila.organization_id && (await puedeConfigurarGrabacion(acceso))
    } catch {
      confirmada = false
    }

    const { data: antes } = await admin.from('monitoreo_ajustes').select('drive_refresh_cifrado, drive_cuenta').eq('organization_id', fila.organization_id).maybeSingle()
    const iso = new Date().toISOString()
    const { error } = await admin.from('monitoreo_ajustes').upsert(
      {
        organization_id: fila.organization_id,
        drive_cuenta: cuenta.email,
        drive_nombre: cuenta.nombre || null,
        drive_refresh_cifrado: await cifrarSecreto(tokens.refresh),
        drive_acceso_cifrado: await cifrarSecreto(tokens.acceso),
        drive_acceso_vence_at: new Date(Date.now() + (tokens.venceEnS - 60) * 1000).toISOString(),
        drive_carpeta_id: raiz,
        drive_estado: 'conectado',
        drive_error: null,
        drive_error_at: null,
        drive_conectado_at: iso,
        drive_conectado_por: fila.creado_por,
        drive_confirmado_at: confirmada ? iso : null,
        drive_espacio: { limite: cuenta.limite, usado: cuenta.usado, at: iso },
        // Se conecta para grabar: queda prendida.
        grabacion_activa: true,
        actualizado_por: fila.creado_por,
        updated_at: iso,
      },
      { onConflict: 'organization_id' },
    )
    if (error) throw new Error(error.message)
    await admin
      .from('monitoreo_drive_carpetas')
      .upsert({ organization_id: fila.organization_id, cuenta: cuenta.email, clave: 'raiz', drive_id: raiz }, { onConflict: 'organization_id,cuenta,clave' })

    // El permiso de la cuenta anterior ya no se usa. Sólo si es OTRA cuenta: revocar
    // uno de la misma le saca a la app todo el acceso, también el que se acaba de dar.
    if (antes?.drive_refresh_cifrado && antes.drive_cuenta && antes.drive_cuenta !== cuenta.email) {
      const viejo = await descifrarSecreto(antes.drive_refresh_cifrado as string).catch(() => null)
      if (viejo) await api.revocar(viejo, urls)
    }
    if (confirmada) await avisarPuentes(admin, fila.organization_id)
    return volver(confirmada ? 'conectado' : 'confirmar')
  } catch (e) {
    console.error('[monitoreo-drive] guardar la conexión:', e instanceof Error ? e.message : e)
    return volver('fallo')
  }
}
