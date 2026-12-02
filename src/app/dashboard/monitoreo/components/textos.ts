// Monitoreo: cómo se dice cada cosa. Módulo puro.

import type { MotivoSinSenal } from '@/lib/monitoreo/protocolo'
import type { PuenteUi, SucursalUi } from '@/lib/monitoreo/tipos'

/** Lo que conecta las cámaras de un local. Las dos van con «la». Sin vincular nada, lo normal es una tablet. */
export type Aparato = 'tablet' | 'compu'
export const aparatoDe = (p: PuenteUi | null | undefined): Aparato => (p?.vinculado && !p.equipo.esTablet ? 'compu' : 'tablet')

/**
 * Qué le pasa a una cámara y qué hacer. Sin nombres de protocolos. `corto` es para
 * una baldosa de celular; `anduvo`, si alguna vez dio imagen: el mismo síntoma tiene
 * otra causa en una recién cargada que en una que venía andando.
 */
export function explicarMotivo(m: MotivoSinSenal | null, anduvo: boolean, aparato: Aparato): { que: string; corto: string; hacer: string } {
  switch (m) {
    case 'credenciales':
      if (anduvo) return { que: 'La cámara ya no acepta su usuario y su clave', corto: 'Usuario o clave mal', hacer: 'Alguien cambió la «cuenta de la cámara» en la app de Mercusys, o la reinició de fábrica. Cargá acá la de ahora.' }
      return { que: 'El usuario o la clave no son los de la cámara', corto: 'Usuario o clave mal', hacer: 'Son los de la «cuenta de la cámara» que se crea en la app de Mercusys, no los de tu cuenta de Mercusys.' }
    case 'rechazada':
      if (anduvo) return { que: 'Está en la red, pero no manda video', corto: 'No manda video', hacer: 'Puede estar reiniciándose: esperá un minuto. Si sigue igual, desenchufala diez segundos y volvé a enchufarla.' }
      return { que: 'Está en la red, pero no comparte el video', corto: 'No comparte el video', hacer: 'Falta crear la cuenta de la cámara en la app de Mercusys: Configuración → Configuración avanzada → Cuenta de la cámara.' }
    case 'ocupada':
      return { que: 'Ya tiene demasiadas conexiones de video', corto: 'Demasiadas conexiones', hacer: 'Cerrá la app de Mercusys en los celulares. Con tarjeta de memoria y grabación en la nube a la vez, tampoco deja lugar.' }
    case 'codec':
      return { que: 'Manda el video en un formato que el navegador no lee', corto: 'Formato que no se lee', hacer: 'En la app de la cámara, elegí H.264 en la calidad de video.' }
    case 'sin_video':
      return { que: 'Contesta, pero no manda video', corto: 'No manda video', hacer: 'Puede ser otro modelo: revisá las rutas de video en la configuración de la cámara.' }
    case 'protocolo':
      return { que: 'Contestó algo que no entendemos', corto: 'Contesta mal', hacer: 'Desenchufala diez segundos y volvé a enchufarla. Si sigue igual, revisá que la dirección sea la de la cámara.' }
    case 'cortada':
      return { que: 'Se le corta la señal', corto: 'Se le corta la señal', hacer: 'Casi siempre es el wifi: acercala al router o sacale lo que tenga adelante.' }
    default:
      return { que: 'No contesta en la red del local', corto: 'No contesta', hacer: `Fijate que esté enchufada y en el mismo wifi que la ${aparato} del local.` }
  }
}

export function horaCorta(iso: string | number, zona = 'America/Argentina/Buenos_Aires'): string {
  return new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zona }).format(new Date(iso))
}

/** «desde las 14:02», «desde ayer a las 21:10», «desde el 28/11». */
export function desdeCuando(iso: string | null, ahora: number, zona = 'America/Argentina/Buenos_Aires'): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  const dia = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: zona }).format(new Date(ms))
  if (dia(t) === dia(ahora)) return `desde las ${horaCorta(t, zona)}`
  if (dia(t) === dia(ahora - 86_400_000)) return `desde ayer a las ${horaCorta(t, zona)}`
  return `desde el ${new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'numeric', timeZone: zona }).format(new Date(t))}`
}

/** «Juan», o «Juan P.» si en ese local hay otro Juan. */
export function nombreCorto(nombre: string, todos: readonly string[]): string {
  const [pila, ...resto] = nombre.trim().split(/\s+/)
  const repetido = todos.filter((n) => n.trim().split(/\s+/)[0].toLowerCase() === pila.toLowerCase()).length > 1
  return repetido && resto.length ? `${pila} ${resto[resto.length - 1][0].toUpperCase()}.` : pila
}

export const plural = (n: number, uno: string, varios: string) => (n === 1 ? uno : varios)

const DIAS = ['el domingo', 'el lunes', 'el martes', 'el miércoles', 'el jueves', 'el viernes', 'el sábado']

/** ¿Está abierto ahora? Y si no, cuándo abre («abre a las 9», «abre el lunes a las 9»). */
export function horarioDe(s: Pick<SucursalUi, 'zona' | 'abre' | 'cierra' | 'dias'>, ahora: number): { abierto: boolean; abre: string | null } {
  if (!s.abre || !s.cierra) return { abierto: true, abre: null }
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: s.zona, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ahora)).map((p) => [p.type, p.value]),
  )
  const hoy = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(partes.weekday)
  const ya = `${partes.hour}:${partes.minute}`
  const trabaja = (d: number) => s.dias.length === 0 || s.dias.includes(d)
  if (trabaja(hoy) && ya >= s.abre && ya < s.cierra) return { abierto: true, abre: null }
  const hora = s.abre.endsWith(':00') ? String(Number(s.abre.slice(0, 2))) : s.abre
  for (let i = ya < s.abre ? 0 : 1; i <= 7; i++) {
    const d = (hoy + i) % 7
    if (trabaja(d)) return { abierto: false, abre: i === 0 ? `abre a las ${hora}` : i === 1 ? `abre mañana a las ${hora}` : `abre ${DIAS[d]} a las ${hora}` }
  }
  return { abierto: false, abre: null }
}
