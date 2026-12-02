// =============================================================================
// El motor del mural: dónde va cada cámara.
//
// Cada sucursal es un bloque con su título, sus cámaras y lo que pasa en el local
// (el «pulso»). El motor prueba todas las maneras de armarlo —cuántos bloques por
// fila, cuántas cámaras por fila adentro del bloque, el pulso abajo o al
// costado— y se queda con la que muestra las cámaras MÁS GRANDES sin scrollear.
//
// Devuelve posiciones, no elementos: el mural dibuja cada cámara una sola vez y
// al cambiar de vista la mueve. Por eso el video no se corta nunca.
//
// Módulo PURO: sin React ni DOM. Pruebas: puente/pruebas/acomodar.test.mts.
// =============================================================================

export interface Rect { x: number; y: number; w: number; h: number }

export interface BloqueEntrada { id: string; camaras: readonly string[] }

export interface BloqueSalida {
  id: string
  titulo: Rect
  pulso: Rect
  /** `renglon`: una línea abajo. `lista`: hay lugar para un barbero por renglón. */
  forma: 'renglon' | 'lista'
}

export interface Mural {
  camaras: Map<string, Rect>
  bloques: BloqueSalida[]
  /** Lo que mide de alto. Si es más que el lugar, la pantalla scrollea. */
  alto: number
  /** El ancho de cada cámara (todas iguales): decide la calidad que hace falta. */
  anchoCamara: number
}

export interface Medidas {
  /** Aire entre bloques. */
  aire: number
  /** Aire entre dos cámaras del mismo local. */
  junta: number
  titulo: number
  /** Alto mínimo del pulso cuando va abajo. 0 = no va (el título lo cuenta). */
  pulso: number
  /** Ancho mínimo del pulso cuando va al costado. */
  costado: number
  /** Una cámara nunca más chica que esto: antes se scrollea. */
  minimo: number
  maximo: number
}

export const MEDIDAS_COMPU: Medidas = { aire: 28, junta: 8, titulo: 34, pulso: 34, costado: 150, minimo: 176, maximo: 1100 }
export const MEDIDAS_CELULAR: Medidas = { aire: 14, junta: 6, titulo: 34, pulso: 0, costado: 1e9, minimo: 150, maximo: 900 }

const PROPORCION = 16 / 9
/** A partir de este alto, el pulso de abajo va de a un barbero por renglón. */
const ALTO_LISTA = 92
// Dos armados casi iguales de grandes: gana el de las cámaras una al lado de la
// otra, y el que deja ver al equipo en una lista y no en un renglón que se corta.
const UNA_AL_LADO = 1.05
const CON_LISTA = 1.08

interface Armado { columnas: number; porFila: number; costado: boolean; w: number }

export function acomodar(ancho: number, alto: number, bloques: readonly BloqueEntrada[], m: Medidas): Mural {
  const vacio: Mural = { camaras: new Map(), bloques: [], alto: 0, anchoCamara: 0 }
  if (bloques.length === 0 || ancho <= 0) return vacio
  const maxCamaras = Math.max(1, ...bloques.map((b) => b.camaras.length))

  let mejor: (Armado & { puntaje: number }) | null = null
  let deRespaldo: Armado | null = null
  for (let columnas = 1; columnas <= bloques.length; columnas++) {
    const anchoBloque = (ancho - m.aire * (columnas - 1)) / columnas
    const filasDeBloques = Math.ceil(bloques.length / columnas)
    for (let porFila = 1; porFila <= maxCamaras; porFila++) {
      const filas = Math.ceil(maxCamaras / porFila)
      for (const costado of [false, true]) {
        const paraCamaras = costado ? anchoBloque - m.costado - 16 : anchoBloque
        const porAncho = (paraCamaras - m.junta * (porFila - 1)) / porFila
        if (porAncho <= 0) continue
        const pulso = costado || m.pulso === 0 ? 0 : m.pulso + m.junta
        const altoDeCamaras = (alto - m.aire * (filasDeBloques - 1)) / filasDeBloques - m.titulo - pulso - m.junta * (filas - 1)
        const porAlto = (altoDeCamaras / filas) * PROPORCION
        const w = Math.min(porAncho, porAlto, m.maximo)
        const sobra = altoDeCamaras - (filas * w) / PROPORCION + (pulso ? m.pulso : 0)
        const puntaje = w * (porFila === Math.min(2, maxCamaras) ? UNA_AL_LADO : 1) * (m.pulso > 0 && (costado || sobra >= ALTO_LISTA) ? CON_LISTA : 1)
        if (w >= m.minimo && (!mejor || puntaje > mejor.puntaje)) mejor = { columnas, porFila, costado, w, puntaje }
        // Si nada entra entero: el ancho manda y se scrollea.
        const ws = Math.min(porAncho, m.maximo)
        if (!costado && ws >= m.minimo && (!deRespaldo || (porFila <= 2 && ws < deRespaldo.w && ws >= m.minimo * 1.15))) deRespaldo = { columnas, porFila, costado, w: ws }
      }
    }
  }
  const a: Armado = mejor ?? deRespaldo ?? { columnas: 1, porFila: 1, costado: false, w: Math.min(ancho, m.maximo) }
  return dibujar(ancho, alto, bloques, m, a, !!mejor)
}

