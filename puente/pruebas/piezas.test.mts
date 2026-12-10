// Las piezas sueltas del puente, sin red.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { mudanzas, vecinos } from '../src/buscador.mts'
import { elegirH264 } from '../src/espectador.mts'
import { ArmadorDeCuadros, empaquetar, leerRtp, leerSps, MAX_PAYLOAD, parametrosDelSdp, type Cuadro } from '../src/h264.mts'
import { agenteDeMac, servicioDeLinux, tareaDeWindows } from '../src/instalar.mts'
import { bloques, leerProbeMatch, texto } from '../src/onvif.mts'
import { cabeceraAutorizacion, leerSdp } from '../src/rtsp.mts'
import { RelojDeCamara } from '../src/salida.mts'
import { esDireccionDelLocal } from '../../src/lib/monitoreo/direccion.ts'
import { abrirOrden, firmarOrden, topicoBuzon, type Orden } from '../../src/lib/monitoreo/firma.ts'
import { leerControlDelVisor, leerSenalDelPuente, leerSenalDelVisor } from '../../src/lib/monitoreo/protocolo.ts'

// ── H.264 ───────────────────────────────────────────────────────────────────

const SPS = Buffer.from('67640016acd940a02ff9610000030001000003001e0f162d96', 'hex') // 640×360 High
const PPS = Buffer.from('68ebecb22c', 'hex')

function aRtp(datos: Buffer, marcador: boolean, seq: number, ts: number): Buffer {
  const c = Buffer.alloc(12)
  c[0] = 0x80
  c[1] = 96 | (marcador ? 0x80 : 0)
  c.writeUInt16BE(seq & 0xffff, 2)
  c.writeUInt32BE(ts >>> 0, 4)
  return Buffer.concat([c, datos])
}
const nal = (tipo: number, largo: number) => Buffer.concat([Buffer.from([0x60 | tipo]), randomBytes(largo - 1)])

test('un cuadro sale en paquetes chicos y se vuelve a armar idéntico', () => {
  for (const largos of [[40], [MAX_PAYLOAD], [MAX_PAYLOAD + 1], [90_000, 12, 5000], [1, 2, 3]]) {
    const original: Cuadro = { nales: largos.map((l) => nal(5, l)), ts: 1234, clave: true, bytes: 0, llego: 0 }
    const armados: Cuadro[] = []
    const a = new ArmadorDeCuadros({ sps: null, pps: null }, (c) => armados.push(c))
    const paquetes = empaquetar(original, SPS, PPS)
    paquetes.forEach((p, i) => {
      assert.ok(p.datos.length <= MAX_PAYLOAD, `paquete de ${p.datos.length}`)
      assert.equal(p.marcador, i === paquetes.length - 1)
      a.recibir(aRtp(p.datos, p.marcador, 65_530 + i, original.ts))
    })
    assert.equal(armados.length, 1)
    assert.ok(armados[0].clave)
    assert.deepEqual(armados[0].nales.map((n) => n.toString('hex')), original.nales.map((n) => n.toString('hex')))
    assert.ok(a.sps?.equals(SPS) && a.pps?.equals(PPS), 'los parámetros viajan delante del cuadro clave')
  }
})

test('con un paquete perdido se tira ese cuadro y no los demás', () => {
  const armados: Cuadro[] = []
  const a = new ArmadorDeCuadros({ sps: null, pps: null }, (c) => armados.push(c))
  let seq = 0
  for (let k = 0; k < 4; k++) {
    const p = empaquetar({ nales: [nal(k === 0 ? 5 : 1, 5000)], ts: k * 6000, clave: k === 0, bytes: 0, llego: 0 }, null, null)
    p.forEach((x, i) => {
      const s = seq++
      if (k === 2 && i === 1) return
      a.recibir(aRtp(x.datos, x.marcador, s, k * 6000))
    })
  }
  assert.deepEqual(armados.map((c) => c.ts), [0, 6000, 18_000])
  assert.equal(a.perdidos, 1)
})

test('lee el tamaño de la imagen y los parámetros del SDP', () => {
  assert.deepEqual(leerSps(SPS), { perfil: 100, nivel: 22, ancho: 640, alto: 360, croma: 1, bitsLuma: 0, bitsCroma: 0 })
  const p = parametrosDelSdp(`${SPS.toString('base64')},${PPS.toString('base64')}`)
  assert.ok(p.sps?.equals(SPS) && p.pps?.equals(PPS))
  assert.deepEqual(parametrosDelSdp(undefined), { sps: null, pps: null })
})

