/**
 * Cartelera de la app de clientes (`billboard_items`, migs 034 y 240).
 *
 * Reglas puras que comparten el editor de `/dashboard/app-movil` y las server
 * actions de `src/lib/actions/cartelera.ts`: a dónde puede llevar un banner,
 * cómo «del 1 al 15 de diciembre» se vuelve un par de instantes y cuándo un
 * banner se ve en la app. Sin React ni Supabase, para que las dos puntas no se
 * separen.
 *
 * Cómo lo muestra la app (Monaco-mobile): en el Inicio, una tarjeta de 260×180
 * con la foto recortada, un degradé oscuro abajo y el título (2 renglones) y el
 * subtítulo (2 renglones) encima; en `/billboard`, la misma foto a pantalla
 * completa, en vertical. El color sólo se usa en esa pantalla y sólo si no hay
 * foto. Los banners salen en `sort_order` y los ve todo el mundo: la app no
 * tiene sucursal (24/ago/2026).
 */

import { getTzOffsetISO } from '@/lib/time-utils'

// ─── Textos ──────────────────────────────────────────────────────────────────

/** La tarjeta del Inicio corta en 2 renglones de ~22 letras: lo demás no se ve. */
export const LIMITE_TITULO = 60
export const LIMITE_SUBTITULO = 140

// ─── Destinos ────────────────────────────────────────────────────────────────

/**
 * Lo que va en `link_type`. La app (`_abrirCartelera` en `home_screen.dart` y
 * `billboard_screen.dart`) entiende exactamente estos tres; con cualquier otro
 * valor, tocar el banner no hace nada. El editor viejo escribía `'screen'`, que
 * la app nunca entendió.
 */
export const TIPOS_DE_DESTINO = ['route', 'branch', 'url'] as const
export type TipoDeDestino = (typeof TIPOS_DE_DESTINO)[number]

export interface DestinoBanner {
  readonly tipo: TipoDeDestino
  readonly valor: string
}

export interface PantallaDeLaApp {
  readonly ruta: string
  readonly etiqueta: string
}

/**
 * Pantallas a las que puede llevar un banner. Espeja `rutasInternasDeContenido`
 * de `Monaco-mobile/lib/core/deeplink/deep_link_handler.dart`, la lista blanca
 * con la que la app decide si navega: una ruta que no esté allá, la app no la
 * abre («Este enlace no está disponible»). Si se suma una pantalla allá, se suma
 * acá. Afuera, a propósito, `/home`: el banner ya se ve en el Inicio.
 *
 * A un cliente sin cuenta, las pantallas personales (puntos, turnos, perfil…)
 * lo devuelven al Inicio: el router de la app tiene su propia lista para el
 * modo invitado.
 */
export const PANTALLAS_DE_LA_APP: readonly PantallaDeLaApp[] = [
  { ruta: '/turnos/reservar', etiqueta: 'Reservar un turno' },
  { ruta: '/rewards', etiqueta: 'Premios' },
  { ruta: '/points', etiqueta: 'Mis puntos' },
  { ruta: '/categoria', etiqueta: 'Mi categoría' },
  { ruta: '/invitar', etiqueta: 'Invitá a un amigo' },
  { ruta: '/mis-premios', etiqueta: 'Mis premios' },
  { ruta: '/convenios', etiqueta: 'Convenios' },
  { ruta: '/mis-canjes', etiqueta: 'Mis canjes de convenios' },
  { ruta: '/occupancy', etiqueta: 'Sucursales y espera en vivo' },
  { ruta: '/turnos', etiqueta: 'Mis turnos' },
  { ruta: '/visits', etiqueta: 'Mis visitas' },
  { ruta: '/reviews', etiqueta: 'Mis reseñas' },
  { ruta: '/notificaciones', etiqueta: 'Notificaciones' },
  { ruta: '/profile', etiqueta: 'Mi perfil' },
  { ruta: '/billboard', etiqueta: 'Toda la cartelera' },
]

/**
 * La sucursal `test` existe en prod y toma turnos, pero la app la esconde salvo
 * en el modo prueba (`is_test` en `/api/mobile/turnos/branches`): un banner que
 * llevara ahí se la mostraría a todos.
 */
export function esSucursalVisibleEnLaApp(slug: string | null): boolean {
  return slug !== 'test'
}

export function etiquetaDePantalla(ruta: string): string | null {
  return PANTALLAS_DE_LA_APP.find(p => p.ruta === ruta)?.etiqueta ?? null
}

/** Lo que la app abre en el navegador: sólo http/https con dominio. */
export function esUrlWeb(valor: string): boolean {
  try {
    const u = new URL(valor)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.')
  } catch {
    return false
  }
}

/** La foto del banner: https sí o sí (iOS no carga imágenes por http). */
export function esUrlDeImagen(valor: string): boolean {
  return esUrlWeb(valor) && valor.toLowerCase().startsWith('https://')
}

