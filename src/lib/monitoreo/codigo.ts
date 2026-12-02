// Monitoreo: el código que se escribe UNA vez en la compu del local para
// vincularla. Sin letras ni números que se confundan al leerlos en voz alta
// (0/O, 1/I/L). Módulo puro.

export const ALFABETO_CODIGO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const LARGO_CODIGO = 8
export const MINUTOS_CODIGO = 30

/** «abcd-efgh» → «ABCDEFGH». Null si no puede ser un código nuestro. */
export function limpiarCodigo(texto: unknown): string | null {
  if (typeof texto !== 'string' || texto.length > 40) return null
  const c = texto.toUpperCase().replace(/[\s-]/g, '')
  return c.length === LARGO_CODIGO && [...c].every((l) => ALFABETO_CODIGO.includes(l)) ? c : null
}