test('un paquete RTP con extensión, CSRC y relleno se lee bien; basura no', () => {
  const b = Buffer.from('b1600001000000010000000a' + '0000000b' + 'bede0001' + '00000000' + '0102' + '000003', 'hex')
  assert.equal(leerRtp(b)?.datos.toString('hex'), '0102')
  for (const x of ['', '80', '00600001000000010000000a']) assert.equal(leerRtp(Buffer.from(x, 'hex')), null)
})

test('el reloj de la cámara se sigue sin saltos, aunque corra distinto al nuestro', () => {
  // 15 cuadros por segundo durante una hora, con un reloj 1,5 % lento y después 3 % rápido, y el temblor de un wifi.
  for (const error of [0.985, 1.03, 1.00005]) {
    const r = new RelojDeCamara()
    const inicio = 4_294_000_000 // cerca de dar la vuelta en 32 bits
    let antes = 0
    let peorPaso = 0
    let peorDesvio = 0
    for (let i = 0; i < 15 * 3600; i++) {
      const real = i * 6000
      const ahora = (inicio + real + Math.round(Math.sin(i * 1.7) * 3000)) >>> 0
      const ts = r.pasar((77 + Math.round(real * error)) >>> 0, ahora)
      if (i > 0) peorPaso = Math.max(peorPaso, Math.abs(((ts - antes) | 0) - 6000))
      if (i > 600) peorDesvio = Math.max(peorDesvio, Math.abs((ts - ((inicio + real) >>> 0)) | 0))
      antes = ts
    }
    assert.ok(peorPaso <= 6000 * 0.03 + 270 + 2, `un cuadro saltó ${(peorPaso / 90).toFixed(1)} ms con error ${error}`)
    assert.ok(peorDesvio < 16_000, `se corrió ${(peorDesvio / 90).toFixed(0)} ms con error ${error}`)
  }
  // Un salto de verdad sí se vuelve a enganchar en el acto.
  const r = new RelojDeCamara()
  assert.equal(r.pasar(1000, 500_000), 500_000)
  assert.equal(r.pasar(1000 + 90 * 60_000, 506_000), 506_000)
})

// ── RTSP ────────────────────────────────────────────────────────────────────

test('el SDP de la familia TP-Link: la pista que no es de nadie no molesta', () => {
  const { pistas } = leerSdp(
    ['v=0', 's=Session streamed by "TP-LINK RTSP Server"', 'm=application/TP-LINK 0 RTP/AVP smart/1/90000', 'a=rtpmap:95 TP-LINK/90000', 'a=control:track3', 'm=video 0 RTP/AVP 96', 'a=control:track1', 'a=rtpmap:96 H264/90000', 'a=fmtp:96 packetization-mode=1; profile-level-id=640032; sprop-parameter-sets=Z2QAM,aO48', 'm=audio 0 RTP/AVP 8', 'a=control:track2'].join('\r\n'),
  )
  assert.deepEqual(pistas.map((p) => [p.tipo, p.codec, p.control]), [['otra', '', 'track3'], ['video', 'H264', 'track1'], ['audio', 'PCMA', 'track2']])
  assert.equal(pistas[1].fmtp['sprop-parameter-sets'], 'Z2QAM,aO48')
})

test('la firma Digest es la de la RFC', () => {
  const md5 = (t: string) => createHash('md5').update(t).digest('hex')
  const c = cabeceraAutorizacion({ esquema: 'digest', campos: { realm: 'TP-LINK IP-Camera', nonce: 'abc' } }, 'DESCRIBE', 'rtsp://10.0.0.5:554/stream1', 'camara', 'Cl@ve"1', 1)
  const esperado = md5(`${md5('camara:TP-LINK IP-Camera:Cl@ve"1')}:abc:${md5('DESCRIBE:rtsp://10.0.0.5:554/stream1')}`)
  assert.match(c, new RegExp(`response="${esperado}"`))
  // El ejemplo de la RFC 2617, con qop.
  const q = cabeceraAutorizacion({ esquema: 'digest', campos: { realm: 'testrealm@host.com', nonce: 'n', qop: 'auth,auth-int', opaque: 'o' } }, 'GET', '/dir/index.html', 'Mufasa', 'x', 2)
  assert.match(q, /qop=auth, nc=00000002, cnonce="[0-9a-f]{16}"/)
})

