// =============================================================================
// El puente: une las cámaras del local con quien las mira.
//
//   panel ──latido (HTTPS)──► configuración de las cámaras
//   panel ──orden firmada (Realtime)──► «atendé esta sesión»
//   navegador ◄──── video directo (WebRTC) ────► puente ◄── RTSP ── cámara
//
// Se arregla solo: reconecta cámaras, reencuentra las que cambiaron de dirección,
// rehace la conexión con el panel y se actualiza cuando nadie está mirando.
// =============================================================================

import type { RTCIceServer } from 'werift'
import type { Almacen } from './almacen.mts'
import { buscarEnElLocal, marcaDe, mudanzas, preguntarA } from './buscador.mts'
import { Camara, type ConfigCamara } from './camara.mts'
import { Espectador, type ContratoEspectador, type PermisosDelEspectador } from './espectador.mts'
import { Grabaciones } from './grabador.mts'
import { leerOrdenGrabacion } from '../../src/lib/monitoreo/grabacion.ts'
import { esDireccionDelLocal } from '../../src/lib/monitoreo/direccion.ts'
import type { Orden, PermisoDeCamara } from '../../src/lib/monitoreo/firma.ts'
import { buscarCamaras } from './onvif.mts'
import { ErrorPanel, latir, type Credencial, type RespuestaLatido } from './panel.mts'
import { PROTOCOLO, leerSenalDelVisor, type CamaraHallada, type EstadoVivo, type SenalDelPuente, type SenalDelVisor } from '../../src/lib/monitoreo/protocolo.ts'
import { log } from './registro.mts'
import { Senales, type Entrada } from './senales.mts'
import { VERSION } from './version.mts'

/** El puente sólo necesita saber su dirección pública; el intermediario lo usa el navegador. */
const ICE: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }]

const MAX_ESPECTADORES = 20
const MAX_POR_SESION = 3
const ENTRE_FOTOS_MS = 1200
/** Cuánto esperar sin señal antes de salir a buscar la cámara en otra dirección. */
const BUSCAR_TRAS_MS = 25_000
const ENTRE_BUSQUEDAS_MS = 60_000
/** Si siempre hay alguien mirando, la actualización igual entra en algún momento. */
const ACTUALIZAR_A_MAS_TARDAR_MS = 45 * 60_000

// ── Una sesión: una persona con Monitoreo abierto ───────────────────────────

class Sesion {
  vence: number
  permisos: Map<string, PermisoDeCamara>
  gestionar: boolean
  readonly espectadores = new Map<string, Espectador>()
  private readonly puente: Puente
  private entrada: Entrada
  private ultimaFoto = 0
  private buscando = false

  constructor(puente: Puente, senales: Senales, o: Extract<Orden, { t: 'sesion' }>) {
    this.puente = puente
    this.vence = o.vence
    this.permisos = new Map(o.camaras.map((c) => [c.id, c]))
    this.gestionar = o.gestionar
    this.entrada = senales.entrar(
      o.topico,
      (m) => this.llego(m),
      () => this.anunciar(),
    )
  }

  renovar(o: Extract<Orden, { t: 'sesion' }>): void {
    this.vence = o.vence
    this.permisos = new Map(o.camaras.map((c) => [c.id, c]))
    this.gestionar = o.gestionar
    for (const e of [...this.espectadores.values()]) {
      // Le sacaron una de las que mira: que arme la conexión de nuevo, sin ésa.
      if (e.ids.some((id) => !this.permisos.has(id))) e.cerrar()
      else e.cambiarPermisos(this.permisosPara(e.ids))
    }
    this.anunciar()
  }

  /** «Estoy acá»: quien esté esperando, que mande su oferta. */
  anunciar(): void {
    this.mandar({ t: 'listo', v: PROTOCOLO })
  }

  private permisosPara(ids: readonly string[]): PermisosDelEspectador {
    return { mover: ids.some((id) => this.permisos.get(id)?.mover), oir: ids.some((id) => this.permisos.get(id)?.oir) }
  }

