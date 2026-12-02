// =============================================================================
// El instalador del puente: el texto que corre UNA vez en la compu del local.
//
//   Windows    powershell -c "irm https://…/puente/ABCDEFGH | iex"
//   Mac        curl -fsSL https://…/puente/ABCDEFGH | sh
//   Linux      curl -fsSL https://…/puente/ABCDEFGH | sudo sh
//
// Hace lo mínimo que no puede hacer el propio puente: bajar Node.js de
// nodejs.org, bajar el puente de este panel, comparar las huellas de los dos y
// arrancarlo con «instalar». Todo lo demás está en puente/src/instalar.mts.
//
// SÓLO ASCII: Windows PowerShell 5 lee el texto con la codificación del sistema
// y un acento rompe el script. Los valores que se insertan ya vienen validados
// por quien llama (código del alfabeto propio, origen con letras de dominio).
// =============================================================================

import 'server-only'
import { NODE_PUENTE, PROGRAMA_PUENTE } from './programa'

export interface DatosInstalador { codigo: string; servidor: string }

/** Un origen que se puede pegar adentro de un script sin escapar nada. */
export function esOrigenSeguro(origen: string): boolean {
  return /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(origen)
}

export function instaladorWindows({ codigo, servidor }: DatosInstalador): string {
  const { version, huellas } = NODE_PUENTE
  return `# Puente de camaras de Monaco: instalador para Windows
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$codigo = '${codigo}'
$servidor = '${servidor}'
$version = '${version}'
$huellas = @{ 'x64' = '${huellas['win-x64']}'; 'arm64' = '${huellas['win-arm64']}' }

function Parar([string]$mensaje) {
  Write-Host ''
  Write-Host $mensaje -ForegroundColor Yellow
  Write-Host ''
  throw 'No se instalo el puente.'
}

$yo = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $yo.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Windows va a pedir permiso de administrador. Acepta y segui en la ventana nueva.'
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-Command', "irm '$servidor/puente/$codigo' | iex")
  return
}

[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
if (-not [Environment]::Is64BitOperatingSystem) { Parar 'Esta compu tiene un Windows de 32 bits y el puente necesita uno de 64.' }
if ([Environment]::OSVersion.Version.Build -lt 17763) { Parar 'El puente necesita Windows 10 (version 1809) o mas nuevo.' }

$arq = 'x64'
if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arq = 'arm64' }
$carpeta = Join-Path $env:ProgramData 'MonacoPuente'
$carpetaNode = Join-Path $carpeta "node-$version"
$node = Join-Path $carpetaNode 'node.exe'
$temporal = Join-Path $env:TEMP ('monaco-puente-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $carpeta | Out-Null
New-Item -ItemType Directory -Force -Path $temporal | Out-Null

try {
  if (-not (Test-Path $node)) {
    Write-Host 'Bajando Node.js (unos 35 MB)...'
    $zip = Join-Path $temporal 'node.zip'
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$version/node-$version-win-$arq.zip" -OutFile $zip
    if ((Get-FileHash -Algorithm SHA256 -Path $zip).Hash -ne $huellas[$arq]) { Parar 'Node.js se bajo mal. Proba de nuevo.' }
    # Del zip hace falta un archivo solo: descomprimirlo entero tarda minutos.
    New-Item -ItemType Directory -Force -Path $carpetaNode | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $abierto = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
      $adentro = $abierto.GetEntry("node-$version-win-$arq/node.exe")
      [IO.Compression.ZipFileExtensions]::ExtractToFile($adentro, "$node.nuevo", $true)
    } finally {
      $abierto.Dispose()
    }
    # Con el nombre definitivo recien cuando esta entero.
    Move-Item -Path "$node.nuevo" -Destination $node -Force
  }

  Write-Host 'Bajando el puente...'
  $programa = Join-Path $temporal 'puente.mjs'
  Invoke-WebRequest -UseBasicParsing -Uri "$servidor${PROGRAMA_PUENTE.ruta}" -OutFile $programa
  if ((Get-FileHash -Algorithm SHA256 -Path $programa).Hash -ne '${PROGRAMA_PUENTE.sha256}') { Parar 'El puente se bajo mal. Proba de nuevo.' }

  & $node $programa instalar --codigo $codigo --servidor $servidor --carpeta $carpeta
  if ($LASTEXITCODE -ne 0) { Parar 'Si el codigo vencio, genera otro en Monitoreo y corre el comando nuevo.' }
} finally {
  Remove-Item -Path $temporal -Recurse -Force -ErrorAction SilentlyContinue
}
`
}

