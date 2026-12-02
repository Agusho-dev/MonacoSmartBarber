// El supervisor con el puente empaquetado de verdad y un panel falso: se cae y se
// levanta, se actualiza, y una versión rota no deja a la sucursal a ciegas.
// Necesita el paquete armado (npm run armar).
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

const publicado = join(import.meta.dirname, '..', '..', 'public', 'puente', 'puente.mjs')
const ficha = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'src', 'lib', 'monitoreo', 'programa.json'), 'utf8')) as { version: string }
const bueno = readFileSync(publicado)
const nuevo = Buffer.from(bueno.toString().replaceAll(ficha.version, 'nuevanueva'))
const roto = Buffer.from('console.log("me rompo al arrancar"); process.exit(1)\n')

const carpeta = mkdtempSync(join(tmpdir(), 'puente-sup-'))
let ofrecido = { version: ficha.version, programa: bueno }
const latidos: string[] = []
let salida = ''
let proceso: ChildProcess
const panel = http.createServer((req, res) => {
  if (req.url === '/p.mjs') return res.end(ofrecido.programa)
  let t = ''
  req.on('data', (d) => (t += d)).on('end', () => {
    latidos.push((JSON.parse(t) as { version: string }).version)
    res.end(
      JSON.stringify({
        ok: true, ahora: Date.now(), organizacion: 'Prueba', sucursal: 'Prueba', realtime: { url: 'http://127.0.0.1:9', clave: 'x' }, rev: '1', camaras: [],
        programa: { version: ofrecido.version, sha256: createHash('sha256').update(ofrecido.programa).digest('hex'), ruta: '/p.mjs' }, proximoMs: 400,
      }),
    )
  })
})

const esperar = async (que: string, f: () => boolean, ms = 25_000) => {
  const hasta = Date.now() + ms
  while (Date.now() < hasta) {
    if (f()) return
    await new Promise((r) => setTimeout(r, 60))
  }
  assert.fail(`no pasó: ${que}\n${salida}`)
}

before(async () => {
  await new Promise<void>((ok) => panel.listen(0, '127.0.0.1', ok))
  const { port } = panel.address() as { port: number }
  writeFileSync(join(carpeta, 'puente.mjs'), bueno)
  writeFileSync(join(carpeta, 'config.json'), JSON.stringify({ servidor: `http://127.0.0.1:${port}`, id: 'a'.repeat(36), secreto: 'b'.repeat(43) }))
  proceso = spawn(process.execPath, [join(carpeta, 'puente.mjs'), 'correr', '--carpeta', carpeta], { env: { ...process.env, PUENTE_PRUEBAS: '1', PUENTE_CANDADO: '47699' }, stdio: ['ignore', 'pipe', 'pipe'] })
  proceso.stdout!.on('data', (d) => (salida += d))
  proceso.stderr!.on('data', (d) => (salida += d))
})
after(() => {
  proceso.kill()
  panel.closeAllConnections()
  panel.close()
  rmSync(carpeta, { recursive: true, force: true })
})

test('arranca y late', () => esperar('un latido', () => latidos.includes(ficha.version)))

test('una versión rota se descarta y vuelve la anterior, que sigue latiendo', async () => {
  ofrecido = { version: 'versionrota', programa: roto }
  await esperar('volver a la anterior', () => salida.includes('vuelvo a la anterior'))
  const antes = latidos.length
  await esperar('latir de nuevo', () => latidos.length > antes + 3)
  assert.equal(latidos.at(-1), ficha.version)
  assert.ok(readFileSync(join(carpeta, 'puente.mjs')).equals(bueno))
  // El panel la sigue ofreciendo y no se vuelve a probar.
  assert.equal(salida.split('Instalando la versión').length - 1, 1)
  assert.ok(existsSync(join(carpeta, 'descartadas.json')))
})

test('una versión buena se instala sola', async () => {
  ofrecido = { version: 'nuevanueva', programa: nuevo }
  await esperar('latir con la nueva', () => latidos.at(-1) === 'nuevanueva')
  await esperar('darla por buena', () => salida.includes('La versión nueva anda bien'))
})

test('un archivo que no coincide con su huella no se instala', async () => {
  const cuantas = salida.split('Instalando la versión').length
  const servir = ofrecido.programa
  // (Otro contenido: el roto ya está descartado por su huella y ni se bajaría.)
  ofrecido = { version: 'adulterada1', programa: Buffer.from('console.log("otro")\n') }
  // La ficha anuncia una huella y el archivo es otro.
  const original = panel.listeners('request')[0] as http.RequestListener
  panel.removeAllListeners('request')
  panel.on('request', (req, res) => (req.url === '/p.mjs' ? res.end(Buffer.concat([servir, Buffer.from('\n// tocado')])) : original(req, res)))
  await esperar('rechazarlo', () => salida.includes('no coincide con su huella'))
  assert.equal(salida.split('Instalando la versión').length, cuantas)
  assert.equal(latidos.at(-1), 'nuevanueva')
})

test('si el puente se cae, el supervisor lo levanta', async () => {
  ofrecido = { version: 'nuevanueva', programa: nuevo }
  const { execFileSync } = await import('node:child_process')
  const hijo = execFileSync('pgrep', ['-P', String(proceso.pid)]).toString().trim().split('\n')[0]
  const antes = latidos.length
  process.kill(Number(hijo), 'SIGKILL')
  await esperar('avisar que se cayó', () => salida.includes('arranca de nuevo en'))
  await esperar('latir otra vez', () => latidos.length > antes + 2)
})
