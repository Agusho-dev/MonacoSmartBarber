// `node:os` en la tablet: lo que contó la app.
import { aparato } from './canal.mts'

interface Interfaz { address: string; family: 'IPv4'; internal: boolean }

export const networkInterfaces = (): Record<string, Interfaz[]> => Object.fromEntries(aparato.red.map((r) => [r.placa, aparato.red.filter((x) => x.placa === r.placa).map((x) => ({ address: x.ip, family: 'IPv4' as const, internal: false }))]))
export const hostname = (): string => aparato.equipo
export const version = (): string => aparato.android
export default { networkInterfaces, hostname, version }
