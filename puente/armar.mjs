// =============================================================================
// Empaqueta el puente: UN archivo para las compus de los locales y una página para las
// tablets (la app de Android que la abre se arma aparte: android/armar.mjs).
//
//   npm run armar      → ../public/puente/ (puente.mjs y las páginas de la tablet)
//                        y ../src/lib/monitoreo/programa.json
//   npm run verificar  → falla si lo publicado no es lo que sale del código
//
// El panel le dice a cada puente qué versión corresponde (programa.json viaja en
// el bundle del servidor) y el puente baja el archivo del mismo deploy y compara
// la huella. Por eso los dos se commitean juntos, siempre por acá.
// =============================================================================

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const aca = dirname(fileURLToPath(import.meta.url))
const salida = join(aca, '..', 'public', 'puente', 'puente.mjs')
const ficha = join(aca, '..', 'src', 'lib', 'monitoreo', 'programa.json')
const verificar = process.argv.includes('--verificar')

const MARCA = '__VERSION_PUENTE__'

const { outputFiles } = await build({
  entryPoints: [join(aca, 'src', 'principal.mts')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  legalComments: 'none',
  charset: 'utf8',
  // La versión es la huella del contenido: se pone después, para que no dependa de sí misma.
  define: { [MARCA]: JSON.stringify('VVVVVVVVVV') },
  banner: {
    js: "// Puente de camaras de Monaco. Se genera con puente/armar.mjs: no editar.\n// Incluye werift, @supabase/realtime-js y sus dependencias (licencia MIT).\nimport { createRequire as __crearRequire } from 'node:module'; const require = __crearRequire(import.meta.url);",
  },
})

const crudo = outputFiles[0].text
const version = createHash('sha256').update(crudo).digest('hex').slice(0, 10)
const programa = Buffer.from(crudo.replaceAll('VVVVVVVVVV', version))
const sha256 = createHash('sha256').update(programa).digest('hex')

// ── La tablet: el mismo puente, para una página (src/tablet) ─────────────────
const publicada = join(aca, 'android', 'publicada.json')
const app = existsSync(publicada) ? JSON.parse(readFileSync(publicada, 'utf8')) : null
const enLaPagina = {
  name: 'en-la-pagina',
  setup(b) {
    // Lo que en una compu da Node, acá lo da la app de Android o el navegador.
    b.onResolve({ filter: /^node:(crypto|net|dgram|http|os)$/ }, (a) => ({ path: join(aca, 'src', 'tablet', `${a.path.slice(5)}.mts`) }))
    b.onResolve({ filter: /^\.\/(espectador|registro)\.mts$/ }, (a) => (a.resolveDir === join(aca, 'src') ? { path: join(aca, 'src', 'tablet', a.path.slice(2)) } : null))
  },
}
const paraTablet = async (entrada, conNode) =>
  (
    await build({
      entryPoints: [join(aca, 'src', 'tablet', entrada)],
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      // Tablets con años: el WebView se actualiza solo, pero no siempre.
      target: 'chrome91',
      minify: true,
      legalComments: 'none',
      charset: 'utf8',
      define: { [MARCA]: JSON.stringify('VVVVVVVVVV'), __APP__: JSON.stringify(app?.nombre ?? null) },
      ...(conNode ? { plugins: [enLaPagina], inject: [join(aca, 'src', 'tablet', 'node.mts')] } : {}),
      banner: { js: '// Monitoreo: la tablet del local. Se genera con puente/armar.mjs: no editar.' },
    })
  ).outputFiles[0].text
const motor = await paraTablet('motor.mts', true)
const pantalla = await paraTablet('pantalla.mts', false)
const paginas = ['tablet.html', 'tablet-pantalla.html'].map((f) => [f, readFileSync(join(aca, 'src', 'tablet', f), 'utf8')])
const versionTablet = createHash('sha256').update(motor + pantalla + paginas.map((x) => x[1]).join()).digest('hex').slice(0, 10)

const datos = JSON.stringify({ version, sha256, bytes: programa.length, ruta: '/puente/puente.mjs', tablet: versionTablet }, null, 2) + '\n'
const archivos = new Map([
  [salida, programa],
  [ficha, Buffer.from(datos)],
  [join(dirname(salida), 'tablet.js'), Buffer.from(motor.replaceAll('VVVVVVVVVV', versionTablet))],
  [join(dirname(salida), 'tablet-pantalla.js'), Buffer.from(pantalla)],
  ...paginas.map(([f, t]) => [join(dirname(salida), f), Buffer.from(t.replaceAll('__VERSION__', versionTablet))]),
])

if (verificar) {
  for (const [f, b] of archivos)
    if (!existsSync(f) || !readFileSync(f).equals(b)) {
      console.error(`${f} no coincide con el código. Corré: npm run armar (en puente/)`)
      process.exit(1)
    }
  const apk = join(dirname(salida), 'monaco-camaras.apk')
  if (app && (!existsSync(apk) || createHash('sha256').update(readFileSync(apk)).digest('hex') !== app.sha256)) {
    console.error(`${apk} no es la app que dice android/publicada.json. Corré: npm run app (en puente/)`)
    process.exit(1)
  }
  console.log(`Lo publicado es lo del código: compu ${version}, tablet ${versionTablet}`)
} else {
  for (const [f, b] of archivos) {
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, b)
  }
  console.log(`Compu ${version} · ${(programa.length / 1024).toFixed(0)} KB · ${sha256.slice(0, 16)}…\nTablet ${versionTablet} · motor ${(motor.length / 1024).toFixed(0)} KB, pantalla ${(pantalla.length / 1024).toFixed(0)} KB`)
}
