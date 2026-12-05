// =============================================================================
// src/lib/navegacion/permisos-de-ruta.ts
// Qué hace falta para ABRIR cada pantalla del dashboard (5/dic/2026).
//
// Hasta acá los permisos de un rol sólo escondían la pestaña del menú: cualquier
// pantalla se abría escribiendo la dirección (auditoría del 21/oct/2026). Un
// encargado de la fila podía entrar a /dashboard/barberos y cambiarse el rol a
// admin. Cada página sin guard propio llama a `exigirAccesoARuta` con su ruta
// (src/lib/guardia-de-pagina.ts), y este módulo dice qué pide cada una.
//
// Módulo PURO (lo pueden usar pruebas de node). Las pestañas toman los permisos
// del menú (GRUPOS_NAV): si el menú no la muestra, la dirección tampoco la abre.
// Las pantallas que no son pestañas, acá abajo.
// =============================================================================

import { GRUPOS_NAV, coincideRuta } from './grupos'

export type RequisitoDeRuta =
  | { readonly tipo: 'permisos'; readonly permisos: readonly string[] }
  | { readonly tipo: 'duenos' }

export interface AccesoParaRuta {
  readonly permisos: Readonly<Record<string, boolean>>
  readonly esDuenoOAdmin: boolean
}

const PERMISOS = (...permisos: string[]): RequisitoDeRuta => ({ tipo: 'permisos', permisos })

/**
 * Pantallas fuera de las pestañas (alias y sub-pantallas) y pestañas cuya
 * página acepta más permisos que el menú. Alcanza con tener UNO.
 */
const REQUISITOS_EXTRA: Readonly<Record<string, RequisitoDeRuta>> = {
  '/dashboard/barberos': PERMISOS('staff.view'),
  '/dashboard/calendario': PERMISOS('staff.view', 'calendar.view'),
  '/dashboard/descansos': PERMISOS('breaks.view'),
  '/dashboard/disciplina': PERMISOS('discipline.view'),
  '/dashboard/incentivos': PERMISOS('incentives.view'),
  '/dashboard/sueldos': PERMISOS('salary.view'),
  '/dashboard/cuentas': PERMISOS('finances.view_accounts', 'finances.manage_accounts', 'finances.view'),
  // La página de Finanzas ya muestra «sin acceso» por sección: se abre con
  // cualquiera de los permisos de ver plata (el menú usa sólo los dos primeros).
  '/dashboard/finanzas': PERMISOS(
    'finances.view',
    'salary.view',
    'finances.view_summary',
    'finances.view_expenses',
    'finances.view_fixed',
    'finances.view_accounts',
  ),
  // La suscripción del SaaS (cancelar, apagar módulos): sólo dueños y admins.
  '/dashboard/billing': { tipo: 'duenos' },
}

/** Ruta → requisito, la más larga primero (gana /dashboard/configuracion/turnos sobre /dashboard/configuracion). */
const REQUISITOS: ReadonlyArray<readonly [string, RequisitoDeRuta]> = [
  ...new Map<string, RequisitoDeRuta>([
    ...GRUPOS_NAV.flatMap((g) => g.pestanas.map((p) => [p.href, PERMISOS(...p.permisos)] as const)),
    ...Object.entries(REQUISITOS_EXTRA),
  ]).entries(),
].sort((a, b) => b[0].length - a[0].length)

/** Lo que pide la ruta, o null si cualquiera con acceso al dashboard la puede abrir (Mi cuenta, el 404). */
export function requisitoDeRuta(pathname: string): RequisitoDeRuta | null {
  for (const [ruta, requisito] of REQUISITOS) {
    if (coincideRuta(ruta, pathname)) return requisito
  }
  return null
}

export function cumpleRequisito(requisito: RequisitoDeRuta | null, acceso: AccesoParaRuta): boolean {
  if (!requisito) return true
  if (requisito.tipo === 'duenos') return acceso.esDuenoOAdmin
  return requisito.permisos.some((k) => acceso.permisos[k] === true)
}

/**
 * La primera pestaña del menú que esta persona puede abrir (en el orden de los
 * grupos), salteando `excepto`; si no hay ninguna, Mi cuenta. Es adonde va quien
 * abre una pantalla sin permiso, y el inicio de /dashboard.
 */
export function primeraRutaPermitida(permisos: Readonly<Record<string, boolean>>, excepto?: string): string {
  for (const grupo of GRUPOS_NAV) {
    for (const p of grupo.pestanas) {
      if (excepto && coincideRuta(p.href, excepto)) continue
      if (p.permisos.some((k) => permisos[k] === true)) return p.href
    }
  }
  return '/dashboard/account'
}