export function instaladorUnix({ codigo, servidor }: DatosInstalador): string {
  const { version, huellas } = NODE_PUENTE
  return `#!/bin/sh
# Puente de camaras de Monaco: instalador para Mac y Linux
set -eu

CODIGO='${codigo}'
SERVIDOR='${servidor}'
VERSION='${version}'

parar() { printf '\\n%s\\n\\n' "$1" >&2; exit 1; }

huella() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

# Todo adentro de una funcion: si la bajada se corta, no corre la mitad.
main() {
  case "$(uname -s)" in
    Darwin) SO=darwin ;;
    Linux) SO=linux ;;
    *) parar 'Este sistema no se puede usar. Sirven Windows, Mac y Linux.' ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) ARQ=arm64 ;;
    x86_64 | amd64) ARQ=x64 ;;
    *) parar 'Esta compu es de 32 bits y el puente necesita una de 64.' ;;
  esac
  case "$SO-$ARQ" in
    darwin-arm64) ESPERADA=${huellas['darwin-arm64']} ;;
    darwin-x64) ESPERADA=${huellas['darwin-x64']} ;;
    linux-arm64) ESPERADA=${huellas['linux-arm64']} ;;
    linux-x64) ESPERADA=${huellas['linux-x64']} ;;
  esac
  if [ "$SO" = linux ]; then
    [ "$(id -u)" = 0 ] || parar "En Linux va con permisos de administrador: curl -fsSL $SERVIDOR/puente/$CODIGO | sudo sh"
    CARPETA=/opt/monaco-puente
  else
    [ "$(id -u)" != 0 ] || parar 'En Mac va sin sudo, con el usuario que queda abierto en la compu.'
    CARPETA="$HOME/Library/Application Support/MonacoPuente"
  fi

  NODE="$CARPETA/node-$VERSION/node"
  TEMPORAL=$(mktemp -d)
  trap 'rm -rf "$TEMPORAL"' EXIT

  if [ ! -x "$NODE" ]; then
    echo 'Bajando Node.js (unos 50 MB)...'
    curl -fsSL "https://nodejs.org/dist/$VERSION/node-$VERSION-$SO-$ARQ.tar.gz" -o "$TEMPORAL/node.tar.gz"
    [ "$(huella "$TEMPORAL/node.tar.gz")" = "$ESPERADA" ] || parar 'Node.js se bajo mal. Proba de nuevo.'
    tar -xzf "$TEMPORAL/node.tar.gz" -C "$TEMPORAL"
    mkdir -p "$CARPETA/node-$VERSION"
    # Con el nombre definitivo recien cuando esta entero.
    cp "$TEMPORAL/node-$VERSION-$SO-$ARQ/bin/node" "$NODE.nuevo"
    mv -f "$NODE.nuevo" "$NODE"
  fi

  echo 'Bajando el puente...'
  curl -fsSL "$SERVIDOR${PROGRAMA_PUENTE.ruta}" -o "$TEMPORAL/puente.mjs"
  [ "$(huella "$TEMPORAL/puente.mjs")" = '${PROGRAMA_PUENTE.sha256}' ] || parar 'El puente se bajo mal. Proba de nuevo.'

  "$NODE" "$TEMPORAL/puente.mjs" instalar --codigo "$CODIGO" --servidor "$SERVIDOR" --carpeta "$CARPETA" < /dev/null \\
    || parar 'Si el codigo vencio, genera otro en Monitoreo y corre el comando nuevo.'
}

main
`
}

export type SistemaLocal = 'windows' | 'mac' | 'linux'

/** El comando que se copia del panel. Corto a propósito: se puede dictar o tipear. */
export function comandoInstalar(so: SistemaLocal, { codigo, servidor }: DatosInstalador): string {
  const url = `${servidor}/puente/${codigo}`
  if (so === 'windows') return `powershell -c "irm ${url} | iex"`
  return `curl -fsSL ${url} | ${so === 'linux' ? 'sudo ' : ''}sh`
}
