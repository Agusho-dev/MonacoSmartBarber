// =============================================================================
// src/lib/tex/costo.ts
// Cuánto cuesta cada pedido a Claude, calculado AL GUARDAR el turno.
//
// Cada pedido se cobra con la tarifa del modelo que lo corrió (`TEX_MODELOS` en
// contrato.ts): el turno, con el que eligió la organización; el título, siempre
// con Haiku. Sonnet 5.5 y Opus 5.5 cobran igual todo su contexto. Haiku 5.5
// tiene dos tarifas y la elige el tamaño del prompt de CADA pedido (entrada sin
// caché + caché leída + caché escrita):
//   hasta 100K tokens   entrada $0,10 · salida $0,50 por millón
//   más de 100K tokens  entrada $0,50 · salida $2,50 por millón
// y la caché va atada a la entrada de esa tarifa. O sea, por encima de 100K
// todo cuesta 5 veces más.
//
// Un turno de Tex son varios pedidos (uno por paso de herramientas, más el del
// título) y cada uno cae en su tarifa. Con los tokens del turno ya sumados no se
// puede saber cuál cruzó el umbral: por eso el costo se suma pedido a pedido y
// se guarda en `usage.costoUsd`, y "Uso del mes" suma esos costos.
//
// PURO: sin imports de runtime fuera del contrato (lo prueban los tests con node).
// =============================================================================

import { modeloTex, type TexModeloInfo, type TexTarifa, type TexUso } from './contrato'

/** El `usage` de un pedido tal como lo devuelve la API (o el snapshot de un stream cortado). */
export interface UsoDePedido {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

type TokensDeUso = Pick<TexUso, 'entrada' | 'salida' | 'cacheLeido' | 'cacheEscrito'>

function tokens(n: number | null | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

/** Redondeo a la milmillonésima de dólar: evita la basura de coma flotante al sumar muchos pedidos. */
export function redondearUsd(n: number): number {
  return Math.round(n * 1e9) / 1e9
}

/** Lo que cuestan unos tokens con una tarifa dada. */
export function costoConTarifaUsd(uso: TokensDeUso, tarifa: TexTarifa): number {
  return redondearUsd(
    (tokens(uso.entrada) * tarifa.entrada +
      tokens(uso.salida) * tarifa.salida +
      tokens(uso.cacheLeido) * tarifa.cacheLeido +
      tokens(uso.cacheEscrito) * tarifa.cacheEscrito) /
      1_000_000,
  )
}

/** El costo de UN pedido, con la tarifa de su modelo (y, en Haiku, la de su tamaño de prompt). */
export function costoDePedidoUsd(u: UsoDePedido | null | undefined, modelo: TexModeloInfo): number {
  if (!u) return 0
  const uso: TokensDeUso = {
    entrada: tokens(u.input_tokens),
    salida: tokens(u.output_tokens),
    cacheLeido: tokens(u.cache_read_input_tokens),
    cacheEscrito: tokens(u.cache_creation_input_tokens),
  }
  const prompt = uso.entrada + uso.cacheLeido + uso.cacheEscrito
  const largo = modelo.tarifaPromptLargo
  return costoConTarifaUsd(uso, largo && prompt > largo.desde ? largo.tarifa : modelo.tarifa)
}

/**
 * Respaldo para un turno guardado sin `costoUsd` (anterior a este cálculo): todos esos
 * turnos son de Claude Haiku 5.5, así que van a su tarifa base. Puede quedarse corto si
 * algún pedido pasó los 100K.
 */
export function costoEstimadoConTarifaBaseUsd(uso: TokensDeUso): number {
  return costoConTarifaUsd(uso, modeloTex('haiku').tarifa)
}

/** Suma el `usage` de un pedido (tokens y su costo con la tarifa de `modelo`) al acumulado del turno. Muta `total`. */
export function sumarPedido(total: TexUso, u: UsoDePedido | null | undefined, modelo: TexModeloInfo): void {
  if (!u) return
  total.entrada += tokens(u.input_tokens)
  total.salida += tokens(u.output_tokens)
  total.cacheLeido += tokens(u.cache_read_input_tokens)
  total.cacheEscrito += tokens(u.cache_creation_input_tokens)
  total.costoUsd = redondearUsd((total.costoUsd ?? 0) + costoDePedidoUsd(u, modelo))
}

/** Dos acumulados en uno (el turno más el título). El modelo que queda es el del primero (el turno). */
export function sumarUsos(a: TexUso, b: TexUso): TexUso {
  const modelo = a.modelo ?? b.modelo
  return {
    entrada: a.entrada + b.entrada,
    salida: a.salida + b.salida,
    cacheLeido: a.cacheLeido + b.cacheLeido,
    cacheEscrito: a.cacheEscrito + b.cacheEscrito,
    costoUsd: redondearUsd((a.costoUsd ?? costoEstimadoConTarifaBaseUsd(a)) + (b.costoUsd ?? costoEstimadoConTarifaBaseUsd(b))),
    ...(modelo ? { modelo } : {}),
  }
}

/** Un acumulado vacío. */
export function usoVacio(): TexUso {
  return { entrada: 0, salida: 0, cacheLeido: 0, cacheEscrito: 0, costoUsd: 0 }
}
