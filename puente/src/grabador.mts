// =============================================================================
// La grabación: cada cámara se guarda en tramos de 15 minutos (14.00, 14.15…) y
// cada tramo se sube a Google Drive apenas se cierra.
//
//   cámara ─RTSP─► Fuente liviana (siempre conectada) ─► GrabadorDeCamara
//      ─► Almacen (la tablet o la compu) ─► Subida ─HTTPS─► Google Drive
//
// El puente nunca tiene acceso al Drive: para cada tramo le pide al panel que abra
// una subida (una dirección de Google que sirve sólo para ESE archivo) y le manda
// los bytes ahí. Si se corta internet, los tramos esperan guardados y suben cuando
// vuelve; si se llena el lugar, se tiran los más viejos.
//
// Se graba la calidad LIVIANA (la del mural: 1280×720, ~450 kbps), que ya llega
// todo el tiempo: grabar no le pide nada más a la cámara, y 30 días de 8 cámaras
// entran en 2 TB. Sin sonido.
//
// Lo que nunca puede pasar: que grabar frene el video en vivo. Todo lo de acá
// atrapa sus errores; si algo falla, la cámara se sigue viendo igual.
// =============================================================================

import { randomUUID } from 'node:crypto'
import type { Camara } from './camara.mts'
import { leerSps, type Cuadro } from './h264.mts'
import { aMuestra, anotar, BYTES_POR_CUADRO, cabeceraMp4, RELOJ_VIDEO, resumirIndice, type EntradaIndice } from './mp4.mts'
import type { Almacen, MetaTramo } from './almacen.mts'
import { ErrorPanel, pedirGrabacion, type Credencial } from './panel.mts'
import { log } from './registro.mts'
import {
  MAX_BYTES_ARCHIVO,
  MAX_SEGUNDOS_ARCHIVO,
  SEGUNDOS_PRIMER_ARCHIVO,
  SIN_GRABAR,
  siguienteCorte,
  TROZO_SUBIDA,
  type ErrorGrabacion,
  type EstadoGrabacionPuente,
  type OrdenGrabacion,
  type RespuestaGrabacion,
} from '../../src/lib/monitoreo/grabacion.ts'

/** Más que esto sin cuadros: la cámara se cortó y el archivo se cierra ahí. */
const HUECO_MS = 4000
/** Un salto así en el reloj de la cámara es otra conexión, no un cuadro más. */
const SALTO_MAXIMO = 5 * RELOJ_VIDEO
/** Cada cuánto se guarda lo grabado: lo que se pierde, como mucho, si se corta la luz. */
const GUARDAR_CADA_MS = 2000
const GUARDAR_DESDE_BYTES = 512 * 1024
/** Después de una falla al guardar, se descansa antes de volver a intentar. */
const DESCANSO_ALMACEN_MS = 60_000
/** Lo que no se sabe, se supone: 15 cuadros por segundo. */
const DURACION_SUPUESTA = RELOJ_VIDEO / 15

/** El lugar que pueden ocupar los tramos que esperan: la mitad de lo libre, y nunca más que el tope. */
const FRACCION_DEL_LIBRE = 0.5

const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export interface OpcionesGrabaciones {
  almacen: Almacen
  servidor: string
  credencial: Credencial
  /** La hora del servidor (ms). */
  ahora: () => number
  /** Cuántos están mirando: con alguien mirando se sube más despacio, para no robarle internet. */
  mirando: () => number
  /** Lo más que pueden ocupar los tramos que esperan (bytes). */
  topeBytes: number
  /** Lo más rápido que se sube (bits por segundo), sin nadie mirando y con alguien. */
  velocidad?: { libre: number; mirando: number }
  /** De a cuánto se sube (múltiplo de 256 KiB). Para las pruebas. */
  trozo?: number
  /** Multiplica todas las esperas entre reintentos. Para las pruebas (que no esperen minutos). */
  escala?: number
  /** Para las pruebas: cambiar cómo se habla con el panel. */
  pedir?: (p: Parameters<typeof pedirGrabacion>[2]) => Promise<RespuestaGrabacion>
}

// ── Un tramo abierto ────────────────────────────────────────────────────────

