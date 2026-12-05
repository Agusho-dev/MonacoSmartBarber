// =============================================================================
// src/lib/historial/acciones.ts
// Qué se anota en el historial de acciones (mig 243) y cómo se cuenta en
// pantalla. Módulo PURO: lo usan el servidor al registrar y la pantalla
// /dashboard/historial al leer.
//
// El detalle guarda FOTOS (nombres, montos) además de los ids: el historial se
// tiene que poder leer igual aunque el cliente cambie de nombre o el barbero se
// dé de baja.
// =============================================================================

export type GrupoHistorial = 'fila' | 'descansos' | 'caja' | 'equipo'

export const ACCIONES_HISTORIAL = {
  cliente_agregado: { grupo: 'fila', etiqueta: 'Agregó a la fila' },
  cliente_movido: { grupo: 'fila', etiqueta: 'Movió de barbero' },
  cliente_reordenado: { grupo: 'fila', etiqueta: 'Cambió el orden' },
  cliente_quitado: { grupo: 'fila', etiqueta: 'Sacó de la fila' },
  corte_iniciado: { grupo: 'fila', etiqueta: 'Inició un corte' },
  corte_cancelado: { grupo: 'fila', etiqueta: 'Canceló un corte' },
  corte_cobrado: { grupo: 'fila', etiqueta: 'Cobró' },
  asesoria_cerrada: { grupo: 'fila', etiqueta: 'Cerró una asesoría sin cobro' },
  descanso_asignado: { grupo: 'descansos', etiqueta: 'Dio un descanso' },
  descanso_movido: { grupo: 'descansos', etiqueta: 'Movió un descanso' },
  descanso_cancelado: { grupo: 'descansos', etiqueta: 'Canceló un descanso' },
  descanso_aprobado: { grupo: 'descansos', etiqueta: 'Aprobó un descanso' },
  descanso_rechazado: { grupo: 'descansos', etiqueta: 'Rechazó un descanso' },
  caja_cerrada: { grupo: 'caja', etiqueta: 'Cerró la caja' },
  caja_cierre_anulado: { grupo: 'caja', etiqueta: 'Anuló un cierre de caja' },
  equipo_alta: { grupo: 'equipo', etiqueta: 'Sumó a alguien al equipo' },
  equipo_editado: { grupo: 'equipo', etiqueta: 'Editó a alguien del equipo' },
  equipo_acceso: { grupo: 'equipo', etiqueta: 'Cambió un acceso al sistema' },
  equipo_baja: { grupo: 'equipo', etiqueta: 'Dio de baja a alguien del equipo' },
} as const satisfies Record<string, { grupo: GrupoHistorial; etiqueta: string }>

export type AccionHistorial = keyof typeof ACCIONES_HISTORIAL

export const GRUPOS_HISTORIAL: Readonly<Record<GrupoHistorial, string>> = {
  fila: 'Fila',
  descansos: 'Descansos',
  caja: 'Caja',
  equipo: 'Equipo',
}

export function esAccionHistorial(x: unknown): x is AccionHistorial {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(ACCIONES_HISTORIAL, x)
}

/** Las acciones de un grupo (para filtrar en la base). */
export function accionesDelGrupo(grupo: GrupoHistorial): AccionHistorial[] {
  return (Object.keys(ACCIONES_HISTORIAL) as AccionHistorial[]).filter(
    (a) => ACCIONES_HISTORIAL[a].grupo === grupo,
  )
}

export type MetodoDePago = 'cash' | 'card' | 'transfer'

/**
 * Lo que se guarda en `historial_acciones.detalle`. Todo opcional: cada acción
 * usa lo suyo. Los nombres son la foto del momento.
 */
