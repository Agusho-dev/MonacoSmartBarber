// Varias cámaras simuladas de una vez: node pruebas/camaras.mts <cantidad> <carpeta de escenas> [ancho]
// Usan los puertos 5541… (RTSP) y 2021… (ONVIF), en 127.0.0.1.
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const [cantidad = '2', carpeta = '.', ancho = '1024'] = process.argv.slice(2)
const escenas = readdirSync(carpeta).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort()
const hijos = Array.from({ length: Number(cantidad) }, (_, i) =>
  spawn(
    process.execPath,
    [
      join(import.meta.dirname, 'camara-simulada.mts'), '--escena', join(carpeta, escenas[i % escenas.length]), '--rtsp', String(5541 + i), '--onvif', String(2021 + i),
      '--nombre', `c${i + 1}`, '--mac', `a8:42:a1:00:00:${String(i + 1).padStart(2, '0')}`, '--ancho', ancho, '--cps', '12', '--clavecada', '2',
    ],
    { stdio: 'inherit' },
  ),
)
const apagar = () => {
  for (const h of hijos) h.kill()
  process.exit(0)
}
process.on('SIGINT', apagar)
process.on('SIGTERM', apagar)