  cerrar(): void {
    for (const e of [...this.espectadores.values()]) e.cerrar()
    this.entrada.salir()
  }

  private mandar(m: SenalDelPuente): void {
    this.entrada.mandar(m)
  }

  private llego(crudo: unknown): void {
    const m = leerSenalDelVisor(crudo)
    if (!m) return
    switch (m.t) {
      case 'hola':
        return this.anunciar()
      case 'oferta':
        return void this.atender(m)
      case 'ice':
        return this.espectadores.get(m.n)?.recibirIce(m.c)
      case 'chau':
        return this.espectadores.get(m.n)?.cerrar()
      case 'fotos':
        return this.fotos(m.c)
      case 'buscar':
        return void this.buscar()
    }
  }

  private async atender(m: Extract<SenalDelVisor, { t: 'oferta' }>): Promise<void> {
    if (this.espectadores.has(m.n)) return
    // Lleno: deja su lugar el que hace más que está callado. Si todos hablan, no entra.
    if (this.puente.mirando >= MAX_ESPECTADORES && !this.puente.soltarCallado()) return this.mandar({ t: 'rechazo', n: m.n, motivo: 'llena' })
    // Una pestaña que reconecta deja atrás su conexión vieja.
    while (this.espectadores.size >= MAX_POR_SESION) this.espectadores.values().next().value!.cerrar()
    const camaras = m.camaras.flatMap((id) => (this.permisos.has(id) ? (this.puente.camaras.get(id) ?? []) : []))
    // La cantidad tiene que coincidir con las pistas ofrecidas: si una ya no está, que pida de nuevo.
    if (camaras.length !== m.camaras.length || camaras.length === 0) return this.mandar({ t: 'rechazo', n: m.n, motivo: 'vencida' })
    const e = new Espectador({
      n: m.n,
      sdp: m.sdp,
      camaras,
      permisos: this.permisosPara(m.camaras),
      iceServers: ICE,
      mandar: (x) => this.mandar(x),
      alCerrar: () => {
        this.espectadores.delete(m.n)
        this.puente.cambioPublico()
      },
    })
    this.espectadores.set(m.n, e)
    this.puente.cambioPublico()
    try {
      await e.negociar()
    } catch (x) {
      log('No se pudo armar la conexión con un navegador:', x instanceof Error ? x.message : String(x))
      this.mandar({ t: 'rechazo', n: m.n, motivo: 'error' })
      e.cerrar()
    }
  }

  /** El respaldo: el último cuadro clave de cada cámara, por el mismo camino de las señales. */
  private fotos(ids: string[]): void {
    const t = performance.now()
    if (t - this.ultimaFoto < ENTRE_FOTOS_MS) return
    this.ultimaFoto = t
    for (const id of ids) {
      const c = this.permisos.has(id) ? this.puente.camaras.get(id) : undefined
      if (!c) continue
      const f = c.fotoH264()
      this.mandar(f ? { t: 'foto', c: id, w: f.ancho, h: f.alto, k: f.codec, d: f.datos.toString('base64') } : { t: 'foto', c: id, w: 0, h: 0, k: 'avc1.000000', d: null })
    }
  }

  private async buscar(): Promise<void> {
    if (!this.gestionar || this.buscando) return
    this.buscando = true
    const lista: CamaraHallada[] = []
    let sinPermiso = false
    try {
      ;({ sinPermiso } = await buscarEnElLocal((c) => {
        lista.push(c)
        this.mandar({ t: 'halladas', lista: [...lista], fin: false })
      }))
      if (sinPermiso) log('La Mac no deja mirar la red: Ajustes del Sistema → Privacidad y seguridad → Red local → prender «node».')
    } catch (e) {
      log('La búsqueda de cámaras falló:', e instanceof Error ? e.message : String(e))
    } finally {
      this.buscando = false
      this.mandar({ t: 'halladas', lista, fin: true, ...(sinPermiso ? { aviso: 'sin_permiso' as const } : {}) })
    }
  }
}

