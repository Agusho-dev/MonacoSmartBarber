// El motor del mural (src/lib/monitoreo/acomodar.ts). Corre con: npm run probar
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acomodar, encajar, MEDIDAS_CELULAR, MEDIDAS_COMPU, type BloqueEntrada, type Mural, type Rect } from '../../src/lib/monitoreo/acomodar.ts'

const locales = (...cantidades: number[]): BloqueEntrada[] => cantidades.map((n, i) => ({ id: `s${i}`, camaras: Array.from({ length: n }, (_, k) => `s${i}c${k}`) }))
const pisa = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5

function revisar(m: Mural, ancho: number, caso: string) {
  const rs: [string, Rect][] = [...m.camaras].map(([k, r]) => [k, r])
  for (const b of m.bloques) {
    rs.push([`titulo ${b.id}`, b.titulo])
    if (b.pulso.h > 0) rs.push([`pulso ${b.id}`, b.pulso])
  }
  if (m.mosaico?.panel) rs.push(['panel', m.mosaico.panel])
  for (const [k, r] of rs) {
    assert.ok(r.x >= 0 && r.x + r.w <= ancho + 1, `${caso}: ${k} se sale de costado (${JSON.stringify(r)} en ${ancho})`)
    assert.ok(r.y >= 0 && r.y + r.h <= m.alto + 1, `${caso}: ${k} se sale de abajo (${JSON.stringify(r)} en ${m.alto})`)
  }
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) assert.ok(!pisa(rs[i][1], rs[j][1]), `${caso}: se pisan ${rs[i][0]} y ${rs[j][0]}`)
  for (const [k, r] of m.camaras) assert.ok(Math.abs(r.w / r.h - 16 / 9) < 0.03, `${caso}: ${k} no es 16:9 (${r.w}×${r.h})`)
}

test('cuatro locales con dos cámaras: en bloques, cuatro cuadrantes; en la compu gana el mosaico de 3×3', () => {
  const enBloques = acomodar(1132, 730, locales(2, 2, 2, 2), { ...MEDIDAS_COMPU, mosaico: false })
  revisar(enBloques, 1132, 'notebook en bloques')
  assert.ok(enBloques.alto <= 731, `scrollea: ${enBloques.alto}`)
  assert.equal(new Set(enBloques.bloques.map((b) => b.titulo.x)).size, 2)
  assert.equal(new Set(enBloques.bloques.map((b) => b.titulo.y)).size, 2)
  assert.ok(enBloques.anchoCamara >= 265, `muy chicas: ${enBloques.anchoCamara}`)

  // El monitor de la captura de Nacho (10/dic/2026), una notebook y un monitor 16:9:
  // las cámaras crecen al menos un 25 %, sin scrollear, y la casilla que sobra es
  // para el equipo.
  for (const [w, h] of [
    [1372, 846],
    [1132, 730],
    [1872, 1000],
  ]) {
    const m = acomodar(w, h, locales(2, 2, 2, 2), MEDIDAS_COMPU)
    const antes = acomodar(w, h, locales(2, 2, 2, 2), { ...MEDIDAS_COMPU, mosaico: false })
    revisar(m, w, `mosaico ${w}×${h}`)
    assert.ok(m.mosaico, `${w}×${h}: no eligió el mosaico`)
    assert.equal(m.bloques.length, 0)
    assert.ok(m.alto <= h + 1, `${w}×${h} scrollea: ${m.alto}`)
    assert.ok(m.anchoCamara >= antes.anchoCamara * 1.25, `${w}×${h}: ${m.anchoCamara} contra ${antes.anchoCamara}`)
    assert.equal(new Set([...m.camaras.values()].map((r) => r.x)).size, 3)
    assert.equal(new Set([...m.camaras.values()].map((r) => r.y)).size, 3)
    const p = m.mosaico.panel!
    assert.ok(p && p.w >= m.anchoCamara - 1 && p.h >= m.anchoCamara * (9 / 16) - 1, `${w}×${h}: sin lugar para el equipo`)
    // En el orden de las sucursales: las dos de cada local, seguidas.
    const orden = [...m.camaras.entries()].sort(([, a], [, b]) => a.y - b.y || a.x - b.x).map(([k]) => k)
    assert.deepEqual(orden, ['s0c0', 's0c1', 's1c0', 's1c1', 's2c0', 's2c1', 's3c0', 's3c1'])
  }
})

test('el mosaico no va con una sola sucursal, con un local sin cámaras ni en el celular', () => {
  assert.equal(acomodar(1372, 846, locales(2), MEDIDAS_COMPU).mosaico, null)
  const conVacio = locales(2, 2, 2).concat({ id: 'nuevo', camaras: ['hueco:1', 'hueco:2'], vacio: true })
  assert.equal(acomodar(1372, 846, conVacio, MEDIDAS_COMPU).mosaico, null)
  assert.equal(acomodar(390, 700, locales(2, 2, 2, 2), MEDIDAS_CELULAR).mosaico, null)
})

test('una sola sucursal (un encargado) aprovecha la pantalla', () => {
  const m = acomodar(1132, 730, locales(2), MEDIDAS_COMPU)
  revisar(m, 1132, 'encargado')
  assert.ok(m.anchoCamara >= 540, String(m.anchoCamara))
  assert.equal(m.bloques[0].forma, 'lista')
})

test('el celular muestra los cuatro locales sin scrollear', () => {
  for (const [w, h] of [[366, 640], [370, 690], [336, 560]]) {
    const m = acomodar(w, h, locales(2, 2, 2, 2), MEDIDAS_CELULAR)
    revisar(m, w, `celular ${w}×${h}`)
    assert.ok(m.alto <= h + 1, `${w}×${h} scrollea: ${m.alto}`)
  }
})

test('nada se pisa ni se sale, sea cual sea la pantalla y la cantidad', () => {
  for (const ancho of [320, 390, 700, 900, 1132, 1440, 1920, 2560])
    for (const alto of [420, 640, 730, 900, 1080, 1440])
      for (const n of [[1], [2], [3], [2, 2], [2, 1, 3], [2, 2, 2, 2], [2, 2, 2, 2, 0], [4, 1, 2, 2, 3, 2], [8]])
        for (const med of [MEDIDAS_COMPU, MEDIDAS_CELULAR]) revisar(acomodar(ancho, alto, locales(...n), med), ancho, `${ancho}×${alto} ${n}`)
})

test('más lugar nunca achica las cámaras', () => {
  for (const n of [[2, 2, 2, 2], [2], [2, 1, 3]]) {
    let antes = 0
    for (let a = 900; a <= 2400; a += 100) {
      const w = acomodar(a, (a * 9) / 16, locales(...n), MEDIDAS_COMPU).anchoCamara
      // Lo que pesan las preferencias (acomodar.ts), y no más: ver al equipo en lista
      // (CON_LISTA, 1,08) y los bloques por local frente al mosaico (MOSAICO_SI, 1,15).
      assert.ok(w >= antes / 1.15 - 1, `${n}: con ${a} quedó en ${w} y antes ${antes}`)
      antes = w
    }
  }
})

test('sin locales no hay nada, y encajar respeta la proporción', () => {
  assert.equal(acomodar(1000, 700, [], MEDIDAS_COMPU).camaras.size, 0)
  assert.deepEqual(encajar(1600, 900), { x: 0, y: 0, w: 1600, h: 900 })
  assert.deepEqual(encajar(1000, 900), { x: 0, y: 169, w: 1000, h: 563 })
})
