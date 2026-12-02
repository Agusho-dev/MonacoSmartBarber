// El ritmo con que se muestra el video de una tablet (src/lib/monitoreo/visor/compas.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Compas } from '../../src/lib/monitoreo/visor/compas.ts'

const CADA = 1000 / 15
/** 60 segundos de cuadros que llegan según `forma`, en orden. */
function correr(forma: (ms: number) => number, c = new Compas(), desde = 0) {
  let piso = 0
  return Array.from({ length: 900 }, (_, i) => {
    const ms = desde + i * CADA
    piso = Math.max(piso, forma(ms))
    return { ms, llego: piso, toca: c.toca(ms, piso) }
  })
}
const tildes = (r: { ms: number; toca: number }[], desdeMs = 0) => r.filter((x, i) => i > 0 && x.ms >= desdeMs && x.toca - r[i - 1].toca > CADA * 1.8).length

test('nunca se muestra antes de que llegue ni vuelve para atrás', () => {
  let s = 11
  const azar = () => (s = (s * 16807) % 2147483647) / 2147483647
  for (const forma of [(ms: number) => ms, (ms: number) => Math.ceil(ms / 300) * 300, (ms: number) => Math.ceil(ms / 1000) * 1000, (ms: number) => ms + azar() * 60 + (azar() < 0.05 ? azar() * 1200 : 0)]) {
    const r = correr(forma)
    assert.ok(r.every((x, i) => x.toca >= x.llego - 1e-6 && (i === 0 || x.toca >= r[i - 1].toca)))
  }
})

test('con tandas de 300 ms, a los 3 segundos ya va parejo', () => {
  const r = correr((ms) => Math.ceil(ms / 300) * 300)
  assert.equal(tildes(r, 3000), 0)
  assert.ok(r.at(-1)!.toca - r.at(-1)!.ms < 420)
})

test('con una red pareja casi no se atrasa', () => {
  const r = correr((ms) => ms + 5)
  assert.equal(tildes(r), 0)
  assert.ok(r.at(-1)!.toca - r.at(-1)!.llego <= 70)
})

test('después de un bache vuelve solo a verse al día', () => {
  const r = correr((ms) => (ms > 20_000 && ms < 22_000 ? 22_000 : ms))
  assert.equal(tildes(r), 1)
  assert.ok(r.at(-1)!.toca - r.at(-1)!.llego < 120)
})

test('si la cámara se reinicia y cambia su reloj, sigue', () => {
  const c = new Compas()
  correr((ms) => ms, c)
  const r = correr((ms) => ms - 5e8 + 61_000, c, 5e8)
  assert.ok(r[1].toca - r[1].llego < 100 && r.at(-1)!.toca - r.at(-1)!.llego < 100)
})

test('mientras se la gira, se atrasa menos', () => {
  const c = new Compas()
  correr((ms) => Math.ceil(ms / 600) * 600, c)
  assert.ok(c.colchon > 500)
  let ultimo = 0
  for (let i = 900; i < 960; i++) {
    const ms = i * CADA
    const llego = Math.ceil(ms / 100) * 100
    c.apurar(llego)
    ultimo = c.toca(ms, llego) - llego
  }
  assert.ok(ultimo < 330, String(ultimo))
})
