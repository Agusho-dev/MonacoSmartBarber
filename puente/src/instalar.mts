// =============================================================================
// Instalar el puente en una compu del local: vincularla con su sucursal, dejarlo
// arrancando solo con la compu y que la compu no se duerma.
//
// Cada sistema tiene su manera. En Windows es una tarea programada con los
// ajustes a mano: los de fábrica la cortan a los tres días y no la arrancan con
// la batería.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { vincular } from './panel.mts'
import { archivos, guardarConfiguracion } from './rutas.mts'

const TAREA = 'Monaco Puente'
const ETIQUETA_MAC = 'com.monaco.puente'
const SERVICIO_LINUX = 'monaco-puente'

const decir = (t: string) => console.log(t)

function correr(programa: string, args: string[], op: { opcional?: boolean } = {}): boolean {
  try {
    execFileSync(programa, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    return true
  } catch (e) {
    if (op.opcional) return false
    const x = e as { stderr?: Buffer; stdout?: Buffer; message: string }
    throw new Error(`${programa} ${args[0] ?? ''}: ${(x.stderr?.toString() || x.stdout?.toString() || x.message).trim()}`)
  }
}

const xml = (t: string) => t.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)

export function tareaDeWindows(node: string, programa: string, carpeta: string): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Conecta las camaras del local con el panel de Monaco.</Description></RegistrationInfo>
  <Triggers>
    <BootTrigger><Enabled>true</Enabled></BootTrigger>
    <TimeTrigger>
      <Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>255</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(node)}</Command>
      <Arguments>${xml(`"${programa}" correr --carpeta "${carpeta}"`)}</Arguments>
      <WorkingDirectory>${xml(carpeta)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`
}

export function agenteDeMac(node: string, programa: string, carpeta: string): string {
  // caffeinate -s: mientras corre el puente y la Mac está enchufada, no se duerme.
  const args = ['/usr/bin/caffeinate', '-s', node, programa, 'correr', '--carpeta', carpeta]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${ETIQUETA_MAC}</string>
  <key>ProgramArguments</key><array>${args.map((x) => `<string>${xml(x)}</string>`).join('')}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>/dev/null</string>
</dict></plist>`
}

export function servicioDeLinux(node: string, programa: string, carpeta: string): string {
  return `[Unit]
Description=Puente de camaras de Monaco
After=network-online.target
Wants=network-online.target

[Service]
ExecStart="${node}" "${programa}" correr --carpeta "${carpeta}"
Restart=always
RestartSec=5
StandardOutput=null
StandardError=journal

[Install]
WantedBy=multi-user.target
`
}

/** El programa que está corriendo ahora mismo (el que bajó el instalador). */
const esteArchivo = () => process.argv[1] ? resolve(process.argv[1]) : fileURLToPath(import.meta.url)

export async function instalar(op: { codigo: string; servidor: string; carpeta: string }): Promise<void> {
  const carpeta = resolve(op.carpeta)
  mkdirSync(carpeta, { recursive: true })
  // Se prueba que se puede escribir ANTES de gastar el código, que vale una sola vez.
  const prueba = join(carpeta, '.prueba')
  try {
    writeFileSync(prueba, '')
    rmSync(prueba)
  } catch {
    throw new Error(`No se puede escribir en ${carpeta}. ${process.platform === 'win32' ? 'Abrí PowerShell como administrador.' : 'Probá con sudo.'}`)
  }

  decir('Vinculando esta compu con el panel...')
  const r = await vincular(op.servidor, op.codigo)
  const a = archivos(carpeta)
  guardarConfiguracion(carpeta, { servidor: op.servidor, id: r.id, secreto: r.secreto })
  if (resolve(a.programa) !== esteArchivo()) copyFileSync(esteArchivo(), a.programa)
  decir(`Listo: es la compu de ${r.sucursal} (${r.organizacion}).`)

  // Para probar la instalación sin tocar el arranque de la compu.
  if (process.env.PUENTE_SIN_SERVICIO === '1') return
  decir('Dejando el puente para que arranque solo...')
  dejarAndando(carpeta)
  decir('')
  decir(`Terminado. Volvé al panel: las cámaras de ${r.sucursal} se agregan desde ahí.`)
  if (process.platform === 'darwin') decir('Si la Mac pregunta si «node» puede buscar dispositivos en la red local, elegí Permitir: son las cámaras.')
  decir('Dejala prendida y enchufada; si es una notebook, abierta. Apagada, las cámaras de este local no se ven.')
}