interface TramoAbierto {
  meta: MetaTramo
  /** El número de conexión de la Fuente: si cambia, la cámara se reconectó. */
  conexion: number
  sps: Uint8Array
  pps: Uint8Array
  /** Cuándo se corta (hora del servidor), en el próximo cuadro clave. */
  corte: number
  primerLlego: number
  ultimoTs: number
  ultimoLlego: number
  /** El último cuadro: su duración se sabe cuando llega el siguiente. */
  pendiente: { tam: number; clave: boolean } | null
  ultimaDuracion: number
  ticks: number
  cuadros: number
  bytes: number
  // Lo que falta guardar.
  lote: Uint8Array[]
  loteBytes: number
  loteIndice: EntradaIndice[]
  ultimoGuardado: number
  /** Las escrituras de este tramo, de a una. */
  escritura: Promise<void>
  roto: boolean
}

const mismos = (a: Uint8Array | null, b: Uint8Array | null) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i])

const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64')

/** Lo que graba UNA cámara: abre, llena y cierra sus tramos. */
export class GrabadorDeCamara {
  readonly camara: Camara
  private readonly gestor: Grabaciones
  private tramo: TramoAbierto | null = null
  private soltar: (() => void) | null
  /** El primer archivo después de conectar el Drive dura poco: se ve enseguida que anda. */
  private primeroCorto: boolean
  private pausaHasta = 0

  constructor(camara: Camara, gestor: Grabaciones, primeroCorto: boolean) {
    this.camara = camara
    this.gestor = gestor
    this.primeroCorto = primeroCorto
    this.soltar = camara.fluida.sumar({ alCuadro: (c) => this.alCuadro(c) })
  }

  get abierto(): boolean {
    return this.tramo !== null
  }

  /** Cada un par de segundos: guardar lo que se juntó, y cerrar si la cámara se calló. */
  revisar(ahoraLocal: number): void {
    const t = this.tramo
    if (!t) return
    try {
      if (ahoraLocal - t.ultimoLlego > HUECO_MS) this.cerrar()
      else if (ahoraLocal - t.ultimoGuardado > GUARDAR_CADA_MS) this.guardar(t)
    } catch (e) {
      log('Grabación: falló una revisión:', e instanceof Error ? e.message : String(e))
    }
  }

  /** Deja de grabar: cierra lo que tenga abierto. */
  parar(): Promise<void> {
    this.soltar?.()
    this.soltar = null
    const t = this.tramo
    if (t) this.cerrar()
    return t?.escritura ?? Promise.resolve()
  }

  private alCuadro(c: Cuadro): void {
    try {
      this.cuadro(c)
    } catch (e) {
      // Nunca se propaga: la Fuente le reparte el mismo cuadro a quien está mirando.
      log('Grabación: falló un cuadro:', e instanceof Error ? e.message : String(e))
      this.tramo = null
    }
  }

  private cuadro(c: Cuadro): void {
    const f = this.camara.fluida
    let t = this.tramo
    if (t) {
      const salto = (c.ts - t.ultimoTs) >>> 0
      const saltoRaro = salto > SALTO_MAXIMO && salto < 0x1_0000_0000 - SALTO_MAXIMO
      if (f.conexiones !== t.conexion || c.llego - t.ultimoLlego > HUECO_MS || saltoRaro || !mismos(f.sps, t.sps) || !mismos(f.pps, t.pps)) {
        // Otra conexión, un bache o la cámara cambió su video: este archivo termina acá.
        this.cerrar()
        t = null
      } else if (c.clave && (this.gestor.ahora() >= t.corte || t.bytes > MAX_BYTES_ARCHIVO * 0.9 || c.llego - t.primerLlego > MAX_SEGUNDOS_ARCHIVO * 1000)) {
        this.cerrar()
        t = null
      } else if (t.bytes > MAX_BYTES_ARCHIVO || c.llego - t.primerLlego > (MAX_SEGUNDOS_ARCHIVO + 120) * 1000) {
        // Una cámara que no manda cuadros clave: se corta igual.
        this.cerrar()
        return
      }
    }
    if (!t) {
      if (!c.clave || !f.sps || !f.pps || this.gestor.parado || performance.now() < this.pausaHasta) return
      t = this.abrir(c, f.sps, f.pps, f.conexiones)
    }
    this.agregar(t, c)
  }