/**
 * `null` si el destino sirve; si no, el motivo en castellano. Un banner sin
 * destino es válido: se ve y no lleva a ningún lado.
 */
export function problemaDelDestino(
  destino: DestinoBanner | null,
  sucursalesDeLaOrg: ReadonlySet<string>,
): string | null {
  if (!destino) return null
  const valor = destino.valor.trim()
  switch (destino.tipo) {
    case 'route':
      return etiquetaDePantalla(valor) ? null : 'Elegí la pantalla de la app a la que lleva el banner.'
    case 'branch':
      return sucursalesDeLaOrg.has(valor) ? null : 'Elegí la sucursal a la que lleva el banner.'
    case 'url':
      return esUrlWeb(valor) ? null : 'La dirección tiene que ser completa, con https:// adelante.'
  }
}

/** Para la lista: «Lleva a Premios», «Lleva a Rondeau», «Abre instagram.com». */
export function describirDestino(
  linkType: string | null,
  linkValue: string | null,
  nombreDeSucursal: (id: string) => string | undefined,
): string | null {
  const valor = linkValue?.trim()
  if (!linkType || !valor) return null
  if (linkType === 'route') {
    const etiqueta = etiquetaDePantalla(valor)
    return etiqueta ? `Lleva a ${etiqueta}` : `Destino que la app no reconoce (${valor})`
  }
  if (linkType === 'branch') {
    const nombre = nombreDeSucursal(valor)
    return nombre ? `Lleva a la sucursal ${nombre}` : 'Lleva a una sucursal que ya no existe'
  }
  if (linkType === 'url') {
    try {
      return `Abre ${new URL(valor).hostname.replace(/^www\./, '')}`
    } catch {
      return `Dirección inválida (${valor})`
    }
  }
  return `Destino que la app no reconoce (${linkType})`
}

// ─── Vigencia ────────────────────────────────────────────────────────────────

/** "YYYY-MM-DD" que existe en el calendario (no sólo con la forma). */
export function esFechaValida(fecha: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false
  const d = new Date(`${fecha}T12:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === fecha
}

/**
 * El offset de la zona ESE día (no el de hoy): con horario de verano, el de
 * diciembre y el de julio no coinciden. Argentina no tiene, otras orgs sí.
 */
function offsetDelDia(fecha: string, tz: string): string {
  return getTzOffsetISO(new Date(`${fecha}T12:00:00Z`), tz)
}

/**
 * Instantes con los que se guarda la vigencia. Las fechas del editor son días
 * de la barbería: «hasta el 15» es hasta las 23:59 del 15 en su zona. El editor
 * viejo mandaba "2026-12-15" pelado, que Postgres leía como medianoche UTC: el
 * banner se apagaba el 14 a las 21:00 de Córdoba.
 */
export function comienzoDelDia(fecha: string, tz: string): string {
  return `${fecha}T00:00:00${offsetDelDia(fecha, tz)}`
}

export function finDelDia(fecha: string, tz: string): string {
  return `${fecha}T23:59:59.999${offsetDelDia(fecha, tz)}`
}

/** El día (YYYY-MM-DD) de un instante, en la zona de la barbería. */
export function fechaLocalDe(instante: string, tz: string): string {
  const d = new Date(instante)
  if (Number.isNaN(d.getTime())) return ''
  // en-CA formatea como YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}

export type EstadoDelBanner = 'visible' | 'pausado' | 'programado' | 'vencido'

/**
 * Lo mismo que decide la policy `public_read_billboard`, que es lo que la app
 * puede leer: activo y dentro de la vigencia. Si la policy cambia, cambia esto.
 */
export function estadoDelBanner(
  b: { is_active: boolean; starts_at: string | null; ends_at: string | null },
  ahora: Date = new Date(),
): EstadoDelBanner {
  if (!b.is_active) return 'pausado'
  if (b.starts_at && new Date(b.starts_at).getTime() > ahora.getTime()) return 'programado'
  if (b.ends_at && new Date(b.ends_at).getTime() < ahora.getTime()) return 'vencido'
  return 'visible'
}

// ─── Filas ───────────────────────────────────────────────────────────────────

/** Las columnas que lee el dashboard (`branch_id` quedó sin uso, mig 240). */
export const COLUMNAS_BANNER =
  'id, title, subtitle, image_url, bg_color, sort_order, is_active, starts_at, ends_at, link_type, link_value, created_at, updated_at'

export interface BannerCartelera {
  id: string
  title: string
  subtitle: string | null
  image_url: string | null
  bg_color: string | null
  sort_order: number
  is_active: boolean
  starts_at: string | null
  ends_at: string | null
  link_type: string | null
  link_value: string | null
  created_at: string
  updated_at: string
}

/** Lo que manda el editor. Las fechas son días de la barbería (YYYY-MM-DD). */
export interface BannerInput {
  id?: string
  titulo: string
  subtitulo: string
  imagenUrl: string | null
  color: string | null
  activo: boolean
  desde: string | null
  hasta: string | null
  destino: DestinoBanner | null
}
