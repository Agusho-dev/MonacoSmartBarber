// =============================================================================
// Monitoreo: las órdenes del servidor al puente, firmadas.
//
// Cada puente tiene un secreto que sólo conocen él y el servidor (cifrado en la
// base). De ahí salen las dos cosas que hacen falta:
//   - el nombre de su BUZÓN, un tópico de Supabase Realtime que nadie puede
//     adivinar;
//   - la firma de cada orden, que además vence y vale una sola vez. Quien diera
//     con el tópico no podría mandarle nada.
//
// Lo usan los dos lados: src/lib/monitoreo/servidor.ts y puente/. Sólo node:crypto.
// =============================================================================

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Lo que una sesión puede hacer con una cámara. */
export interface PermisoDeCamara { id: string; mover: boolean; oir: boolean }

export type Orden =
  /** Alguien con permiso abrió Monitoreo: entrar a ese tópico y atenderlo hasta que venza. */
  | { t: 'sesion'; topico: string; vence: number; camaras: PermisoDeCamara[]; gestionar: boolean }
  /** Cambió la configuración de las cámaras: pedirla ya. */
  | { t: 'config' }

export interface Sobre { c: string; f: string }

const hmac = (secreto: string, texto: string) => createHmac('sha256', secreto).update(texto).digest('hex')

export function topicoBuzon(secreto: string): string {
  return `monitoreo-buzon-${hmac(secreto, 'buzon')}`
}

export function nuevoTopicoDeSesion(): string {
  return `monitoreo-sesion-${randomBytes(24).toString('hex')}`
}

export function firmarOrden(orden: Orden, secreto: string, ahora = Date.now()): Sobre {
  const c = JSON.stringify({ o: orden, i: randomBytes(9).toString('base64url'), e: ahora + 60_000 })
  return { c, f: hmac(secreto, c) }
}

/** Null si la firma no da, venció o no se entiende. `i` es para no aceptar dos veces la misma. */
export function abrirOrden(v: unknown, secreto: string, ahora: number): { orden: Orden; i: string } | null {
  const s = v as Partial<Sobre> | null
  if (!s || typeof s.c !== 'string' || typeof s.f !== 'string' || s.c.length > 20_000) return null
  const esperada = Buffer.from(hmac(secreto, s.c))
  const recibida = Buffer.from(s.f)
  if (esperada.length !== recibida.length || !timingSafeEqual(esperada, recibida)) return null
  try {
    const { o, i, e } = JSON.parse(s.c) as { o: Orden; i: string; e: number }
    // Un reloj corrido se tolera: la hora del servidor se corrige en cada latido.
    if (typeof i !== 'string' || typeof e !== 'number' || e < ahora - 30_000) return null
    return { orden: o, i }
  } catch {
    return null
  }
}