// ── El puente ───────────────────────────────────────────────────────────────

export interface OpcionesPuente {
  servidor: string
  credencial: Credencial
  /** Lo que haya para contar del aparato en el latido, además de lo de siempre. */
  masDelEquipo?: () => Record<string, string>
  /** Hay una versión nueva y es buen momento: bajarla, ponerla y empezar de nuevo. */
  alActualizar?: (p: RespuestaLatido['programa']) => Promise<void>
  /** Versiones que ya se probaron y no anduvieron. */
  descartadas?: ReadonlySet<string>
  /** Cada latido bueno: el supervisor sabe que esta versión sirve. */
  alLatir?: () => void
  /** Dónde esperan los videos grabados hasta subir a Drive. Sin esto, el puente no graba. */
  almacen?: Almacen
  /** Lo más que pueden ocupar los videos que esperan (bytes). */
  topeGrabacion?: number
}

/** Cómo está todo, para mostrarlo en el aparato. */
export interface Situacion {
  organizacion: string
  sucursal: string
  /** El panel ya no reconoce a este aparato. */
  desvinculado: boolean
  /** Se puede mirar desde el panel. */
  conectado: boolean
  mirando: number
  camaras: { nombre: string; estado: string; motivo: string | null }[]
}

export class Puente {
  readonly camaras = new Map<string, Camara>()
  private readonly op: OpcionesPuente
  private readonly sesiones = new Map<string, Sesion>()
  private senales: Senales | null = null
  private rev: string | null = null
  private desfase = 0
  private reloj: NodeJS.Timeout | null = null
  private latiendo = false
  private otraVez = false
  private fallos = 0
  private desvinculado = false
  private readonly arranco = Date.now()
  private readonly ronda: NodeJS.Timeout
  private ultimaBusqueda = 0
  private perdidasDesde = new Map<string, number>()
  private parado = false
  private quien = { organizacion: '', sucursal: '' }
  private bajando = false
  private hayNuevaDesde = 0
  /** La grabación en Drive (grabador.mts). Null = este puente no graba. */
  private readonly grabaciones: Grabaciones | null

  constructor(op: OpcionesPuente) {
    this.op = op
    this.ronda = setInterval(() => this.rondar(), 10_000)
    this.grabaciones = op.almacen
      ? new Grabaciones({
          almacen: op.almacen,
          servidor: op.servidor,
          credencial: op.credencial,
          ahora: () => this.ahora(),
          mirando: () => this.mirando,
          topeBytes: op.topeGrabacion ?? 3 * 1024 ** 3,
        })
      : null
  }

  get mirando(): number {
    let n = 0
    for (const s of this.sesiones.values()) n += s.espectadores.size
    return n
  }

  /** Cómo le va a cada uno que está mirando. */
  get saludes(): Record<string, string | number>[] {
    const todos: ContratoEspectador[] = [...this.sesiones.values()].flatMap((s) => [...s.espectadores.values()])
    return todos.flatMap((e) => (e.salud ? [e.salud()] : []))
  }

  get situacion(): Situacion {
    return {
      ...this.quien,
      desvinculado: this.desvinculado,
      conectado: this.senales?.unido === true && this.fallos === 0,
      mirando: this.mirando,
      camaras: [...this.camaras.values()].map((c) => ({ nombre: c.config.nombre, estado: c.estado, motivo: c.motivo })),
    }
  }

  soltarCallado(): boolean {
    const [peor] = [...this.sesiones.values()].flatMap((s) => [...s.espectadores.values()]).sort((a, b) => b.callado - a.callado)
    if (!peor || peor.callado < 5000) return false
    peor.cerrar()
    return true
  }

  private ahora = () => Date.now() + this.desfase