  private abrir(c: Cuadro, sps: Uint8Array, pps: Uint8Array, conexion: number): TramoAbierto {
    // La hora (del servidor) en que llegó este cuadro.
    const empezo = Math.round(this.gestor.ahora() - (performance.now() - c.llego))
    const datos = leerSps(Buffer.from(sps))
    const segundos = this.gestor.orden.segundos
    const corte = this.primeroCorto ? siguienteCorte(empezo + 30_000, SEGUNDOS_PRIMER_ARCHIVO) : siguienteCorte(empezo, segundos)
    this.primeroCorto = false
    const meta: MetaTramo = {
      id: randomUUID(),
      camara: this.camara.id,
      nombre: this.camara.config.nombre,
      empezo,
      termino: empezo,
      estado: 'grabando',
      cuadros: 0,
      bytes: 0,
      ancho: datos?.ancho ?? this.camara.fluida.info.ancho,
      alto: datos?.alto ?? this.camara.fluida.info.alto,
      sps: base64(sps),
      pps: base64(pps),
      sesion: null,
      total: 0,
      subido: 0,
      archivo: null,
      intentos: 0,
      noAntesDe: 0,
    }
    const t: TramoAbierto = {
      meta,
      conexion,
      sps: Uint8Array.from(sps),
      pps: Uint8Array.from(pps),
      corte,
      primerLlego: c.llego,
      ultimoTs: c.ts,
      ultimoLlego: c.llego,
      pendiente: null,
      ultimaDuracion: DURACION_SUPUESTA,
      ticks: 0,
      cuadros: 0,
      bytes: 0,
      lote: [],
      loteBytes: 0,
      loteIndice: [],
      ultimoGuardado: performance.now(),
      escritura: Promise.resolve(),
      roto: false,
    }
    this.gestor.propios.add(meta.id)
    t.escritura = this.gestor.almacen.crear({ ...meta }).catch((e: unknown) => this.falloAlGuardar(t, e))
    this.tramo = t
    return t
  }

  private agregar(t: TramoAbierto, c: Cuadro): void {
    if (t.pendiente) {
      const salto = (c.ts - t.ultimoTs) >>> 0
      // El reloj de la cámara manda; si dice algo raro (cero, para atrás), lo de siempre.
      const dur = salto > 0 && salto <= SALTO_MAXIMO ? salto : t.ultimaDuracion
      t.ultimaDuracion = dur
      this.anotar(t, { ...t.pendiente, dur })
    }
    const muestra = aMuestra(c.nales)
    t.lote.push(muestra)
    t.loteBytes += muestra.length
    t.pendiente = { tam: muestra.length, clave: c.clave }
    t.ultimoTs = c.ts
    t.ultimoLlego = c.llego
    if (t.loteBytes >= GUARDAR_DESDE_BYTES || performance.now() - t.ultimoGuardado > GUARDAR_CADA_MS) this.guardar(t)
  }

  private anotar(t: TramoAbierto, e: EntradaIndice): void {
    t.loteIndice.push(e)
    t.ticks += e.dur
    t.cuadros++
    t.bytes += e.tam
  }

  /** Manda al almacén lo que se juntó. Las escrituras de un tramo van en fila. */
  private guardar(t: TramoAbierto): void {
    t.ultimoGuardado = performance.now()
    if (t.roto || (t.lote.length === 0 && t.loteIndice.length === 0)) return
    const datos = juntar(t.lote, t.loteBytes)
    const indice = new Uint8Array(t.loteIndice.length * BYTES_POR_CUADRO)
    t.loteIndice.forEach((e, i) => anotar(indice, i * BYTES_POR_CUADRO, e))
    t.lote = []
    t.loteBytes = 0
    t.loteIndice = []
    const id = t.meta.id
    t.escritura = t.escritura.then(() => (t.roto ? undefined : this.gestor.almacen.agregar(id, datos, indice))).catch((e: unknown) => this.falloAlGuardar(t, e))
  }

  private falloAlGuardar(t: TramoAbierto, e: unknown): void {
    if (t.roto) return
    t.roto = true
    const sinLugar = esSinLugar(e)
    log(`Grabación de ${this.camara.config.nombre}: no se pudo guardar (${e instanceof Error ? e.message : String(e)}).`)
    this.gestor.anotarError(sinLugar ? 'sin_lugar' : 'almacen')
    this.pausaHasta = performance.now() + DESCANSO_ALMACEN_MS
    if (this.tramo === t) this.tramo = null
    // Lo que alcanzó a guardarse se cierra igual: es video que sirve.
    void this.gestor.recuperar(t.meta.id)
  }

