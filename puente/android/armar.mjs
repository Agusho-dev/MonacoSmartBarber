// =============================================================================
// Arma la app de la tablet con las herramientas del SDK de Android, sin Gradle:
// son cinco archivos de Java y ninguna librería.
//
//   node android/armar.mjs                                  → ../public/puente/monaco-camaras.apk
//   node android/armar.mjs --prueba --servidor http://10.0.2.2:3000   → android/build/prueba.apk
//
// La de verdad se firma con ~/.monaco-keys/monaco-camaras.json ({archivo, alias,
// clave}). Con otra firma, Android no deja actualizar la que ya está instalada:
// habría que desinstalarla en cada tablet y vincularla de nuevo. Esa carpeta no
// está en el repo y tiene que tener una copia en otro lado.
//
// La app casi nunca cambia: lo que hace lo decide la página, que se actualiza con
// cada deploy. Si cambia algo de java/, subí VERSION y después corré `npm run armar`:
// la pantalla de la app ofrece bajar la nueva.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const VERSION = { codigo: 1, nombre: '1.0' }
const SERVIDOR = 'https://monacobarber.vercel.app'
const ANDROID_MINIMO = 26
const ANDROID_PARA = 34

const { values: op } = parseArgs({ options: { prueba: { type: 'boolean', default: false }, servidor: { type: 'string' } } })
const servidor = (op.servidor ?? SERVIDOR).replace(/\/$/, '')
if (servidor !== SERVIDOR && !op.prueba) throw new Error('Otro servidor sólo con --prueba.')

const aca = dirname(fileURLToPath(import.meta.url))
const build = join(aca, 'build')
const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library', 'Android', 'sdk')
const ultima = (carpeta, filtro) => readdirSync(join(sdk, carpeta)).filter((x) => filtro.test(x)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
const herramientas = join(sdk, 'build-tools', ultima('build-tools', /^\d+\.\d+\.\d+$/))
const plataforma = join(sdk, 'platforms', ultima('platforms', /^android-\d+$/), 'android.jar')
const java = process.env.JAVA_HOME ?? (process.platform === 'darwin' ? execFileSync('/usr/libexec/java_home', ['-v', '21']).toString().trim() : '')
const jdk = (n) => (java ? join(java, 'bin', n) : n)
const correr = (programa, args, o = {}) => execFileSync(programa, args, { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...(java ? { JAVA_HOME: java, PATH: `${join(java, 'bin')}:${process.env.PATH}` } : {}) }, ...o })
const todos = (carpeta, ext) => readdirSync(carpeta, { recursive: true }).map(String).filter((f) => f.endsWith(ext)).map((f) => join(carpeta, f))

rmSync(build, { recursive: true, force: true })
for (const c of ['res', 'gen', 'clases', 'dex']) mkdirSync(join(build, c), { recursive: true })

// ── Recursos ────────────────────────────────────────────────────────────────
cpSync(join(aca, 'res'), join(build, 'res'), { recursive: true })
writeFileSync(join(build, 'res', 'values', 'servidor.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<resources><string name="servidor" translatable="false">${servidor}</string></resources>\n`)
mkdirSync(join(build, 'res', 'xml'), { recursive: true })
// Sin cifrar no se habla con internet. La de prueba puede usar el panel de tu compu.
const enClaro = servidor.startsWith('http://') ? `<domain-config cleartextTrafficPermitted="true"><domain>${new URL(servidor).hostname}</domain></domain-config>` : ''
writeFileSync(join(build, 'res', 'xml', 'red.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config><base-config cleartextTrafficPermitted="false" />${enClaro}</network-security-config>\n`)
correr(join(herramientas, 'aapt2'), ['compile', '--dir', join(build, 'res'), '-o', join(build, 'res.zip')])
const apk = join(build, 'sin-firmar.apk')
correr(join(herramientas, 'aapt2'), [
  'link', '-I', plataforma, '--manifest', join(aca, 'AndroidManifest.xml'), '--java', join(build, 'gen'), '-o', apk,
  '--min-sdk-version', String(ANDROID_MINIMO), '--target-sdk-version', String(ANDROID_PARA),
  '--version-code', String(VERSION.codigo), '--version-name', VERSION.nombre, ...(op.prueba ? ['--debug-mode'] : []), join(build, 'res.zip'),
])

// ── Código ──────────────────────────────────────────────────────────────────
correr(jdk('javac'), ['--release', '11', '-Xlint:all,-options,-serial,-deprecation', '-encoding', 'UTF-8', '-classpath', plataforma, '-d', join(build, 'clases'), ...todos(join(aca, 'java'), '.java'), ...todos(join(build, 'gen'), '.java')])
correr(join(herramientas, 'd8'), ['--release', '--min-api', String(ANDROID_MINIMO), '--lib', plataforma, '--output', join(build, 'dex'), ...todos(join(build, 'clases'), '.class')])
correr('zip', ['-q', '-j', apk, join(build, 'dex', 'classes.dex')])

// ── Firma ───────────────────────────────────────────────────────────────────
let firma
if (op.prueba) {
  // Siempre la misma, para poder instalar una encima de la otra.
  firma = { archivo: join(aca, 'prueba.jks'), alias: 'prueba', clave: 'android' }
  if (!existsSync(firma.archivo)) correr(jdk('keytool'), ['-genkeypair', '-keystore', firma.archivo, '-alias', 'prueba', '-storepass', 'android', '-keypass', 'android', '-keyalg', 'RSA', '-validity', '3650', '-dname', 'CN=Prueba'], { stdio: 'ignore' })
} else {
  const f = join(homedir(), '.monaco-keys', 'monaco-camaras.json')
  if (!existsSync(f)) throw new Error(`Falta ${f}: sin esa firma no se puede actualizar la app instalada (puente/README.md).`)
  firma = JSON.parse(readFileSync(f, 'utf8'))
  firma.archivo = firma.archivo.replace(/^~/, homedir())
}
const alineado = join(build, 'alineado.apk')
correr(join(herramientas, 'zipalign'), ['-f', '-p', '4', apk, alineado])
const publicada = join(aca, 'publicada.json')
const salida = op.prueba ? join(build, 'prueba.apk') : join(aca, '..', '..', 'public', 'puente', 'monaco-camaras.apk')
correr(join(herramientas, 'apksigner'), ['sign', '--ks', firma.archivo, '--ks-key-alias', firma.alias, '--ks-pass', 'env:FIRMA', '--key-pass', 'env:FIRMA', '--v4-signing-enabled', 'false', '--out', salida, alineado], { env: { ...process.env, ...(java ? { JAVA_HOME: java, PATH: `${join(java, 'bin')}:${process.env.PATH}` } : {}), FIRMA: firma.clave } })
// Para que la pantalla de la app sepa si hay una más nueva (puente/armar.mjs la lee).
if (!op.prueba) writeFileSync(publicada, JSON.stringify({ ...VERSION, sha256: createHash('sha256').update(readFileSync(salida)).digest('hex') }, null, 2) + '\n')
const huella = /SHA-256 digest: ([0-9a-f]{64})/.exec(correr(join(herramientas, 'apksigner'), ['verify', '--print-certs', salida]).toString())?.[1]
console.log(`${op.prueba ? 'App de prueba' : 'App'} ${VERSION.nombre} (${VERSION.codigo}) · ${(readFileSync(salida).length / 1024).toFixed(0)} KB · ${servidor} · firma ${huella?.slice(0, 12)}…\n${salida}`)