  empezar(): void {
    log(`Puente ${VERSION} · panel ${this.op.servidor}`)
    void this.latido()
  }

  async parar(): Promise<void> {
    this.parado = true
    if (this.reloj) clearTimeout(this.reloj)
    clearInterval(this.ronda)
    // Primero la grabación: cierra lo que tiene abierto mientras las cámaras siguen.
    await this.grabaciones?.parar().catch(() => {})
    for (const s of this.sesiones.values()) s.cerrar()
    this.sesiones.clear()
    this.senales?.cerrar()
    for (const c of this.camaras.values()) c.destruir()
    this.camaras.clear()
    await new Promise((r) => setTimeout(r, 300))
  }

  /** Alguien empezó o dejó de mirar. */
  cambioPublico(): void {
    if (this.mirando === 0) this.quizasActualizar()
  }

  // ── Latido ────────────────────────────────────────────────────────────────

  latirPronto(ms = 0): void {
    if (this.parado) return
    if (this.latiendo) {
      this.otraVez = true
      return
    }
    if (this.reloj) clearTimeout(this.reloj)
    this.reloj = setTimeout(() => void this.latido(), ms)
  }

  private async latido(): Promise<void> {
    if (this.parado || this.latiendo) return
    this.latiendo = true
    this.otraVez = false
    let proximo = 60_000
    try {
      const antes = Date.now()
      const r = await latir(this.op.servidor, this.op.credencial, {
        mas: this.op.masDelEquipo?.(),
        rev: this.rev,
        camaras: [...this.camaras.values()].map((c) => c.resumen()),
        arranco: this.arranco,
        vistos: this.mirando,
        grabacion: this.grabaciones?.resumen(),
      })
      if (this.parado) return
      const ida = Date.now() - antes
      this.desfase = Math.round(r.ahora - (antes + ida / 2))
      if (this.fallos > 0 || this.rev === null) log(`Vinculado con ${r.organizacion} · ${r.sucursal}.`)
      this.fallos = 0
      this.desvinculado = false
      this.quien = { organizacion: r.organizacion, sucursal: r.sucursal }
      proximo = Math.max(process.env.PUENTE_PRUEBAS === '1' ? 300 : 10_000, r.proximoMs)
      this.aplicar(r)
      this.op.alLatir?.()
    } catch (e) {
      this.fallos++
      const estado = e instanceof ErrorPanel ? e.estado : 0
      if (estado === 401 || estado === 403) {
        if (!this.desvinculado) {
          log('El panel ya no reconoce a esta compu: la desvincularon o vincularon otra. Se dejan de usar las cámaras.')
          this.soltarTodo()
        }
        this.desvinculado = true
        proximo = 5 * 60_000
      } else {
        if (this.fallos <= 3 || this.fallos % 20 === 0) log(e instanceof Error ? e.message : String(e))
        proximo = Math.min(60_000, 4000 * 2 ** Math.min(4, this.fallos - 1))
      }
    } finally {
      this.latiendo = false
      if (!this.parado) this.latirPronto(this.otraVez ? 1500 : proximo)
    }
  }

  private soltarTodo(): void {
    // Lo que espera subir se queda: si la vuelven a vincular, sube.
    this.grabaciones?.aplicar(undefined, new Map())
    for (const s of this.sesiones.values()) s.cerrar()
    this.sesiones.clear()
    this.senales?.cerrar()
    this.senales = null
    for (const c of this.camaras.values()) c.destruir()
    this.camaras.clear()
    this.rev = null
  }

