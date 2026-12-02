// El registro en la tablet: lo último que pasó, para leerlo en la pantalla de la app.
const TOPE = 150
const CLAVE = 'registro'

export const lineas: string[] = (() => {
  try {
    return JSON.parse(localStorage.getItem(CLAVE) ?? '[]') as string[]
  } catch {
    return []
  }
})()
let porGuardar: ReturnType<typeof setTimeout> | null = null

export function registrarEn(): void {}

export function log(...partes: unknown[]): void {
  const t = partes.map((p) => (p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  const linea = `${new Date().toLocaleString('es-AR', { hour12: false })}  ${t}`
  console.log(linea)
  lineas.push(linea)
  if (lineas.length > TOPE) lineas.splice(0, lineas.length - TOPE)
  porGuardar ??= setTimeout(() => {
    porGuardar = null
    try {
      localStorage.setItem(CLAVE, JSON.stringify(lineas))
    } catch {
      // Sin lugar: queda lo de esta vez.
    }
  }, 2000)
}
