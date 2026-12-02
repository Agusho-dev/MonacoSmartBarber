// =============================================================================
// Empaqueta el puente en UN archivo para las compus de los locales.
//
//   npm run armar      → ../public/puente/puente.mjs + ../src/lib/monitoreo/programa.json
//   npm run verificar  → falla si lo publicado no es lo que sale del código
//
// El panel le dice a cada puente qué versión corresponde (programa.json viaja en
// el bundle del servidor) y el puente baja el archivo del mismo deploy y compara
// la huella. Por eso los dos se commitean juntos, siempre por acá.
// =============================================================================

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
const datos = JSON.stringify({ version, sha256, bytes: programa.length, ruta: '/puente/puente.mjs' }, null, 2) + '\n'

if (verificar) {
  const igual = readFileSync(salida).equals(programa) && readFileSync(ficha, 'utf8') === datos
  if (!igual) {
    console.error('El puente publicado no coincide con el código. Corré: npm run armar (en puente/)')
    process.exit(1)
  }
  console.log(`El puente publicado es el del código: ${version}`)
} else {
  mkdirSync(dirname(salida), { recursive: true })
  mkdirSync(dirname(ficha), { recursive: true })
  writeFileSync(salida, programa)
  writeFileSync(ficha, datos)
  console.log(`Puente ${version} · ${(programa.length / 1024).toFixed(0)} KB · ${sha256.slice(0, 16)}…`)
}
