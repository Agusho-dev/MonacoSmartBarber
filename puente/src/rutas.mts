// Dónde vive el puente en cada sistema y qué guarda.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Credencial } from './panel.mts'

export interface Configuracion extends Credencial { servidor: string }

export function carpetaPorDefecto(): string {
  if (process.env.PUENTE_CARPETA) return process.env.PUENTE_CARPETA
  if (process.platform === 'win32') return join(process.env.ProgramData ?? 'C:\\ProgramData', 'MonacoPuente')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'MonacoPuente')
  return '/opt/monaco-puente'
}

export const archivos = (carpeta: string) => ({
  config: join(carpeta, 'config.json'),
  programa: join(carpeta, 'puente.mjs'),
  nuevo: join(carpeta, 'puente.nuevo.mjs'),
  anterior: join(carpeta, 'puente.anterior.mjs'),
  descartadas: join(carpeta, 'descartadas.json'),
  registro: join(carpeta, 'puente.log'),
  /** Lo grabado que espera subir a Drive (grabador.mts). */
  grabaciones: join(carpeta, 'grabaciones'),
})

/** De a una escritura entera: un corte de luz a mitad de camino no deja un archivo roto. */
export function escribir(archivo: string, datos: string | Buffer, modo = 0o600): void {
  const temporal = `${archivo}.tmp`
  writeFileSync(temporal, datos, { mode: modo })
  renameSync(temporal, archivo)
  if (process.platform !== 'win32') chmodSync(archivo, modo)
}

export function leerConfiguracion(carpeta: string): Configuracion | null {
  try {
    const c = JSON.parse(readFileSync(archivos(carpeta).config, 'utf8')) as Configuracion
    return c.id && c.secreto && c.servidor ? c : null
  } catch {
    return null
  }
}

export function guardarConfiguracion(carpeta: string, c: Configuracion): void {
  mkdirSync(carpeta, { recursive: true })
  escribir(archivos(carpeta).config, JSON.stringify(c, null, 2))
}

export function leerDescartadas(carpeta: string): Set<string> {
  const a = archivos(carpeta).descartadas
  try {
    return new Set(existsSync(a) ? (JSON.parse(readFileSync(a, 'utf8')) as string[]) : [])
  } catch {
    return new Set()
  }
}
