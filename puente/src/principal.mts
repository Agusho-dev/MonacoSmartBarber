// El puente de cámaras de Monaco. Un solo archivo con todo:
//   instalar --codigo ABCD-EFGH --servidor https://…   vincula y lo deja andando
//   correr                                             el supervisor (lo llama el sistema)
//   trabajar                                           el puente (lo llama el supervisor)
//   estado · buscar · desinstalar                      para revisar a mano

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { buscarEnElLocal } from './buscador.mts'
import { desinstalar, instalar } from './instalar.mts'
import { bajarPrograma } from './panel.mts'
import { AlmacenEnCarpeta } from './almacen.mts'
import { Puente } from './puente.mts'
import { log, registrarEn } from './registro.mts'
import { archivos, carpetaPorDefecto, escribir, leerConfiguracion, leerDescartadas } from './rutas.mts'
import { SALIDA_ACTUALIZAR, supervisar } from './supervisor.mts'
import { VERSION } from './version.mts'

const { values: op, positionals } = parseArgs({
  allowPositionals: true,
  options: { codigo: { type: 'string' }, servidor: { type: 'string' }, carpeta: { type: 'string' } },
})
const carpeta = op.carpeta ?? carpetaPorDefecto()

async function trabajar(): Promise<void> {
  registrarEn(carpeta)
  const config = leerConfiguracion(carpeta)
  if (!config) {
    log('Esta compu no está vinculada. Generá un código en el panel (Monitoreo) y corré el comando que te da.')
    // Sin vincular no hay nada que hacer: el supervisor no tiene que insistir cada segundo.
    await new Promise((r) => setTimeout(r, 10 * 60_000))
    process.exit(1)
  }
  const puente = new Puente({
    servidor: config.servidor,
    credencial: config,
    descartadas: leerDescartadas(carpeta),
    almacen: new AlmacenEnCarpeta(archivos(carpeta).grabaciones),
    topeGrabacion: 20 * 1024 ** 3,
    alLatir: () => process.send?.({ t: 'sano' }),
    alActualizar: process.send
      ? async (p) => {
          const b = await bajarPrograma(config.servidor, p.ruta)
          if (createHash('sha256').update(b).digest('hex') !== p.sha256) throw new Error('el archivo no coincide con su huella')
          log(`Instalando la versión ${p.version}.`)
          escribir(archivos(carpeta).nuevo, b, 0o644)
          await puente.parar()
          process.exit(SALIDA_ACTUALIZAR)
        }
      : undefined,
  })
  // Un error suelto de una librería no puede dejar a la sucursal a ciegas.
  let errores = 0
  const atrapar = (e: unknown) => {
    log('Error inesperado:', e instanceof Error ? (e.stack ?? e.message) : String(e))
    if (++errores > 20) process.exit(1)
  }
  setInterval(() => (errores = Math.max(0, errores - 1)), 60_000).unref()
  process.on('uncaughtException', atrapar)
  process.on('unhandledRejection', atrapar)
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => void puente.parar().then(() => process.exit(0)))
  // Si el supervisor muere, éste no se queda huérfano peleando por las cámaras.
  if (process.send) process.on('disconnect', () => process.exit(0))
  puente.empezar()
}

async function main(): Promise<void> {
  switch (positionals[0] ?? 'estado') {
    case 'instalar': {
      if (!op.codigo || !op.servidor) throw new Error('Faltan --codigo y --servidor. Copiá el comando entero del panel.')
      return instalar({ codigo: op.codigo, servidor: op.servidor.replace(/\/$/, ''), carpeta })
    }
    case 'correr':
      return supervisar(carpeta)
    case 'trabajar':
      return trabajar()
    case 'desinstalar':
      return desinstalar(carpeta)
    case 'buscar': {
      console.log('Buscando cámaras en esta red...')
      let n = 0
      const { sinPermiso } = await buscarEnElLocal((c) => console.log(`  ${++n}. ${c.marca || 'Cámara'} ${c.modelo} en ${c.host} (ONVIF ${c.puertoOnvif})`))
      if (sinPermiso) return console.log('La Mac no deja que este programa mire la red. Ajustes del Sistema → Privacidad y seguridad → Red local: prendé «node» (o la Terminal).')
      return console.log(n ? `${n === 1 ? 'Apareció una cámara' : `Aparecieron ${n} cámaras`}.` : 'No apareció ninguna. ¿Están en esta misma red y con la «cuenta de la cámara» creada en la app?')
    }
    default: {
      const c = leerConfiguracion(carpeta)
      console.log(`Puente ${VERSION}\nCarpeta: ${carpeta}\n${c ? `Vinculado con ${c.servidor}` : 'Sin vincular'}`)
      const r = archivos(carpeta).registro
      if (existsSync(r)) console.log('\nLo último:\n' + readFileSync(r, 'utf8').trimEnd().split('\n').slice(-15).join('\n'))
    }
  }
}

main().catch((e: unknown) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
})
