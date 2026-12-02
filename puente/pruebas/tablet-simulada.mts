// =============================================================================
// Una tablet de mentira: el motor de verdad (public/puente/tablet.html) en un Chrome
// de escritorio, y la parte de Android (android/…/Red.java y Motor.java) hecha acá.
// Sirve para probar el camino de las tablets sin emulador ni aparato.
//
//   node pruebas/tablet-simulada.mts --panel http://localhost:3000 --codigo ABCDEFGH
//
// Sin código, usa lo que quedó vinculado la vez anterior (--guardado archivo).
// --tandas 300: lo que mandan las cámaras le llega junto cada 300 ms, como por un wifi cargado.
// =============================================================================

import dgram from 'node:dgram'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { abrirChrome, dormir } from './cdp.mts'

const { values: op } = parseArgs({ options: { panel: { type: 'string', default: 'http://localhost:3000' }, codigo: { type: 'string' }, tandas: { type: 'string', default: '0' }, guardado: { type: 'string', default: join(os.tmpdir(), 'tablet-simulada.json') } } })

// Con la dirección a la vista, como hace Chrome en Android.
const p = await abrirChrome({ extra: ['--disable-features=WebRtcHideLocalIpsWithMdns'] })
const placas = Object.entries(os.networkInterfaces()).flatMap(([placa, l]) => (l ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ placa, ip: i.address })))
const conexiones = new Map<number, net.Socket>()
const oidos = new Map<number, dgram.Socket>()

const aLaPagina = (texto: string) => void p.evaluar(`globalThis.__app.postMessage(${JSON.stringify(texto)})`).catch(() => {})
const avisar = (o: object) => aLaPagina(JSON.stringify(o))

interface Pedido { t: string; id: number; host: string; puerto: number; espera?: number; d: string; desde: string; config: string | null; resumen?: string }

function atender(m: Pedido): void {
  switch (m.t) {
    case 'abrir': {
      const s = net.connect({ host: m.host, port: m.puerto })
      conexiones.set(m.id, s)
      const reloj = setTimeout(() => s.destroy(Object.assign(new Error('tarde'), { code: 'ETIMEDOUT' })), m.espera ?? 6000)
      let conectado = false
      s.on('connect', () => {
        conectado = true
        clearTimeout(reloj)
        avisar({ t: 'conectado', id: m.id })
      })
      const recibido: Buffer[] = []
      const soltar = () => recibido.length && aLaPagina(String.fromCharCode(1, m.id) + Buffer.concat(recibido.splice(0)).toString('latin1'))
      const tanda = Number(op.tandas) ? setInterval(soltar, Number(op.tandas)) : null
      s.on('data', (d) => {
        recibido.push(d)
        if (!tanda) soltar()
      })
      s.on('close', () => tanda && clearInterval(tanda))
      s.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(reloj)
        if (conexiones.delete(m.id)) avisar({ t: conectado ? 'cerrado' : 'error', id: m.id, codigo: e.code })
      })
      s.on('close', () => conexiones.delete(m.id) && avisar({ t: 'cerrado', id: m.id }))
      return
    }
    case 'escribir':
      return void conexiones.get(m.id)?.write(Buffer.from(m.d, 'latin1'))
    case 'cerrar': {
      const s = conexiones.get(m.id)
      conexiones.delete(m.id)
      return void s?.destroy()
    }
    case 'udp_abrir': {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      oidos.set(m.id, s)
      s.on('error', () => {})
      s.on('message', (d, de) => avisar({ t: 'udp', id: m.id, host: de.address, puerto: de.port, d: d.toString('latin1') }))
      return void s.bind(0, m.desde || undefined, () => {
        if (m.desde) s.setMulticastInterface(m.desde)
        avisar({ t: 'udp_listo', id: m.id })
      })
    }
    case 'udp_mandar':
      return void oidos.get(m.id)?.send(Buffer.from(m.d, 'latin1'), m.puerto, m.host, () => {})
    case 'udp_cerrar':
      oidos.get(m.id)?.close()
      return void oidos.delete(m.id)
    case 'guardar':
      return m.config === null ? rmSync(op.guardado, { force: true }) : writeFileSync(op.guardado, m.config)
    case 'estado':
      return console.log(`[tablet] ${m.resumen}`)
  }
}

await p.mandar('Runtime.enable')
// Deja usar cámaras simuladas en 127.0.0.1.
await p.mandar('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.__entorno = { PUENTE_PRUEBAS: '1' }` })
await p.mandar('Runtime.addBinding', { name: '__aLaApp' })
p.alEvento('Runtime.bindingCalled', (e) => e.name === '__aLaApp' && atender(JSON.parse(String(e.payload)) as Pedido))
await p.ir(`${op.panel}/puente/tablet.html`)
await dormir(500)
await p.evaluar(`(() => { const c = new MessageChannel(); globalThis.__app = c.port1; c.port1.onmessage = (e) => __aLaApp(e.data); window.postMessage('canal', '*', [c.port2]) })()`)
avisar({ t: 'hola', app: 'simulada', equipo: 'Tablet simulada', android: 'Android 13', config: existsSync(op.guardado) && !op.codigo ? readFileSync(op.guardado, 'utf8') : null, red: placas })
if (op.codigo) avisar({ t: 'vincular', codigo: op.codigo })
setInterval(() => {
  for (const l of p.consola.splice(0)) if (/\d{4}, /.test(l)) console.log(l.replace(/^\[\w+\] /, '  '))
}, 1000)
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => void p.cerrar().then(() => process.exit(0)))