function dibujar(ancho: number, alto: number, bloques: readonly BloqueEntrada[], m: Medidas, a: Armado, entra: boolean): Mural {
  const camaras = new Map<string, Rect>()
  const salida: BloqueSalida[] = []
  const anchoBloque = (ancho - m.aire * (a.columnas - 1)) / a.columnas
  const filasDeBloques = Math.ceil(bloques.length / a.columnas)
  const altoFila = (alto - m.aire * (filasDeBloques - 1)) / filasDeBloques
  const w = Math.floor(a.w)
  const h = Math.round(w / PROPORCION)
  let y = 0
  for (let f = 0; f < filasDeBloques; f++) {
    const enFila = bloques.slice(f * a.columnas, (f + 1) * a.columnas)
    const filasCam = Math.max(1, ...enFila.map((b) => Math.ceil(Math.max(1, b.camaras.length) / a.porFila)))
    const altoCamaras = filasCam * h + (filasCam - 1) * m.junta
    const libre = entra ? altoFila - m.titulo - altoCamaras : 0
    const altoPulso = a.costado ? altoCamaras : m.pulso === 0 ? 0 : Math.max(m.pulso, Math.floor(libre - m.junta))
    enFila.forEach((b, i) => {
      const x = Math.round(i * (anchoBloque + m.aire))
      b.camaras.forEach((id, k) => {
        camaras.set(id, { x: x + (k % a.porFila) * (w + m.junta), y: Math.round(y + m.titulo + Math.floor(k / a.porFila) * (h + m.junta)), w, h })
      })
      const usado = a.porFila * w + (a.porFila - 1) * m.junta
      const pulso: Rect = a.costado
        ? { x: x + usado + 16, y: Math.round(y + m.titulo), w: Math.floor(anchoBloque - usado - 16), h: altoCamaras }
        : { x, y: Math.round(y + m.titulo + altoCamaras + m.junta), w: Math.max(usado, Math.min(Math.floor(anchoBloque), 420)), h: altoPulso }
      salida.push({
        id: b.id,
        titulo: { x, y: Math.round(y), w: a.costado ? Math.floor(anchoBloque) : Math.max(usado, Math.min(Math.floor(anchoBloque), 420)), h: m.titulo },
        pulso,
        forma: a.costado || altoPulso >= ALTO_LISTA ? 'lista' : 'renglon',
      })
    })
    const altoBloque = m.titulo + altoCamaras + (a.costado || altoPulso === 0 ? 0 : m.junta + altoPulso)
    y += (entra ? Math.max(altoBloque, altoFila) : altoBloque) + (f < filasDeBloques - 1 ? m.aire : 0)
  }
  return { camaras, bloques: salida, alto: Math.ceil(y), anchoCamara: w }
}

/** El rectángulo 16:9 más grande que entra, centrado a lo ancho. */
export function encajar(ancho: number, alto: number, proporcion = PROPORCION): Rect {
  const w = Math.max(0, Math.min(ancho, alto * proporcion))
  const h = w / proporcion
  return { x: Math.round((ancho - w) / 2), y: Math.round((alto - h) / 2), w: Math.round(w), h: Math.round(h) }
}
