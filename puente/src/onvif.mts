// =============================================================================
// ONVIF: lo que la MC210 entiende además de mandar video. Se usa para tres cosas:
// encontrar las cámaras de la red, saber qué son y girarlas.
//
// Es SOAP sobre HTTP con WS-Security. Los pedidos son pocos y fijos, así que van
// como texto y las respuestas se leen con expresiones regulares que ignoran el
// prefijo de cada marca: no hace falta un analizador de XML.
// =============================================================================

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import dgram from 'node:dgram'
import http from 'node:http'
import os from 'node:os'

export class ErrorOnvif extends Error {
  readonly codigo: 'sin_respuesta' | 'credenciales' | 'no_soporta' | 'protocolo'
  constructor(codigo: ErrorOnvif['codigo'], detalle: string) {
    super(detalle)
    this.name = 'ErrorOnvif'
    this.codigo = codigo
  }
}

// ── XML ─────────────────────────────────────────────────────────────────────

const escapar = (t: string) => t.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)
const desescapar = (t: string) => t.replace(/&(lt|gt|amp|quot|apos);/g, (_, e: string) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e]!)

/** El texto de la primera etiqueta con ese nombre, sin importar el prefijo. */
export function texto(xml: string, nombre: string): string | null {
  const m = new RegExp(`<(?:[\\w-]+:)?${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${nombre}>`).exec(xml)
  return m ? desescapar(m[1].trim()) : null
}