  private cerrar(): void {
    const t = this.tramo
    this.tramo = null
    if (!t) return
    if (t.pendiente) {
      this.anotar(t, { ...t.pendiente, dur: t.ultimaDuracion })
      t.pendiente = null
    }
    this.guardar(t)
    if (t.roto) return
    const meta: MetaTramo = { ...t.meta, estado: 'cerrado', cuadros: t.cuadros, bytes: t.bytes, termino: t.meta.empezo + Math.round((t.ticks / RELOJ_VIDEO) * 1000) }
    t.escritura = t.escritura
      .then(() => (t.roto ? undefined : this.gestor.almacen.guardarMeta(meta)))
      .then(() => {
        if (!t.roto) this.gestor.cerrado(meta)
      })
      .catch((e: unknown) => this.falloAlGuardar(t, e))
  }
}

function juntar(partes: Uint8Array[], total: number): Uint8Array {
  const b = new Uint8Array(total)
  let o = 0
  for (const p of partes) {
    b.set(p, o)
    o += p.length
  }
  return b
}

function esSinLugar(e: unknown): boolean {
  const x = e as { name?: string; code?: string; message?: string } | null
  return x?.name === 'QuotaExceededError' || x?.code === 'ENOSPC' || /quota|ENOSPC|no space/i.test(x?.message ?? '')
}

// ── Todas las cámaras del local y la subida ─────────────────────────────────

export class Grabaciones {
  readonly almacen: Almacen
  orden: OrdenGrabacion = SIN_GRABAR
  parado = false
  /** Los tramos que se abrieron en esta corrida: al leer lo guardado de antes no se tocan. */
  readonly propios = new Set<string>()
  private readonly op: OpcionesGrabaciones
  private readonly grabadores = new Map<string, GrabadorDeCamara>()
  /** Los tramos cerrados que esperan subir. */
  private readonly cerrados = new Map<string, MetaTramo>()
  private readonly ronda: ReturnType<typeof setInterval>
  private latidos = 0
  private iniciado: Promise<void> | null = null
  private error: ErrorGrabacion | null = null
  private ultimaSubida: number | null = null
  private perdidos = 0
  private libre: number | null = null
  // La subida
  private despertador: (() => void) | null = null
  private subiendo: string | null = null
  private corte: AbortController | null = null
  private pausaHasta = 0
  private fallasSeguidas = 0
  private bucle: Promise<void> | null = null

  constructor(op: OpcionesGrabaciones) {
    this.op = op
    this.almacen = op.almacen
    this.ronda = setInterval(() => this.rondar(), 2000)
  }

  ahora(): number {
    return this.op.ahora()
  }

  private get escala(): number {
    return this.op.escala ?? 1
  }

  /**
   * El latido dijo qué hacer. Se llama en cada latido y cada vez que cambian las
   * cámaras. Nunca tira: grabar no puede romper el puente.
   */
  aplicar(orden: OrdenGrabacion | undefined, camaras: ReadonlyMap<string, Camara>): void {
    if (this.parado) return
    try {
      const nueva = orden ?? SIN_GRABAR
      // Recién prendida, con el puente andando: el primer archivo es corto, para ver enseguida que anda.
      const recien = nueva.activa && !this.orden.activa && this.latidos > 0
      if (nueva.activa !== this.orden.activa) log(nueva.activa ? 'Grabación: se empieza a grabar las cámaras.' : 'Grabación: se deja de grabar.')
      this.orden = nueva
      this.latidos++
      for (const [id, g] of this.grabadores) {
        const c = camaras.get(id)
        if (!nueva.activa || c !== g.camara || c.config.grabar === false) {
          void g.parar()
          this.grabadores.delete(id)
        }
      }
      if (nueva.activa) {
        for (const [id, c] of camaras) if (c.config.grabar !== false && !this.grabadores.has(id)) this.grabadores.set(id, new GrabadorDeCamara(c, this, recien))
      }
      // Lo guardado de antes se lee recién cuando hay que grabar: un puente que nunca
      // grabó no toca el almacén.
      if (nueva.activa) void this.iniciar()
      this.despertar()
    } catch (e) {
      log('Grabación: no se pudo aplicar la orden:', e instanceof Error ? e.message : String(e))
    }
  }

