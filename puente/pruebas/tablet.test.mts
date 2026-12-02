// Las piezas que la tablet usa en lugar de las de Node, contra las de Node.
import assert from 'node:assert/strict'
import * as node from 'node:crypto'
import { test } from 'node:test'
import { JuntadorDeCuadros, partirCuadro, type CuadroEntero } from '../../src/lib/monitoreo/cuadros.ts'
import * as tablet from '../src/tablet/crypto.mts'
import { juntarPedazos } from '../src/tablet/http.mts'

test('las huellas y las firmas de la tablet son las de Node', () => {
  for (const largo of [0, 1, 55, 56, 64, 65, 1000]) {
    const d = node.randomBytes(largo)
    for (const a of ['md5', 'sha1', 'sha256', 'SHA-256']) assert.equal(tablet.createHash(a).update(d).digest('hex'), node.createHash(a).update(d).digest('hex'), `${a} de ${largo}`)
    for (const f of ['hex', 'base64', 'base64url'] as const) assert.equal(tablet.createHmac('sha256', 'clave ñ').update(d).digest(f), node.createHmac('sha256', 'clave ñ').update(d).digest(f))
  }
  assert.equal(tablet.createHash('md5').update('cámara:').update('clave').digest('hex'), node.createHash('md5').update('cámara:clave').digest('hex'))
  assert.match(tablet.randomUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.ok(tablet.timingSafeEqual(Buffer.from('abc'), Buffer.from('abc')) && !tablet.timingSafeEqual(Buffer.from('abc'), Buffer.from('abd')))
})

const recibir = (j: JuntadorDeCuadros, p: Uint8Array<ArrayBuffer>[]): CuadroEntero | null => p.map((x) => j.recibir(x.buffer)).at(-1) ?? null

test('un cuadro viaja en pedazos chicos y llega igual', () => {
  const j = new JuntadorDeCuadros()
  for (const largo of [1, 16_372, 16_373, 200_000]) {
    const datos = node.randomBytes(largo)
    const p = partirCuadro(datos, { clave: true, nitida: largo > 1000, alDia: false, ts: 0xfffffff0 })
    assert.ok(p.every((x) => x.length <= 16 * 1024))
    const c = recibir(j, p)
    assert.ok(c && Buffer.from(c.datos).equals(datos))
    assert.deepEqual([c.clave, c.nitida, c.alDia, c.ts], [true, largo > 1000, false, 0xfffffff0])
  }
})

test('un cuadro cortado se descarta y el siguiente llega bien', () => {
  const j = new JuntadorDeCuadros()
  const s = { clave: false, nitida: false, alDia: true, ts: 5 }
  const roto = partirCuadro(node.randomBytes(50_000), s)
  for (const x of roto.slice(0, 2)) assert.equal(j.recibir(x.buffer), null)
  const bueno = node.randomBytes(40_000)
  assert.ok(Buffer.from(recibir(j, partirCuadro(bueno, s))!.datos).equals(bueno))
  // Basura: nada se rompe.
  for (const x of [0, 3, 12, 500]) assert.equal(new JuntadorDeCuadros().recibir(new Uint8Array(node.randomBytes(x)).buffer), null)
})

test('una respuesta en pedazos (chunked) se junta recién cuando está entera', () => {
  const b = Buffer.from('5\r\nhola \r\n6;x=1\r\ncámar\r\n0\r\n\r\n')
  assert.equal(juntarPedazos(b)?.toString(), 'hola cámar')
  assert.equal(juntarPedazos(b.subarray(0, 12)), null)
})
