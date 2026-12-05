// =============================================================================
// src/lib/caja-efectivo.ts
// El cierre de la caja de efectivo con arqueo (mig 243). Módulo PURO: tipos,
// billetes y cuentas que comparten la pantalla y las server actions. Las cuentas
// de verdad (qué se espera en el cajón) viven en la base:
// `caja_efectivo_calcular`, que usan la previa y el cierre.
// =============================================================================

/**
 * Billetes en circulación, de mayor a menor. Lo que no está acá (monedas,
 * billetes viejos o uno nuevo) va en «Monedas y otros».
 */
export const BILLETES_ARS: readonly number[] = [20000, 10000, 2000, 1000, 500, 200, 100]

export interface LineaArqueo {
  valor: number
  cantidad: number
}

export interface ArqueoEfectivo {
  billetes: LineaArqueo[]
  otros: number
}

export function totalDelArqueo(arqueo: ArqueoEfectivo): number {
  const billetes = arqueo.billetes.reduce((s, l) => s + l.valor * l.cantidad, 0)
  return Math.round((billetes + (Number.isFinite(arqueo.otros) ? arqueo.otros : 0)) * 100) / 100
}

export type ResultadoArqueo = 'cuadra' | 'faltan' | 'sobran'

/** Medio peso de tolerancia por redondeo; cualquier otra diferencia se dice. */
export function resultadoDeDiferencia(diferencia: number): ResultadoArqueo {
  if (Math.abs(diferencia) < 0.5) return 'cuadra'
  return diferencia < 0 ? 'faltan' : 'sobran'
}

/** Lo que devuelve `caja_efectivo_calcular`, en camelCase. */
export interface EstadoCajaEfectivo {
  branchId: string
  timezone: string
  /** Desde cuándo cuenta: el cierre vigente anterior o el comienzo del día. */
  desde: string
  /** Primer instante que entra en la cuenta (desde + 1 µs si hubo cierre). */
  inicio: string
  hasta: string
  localDate: string
  cierreAnterior: {
    id: string
    hasta: string
    fondoSiguiente: number
    cerradoPor: string
    contado: number
    diferencia: number
  } | null
  fondoInicial: number
  fondoOrigen: 'cierre_anterior' | 'sucursal'
  fondoSucursal: number
  cobrosEfectivo: number
  cantidadCobros: number
  propinasEfectivo: number
  gastosEfectivo: number
  esperado: number
}

export interface MovimientoEfectivo {
  visitId: string
  hora: string
  barbero: string
  cliente: string
  /** Lo que entró en efectivo por el corte (sin la seña). 0 si se pagó con otro medio. */
  monto: number
  /** Propina en efectivo (0 si no hubo o fue por otro medio). */
  propina: number
}

export interface GastoEfectivo {
  id: string
  hora: string
  categoria: string
  descripcion: string | null
  monto: number
}

export interface CierreCaja {
  id: string
  localDate: string
  desde: string
  hasta: string
  fondoInicial: number
  fondoOrigen: 'cierre_anterior' | 'sucursal'
  cobrosEfectivo: number
  cantidadCobros: number
  propinasEfectivo: number
  gastosEfectivo: number
  esperado: number
  contado: number
  diferencia: number
  fondoSiguiente: number
  retiro: number
  arqueo: ArqueoEfectivo
  notas: string | null
  cerradoPor: string
  anulado: { at: string; por: string | null; motivo: string | null } | null
}

function numero(x: unknown): number {
  const n = Number(x)
  return Number.isFinite(n) ? n : 0
}

/** Convierte la fila de `cierres_caja` (snake_case, numeric como texto) a `CierreCaja`. */
export function cierreDesdeFila(f: Record<string, unknown>): CierreCaja {
  const arqueoCrudo = (f.arqueo ?? {}) as { billetes?: unknown; otros?: unknown }
  const billetes = Array.isArray(arqueoCrudo.billetes)
    ? (arqueoCrudo.billetes as Record<string, unknown>[]).map((l) => ({
        valor: numero(l.valor),
        cantidad: numero(l.cantidad),
      }))
    : []
  return {
    id: String(f.id),
    localDate: String(f.local_date ?? ''),
    desde: String(f.desde ?? ''),
    hasta: String(f.hasta ?? ''),
    fondoInicial: numero(f.fondo_inicial),
    fondoOrigen: f.fondo_origen === 'cierre_anterior' ? 'cierre_anterior' : 'sucursal',
    cobrosEfectivo: numero(f.cobros_efectivo),
    cantidadCobros: numero(f.cantidad_cobros),
    propinasEfectivo: numero(f.propinas_efectivo),
    gastosEfectivo: numero(f.gastos_efectivo),
    esperado: numero(f.esperado),
    contado: numero(f.contado),
    diferencia: numero(f.diferencia),
    fondoSiguiente: numero(f.fondo_siguiente),
    retiro: numero(f.retiro),
    arqueo: { billetes, otros: numero(arqueoCrudo.otros) },
    notas: (f.notas as string | null) ?? null,
    cerradoPor: String(f.cerrado_por_nombre ?? ''),
    anulado: f.anulado_at
      ? {
          at: String(f.anulado_at),
          por: (f.anulado_por_nombre as string | null) ?? null,
          motivo: (f.motivo_anulacion as string | null) ?? null,
        }
      : null,
  }
}

/** Convierte el JSON de `caja_efectivo_calcular` a `EstadoCajaEfectivo`. */
export function estadoDesdeCalculo(j: Record<string, unknown>): EstadoCajaEfectivo {
  const anterior = j.cierre_anterior as Record<string, unknown> | null | undefined
  return {
    branchId: String(j.branch_id),
    timezone: String(j.timezone ?? 'America/Argentina/Buenos_Aires'),
    desde: String(j.desde),
    inicio: String(j.inicio),
    hasta: String(j.hasta),
    localDate: String(j.local_date),
    cierreAnterior: anterior
      ? {
          id: String(anterior.id),
          hasta: String(anterior.hasta),
          fondoSiguiente: numero(anterior.fondo_siguiente),
          cerradoPor: String(anterior.cerrado_por_nombre ?? ''),
          contado: numero(anterior.contado),
          diferencia: numero(anterior.diferencia),
        }
      : null,
    fondoInicial: numero(j.fondo_inicial),
    fondoOrigen: j.fondo_origen === 'cierre_anterior' ? 'cierre_anterior' : 'sucursal',
    fondoSucursal: numero(j.fondo_sucursal),
    cobrosEfectivo: numero(j.cobros_efectivo),
    cantidadCobros: numero(j.cantidad_cobros),
    propinasEfectivo: numero(j.propinas_efectivo),
    gastosEfectivo: numero(j.gastos_efectivo),
    esperado: numero(j.esperado),
  }
}