function dejarAndando(carpeta: string): void {
  const { programa } = archivos(carpeta)
  const node = process.execPath
  if (process.platform === 'win32') {
    const archivo = join(tmpdir(), 'monaco-puente.xml')
    // schtasks exige UTF-16 con su marca de orden.
    writeFileSync(archivo, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(tareaDeWindows(node, programa, carpeta), 'utf16le')]))
    correr('schtasks', ['/End', '/TN', TAREA], { opcional: true })
    correr('schtasks', ['/Create', '/TN', TAREA, '/XML', archivo, '/F'])
    rmSync(archivo, { force: true })
    // Sólo el sistema y los administradores leen el secreto del puente (por SID: el nombre cambia con el idioma).
    correr('icacls', [carpeta, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { opcional: true })
    correr('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${TAREA}`], { opcional: true })
    correr('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=${TAREA}`, 'dir=in', 'action=allow', 'protocol=UDP', `program=${node}`, 'enable=yes'], { opcional: true })
    correr('powercfg', ['/change', 'standby-timeout-ac', '0'], { opcional: true })
    correr('powercfg', ['/change', 'hibernate-timeout-ac', '0'], { opcional: true })
    correr('schtasks', ['/Run', '/TN', TAREA])
    return
  }
  if (process.platform === 'darwin') {
    const plist = join(homedir(), 'Library', 'LaunchAgents', `${ETIQUETA_MAC}.plist`)
    const dominio = `gui/${process.getuid!()}`
    mkdirSync(dirname(plist), { recursive: true })
    correr('launchctl', ['bootout', `${dominio}/${ETIQUETA_MAC}`], { opcional: true })
    writeFileSync(plist, agenteDeMac(node, programa, carpeta))
    // Si recién se descargó el anterior, launchd tarda un instante en soltarlo.
    for (let i = 0; ; i++) {
      if (correr('launchctl', ['bootstrap', dominio, plist], { opcional: i < 5 })) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600)
    }
    return
  }
  if (!existsSync('/run/systemd/system')) throw new Error('Este Linux no usa systemd. Corré el puente a mano con: node puente.mjs correr')
  writeFileSync(`/etc/systemd/system/${SERVICIO_LINUX}.service`, servicioDeLinux(node, programa, carpeta))
  correr('systemctl', ['daemon-reload'])
  correr('systemctl', ['enable', SERVICIO_LINUX])
  correr('systemctl', ['restart', SERVICIO_LINUX])
}

export function desinstalar(carpeta: string): void {
  if (process.platform === 'win32') {
    correr('schtasks', ['/End', '/TN', TAREA], { opcional: true })
    correr('schtasks', ['/Delete', '/TN', TAREA, '/F'], { opcional: true })
    correr('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${TAREA}`], { opcional: true })
  } else if (process.platform === 'darwin') {
    correr('launchctl', ['bootout', `gui/${process.getuid!()}/${ETIQUETA_MAC}`], { opcional: true })
    rmSync(join(homedir(), 'Library', 'LaunchAgents', `${ETIQUETA_MAC}.plist`), { force: true })
  } else {
    correr('systemctl', ['disable', '--now', SERVICIO_LINUX], { opcional: true })
    rmSync(`/etc/systemd/system/${SERVICIO_LINUX}.service`, { force: true })
    correr('systemctl', ['daemon-reload'], { opcional: true })
  }
  // Sólo lo que puso el puente: la carpeta puede tener el Node portátil en uso.
  const a = archivos(carpeta)
  for (const f of [a.config, a.programa, a.nuevo, a.anterior, a.descartadas]) rmSync(f, { force: true })
  decir('El puente ya no arranca en esta compu. Desvinculala también desde el panel.')
}