  private aplicar(r: RespuestaLatido): void {
    if (r.camaras) {
      this.rev = r.rev
      this.aplicarCamaras(r.camaras)
    }
    if (!this.senales) {
      this.senales = new Senales({ datos: r.realtime, secreto: this.op.credencial.secreto, ahora: this.ahora, alOrden: (o) => this.llegoOrden(o) })
      this.senales.conectar()
    }
    this.grabaciones?.aplicar(leerOrdenGrabacion(r.grabacion), this.camaras)
    const p = r.programa
    if (VERSION !== 'desarrollo' && p.version !== VERSION && !this.op.descartadas?.has(p.sha256)) {
      if (!this.hayNuevaDesde) {
        this.hayNuevaDesde = performance.now()
        log(`Hay una versión nueva del puente (${p.version}): se instala cuando nadie esté mirando.`)
      }
      this.nueva = p
      this.quizasActualizar()
    } else this.hayNuevaDesde = 0
  }

  private aplicarCamaras(lista: ConfigCamara[]): void {
    const quedan = new Set(lista.map((c) => c.id))
    for (const [id, c] of this.camaras)
      if (!quedan.has(id)) {
        c.destruir()
        this.camaras.delete(id)
        log(`Se quitó la cámara ${c.config.nombre}.`)
      }
    let hayNuevas = false
    for (const config of lista) {
      // El panel ya lo valida; acá también, porque es la compu del local la que sale a conectarse.
      if (!esDireccionDelLocal(config.host) && !(process.env.PUENTE_PRUEBAS === '1' && config.host === '127.0.0.1')) {
        log(`La cámara ${config.nombre} tiene una dirección que no es de la red del local: no se usa.`)
        continue
      }
      const c = this.camaras.get(config.id)
      if (c) c.aplicar(config)
      else {
        log(`Cámara ${config.nombre} en ${config.host}.`)
        this.camaras.set(config.id, new Camara(config, (x) => this.cambioCamara(x)))
        hayNuevas = true
      }
    }
    // Quien las acaba de cargar ya las pidió y se le dijo que no estaban.
    if (hayNuevas) for (const s of this.sesiones.values()) s.anunciar()
  }

  private readonly anotado = new WeakMap<Camara, EstadoVivo>()
  private cambioCamara(c: Camara): void {
    for (const s of this.sesiones.values()) for (const e of s.espectadores.values()) e.avisarEstado()
    const e = c.estado
    // También avisa cuando se sabe que puede girar: eso no es noticia para el registro.
    if (e !== 'conectando' && this.anotado.get(c) !== e) log(`${c.config.nombre}: ${e === 'en_vivo' ? 'en vivo' : `sin señal. ${c.resumen().detalle ?? ''}`}`)
    this.anotado.set(c, e)
    if (e === 'en_vivo') void this.averiguarQuienEs(c)
    this.latirPronto(1500)
  }

  /**
   * Cada vez que una cámara aparece se mira que sea ella. Su identificador sirve para
   * reencontrarla si el router le cambia la dirección, y para darse cuenta si en la
   * suya ahora contesta otra.
   */
  private async averiguarQuienEs(c: Camara): Promise<void> {
    const host = c.config.host
    const [info, directa] = await Promise.all([c.quien?.modelo ? null : c.informacion(), preguntarA(host)])
    const identidad = directa?.identidad ?? [...(await this.quienesHay())].find(([, h]) => h === host)?.[0] ?? null
    if (this.parado || this.camaras.get(c.id) !== c || c.config.host !== host) return
    // (127.0.0.1 son las simuladas: todas contestan en la misma dirección.)
    if (c.identidad && identidad && identidad !== c.identidad && host !== '127.0.0.1') {
      log(`En ${host} no está ${c.config.nombre}: contesta otra cámara. La busco en la red.`)
      return this.reencontrar()
    }
    if (c.quien && (c.quien.identidad || !identidad) && !info) return
    if (!info && !identidad) return
    c.quien = { identidad: c.identidad ?? identidad, marca: info ? marcaDe({ nombre: info.marca, modelo: info.modelo }) : (c.quien?.marca ?? ''), modelo: info?.modelo ?? c.quien?.modelo ?? '', firmware: info?.version ?? c.quien?.firmware ?? '' }
    this.latirPronto(1500)
  }

  private censo: { cuando: number; lista: Promise<Map<string, string>> } | null = null