export interface DetalleHistorial {
  /** Nombre del cliente. */
  cliente?: string | null
  /** Barbero afectado (el de la fila, el del descanso, el del corte). */
  barbero?: string | null
  /** De dónde a dónde (null = Menor espera). */
  de?: string | null
  a?: string | null
  /** cliente_reordenado: hacia dónde lo corrieron dentro de la misma fila. */
  direccion?: 'adelante' | 'atras'
  /** cliente_quitado: el motivo que quedó en la entrada. */
  motivo?: string | null
  /** El corte cobrado / el arqueo. */
  monto?: number
  metodo?: MetodoDePago
  propina?: number
  metodoPropina?: MetodoDePago | null
  descuento?: number
  /** Descansos. */
  descanso?: string | null
  minutos?: number | null
  arranco?: boolean
  vueltas?: number
  /** Cierre de caja. */
  cierreId?: string
  esperado?: number
  contado?: number
  diferencia?: number
  retiro?: number
  fondoSiguiente?: number
  cantidadCobros?: number
  horaDelCierre?: string
  motivoAnulacion?: string | null
  /** Equipo: a quién, qué cambió y qué acceso. */
  persona?: string | null
  cambios?: string[]
  rol?: string | null
  acceso?: 'creado' | 'email' | 'contrasena' | 'email_y_contrasena'
}

export type TonoHistorial = 'neutro' | 'bien' | 'aviso' | 'peligro'

const NOMBRE_DEL_METODO: Readonly<Record<MetodoDePago, string>> = {
  cash: 'efectivo',
  card: 'tarjeta',
  transfer: 'transferencia',
}

/** $12.345 (sin decimales si no hacen falta), como `formatCurrency` en el resto del dashboard. */
export function pesos(n: number | null | undefined): string {
  const v = Number(n ?? 0)
  const redondo = Math.round(v * 100) / 100
  return (
    '$' +
    redondo.toLocaleString('es-AR', {
      minimumFractionDigits: Number.isInteger(redondo) ? 0 : 2,
      maximumFractionDigits: 2,
    })
  )
}

function quien(n: string | null | undefined, porDefecto: string): string {
  const t = (n ?? '').trim()
  return t || porDefecto
}

function fila(n: string | null | undefined): string {
  const t = (n ?? '').trim()
  return t ? `la fila de ${t}` : 'Menor espera'
}

/**
 * La frase de una entrada del historial, sin el sujeto (la pantalla pone
 * adelante quién lo hizo): «sacó a Juan Pérez de la fila de Fabri · no se
 * presentó». Y el tono con que se pinta.
 */