  /** Para el latido. Undefined = nunca grabó nada: no hay nada que contar. */
  resumen(): EstadoGrabacionPuente | undefined {
    if (!this.orden.activa && this.cerrados.size === 0) return undefined
    let bytes = 0
    let desde: number | null = null
    for (const m of this.cerrados.values()) {
      bytes += m.bytes
      if (desde === null || m.empezo < desde) desde = m.empezo
    }
    return {
      grabando: [...this.grabadores.values()].filter((g) => g.abierto).map((g) => g.camara.id),
      pendientes: this.cerrados.size,
      pendientesMB: Math.round(bytes / 1e5) / 10,
      pendienteDesde: desde,
      ultimaSubida: this.ultimaSubida,
      error: this.error,
      perdidos: this.perdidos,
      libreMB: this.libre === null ? null : Math.round(this.libre / 1e6),
    }
  }

  anotarError(e: ErrorGrabacion): void {
    this.error = e
  }

  async parar(): Promise<void> {
    if (this.parado) return
    clearInterval(this.ronda)
    const cerrando = [...this.grabadores.values()].map((g) => g.parar())
    this.grabadores.clear()
    this.parado = true
    this.corte?.abort()
    this.despertar()
    await Promise.all(cerrando.map((p) => p.catch(() => {})))
    await this.bucle?.catch(() => {})
  }

  /** Un grabador cerró un tramo: a la fila de los que suben. */
  cerrado(meta: MetaTramo): void {
    if (meta.cuadros === 0) {
      void this.almacen.borrar(meta.id).catch(() => {})
      return
    }
    this.cerrados.set(meta.id, meta)
    this.despertar()
    void this.revisarLugar()
  }

  // ── Retomar lo que quedó de antes ──────────────────────────────────────────

  private iniciar(): Promise<void> {
    this.iniciado ??= (async () => {
      try {
        for (const m of await this.almacen.listar()) {
          if (this.propios.has(m.id) || this.cerrados.has(m.id)) continue
          if (m.estado === 'grabando') await this.recuperar(m.id, m)
          else this.cerrados.set(m.id, m)
        }
        if (this.cerrados.size) log(`Grabación: hay ${this.cerrados.size} ${this.cerrados.size === 1 ? 'archivo' : 'archivos'} de antes para subir.`)
      } catch (e) {
        log('Grabación: no se pudo leer lo guardado:', e instanceof Error ? e.message : String(e))
        this.error = 'almacen'
      }
      this.bucle ??= this.subir()
    })()
    return this.iniciado
  }

  /** Un tramo que quedó abierto (se cortó la luz, se recargó la página): se cierra con lo que tenga. */
  async recuperar(id: string, meta?: MetaTramo): Promise<void> {
    try {
      const m = meta ?? (await this.almacen.listar()).find((x) => x.id === id)
      if (!m) return
      const r = resumirIndice(await this.almacen.leerIndice(id), await this.almacen.tamanoDatos(id))
      if (r.cuadros === 0) return void (await this.almacen.borrar(id))
      const cerrado: MetaTramo = { ...m, estado: 'cerrado', cuadros: r.cuadros, bytes: r.bytes, termino: m.empezo + Math.round((r.duracion / RELOJ_VIDEO) * 1000) }
      await this.almacen.guardarMeta(cerrado)
      this.cerrado(cerrado)
    } catch (e) {
      log('Grabación: no se pudo recuperar un archivo:', e instanceof Error ? e.message : String(e))
    }
  }

  // ── La ronda ───────────────────────────────────────────────────────────────

  private rondas = 0

  private rondar(): void {
    const t = performance.now()
    for (const g of this.grabadores.values()) g.revisar(t)
    // Cada cinco minutos: lo vencido y el lugar.
    if (++this.rondas % 150 === 0) void this.revisarLugar()
  }