// ── ONVIF ───────────────────────────────────────────────────────────────────

test('la respuesta de una cámara al buscador, con prefijos y direcciones de más', () => {
  const xml = `<SOAP-ENV:Envelope><SOAP-ENV:Body><d:ProbeMatches><d:ProbeMatch><wsa:EndpointReference><wsa:Address>urn:uuid:3FA1FE68-B915-4053-A3E1-A842A1C7F6E4</wsa:Address></wsa:EndpointReference><d:Scopes>onvif://www.onvif.org/name/MC210%20Sal%C3%B3n onvif://www.onvif.org/hardware/MC210</d:Scopes><d:XAddrs>http://[fe80::1]:2020/onvif/device_service http://169.254.1.1:2020/x http://192.168.0.50:2020/onvif/device_service</d:XAddrs></d:ProbeMatch></d:ProbeMatches></SOAP-ENV:Body></SOAP-ENV:Envelope>`
  assert.deepEqual(leerProbeMatch(xml), [{ identidad: '3fa1fe68-b915-4053-a3e1-a842a1c7f6e4', host: '192.168.0.50', puertoOnvif: 2020, nombre: 'MC210 Salón', modelo: 'MC210' }])
  assert.equal(texto('<a><t:Username>x</t:Username><t:UsernameToken>no</t:UsernameToken></a>', 'Username'), 'x')
  assert.equal(bloques('<p:Preset token="1"><t:Name>Caja &amp; espera</t:Name></p:Preset>', 'Preset')[0].atributos.token, '1')
})

test('el barrido mira sólo las redes privadas propias, sin la propia dirección', () => {
  const i = (address: string, internal = false) => ({ address, internal, family: 'IPv4' as const, netmask: '', mac: '', cidr: null })
  const v = vecinos({ en0: [i('192.168.0.20')], lo0: [i('127.0.0.1', true)], awdl: [i('169.254.3.3')] })
  assert.equal(v.length, 253)
  assert.ok(!v.includes('192.168.0.20') && v.includes('192.168.0.1') && v.includes('192.168.0.254'))
})

test('una cámara que cambió de dirección se sigue; dos que se cruzaron, también', () => {
  const c = (id: string, host: string, perdida = false, identidad: string | null = `u-${id}`) => ({ id, host, perdida, identidad })
  // Se perdió y apareció en otro lado.
  assert.deepEqual(mudanzas([c('a', '.10', true), c('b', '.11')], new Map([['u-a', '.20'], ['u-b', '.11']])), [{ id: 'a', host: '.20' }])
  // El router las repartió al revés: las dos andan, pero cambiadas.
  assert.deepEqual(mudanzas([c('a', '.10'), c('b', '.11')], new Map([['u-a', '.11'], ['u-b', '.10']])), [{ id: 'a', host: '.11' }, { id: 'b', host: '.10' }])
  // Una con cable y wifi contesta por la otra placa: en la suya sigue ella.
  assert.deepEqual(mudanzas([c('a', '.10')], new Map([['u-a', '.30']])), [])
  // Sin identificador, o sin aparecer, no se toca nada.
  assert.deepEqual(mudanzas([c('a', '.10', true, null), c('b', '.11', true)], new Map([['u-x', '.40']])), [])
})

// ── Seguridad ───────────────────────────────────────────────────────────────

test('sólo se acepta una orden con la firma de ese puente, entera y fresca', () => {
  const orden: Orden = { t: 'sesion', topico: 't', vence: 1, camaras: [{ id: 'c', mover: true, oir: false }], gestionar: false }
  const s = firmarOrden(orden, 'secreto', 1000)
  assert.deepEqual(abrirOrden(s, 'secreto', 2000)?.orden, orden)
  assert.equal(abrirOrden(s, 'otro', 2000), null)
  assert.equal(abrirOrden({ ...s, c: s.c.replace('"mover":true', '"mover":false') }, 'secreto', 2000), null)
  assert.equal(abrirOrden(s, 'secreto', 1000 + 5 * 60_000), null)
  for (const x of [null, {}, { c: 1, f: 2 }, { c: '{}', f: '' }, 'x']) assert.equal(abrirOrden(x, 'secreto', 0), null)
  assert.notEqual(topicoBuzon('a'), topicoBuzon('b'))
  assert.match(topicoBuzon('a'), /^monitoreo-buzon-[0-9a-f]{64}$/)
})

