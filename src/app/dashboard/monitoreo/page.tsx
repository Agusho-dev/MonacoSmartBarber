import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { accesoMonitoreo } from '@/lib/monitoreo/acceso'
import { leerMonitoreo, leerPulso } from '@/lib/monitoreo/datos'
import { abrirSesion } from '@/lib/monitoreo/servidor'
import { MonitoreoClient, type VueltaDrive } from './monitoreo-client'

// /dashboard/monitoreo — las cámaras de todas las sucursales, en vivo.
//
// El servidor resuelve quién es y qué sucursales ve, y ya deja armado el permiso
// para mirar: cuando la página termina de cargar en el navegador, el puente de
// cada local la está esperando. El video no pasa por acá (ver mig 242 y puente/).
//
// Enlaces: `#sucursal=<id>` abre una sola y `#camara=<id>` una cámara agrandada.

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Monitoreo | BarberOS' }

const VUELTAS: readonly VueltaDrive[] = ['conectado', 'confirmar', 'vencido', 'cancelado', 'sin_permiso', 'fallo']

export default async function MonitoreoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const acceso = await accesoMonitoreo()
  if (!acceso) redirect('/dashboard')
  // ?drive=… : volvió de Google al conectar el Drive de la grabación.
  const drive = (await searchParams).drive
  const vueltaDrive = acceso.permisos.gestionar && typeof drive === 'string' && (VUELTAS as readonly string[]).includes(drive) ? (drive as VueltaDrive) : null

  const [datos, pulso, abierta] = await Promise.all([
    // Si esto falla, que lo diga la pantalla de error: un mural vacío parecería «no hay cámaras».
    leerMonitoreo(acceso),
    leerPulso(acceso).catch((e: unknown) => {
      console.error('[monitoreo] pulso inicial:', e instanceof Error ? e.message : e)
      return null
    }),
    abrirSesion(acceso).catch((e: unknown) => {
      // La pantalla la vuelve a pedir sola.
      console.error('[monitoreo] sesión inicial:', e instanceof Error ? e.message : e)
      return null
    }),
  ])
  if (abierta) after(() => abierta.avisar())

  return <MonitoreoClient inicial={{ datos, pulso, sesion: abierta?.sesion ?? null, ahora: new Date().getTime() }} vueltaDrive={vueltaDrive} />
}