  /** Tira lo que ya venció y, si no hay lugar, lo más viejo que espera. */
  private async revisarLugar(): Promise<void> {
    // Un puente que nunca grabó no toca el almacén.
    if (!this.iniciado) return
    try {
      const vence = this.ahora() - this.orden.dias * 86_400_000
      for (const m of [...this.cerrados.values()])
        if (m.termino < vence && m.id !== this.subiendo) {
          this.cerrados.delete(m.id)
          await this.almacen.borrar(m.id)
        }
      this.libre = await this.almacen.libre()
      let ocupado = 0
      for (const m of this.cerrados.values()) ocupado += m.bytes
      const tope = Math.min(this.op.topeBytes, this.libre === null ? this.op.topeBytes : (this.libre + ocupado) * FRACCION_DEL_LIBRE)
      if (ocupado <= tope) return
      const viejos = [...this.cerrados.values()].filter((m) => m.id !== this.subiendo).sort((a, b) => a.empezo - b.empezo)
      for (const m of viejos) {
        if (ocupado <= tope) break
        ocupado -= m.bytes
        this.cerrados.delete(m.id)
        this.perdidos++
        await this.almacen.borrar(m.id)
        log(`Grabación: no hay lugar para esperar a internet; se tiró ${m.nombre} de ${new Date(m.empezo).toLocaleString('es-AR', { hour12: false })}.`)
      }
      // Si no sube por otra cosa (sin Drive, sin internet), ésa es la causa; lo perdido se cuenta aparte.
      this.error ??= 'sin_lugar'
    } catch (e) {
      log('Grabación: no se pudo revisar el lugar:', e instanceof Error ? e.message : String(e))
    }
  }

  // ── La subida ──────────────────────────────────────────────────────────────

  private despertar(): void {
    const d = this.despertador
    this.despertador = null
    d?.()
  }

  private esperar(ms: number): Promise<void> {
    return new Promise((ok) => {
      const reloj = setTimeout(() => {
        this.despertador = null
        ok()
      }, ms)
      this.despertador = () => {
        clearTimeout(reloj)
        ok()
      }
    })
  }

  /** El que sigue: el más viejo que se puede intentar ya. */
  private siguiente(): MetaTramo | null {
    const ahora = Date.now()
    let mejor: MetaTramo | null = null
    for (const m of this.cerrados.values()) if (m.noAntesDe <= ahora && (!mejor || m.empezo < mejor.empezo)) mejor = m
    return mejor
  }

  private async subir(): Promise<void> {
    while (!this.parado) {
      const pausa = this.pausaHasta - Date.now()
      if (pausa > 0) {
        await this.esperar(Math.min(pausa, 60_000))
        continue
      }
      const m = this.siguiente()
      if (!m) {
        // Nada para ahora: hasta el próximo que se pueda reintentar (o hasta que se cierre otro).
        let proximo = Infinity
        for (const x of this.cerrados.values()) proximo = Math.min(proximo, x.noAntesDe - Date.now())
        await this.esperar(Math.max(50, Math.min(30_000, proximo)))
        continue
      }
      this.subiendo = m.id
      try {
        await this.subirUno(m)
      } catch (e) {
        if (this.parado) break
        await this.fallo(m, e)
      } finally {
        this.subiendo = null
      }
    }
  }

  private async guardarMeta(m: MetaTramo): Promise<void> {
    if (this.cerrados.has(m.id)) await this.almacen.guardarMeta(m)
  }

  private async descartar(m: MetaTramo, motivo: string): Promise<void> {
    this.cerrados.delete(m.id)
    await this.almacen.borrar(m.id)
    log(`Grabación: se descartó ${m.nombre} de ${new Date(m.empezo).toLocaleString('es-AR', { hour12: false })} (${motivo}).`)
  }

  private async terminado(m: MetaTramo): Promise<void> {
    this.cerrados.delete(m.id)
    await this.almacen.borrar(m.id)
    this.ultimaSubida = this.ahora()
    if (this.error && this.error !== 'sin_lugar') log('Grabación: se volvió a subir.')
    this.error = null
    this.fallasSeguidas = 0
  }

  private pedir(p: Parameters<typeof pedirGrabacion>[2]): Promise<RespuestaGrabacion> {
    return this.op.pedir ? this.op.pedir(p) : pedirGrabacion(this.op.servidor, this.op.credencial, p)
  }

