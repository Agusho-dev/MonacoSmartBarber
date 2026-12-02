// La pantalla de la app: vincular la tablet y ver cómo está. No conecta nada: eso lo
// hace el motor, que es otra página. Se hablan a través de la app.

import type { EstadoDeTablet } from './motor.mts'

interface App { t: 'app'; version: string; equipo: string; exceptuada: boolean; codigo: string | null }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const ALFABETO = /[^ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g

/** La última app publicada (la pone armar.mjs). Si la instalada es otra, se ofrece bajarla. */
declare const __APP__: string | null

let puerto: MessagePort | null = null
let app: App | null = null
/** Llegó un código por el enlace y la tablet ya estaba vinculada: ¿pasa a otro local? */
let cambiar = false
let estado: EstadoDeTablet | null = null
const pedir = (m: object) => puerto?.postMessage(JSON.stringify(m))

const MOTIVOS: Record<string, string> = {
  credenciales: 'El usuario o la clave no son los de la cámara',
  rechazada: 'Está en la red, pero no manda video',
  ocupada: 'Tiene demasiadas conexiones de video',
  codec: 'Manda un formato que no se puede ver',
  sin_video: 'Contesta, pero no manda video',
  protocolo: 'Contesta algo que no se entiende',
  cortada: 'Se le corta la señal',
  sin_respuesta: 'No contesta en este wifi',
}

function mostrar(id: 'esperando' | 'vincular' | 'lista'): void {
  for (const x of ['esperando', 'vincular', 'lista']) $(x).hidden = x !== id
}

function dibujar(): void {
  const e = estado
  if (!e) return mostrar('esperando')
  if (e.fase !== 'vinculada' || e.desvinculada || cambiar) {
    mostrar('vincular')
    const yaEstaba = cambiar && !e.desvinculada && e.sucursal !== ''
    $('titulo-vincular').textContent = e.desvinculada ? 'El panel ya no reconoce a esta tablet' : yaEstaba ? `Esta tablet ya conecta ${e.sucursal}` : 'Conectá las cámaras de este local'
    $('bajada-vincular').textContent = e.desvinculada
      ? 'La desvincularon o vincularon otra en su lugar. Con un código nuevo vuelve a conectar las cámaras.'
      : yaEstaba
        ? 'Con este código pasa a conectar el local que elegiste en el panel.'
        : 'Esta tablet le va a mandar el video de las cámaras al panel. Sigue siendo el kiosko: esto trabaja de fondo.'
    $('no-cambiar').hidden = !yaEstaba || e.fase === 'vinculando'
    const boton = $<HTMLButtonElement>('conectar')
    boton.disabled = e.fase === 'vinculando' || $<HTMLInputElement>('codigo').value.length < 8
    boton.textContent = e.fase === 'vinculando' ? 'Conectando…' : 'Conectar esta tablet'
    $('error').textContent = e.error ?? ''
    $('error').hidden = !e.error
    return
  }
  mostrar('lista')
  const n = e.camaras.length
  const vivas = e.camaras.filter((c) => c.estado === 'en_vivo').length
  $('sucursal').textContent = e.sucursal
  $('como').textContent = !e.conectada ? 'Sin conexión con el panel. Vuelve sola.' : n === 0 ? 'Lista' : vivas === n ? 'Todo en vivo' : `${vivas} de ${n} en vivo`
  $('como').dataset.mal = String(!e.conectada || vivas < n)
  $('camaras').replaceChildren(
    ...e.camaras.map((c) => {
      const li = document.createElement('li')
      const nombre = document.createElement('span')
      nombre.textContent = c.nombre
      const como = document.createElement('span')
      como.textContent = c.estado === 'en_vivo' ? 'En vivo' : c.estado === 'conectando' ? 'Conectando…' : (MOTIVOS[c.motivo ?? ''] ?? 'Sin señal')
      como.dataset.mal = String(c.estado === 'sin_senal')
      li.append(nombre, como)
      return li
    }),
  )
  $('sin-camaras').hidden = n > 0
  // Mientras falte ese permiso, el botón que se destaca es ése y no el de irse.
  const falta = app?.exceptuada === false
  $('bateria').hidden = !falta
  $('volver').className = falta ? 'segundo ancho' : 'principal'
  $('app-nueva').hidden = !app || !__APP__ || app.version === __APP__
  $('version').textContent = `${app ? `${app.equipo} · app ${app.version} · ` : ''}motor ${e.version}${e.escondida ? ' · Android la está frenando' : ''}`
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault()
  const c = $<HTMLInputElement>('codigo').value
  if (c.length === 8) pedir({ t: 'vincular', codigo: c })
  $<HTMLInputElement>('codigo').blur()
})
$<HTMLInputElement>('codigo').addEventListener('input', (e) => {
  const i = e.target as HTMLInputElement
  i.value = i.value.toUpperCase().replace(ALFABETO, '').slice(0, 8)
  dibujar()
})
$('no-cambiar').addEventListener('click', () => {
  cambiar = false
  dibujar()
})
$('bajar-app').addEventListener('click', () => pedir({ t: 'web', ruta: '/puente/monaco-camaras.apk' }))
$('permitir').addEventListener('click', () => pedir({ t: 'bateria' }))
$('volver').addEventListener('click', () => pedir({ t: 'listo' }))
$('ver-registro').addEventListener('click', () => {
  $('registro').textContent = (JSON.parse(localStorage.getItem('registro') ?? '[]') as string[]).join('\n') || 'Todavía no pasó nada.'
  $<HTMLDialogElement>('hoja-registro').showModal()
  $('registro').scrollTop = $('registro').scrollHeight
})
$('cerrar-registro').addEventListener('click', () => $<HTMLDialogElement>('hoja-registro').close())
$('desvincular').addEventListener('click', () => $<HTMLDialogElement>('hoja-desvincular').showModal())
$('no-desvincular').addEventListener('click', () => $<HTMLDialogElement>('hoja-desvincular').close())
$('si-desvincular').addEventListener('click', () => {
  pedir({ t: 'desvincular' })
  $<HTMLDialogElement>('hoja-desvincular').close()
})

window.addEventListener('message', (e: MessageEvent) => {
  if (e.data !== 'canal' || !e.ports[0]) return
  puerto = e.ports[0]
  puerto.onmessage = (m) => {
    const d = JSON.parse(m.data as string) as App | EstadoDeTablet
    if (d.t === 'app') {
      app = d
      if (d.codigo) {
        // Vino por el enlace del panel: no hay nada que tipear.
        $<HTMLInputElement>('codigo').value = d.codigo.toUpperCase().replace(ALFABETO, '').slice(0, 8)
        cambiar = true
      }
    } else {
      if (estado?.fase === 'vinculando' && d.fase === 'vinculada' && !d.error) {
        cambiar = false
        $<HTMLInputElement>('codigo').value = ''
      }
      estado = d
    }
    dibujar()
  }
})
dibujar()
setTimeout(() => {
  if (!estado) $('esperando').firstElementChild!.textContent = 'Está tardando más de lo normal. Fijate que la tablet tenga internet. Si sigue así, actualizá «Android System WebView» en Play Store y volvé a abrir la app.'
}, 20_000)