  /** Quién contesta en la red y dónde. Si vuelven varias cámaras juntas, se pregunta una vez. */
  private quienesHay(): Promise<Map<string, string>> {
    if (this.censo && performance.now() - this.censo.cuando < 20_000) return this.censo.lista
    const halladas = new Map<string, string>()
    const lista = buscarCamaras(3000, (c) => halladas.set(c.identidad, c.host)).then(
      () => halladas,
      () => halladas,
    )
    this.censo = { cuando: performance.now(), lista }
    return lista
  }

  // ── Órdenes del panel ─────────────────────────────────────────────────────

  private llegoOrden(o: Orden): void {
    if (o.t === 'config') return this.latirPronto()
    if (o.t !== 'sesion' || o.vence < this.ahora() || !this.senales) return
    const s = this.sesiones.get(o.topico)
    if (s) s.renovar(o)
    else this.sesiones.set(o.topico, new Sesion(this, this.senales, o))
    // Una cámara recién cargada que este puente todavía no bajó.
    if (o.camaras.some((c) => !this.camaras.has(c.id))) this.latirPronto()
  }

  // ── La ronda: vencimientos y cámaras perdidas ─────────────────────────────

  private rondar(): void {
    const ahora = this.ahora()
    for (const [t, s] of this.sesiones)
      if (s.vence < ahora) {
        s.cerrar()
        this.sesiones.delete(t)
      }
    const t = performance.now()
    let hay = false
    for (const c of this.camaras.values()) {
      if (!c.perdida || !c.identidad) this.perdidasDesde.delete(c.id)
      else if (!this.perdidasDesde.has(c.id)) this.perdidasDesde.set(c.id, t)
      else if (t - this.perdidasDesde.get(c.id)! > BUSCAR_TRAS_MS) hay = true
    }
    if (hay && t - this.ultimaBusqueda > ENTRE_BUSQUEDAS_MS) {
      this.ultimaBusqueda = t
      void this.reencontrar()
    }
    this.quizasActualizar()
  }

  private reencontrando = false

  private async reencontrar(): Promise<void> {
    if (this.reencontrando) return
    this.reencontrando = true
    try {
      const halladas = new Map<string, string>()
      await buscarCamaras(4000, (c) => halladas.set(c.identidad, c.host))
      // Si el multicast no llega al wifi, la búsqueda larga también encuentra.
      if ([...this.camaras.values()].some((c) => c.identidad && !halladas.has(c.identidad))) await buscarEnElLocal((c) => c.identidad && halladas.set(c.identidad, c.host))
      const ubicadas = [...this.camaras.values()].map((c) => ({ id: c.id, identidad: c.identidad, host: c.config.host, perdida: c.perdida }))
      for (const { id, host } of mudanzas(ubicadas, halladas)) {
        const c = this.camaras.get(id)
        if (!c || this.parado) continue
        log(`${c.config.nombre} cambió de dirección: ${c.config.host} → ${host}.`)
        c.mudar(host)
        this.latirPronto(1500)
      }
    } catch (e) {
      log('No se pudieron buscar las cámaras en la red:', e instanceof Error ? e.message : String(e))
    } finally {
      this.reencontrando = false
    }
  }

  // ── Actualización ─────────────────────────────────────────────────────────

  private nueva: RespuestaLatido['programa'] | null = null

  private quizasActualizar(): void {
    const p = this.nueva
    if (!p || this.bajando || this.parado || !this.op.alActualizar || !this.hayNuevaDesde) return
    if (this.mirando > 0 && performance.now() - this.hayNuevaDesde < ACTUALIZAR_A_MAS_TARDAR_MS) return
    this.bajando = true
    this.op
      .alActualizar(p)
      .catch((e: unknown) => {
        log('No se pudo actualizar:', e instanceof Error ? e.message : String(e))
        this.hayNuevaDesde = 0
      })
      .finally(() => (this.bajando = false))
  }
}