test('una cámara sólo puede estar en la red del local', () => {
  for (const si of ['192.168.0.50', '10.1.2.3', '172.16.0.9', '172.31.255.1', 'camara-entrada.local']) assert.ok(esDireccionDelLocal(si), si)
  for (const no of ['8.8.8.8', '127.0.0.1', '169.254.169.254', '172.32.0.1', '192.168.0.255', '192.168.0.300', 'example.com', 'localhost', '', '192.168.0.5:80', '192.168.0.5/x']) assert.ok(!esDireccionDelLocal(no), no)
})

test('lo que no es del protocolo se descarta', () => {
  const sdp = 'v=0\r\n' + 'x'.repeat(40)
  assert.ok(leerSenalDelVisor({ t: 'oferta', n: 'a', sdp, camaras: ['c1'] }))
  for (const x of [null, 1, {}, { t: 'oferta', n: 'a', sdp: 'hola', camaras: [] }, { t: 'oferta', n: '../x', sdp, camaras: [] }, { t: 'ice', n: 'a', c: [{}] }, { t: 'fotos', c: ['<x>'] }]) assert.equal(leerSenalDelVisor(x), null, JSON.stringify(x))
  assert.deepEqual(leerControlDelVisor('{"t":"mover","c":"a","x":0.5,"y":-1}'), { t: 'mover', c: 'a', x: 0.5, y: -1 })
  for (const x of ['', 'x', '{"t":"mover","c":"a","x":5,"y":0}', '{"t":"mover","c":"a","x":null,"y":0}', '{"t":"ver","c":"a","q":"4k"}', '{"t":"ir","c":"a"}', '{"t":"otra","c":"a"}']) assert.equal(leerControlDelVisor(x), null, x)
  assert.equal(leerSenalDelPuente({ t: 'foto', c: 'a', k: 'text/html', d: '' }), null)
})

// ── La oferta y la instalación ──────────────────────────────────────────────

test('de la oferta del navegador queda un solo H.264, el del perfil de la cámara', () => {
  const sdp = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 8', 'a=rtpmap:8 PCMA/8000', 'm=video 9 UDP/TLS/RTP/SAVPF 96 97 102 103 108 109', 'a=mid:1', 'a=rtpmap:96 VP8/90000', 'a=rtpmap:97 rtx/90000', 'a=rtpmap:102 H264/90000', 'a=rtcp-fb:102 nack', 'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f', 'a=rtpmap:103 H264/90000', 'a=fmtp:103 packetization-mode=0;profile-level-id=64001f', 'a=rtpmap:108 H264/90000', 'a=rtcp-fb:108 nack pli', 'a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f', ''].join('\r\n')
  const r = elegirH264(sdp, 100)
  assert.match(r, /m=video 9 UDP\/TLS\/RTP\/SAVPF 108\r\n/)
  assert.ok(!/VP8|:102|:103|:97/.test(r))
  assert.match(r, /a=rtcp-fb:108 nack pli/)
  assert.match(r, /m=audio 9 UDP\/TLS\/RTP\/SAVPF 8\r\n/)
  assert.match(elegirH264(sdp, 66), /SAVPF 102\r\n/)
})

test('los servicios de cada sistema arrancan solos y no se cortan', () => {
  const t = tareaDeWindows('C:\\ProgramData\\MonacoPuente\\node-v24\\node.exe', 'C:\\ProgramData\\MonacoPuente\\puente.mjs', 'C:\\Program Files & Cía')
  for (const x of ['<BootTrigger>', '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', '<DisallowStartIfOnBatteries>false', '<MultipleInstancesPolicy>IgnoreNew', 'S-1-5-18', '&amp; Cía&quot;']) assert.ok(t.includes(x), x)
  assert.match(agenteDeMac('/n', '/p', '/c c'), /<key>KeepAlive<\/key><true\/>/)
  assert.match(servicioDeLinux('/n', '/p', '/c'), /Restart=always/)
})