/** Cada bloque `<x:nombre …>…</x:nombre>`: su interior y sus atributos. */
export function bloques(xml: string, nombre: string): { atributos: Record<string, string>; interior: string }[] {
  const salida: { atributos: Record<string, string>; interior: string }[] = []
  for (const m of xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${nombre}((?:\\s[^>]*)?)>([\\s\\S]*?)</(?:[\\w-]+:)?${nombre}>`, 'g'))) {
    const atributos: Record<string, string> = {}
    for (const a of m[1].matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) atributos[a[1]] = desescapar(a[2])
    salida.push({ atributos, interior: m[2] })
  }
  return salida
}

// ── SOAP ────────────────────────────────────────────────────────────────────

const ESPACIOS =
  'xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"'

const agente = new http.Agent({ keepAlive: true, maxSockets: 2, timeout: 10_000 })

function pegar(url: URL, cuerpo: string, esperaMs: number): Promise<{ codigo: number; xml: string }> {
  return new Promise((ok, mal) => {
    const pedido = http.request(
      url,
      { method: 'POST', agent: agente, timeout: esperaMs, headers: { 'Content-Type': 'application/soap+xml; charset=utf-8', 'Content-Length': Buffer.byteLength(cuerpo) } },
      (r) => {
        const partes: Buffer[] = []
        let largo = 0
        r.on('data', (d: Buffer) => {
          largo += d.length
          if (largo > 512 * 1024) pedido.destroy(new Error('respuesta demasiado larga'))
          else partes.push(d)
        })
        r.on('end', () => ok({ codigo: r.statusCode ?? 0, xml: Buffer.concat(partes).toString() }))
        r.on('error', mal)
      },
    )
    pedido.on('timeout', () => pedido.destroy(new Error('sin respuesta')))
    pedido.on('error', mal)
    pedido.end(cuerpo)
  })
}

export interface CuentaCamara { usuario: string; clave: string }

export class ClienteOnvif {
  private readonly host: string
  private readonly puerto: number
  private readonly cuenta: CuentaCamara
  private direcciones: { media: URL; ptz: URL | null } | null = null
  /** La cámara rechaza un pedido «viejo»: se firma con SU reloj, no con el de la compu. */
  private desfaseMs: number | null = null

  constructor(host: string, puerto: number, cuenta: CuentaCamara) {
    this.host = host
    this.puerto = puerto
    this.cuenta = cuenta
  }

  private url(ruta = '/onvif/device_service'): URL {
    return new URL(`http://${this.host}:${this.puerto}${ruta}`)
  }

  private cabecera(): string {
    const nonce = randomBytes(16)
    const creado = new Date(Date.now() + (this.desfaseMs ?? 0)).toISOString().replace(/\.\d+Z$/, 'Z')
    const digest = createHash('sha1')
      .update(Buffer.concat([nonce, Buffer.from(creado + this.cuenta.clave)]))
      .digest('base64')
    return `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${escapar(this.cuenta.usuario)}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${creado}</Created></UsernameToken></Security></s:Header>`
  }

  private async pedir(url: URL, cuerpo: string, op: { firmado?: boolean; esperaMs?: number } = {}): Promise<string> {
    const firmado = op.firmado !== false
    if (firmado && this.desfaseMs === null) await this.ponerEnHora()
    let r: { codigo: number; xml: string }
    try {
      r = await pegar(url, `<?xml version="1.0" encoding="UTF-8"?><s:Envelope ${ESPACIOS}>${firmado ? this.cabecera() : ''}<s:Body>${cuerpo}</s:Body></s:Envelope>`, op.esperaMs ?? 4000)
    } catch (e) {
      throw new ErrorOnvif('sin_respuesta', `La cámara no contesta en ${url.host} (${e instanceof Error ? e.message : e}).`)
    }
    if (/<(?:[\w-]+:)?Fault[\s>]/.test(r.xml) || r.codigo >= 400) {
      if (r.codigo === 401 || /NotAuthorized|FailedAuthentication|Sender not Authorized/i.test(r.xml)) throw new ErrorOnvif('credenciales', 'La cámara rechazó el usuario o la clave.')
      if (/NotSupported|NotImplemented|Not Implemented|NoPTZProfile|NoSuchService/i.test(r.xml)) throw new ErrorOnvif('no_soporta', texto(r.xml, 'Text') ?? 'La cámara no sabe hacer eso.')
      throw new ErrorOnvif('protocolo', texto(r.xml, 'Text') ?? `La cámara contestó ${r.codigo}.`)
    }
    return r.xml
  }

  private async ponerEnHora(): Promise<void> {
    this.desfaseMs = 0
    try {
      const xml = await this.pedir(this.url(), '<tds:GetSystemDateAndTime/>', { firmado: false })
      const utc = bloques(xml, 'UTCDateTime')[0]?.interior
      if (!utc) return
      const n = (x: string) => Number(texto(utc, x) ?? NaN)
      const ms = Date.UTC(n('Year'), n('Month') - 1, n('Day'), n('Hour'), n('Minute'), n('Second'))
      if (Number.isFinite(ms)) this.desfaseMs = ms - Date.now()
    } catch (e) {
      // Sin la hora se prueba con la de la compu; sin respuesta, que lo diga el pedido de verdad.
      if (e instanceof ErrorOnvif && e.codigo === 'sin_respuesta') {
        this.desfaseMs = null
        throw e
      }
    }
  }

  async informacion(): Promise<{ marca: string; modelo: string; version: string; serie: string }> {
    const xml = await this.pedir(this.url(), '<tds:GetDeviceInformation/>')
    return {
      marca: texto(xml, 'Manufacturer') ?? '',
      // La MC210 se presenta como «Tapo MC210»: Tapo es otra marca de la misma fábrica.
      modelo: (texto(xml, 'Model') ?? '').replace(/^Tapo (?=MC)/i, ''),
      version: texto(xml, 'FirmwareVersion') ?? '',
      serie: texto(xml, 'SerialNumber') ?? '',
    }
  }

  /** Dónde atiende el video y el giro. La dirección se arma con la que sí contesta. */
  private async servicios(): Promise<{ media: URL; ptz: URL | null }> {
    if (this.direcciones) return this.direcciones
    const xml = await this.pedir(this.url(), '<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>')
    const de = (nombre: string): URL | null => {
      const x = texto(bloques(xml, nombre)[0]?.interior ?? '', 'XAddr')
      if (!x) return null
      try {
        const u = new URL(x)
        return this.url(u.pathname + u.search)
      } catch {
        return null
      }
    }
    this.direcciones = { media: de('Media') ?? this.url('/onvif/service'), ptz: de('PTZ') }
    return this.direcciones
  }

  async perfiles(): Promise<{ token: string; ancho: number; alto: number; codec: string; conGiro: boolean }[]> {
    const { media } = await this.servicios()
    const xml = await this.pedir(media, '<trt:GetProfiles/>')
    return bloques(xml, 'Profiles').map((b) => ({
      token: b.atributos.token ?? '',
      ancho: Number(texto(b.interior, 'Width') ?? 0),
      alto: Number(texto(b.interior, 'Height') ?? 0),
      codec: texto(b.interior, 'Encoding') ?? '',
      conGiro: /<(?:[\w-]+:)?PTZConfiguration[\s>]/.test(b.interior),
    }))
  }

  async giro(perfil: string, operacion: string, interior: string): Promise<string> {
    const { ptz } = await this.servicios()
    if (!ptz) throw new ErrorOnvif('no_soporta', 'La cámara no se puede girar.')
    return this.pedir(ptz, `<tptz:${operacion}><tptz:ProfileToken>${escapar(perfil)}</tptz:ProfileToken>${interior}</tptz:${operacion}>`)
  }
}