  private async subirUno(m: MetaTramo): Promise<void> {
    if (m.termino < this.ahora() - this.orden.dias * 86_400_000) return this.descartar(m, 'venció sin poder subirse')
    // Ya está en Drive: falta avisarle al panel.
    if (m.archivo) return this.avisarListo(m)

    const indice = await this.almacen.leerIndice(m.id)
    const guardados = await this.almacen.tamanoDatos(m.id)
    const sps = Buffer.from(m.sps, 'base64')
    const c = cabeceraMp4({ sps, pps: Buffer.from(m.pps, 'base64'), ancho: m.ancho, alto: m.alto, perfil: leerSps(sps), indice, creado: m.empezo, maxBytes: guardados })
    if (!c) return this.descartar(m, 'sin cuadros')
    const total = c.cabecera.length + c.datos
    const termino = m.empezo + Math.round((c.duracion / RELOJ_VIDEO) * 1000)

    if (!m.sesion || m.total !== total) {
      const r = await this.pedir({ accion: 'subir', id: m.id, camara: m.camara, empezo: m.empezo, termino, bytes: total, cuadros: c.cuadros, ancho: m.ancho, alto: m.alto })
      if (r.r === 'ya' || r.r === 'listo') return this.terminado(m)
      if (r.r === 'no') return this.noSeSube(m, r.motivo, r.reintentarEnMs)
      if (r.r !== 'sesion') throw new Error('el panel contestó algo raro')
      Object.assign(m, { sesion: r.sesion, total, subido: 0, archivo: null })
      await this.guardarMeta(m)
    }
    const sesion = m.sesion!

    // Después de un corte no se sabe hasta dónde llegó: se le pregunta a Google.
    if (m.subido < 0) {
      const r = await this.put(sesion, null, `bytes */${total}`)
      if (await this.respuesta(m, r)) return
    }

    while (m.subido < total && !this.parado) {
      const desde = m.subido
      const hasta = Math.min(total, desde + (this.op.trozo ?? TROZO_SUBIDA))
      const cuerpo = await this.cuerpo(m.id, c.cabecera, desde, hasta)
      const inicio = performance.now()
      const r = await this.put(sesion, cuerpo, `bytes ${desde}-${hasta - 1}/${total}`)
      if (await this.respuesta(m, r)) return
      // Al ritmo que corresponde: internet del local también es del video en vivo.
      const v = this.op.velocidad ?? { libre: 4_000_000, mirando: 1_500_000 }
      const bps = this.op.mirando() > 0 ? v.mirando : v.libre
      let falta = ((hasta - desde) * 8 * 1000) / bps - (performance.now() - inicio)
      while (falta > 0 && !this.parado) {
        await dormir(Math.min(falta, 1000))
        falta -= 1000
      }
    }
  }

  /**
   * Lo que contestó Google a un pedazo. True = no hay que seguir mandando (terminó,
   * o hay que empezar de nuevo después).
   */
  private async respuesta(m: MetaTramo, r: Response): Promise<boolean> {
    if (r.status === 308) {
      // «Seguí»: Range dice hasta dónde guardó.
      const fin = /bytes=\d+-(\d+)/.exec(r.headers.get('range') ?? '')
      m.subido = fin ? Number(fin[1]) + 1 : 0
      await this.guardarMeta(m)
      this.fallasSeguidas = 0
      return false
    }
    if (r.status === 200 || r.status === 201) {
      const j = (await r.json().catch(() => null)) as { id?: unknown } | null
      if (typeof j?.id !== 'string') throw new Error('Google terminó la subida sin decir el archivo')
      m.archivo = j.id
      m.subido = m.total
      await this.guardarMeta(m)
      await this.avisarListo(m)
      return true
    }
    if (r.status === 404 || r.status === 410) {
      // La sesión venció (dura una semana) o Google la descartó: se abre otra.
      Object.assign(m, { sesion: null, subido: 0 })
      await this.guardarMeta(m)
      return true
    }
    const texto = await r.text().catch(() => '')
    if (r.status === 403 && /storageQuotaExceeded|quotaExceeded/.test(texto)) {
      this.error = 'drive_lleno'
      this.pausaHasta = Date.now() + this.escala * 30 * 60_000
      m.subido = -1
      await this.guardarMeta(m)
      log('Grabación: el Drive está lleno. Se reintenta en media hora.')
      return true
    }
    throw new ErrorSubida(r.status, texto.slice(0, 200))
  }

  private async avisarListo(m: MetaTramo): Promise<void> {
    const r = await this.pedir({ accion: 'listo', id: m.id, archivo: m.archivo! })
    if (r.r === 'listo' || r.r === 'ya') return this.terminado(m)
    if (r.r === 'no') return this.noSeSube(m, r.motivo, r.reintentarEnMs)
  }

