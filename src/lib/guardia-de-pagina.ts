import 'server-only'

// =============================================================================
// src/lib/guardia-de-pagina.ts
// La guarda de las páginas del dashboard (5/dic/2026). Esconder la pestaña del
// menú no protege nada: cualquier pantalla se abre escribiendo la dirección.
// Cada página sin guard propio empieza con `await exigirAccesoARuta('/dashboard/…')`
// y lo que pide cada ruta está en src/lib/navegacion/permisos-de-ruta.ts.
// =============================================================================

import { cache } from 'react'
import { redirect } from 'next/navigation'
import { getCurrentUserAccess } from '@/lib/actions/permissions-gate'
import { cumpleRequisito, primeraRutaPermitida, requisitoDeRuta } from '@/lib/navegacion/permisos-de-ruta'

/** El acceso del usuario, una sola vez por request (la guarda y la página lo comparten). */
export const accesoDelUsuario = cache(getCurrentUserAccess)

/**
 * Si quien abre la página no tiene lo que pide `ruta`, lo manda a la primera
 * pantalla que sí puede abrir (o a Mi cuenta). Va FUERA de cualquier try/catch:
 * `redirect` corta tirando.
 */
export async function exigirAccesoARuta(ruta: string): Promise<void> {
  const requisito = requisitoDeRuta(ruta)
  if (!requisito) return
  const acceso = await accesoDelUsuario()
  if (cumpleRequisito(requisito, acceso)) return
  redirect(primeraRutaPermitida(acceso.permisos, ruta))
}
