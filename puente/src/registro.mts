// Lo que va pasando, a la pantalla y a un archivo que no crece para siempre.
// Nunca escribe claves: los mensajes de las cámaras no las llevan y las
// direcciones van sin usuario.

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const TOPE = 1024 * 1024
let archivo: string | null = null

export function registrarEn(carpeta: string): void {
  mkdirSync(carpeta, { recursive: true })
  archivo = join(carpeta, 'puente.log')
}

export function log(...partes: unknown[]): void {
  const t = partes.map((p) => (p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  const linea = `${new Date().toLocaleString('es-AR', { hour12: false })}  ${t}`
  console.log(linea)
  if (!archivo) return
  try {
    if ((statSync(archivo, { throwIfNoEntry: false })?.size ?? 0) > TOPE) renameSync(archivo, archivo + '.1')
    appendFileSync(archivo, linea + '\n')
  } catch {
    // Sin lugar o sin permiso: el video sigue igual.
  }
}