  private async noSeSube(m: MetaTramo, motivo: string, reintentarEnMs: number | null): Promise<void> {
    if (reintentarEnMs === null) return this.descartar(m, motivo === 'camara_borrada' ? 'la cámara ya no está en el panel' : motivo === 'vencida' ? 'ya venció' : motivo)
    if (motivo === 'no_coincide') {
      // Lo que llegó a Drive no es lo que se mandó: se sube de nuevo.
      Object.assign(m, { sesion: null, subido: 0, archivo: null })
      await this.guardarMeta(m)
      return
    }
    // El Drive no está conectado, está lleno o no contesta: esperan todos.
    this.error = motivo === 'drive_lleno' ? 'drive_lleno' : motivo === 'sin_drive' ? 'sin_drive' : 'drive'
    this.pausaHasta = Date.now() + this.escala * reintentarEnMs
  }

  private async fallo(m: MetaTramo, e: unknown): Promise<void> {
    this.fallasSeguidas++
    const sinRed = e instanceof TypeError || (e instanceof Error && e.name === 'AbortError') || (e instanceof ErrorPanel && e.estado === 0)
    const desvinculado = e instanceof ErrorPanel && (e.estado === 401 || e.estado === 403)
    // Lo que se cortó a mitad de un pedazo: hay que preguntarle a Google hasta dónde llegó.
    if (m.sesion && m.subido >= 0 && !(e instanceof ErrorPanel)) m.subido = -1
    if (sinRed || desvinculado) {
      // No es este archivo: es internet (o el panel). Esperan todos.
      this.error = sinRed ? 'sin_internet' : this.error
      this.pausaHasta = Date.now() + this.escala * Math.min(10 * 60_000, 15_000 * 2 ** Math.min(6, this.fallasSeguidas - 1))
    } else {
      m.intentos++
      m.noAntesDe = Date.now() + this.escala * Math.min(3600_000, 30_000 * 2 ** Math.min(7, m.intentos - 1))
      if (e instanceof ErrorSubida && (e.estado === 400 || e.estado === 403)) Object.assign(m, { sesion: null, subido: 0 })
      this.error = e instanceof ErrorSubida ? 'drive' : this.error
    }
    if (this.fallasSeguidas <= 3 || this.fallasSeguidas % 20 === 0) log(`Grabación: no se pudo subir ${m.nombre} (${e instanceof Error ? e.message : String(e)}).`)
    await this.guardarMeta(m).catch(() => {})
  }

  /** Un PUT a la sesión de Google. `cuerpo` null = preguntar hasta dónde llegó. */
  private async put(sesion: string, cuerpo: Uint8Array | Blob | null, rango: string): Promise<Response> {
    const corte = new AbortController()
    this.corte = corte
    const reloj = setTimeout(() => corte.abort(), cuerpo ? 180_000 : 30_000)
    try {
      return await fetch(sesion, {
        method: 'PUT',
        headers: { 'Content-Range': rango },
        // Sin cuerpo va un PUT vacío: así se pregunta el estado.
        body: cuerpo ?? new Uint8Array(0),
        signal: corte.signal,
        // 308 es la respuesta normal de «seguí mandando»: sin Location, fetch la devuelve tal cual.
        redirect: 'follow',
      } as RequestInit)
    } finally {
      clearTimeout(reloj)
      if (this.corte === corte) this.corte = null
    }
  }

  /** Los bytes [desde, hasta) del MP4: la cabecera y después los cuadros guardados. */
  private async cuerpo(id: string, cabecera: Uint8Array, desde: number, hasta: number): Promise<Uint8Array | Blob> {
    const partes: (Uint8Array | Blob)[] = []
    if (desde < cabecera.length) partes.push(cabecera.subarray(desde, Math.min(hasta, cabecera.length)))
    if (hasta > cabecera.length) partes.push(await this.almacen.leerDatos(id, Math.max(0, desde - cabecera.length), hasta - cabecera.length))
    if (partes.length === 1) return partes[0]
    if (partes.some((p) => typeof Blob !== 'undefined' && p instanceof Blob)) return new Blob(partes as ConstructorParameters<typeof Blob>[0])
    return juntar(partes as Uint8Array[], hasta - desde)
  }
}

export class ErrorSubida extends Error {
  readonly estado: number
  constructor(estado: number, detalle: string) {
    super(`Google contestó ${estado}${detalle ? `: ${detalle}` : ''}`)
    this.name = 'ErrorSubida'
    this.estado = estado
  }
}
