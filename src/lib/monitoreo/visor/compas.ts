// =============================================================================
// Monitoreo: cuándo mostrar cada cuadro que manda una tablet.
//
// Salen parejos de la cámara, pero el wifi los junta y los suelta de a varios. Si se
// muestran al llegar, el video va a los tirones. Acá se mira cuánto varió la llegada en
// los últimos segundos y todo se atrasa justo eso: con una red pareja, casi nada; con
// una cargada, lo que haga falta, hasta un tope. El ritmo entre un cuadro y otro es el
// de la cámara.
//
// Es lo que hace el navegador por su cuenta con un video de WebRTC; el de una tablet
// llega por otro camino (lector.ts) y hay que hacerlo a mano. Módulo puro, con pruebas.
// =============================================================================

/** Cuánto para atrás se mira. Un tirón que se repite cada menos que esto deja de verse. */
const VENTANA_MS = 20_000
/** Lo mínimo: ninguna red es perfecta. */
const COLCHON_MINIMO_MS = 60
/** Lo máximo. Más que esto ya es ver el pasado: se prefiere un tilde cada tanto. */
const COLCHON_MAXIMO_MS = 900
/** Mientras alguien la gira, con esto alcanza: si no, se pasa de largo. */
const COLCHON_AL_GIRAR_MS = 200
const APURO_MS = 2500
/** Un cuadro que llega tan tarde se nota. */
const SE_NOTA_MS = 50
/** Un cambio de reloj de la cámara (se reinició), no una demora. */
const SALTO_MS = 5000

export class Compas {
  private llegadas: { cuando: number; desfase: number }[] = []
  /** Lo que hay que sumarle al reloj de la cámara para saber a qué hora mostrar. */
  private corrimiento: number | null = null
  private anterior = { ms: 0, toca: 0 }
  private tarde = 0
  private apuradoHasta = 0
  private readonly colchonInicial: number

  /** `colchon`: el que venía usando la otra calidad de la misma cámara, para no aprenderlo de nuevo. */
  constructor(colchon = 0) {
    this.colchonInicial = colchon
  }

  /** Cuánto se está atrasando respecto de lo más rápido que llegó un cuadro. */
  get colchon(): number {
    return this.corrimiento === null ? this.colchonInicial : Math.max(0, this.corrimiento - this.masRapido())
  }

  /** Cuántos llegaron después de lo que tocaba, desde la última vez que se preguntó. */
  cuantosTarde(): number {
    const n = this.tarde
    this.tarde = 0
    return n
  }

  apurar(ahora: number): void {
    this.apuradoHasta = ahora + APURO_MS
  }

  /** A qué hora mostrar el cuadro del momento `ms`, que llegó a las `llego`. Nunca antes que el anterior. */
  toca(ms: number, llego: number): number {
    const desfase = llego - ms
    if (this.corrimiento !== null && (ms < this.anterior.ms || Math.abs(desfase - this.corrimiento) > SALTO_MS)) {
      this.llegadas = []
      this.corrimiento = null
    }
    this.llegadas.push({ cuando: llego, desfase })
    while (this.llegadas[0].cuando < llego - VENTANA_MS) this.llegadas.shift()

    if (this.corrimiento === null) this.corrimiento = desfase + this.colchonInicial
    else {
      const apurado = llego < this.apuradoHasta
      const rapido = this.masRapido()
      const lento = this.llegadas.reduce((m, x) => Math.max(m, x.desfase), -Infinity)
      const objetivo = rapido + Math.min(apurado ? COLCHON_AL_GIRAR_MS : COLCHON_MAXIMO_MS, Math.max(COLCHON_MINIMO_MS, (lento - rapido) * 1.12 + 10))
      // Se llega de a poco, estirando o apurando apenas el ritmo: no se nota.
      const paso = Math.min(200, ms - this.anterior.ms)
      const falta = objetivo - this.corrimiento
      if (falta > 0) this.corrimiento += Math.min(falta, paso * 0.15)
      else this.corrimiento -= Math.min(-falta, paso * (apurado || falta < -400 ? 0.2 : 0.05))
      // Llegó después de lo que tocaba: se muestra ya, y de ahí en más con ese atraso.
      if (desfase > this.corrimiento) {
        if (desfase > this.corrimiento + SE_NOTA_MS) this.tarde++
        this.corrimiento = desfase
      }
    }
    this.anterior = { ms, toca: Math.max(this.anterior.toca, ms + this.corrimiento) }
    return this.anterior.toca
  }

  private masRapido(): number {
    return this.llegadas.reduce((m, x) => Math.min(m, x.desfase), Infinity)
  }
}
