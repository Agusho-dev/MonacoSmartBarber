// Un manejo mínimo de Chrome sin ventana por el protocolo de DevTools, sin
// dependencias. Sólo para las pruebas.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface Pagina {
  evaluar: <T = unknown>(expresion: string) => Promise<T>
  ir: (url: string) => Promise<void>
  foto: (archivo: string, op?: { calidad?: number }) => Promise<void>
  tamano: (ancho: number, alto: number, op?: { dpr?: number; movil?: boolean }) => Promise<void>
  mandar: <T = Record<string, unknown>>(metodo: string, params?: object) => Promise<T>
  consola: string[]
  alEvento: (metodo: string, f: (params: Record<string, unknown>) => void) => void
  cerrar: () => Promise<void>
}

export async function abrirChrome(op: { ancho?: number; alto?: number; extra?: string[] } = {}): Promise<Pagina> {
  const perfil = mkdtempSync(join(tmpdir(), 'cdp-puente-'))
  const chrome = spawn(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${perfil}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--hide-scrollbars', `--window-size=${op.ancho ?? 1440},${op.alto ?? 900}`, ...(op.extra ?? []), 'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  const url = await new Promise<string>((ok, mal) => {
    let t = ''
    const reloj = setTimeout(() => mal(new Error('Chrome no arrancó: ' + t.slice(0, 400))), 20_000)
    chrome.stderr!.on('data', (d) => {
      t += d
      const m = /DevTools listening on (ws:\S+)/.exec(t)
      if (m) {
        clearTimeout(reloj)
        ok(m[1])
      }
    })
  })
  const ws = new WebSocket(url)
  await new Promise((ok) => ws.addEventListener('open', ok, { once: true }))
  let n = 0
  const espera = new Map<number, { ok: (v: never) => void; mal: (e: Error) => void }>()
  const oyentes: ((m: { method: string; params: Record<string, unknown>; sessionId?: string }) => void)[] = []
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data))
    if (m.id) {
      const x = espera.get(m.id)
      espera.delete(m.id)
      if (m.error) x?.mal(new Error(m.error.message))
      else x?.ok(m.result as never)
    } else for (const f of oyentes) f(m)
  })
  const crudo = <T,>(method: string, params: object = {}, sessionId?: string) =>
    new Promise<T>((ok, mal) => {
      const id = ++n
      espera.set(id, { ok: ok as never, mal })
      ws.send(JSON.stringify({ id, method, params, sessionId }))
    })
  const { targetId } = await crudo<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await crudo<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
  const mandar = <T,>(m: string, p: object = {}) => crudo<T>(m, p, sessionId)
  const consola: string[] = []
  oyentes.push((m) => {
    if (m.method === 'Runtime.consoleAPICalled') consola.push(`[${m.params.type}] ` + (m.params.args as { value?: unknown; description?: string }[]).map((a) => a.value ?? a.description).join(' '))
    if (m.method === 'Runtime.exceptionThrown') consola.push('[excepción] ' + JSON.stringify((m.params.exceptionDetails as { exception?: { description?: string }; text: string }).exception?.description ?? ''))
  })
  await mandar('Page.enable')
  await mandar('Runtime.enable')
  const p: Pagina = {
    consola,
    mandar,
    alEvento: (metodo, f) => void oyentes.push((m) => m.method === metodo && m.sessionId === sessionId && f(m.params)),
    async evaluar(expression) {
      const r = await mandar<{ result: { value: never }; exceptionDetails?: { exception?: { description?: string }; text: string } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
    async ir(u) {
      const cargo = new Promise<void>((ok) => oyentes.push((m) => m.method === 'Page.loadEventFired' && ok()))
      await mandar('Page.navigate', { url: u })
      await cargo
    },
    async foto(archivo, o = {}) {
      const jpeg = /\.jpe?g$/.test(archivo)
      const { data } = await mandar<{ data: string }>('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: o.calidad ?? 82 } : { format: 'png' })
      writeFileSync(archivo, Buffer.from(data, 'base64'))
    },
    async tamano(width, height, o = {}) {
      await mandar('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: o.dpr ?? 1, mobile: o.movil ?? false })
      if (o.movil) await mandar('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    },
    async cerrar() {
      await crudo('Browser.close').catch(() => {})
      await new Promise((r) => (chrome.exitCode !== null ? r(0) : chrome.once('exit', r)))
      rmSync(perfil, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
  return p
}

export const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))
