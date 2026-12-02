// =============================================================================
// El supervisor: mantiene andando al puente y lo actualiza sin que nadie viaje.
//
// Corre el puente como un proceso aparte. Si se cae, lo levanta. Si baja una
// versión nueva, la pone y la vigila: si no llega a latir una vez y se cae tres
// veces, vuelve a la anterior y anota la mala para no probarla de nuevo.
// =============================================================================

import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs'
import net from 'node:net'
import { log, registrarEn } from './registro.mts'
import { archivos, escribir, leerDescartadas } from './rutas.mts'

/** El código con que el puente sale para que le pongan el programa nuevo. */
export const SALIDA_ACTUALIZAR = 75

const ESPERAS_MS = [1000, 2000, 5000, 10_000, 30_000]
const CAIDAS_PARA_VOLVER = 3

/** Un candado que el sistema suelta solo si el proceso muere: un puerto local. */
function tomarCandado(puerto: number): Promise<net.Server | null> {
  return new Promise((ok) => {
    const s = net.createServer((c) => c.destroy())
    s.once('error', () => ok(null))
    s.listen({ host: '127.0.0.1', port: puerto, exclusive: true }, () => ok(s))
  })
}

export async function supervisar(carpeta: string): Promise<void> {
  registrarEn(carpeta)
  const a = archivos(carpeta)
  const candado = await tomarCandado(Number(process.env.PUENTE_CANDADO ?? 47632))
  if (!candado) {
    log('Ya hay un puente andando en esta compu.')
    return
  }
  let hijo: ChildProcess | null = null
  let terminando = false
  let caidas = 0
  /** Se acaba de instalar y todavía no latió. */
  let aPrueba = false

  const terminar = () => {
    if (terminando) return
    terminando = true
    hijo?.kill('SIGTERM')
    setTimeout(() => process.exit(0), 3000).unref()
  }
  process.on('SIGTERM', terminar)
  process.on('SIGINT', terminar)

  while (!terminando) {
    const desde = Date.now()
    const codigo = await new Promise<number>((ok) => {
      hijo = fork(a.programa, ['trabajar', '--carpeta', carpeta], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
      hijo.on('message', (m: { t?: string }) => {
        if (m?.t !== 'sano') return
        if (aPrueba) log('La versión nueva anda bien.')
        aPrueba = false
        caidas = 0
      })
      hijo.once('error', () => ok(1))
      hijo.once('exit', (c) => ok(c ?? 1))
    })
    hijo = null
    if (terminando) break

    if (codigo === SALIDA_ACTUALIZAR && existsSync(a.nuevo)) {
      copyFileSync(a.programa, a.anterior)
      renameSync(a.nuevo, a.programa)
      aPrueba = true
      caidas = 0
      continue
    }
    // Una que anduvo un buen rato y se cae no es una versión rota: se levanta y listo.
    caidas = Date.now() - desde > 10 * 60_000 ? 1 : caidas + 1
    if (aPrueba && caidas >= CAIDAS_PARA_VOLVER && existsSync(a.anterior)) {
      const mala = createHash('sha256').update(readFileSync(a.programa)).digest('hex')
      escribir(a.descartadas, JSON.stringify([...leerDescartadas(carpeta), mala].slice(-20)))
      copyFileSync(a.anterior, a.programa)
      rmSync(a.anterior, { force: true })
      aPrueba = false
      caidas = 0
      log('La versión nueva no arranca: vuelvo a la anterior.')
      continue
    }
    const espera = ESPERAS_MS[Math.min(caidas - 1, ESPERAS_MS.length - 1)]
    log(`El puente se cerró (código ${codigo}); arranca de nuevo en ${espera / 1000} s.`)
    await new Promise((r) => setTimeout(r, espera))
  }
  candado.close()
}