// ── Buscar cámaras en la red ────────────────────────────────────────────────

export interface CamaraEncontrada {
  /** El identificador propio de la cámara: no cambia aunque cambie su dirección. */
  identidad: string
  host: string
  puertoOnvif: number
  nombre: string
  modelo: string
}

export function leerProbeMatch(xml: string): CamaraEncontrada[] {
  return bloques(xml, 'ProbeMatch').flatMap((b) => {
    const direcciones = (texto(b.interior, 'XAddrs') ?? '').split(/\s+/).filter(Boolean)
    // Con varias direcciones (IPv6, la del punto de acceso propio) sirve la IPv4 de la red.
    const elegida = direcciones.map((d) => {
      try {
        return new URL(d)
      } catch {
        return null
      }
    }).find((u): u is URL => !!u && /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && !u.hostname.startsWith('169.254.'))
    const identidad = texto(bloques(b.interior, 'EndpointReference')[0]?.interior ?? '', 'Address')
    if (!elegida || !identidad) return []
    const alcances = (texto(b.interior, 'Scopes') ?? '').split(/\s+/)
    const alcance = (n: string) => {
      const a = alcances.find((x) => x.toLowerCase().startsWith(`onvif://www.onvif.org/${n}/`))
      try {
        return a ? decodeURIComponent(a.split('/').pop() ?? '') : ''
      } catch {
        return ''
      }
    }
    return [{ identidad: identidad.replace(/^urn:/i, '').replace(/^uuid:/i, '').toLowerCase(), host: elegida.hostname, puertoOnvif: Number(elegida.port || 80), nombre: alcance('name'), modelo: alcance('hardware') }]
  })
}

/** «¿Hay alguna cámara?»: el mismo mensaje sirve para todas (multicast) o para una. */
export function mensajeProbe(): Buffer {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:${randomUUID()}</w:MessageID><w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`,
  )
}

/** Pregunta por multicast en cada red de la compu. Avisa cada una apenas contesta. */
export async function buscarCamaras(esperaMs = 3500, alHallar?: (c: CamaraEncontrada) => void): Promise<CamaraEncontrada[]> {
  const halladas = new Map<string, CamaraEncontrada>()
  const interfaces = Object.values(os.networkInterfaces()).flatMap((l) => (l ?? []).filter((i) => i.family === 'IPv4' && !i.address.startsWith('169.254.')))
  const sockets: dgram.Socket[] = []
  for (const i of interfaces) {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    sockets.push(s)
    s.on('error', () => {})
    s.on('message', (m) => {
      for (const c of leerProbeMatch(m.toString())) {
        if (halladas.has(c.identidad)) continue
        halladas.set(c.identidad, c)
        alHallar?.(c)
      }
    })
    s.bind(0, i.address, () => {
      try {
        s.setMulticastInterface(i.address)
        s.setMulticastTTL(2)
      } catch {
        // Una interfaz sin multicast (VPN): no hay cámaras ahí.
      }
      // Por UDP se puede perder: se pregunta tres veces.
      for (const ms of [0, 400, 1200])
        setTimeout(() => {
          try {
            s.send(mensajeProbe(), 3702, '239.255.255.250', () => {})
          } catch {
            // Se cerró en el medio.
          }
        }, ms).unref()
    })
  }
  await new Promise((r) => setTimeout(r, esperaMs))
  for (const s of sockets) {
    try {
      s.close()
    } catch {
      // Ya estaba cerrado.
    }
  }
  return [...halladas.values()]
}
