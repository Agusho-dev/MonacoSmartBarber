// El cliente de Google Drive del panel (src/lib/monitoreo/drive/api.ts) contra el
// Drive de mentira: OAuth, carpetas, la subida abierta con el Origin de la tablet,
// y lo que se lee y se borra después.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import * as api from '../../src/lib/monitoreo/drive/api.ts'
import { DriveSimulado } from './drive-simulado.mts'

let drive: DriveSimulado
let urls: api.UrlsGoogle
const app: api.AppGoogle = { clientId: 'cliente.apps.googleusercontent.com', clientSecret: 'secreto', redirectUri: 'https://monacobarber.vercel.app/api/monitoreo/drive/vuelta' }

before(async () => {
  drive = new DriveSimulado()
  await drive.abrir()
  urls = api.urlsDePrueba(drive.url)
})
after(() => drive.cerrar())

test('la dirección de Google pide sólo drive.file, el permiso duradero, elegir la cuenta y PKCE', () => {
  const u = new URL(api.urlAutorizacion(app, { state: 'gdr_x', desafio: 'abc' }))
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  const p = Object.fromEntries(u.searchParams)
  assert.deepEqual(
    { ...p },
    {
      client_id: app.clientId,
      redirect_uri: app.redirectUri,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/drive.file',
      access_type: 'offline',
      prompt: 'select_account consent',
      include_granted_scopes: 'false',
      state: 'gdr_x',
      code_challenge: 'abc',
      code_challenge_method: 'S256',
    },
  )
})

test('canje, renovación y un permiso revocado', async () => {
  const t = await api.canjearCodigo(app, 'codigo-bueno', 'verificador', urls)
  assert.ok(t.acceso && t.refresh === 'refresh-bueno' && t.venceEnS > 0)
  assert.deepEqual(t.alcances, [api.ALCANCE_DRIVE])
  await assert.rejects(api.canjearCodigo(app, 'otro', 'v', urls), (e: unknown) => e instanceof api.ErrorDrive && e.revocado)
  const r = await api.renovarAcceso(app, 'refresh-bueno', urls)
  assert.ok(r.acceso && r.refresh === null)
  await api.revocar('refresh-bueno', urls)
  await assert.rejects(api.renovarAcceso(app, 'refresh-bueno', urls), (e: unknown) => e instanceof api.ErrorDrive && e.revocado)
  drive.refreshValidos.add('refresh-bueno')
})

test('carpetas: se encuentra la que ya está (aunque tenga comillas) y si no, se crea', async () => {
  const { acceso } = await api.renovarAcceso(app, 'refresh-bueno', urls)
  const nombre = "Cámaras de Lo de D'Angelo"
  assert.equal(await api.buscarCarpeta(acceso, nombre, 'root', urls), null)
  const raiz = await api.crearCarpeta(acceso, nombre, 'root', urls)
  assert.equal(await api.buscarCarpeta(acceso, nombre, 'root', urls), raiz)
  const dia = await api.crearCarpeta(acceso, '2026-12-10 (miércoles)', raiz, urls)
  assert.equal(await api.buscarCarpeta(acceso, '2026-12-10 (miércoles)', raiz, urls), dia)
  assert.equal(await api.tieneAlgo(acceso, dia, urls), false)
  assert.equal(api.enlaceCarpeta(raiz), `https://drive.google.com/drive/folders/${raiz}`)
  const cuenta = await api.leerCuenta(acceso, urls)
  assert.equal(cuenta.email, 'camaras.prueba@gmail.com')
  assert.ok(cuenta.limite && cuenta.limite > 0)
  await assert.rejects(api.leerCuenta('token-falso', urls), (e: unknown) => e instanceof api.ErrorDrive && e.estado === 401)
})

test('la subida se abre con el Origin de la tablet, y el archivo se lee, se busca y se borra', async () => {
  const { acceso } = await api.renovarAcceso(app, 'refresh-bueno', urls)
  const raiz = await api.crearCarpeta(acceso, 'Para subir', 'root', urls)
  const sesion = await api.abrirSubida(acceso, { nombre: '14.00 a 14.15 · Entrada.mp4', padre: raiz, bytes: 5, propiedades: { grabacion: 'g-1' }, origen: 'https://monacobarber.vercel.app' }, urls)
  // Node le deja poner el Origin (un navegador no podría): Google lo usa para el CORS de la sesión.
  const id = new URL(sesion).searchParams.get('upload_id')!
  assert.equal(drive.sesiones.get(id)?.origen, 'https://monacobarber.vercel.app')

  // Un navegador de OTRO origen no puede usarla; el de la tablet, sí.
  const ajeno = await fetch(sesion, { method: 'PUT', headers: { 'Content-Range': 'bytes 0-4/5', Origin: 'https://otro.ejemplo' }, body: 'hola!' })
  assert.equal(ajeno.headers.get('access-control-allow-origin'), null)
  const r = await fetch(sesion, { method: 'PUT', headers: { 'Content-Range': 'bytes 0-4/5', Origin: 'https://monacobarber.vercel.app' }, body: 'hola!' })
  assert.equal(r.status, 200)
  const { id: archivo } = (await r.json()) as { id: string }

  assert.deepEqual(await api.leerArchivo(acceso, archivo, urls), { id: archivo, bytes: 5, propiedades: { grabacion: 'g-1' } })
  assert.equal((await api.buscarGrabacion(acceso, 'g-1', urls))?.id, archivo)
  assert.equal(await api.tieneAlgo(acceso, raiz, urls), true)
  assert.equal(await api.borrar(acceso, archivo, urls), 'borrado')
  assert.equal(await api.borrar(acceso, archivo, urls), 'no_estaba')
  assert.equal(await api.leerArchivo(acceso, archivo, urls), null)
  assert.equal(await api.buscarGrabacion(acceso, 'g-1', urls), null)

  // La carpeta de destino ya no está: 404 (el panel la vuelve a crear).
  await api.borrar(acceso, raiz, urls)
  await assert.rejects(api.abrirSubida(acceso, { nombre: 'x.mp4', padre: raiz, bytes: 5, propiedades: {} }, urls), (e: unknown) => e instanceof api.ErrorDrive && e.noEsta)
  // Lleno.
  drive.limite = 1
  await assert.rejects(api.abrirSubida(acceso, { nombre: 'x.mp4', padre: 'root', bytes: 5, propiedades: {} }, urls), (e: unknown) => e instanceof api.ErrorDrive && e.lleno)
  drive.limite = 2 * 1024 ** 4
})