export function describirAccion(
  accion: string,
  d: DetalleHistorial | null | undefined,
): { texto: string; tono: TonoHistorial } {
  const det = d ?? {}
  const cliente = quien(det.cliente, 'un cliente')
  const barbero = quien(det.barbero, 'un barbero')

  switch (accion) {
    case 'cliente_agregado':
      return {
        texto: det.barbero ? `agregó a ${cliente} a la fila de ${det.barbero}` : `agregó a ${cliente} a Menor espera`,
        tono: 'neutro',
      }
    case 'cliente_movido':
      return { texto: `movió a ${cliente} de ${fila(det.de)} a ${fila(det.a)}`, tono: 'neutro' }
    case 'cliente_reordenado':
      return {
        texto: `pasó a ${cliente} más ${det.direccion === 'atras' ? 'atrás' : 'adelante'} en ${fila(det.barbero)}`,
        tono: 'neutro',
      }
    case 'cliente_quitado': {
      const donde = det.barbero ? ` de la fila de ${det.barbero}` : ' de la fila'
      const porQue = det.motivo === 'no_show' ? ' · no se presentó' : ''
      return { texto: `sacó a ${cliente}${donde}${porQue}`, tono: 'peligro' }
    }
    case 'corte_iniciado':
      return { texto: `inició el corte de ${cliente} con ${barbero}`, tono: 'neutro' }
    case 'corte_cancelado':
      return { texto: `canceló el corte en curso de ${cliente} con ${barbero} (no se cobró)`, tono: 'peligro' }
    case 'corte_cobrado': {
      const metodo = det.metodo ? ` en ${NOMBRE_DEL_METODO[det.metodo]}` : ''
      const propina = det.propina && det.propina > 0 ? ` + ${pesos(det.propina)} de propina` : ''
      const descuento = det.descuento && det.descuento > 0 ? ` (descuento ${pesos(det.descuento)})` : ''
      return {
        texto: `cobró ${pesos(det.monto)}${metodo}${propina}${descuento} a ${cliente} · ${barbero}`,
        tono: 'bien',
      }
    }
    case 'asesoria_cerrada':
      return { texto: `cerró la asesoría de ${cliente} con ${barbero} sin cobrar`, tono: 'aviso' }
    case 'descanso_asignado': {
      const tipo = det.descanso ? ` (${det.descanso}${det.minutos ? `, ${det.minutos} min` : ''})` : ''
      const cuando = det.arranco === false ? ' · arranca cuando termine el corte' : ''
      return { texto: `le dio un descanso a ${barbero}${tipo}${cuando}`, tono: 'aviso' }
    }
    case 'descanso_movido':
      return { texto: `movió el descanso de ${quien(det.de, 'un barbero')} a ${quien(det.a, 'otro barbero')}`, tono: 'aviso' }
    case 'descanso_cancelado':
      return { texto: `canceló el descanso de ${barbero}`, tono: 'neutro' }
    case 'descanso_aprobado': {
      const tipo = det.descanso ? ` (${det.descanso})` : ''
      const vueltas = det.vueltas && det.vueltas > 0 ? ` · después de ${det.vueltas} corte${det.vueltas === 1 ? '' : 's'}` : ''
      return { texto: `aprobó el descanso de ${barbero}${tipo}${vueltas}`, tono: 'aviso' }
    }
    case 'descanso_rechazado':
      return { texto: `rechazó el pedido de descanso de ${barbero}`, tono: 'neutro' }
    case 'caja_cerrada': {
      const dif = Number(det.diferencia ?? 0)
      const cierre = `cerró la caja: contó ${pesos(det.contado)} (esperado ${pesos(det.esperado)})`
      if (Math.abs(dif) < 0.005) return { texto: `${cierre} · cuadra`, tono: 'bien' }
      return {
        texto: `${cierre} · ${dif < 0 ? 'faltan' : 'sobran'} ${pesos(Math.abs(dif))}`,
        tono: dif < 0 ? 'peligro' : 'aviso',
      }
    }
    case 'caja_cierre_anulado': {
      const hora = det.horaDelCierre ? ` de las ${det.horaDelCierre}` : ''
      const motivo = det.motivoAnulacion ? `: «${det.motivoAnulacion}»` : ''
      return { texto: `anuló el cierre de caja${hora}${motivo}`, tono: 'aviso' }
    }
    case 'equipo_alta':
      return {
        texto: `sumó a ${quien(det.persona, 'alguien')} al equipo${det.rol ? ` como ${det.rol}` : ''}`,
        tono: 'neutro',
      }
    case 'equipo_editado': {
      const cambios = det.cambios && det.cambios.length > 0 ? `: ${det.cambios.join(' · ')}` : ''
      const tocaRoles = (det.cambios ?? []).some((c) => c.startsWith('rol'))
      return { texto: `editó a ${quien(det.persona, 'alguien del equipo')}${cambios}`, tono: tocaRoles ? 'aviso' : 'neutro' }
    }
    case 'equipo_acceso': {
      const persona = quien(det.persona, 'alguien del equipo')
      const texto =
        det.acceso === 'creado'
          ? `le dio usuario para entrar al sistema a ${persona}`
          : det.acceso === 'contrasena'
            ? `le cambió la contraseña a ${persona}`
            : det.acceso === 'email_y_contrasena'
              ? `le cambió el email y la contraseña a ${persona}`
              : `le cambió el email de acceso a ${persona}`
      return { texto, tono: 'aviso' }
    }
    case 'equipo_baja':
      return { texto: `dio de baja a ${quien(det.persona, 'alguien del equipo')}`, tono: 'peligro' }
    default:
      return { texto: accion.replace(/_/g, ' '), tono: 'neutro' }
  }
}
