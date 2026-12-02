import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { accesoMonitoreo } from '@/lib/monitoreo/acceso'
import { leerMonitoreo, leerPulso } from '@/lib/monitoreo/datos'
import { abrirSesion } from '@/lib/monitoreo/servidor'
import { MonitoreoClient } from './monitoreo-client'

// /dashboard/monitoreo — las cámaras de todas las sucursales, en vivo.
//
// El servidor resuelve quién es y qué sucursales ve, y ya deja armado el permiso
// para mirar: cuando la página termina de cargar en el navegador, el puente de
// cada local la está esperando. El video no pasa por acá (ver mig 242 y puente/).
//
// Enlaces: `#sucursal=<id>` abre una sola y `#camara=<id>` una cámara agrandada.

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Monitoreo | BarberOS' }

export default async function MonitoreoPage() {
  const acceso = await accesoMonitoreo()
  if (!acceso) redirect('/dashboard')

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

  return <MonitoreoClient inicial={{ datos, pulso, sesion: abierta?.sesion ?? null, ahora: new Date().getTime() }} />
}
