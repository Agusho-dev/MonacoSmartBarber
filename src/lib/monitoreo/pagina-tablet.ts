// =============================================================================
// Lo que se ve al abrir /puente/<código> en la tablet del local: bajar la app y
// conectarla. Es HTML suelto, sin el bundle del dashboard: se abre una vez, en una
// tablet que puede tener años.
//
// «Conectar» usa un enlace de Android (intent://) y no el de la app a secas: si la
// app todavía no está, Chrome vuelve a esta misma página y se puede decir qué falta.
// =============================================================================

import 'server-only'

export const APP_TABLET = { paquete: 'com.monacosmartbarber.camaras', ruta: '/puente/monaco-camaras.apk' }

const ESTILO = `
:root{color-scheme:dark;--tenue:#a1a1a1;--borde:rgb(255 255 255/.14)}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
[hidden]{display:none!important}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:40px 24px;background:#000;color:#fafafa;font:17px/1.5 system-ui,sans-serif}
main{width:100%;max-width:520px}
h1{margin:0;font-size:28px;line-height:1.2;font-weight:600;letter-spacing:-.02em;text-wrap:balance}
p{margin:12px 0 0;color:var(--tenue);text-wrap:pretty}
ol{margin:36px 0 0;padding:0;list-style:none}
ol>li{padding:28px 0;border-top:1px solid var(--borde)}
ul{margin:8px 0 0;padding:0 0 0 20px;color:var(--tenue)}
ul li+li{margin-top:4px}
h2{margin:0;font-size:19px;font-weight:600}
ol p{margin-top:6px}
a.boton{display:grid;place-items:center;margin-top:18px;height:56px;border:1px solid var(--borde);border-radius:14px;color:#fafafa;font-weight:600;text-decoration:none;transition:transform .1s}
a.boton:active{transform:scale(.985)}
body:not(.bajada) #bajar,.bajada #conectar{border-color:#fafafa;background:#fafafa;color:#0a0a0a}
a:focus-visible{outline:2px solid #fff;outline-offset:3px}
strong{font:600 1.05em ui-monospace,monospace;letter-spacing:.08em;color:#fafafa;white-space:nowrap}
.ojo{color:#fbbf24}
ol p.chico{margin-top:12px;font-size:15px}
#en-compu{display:none}
@media (hover:hover) and (pointer:fine){#en-compu{display:block}}
@media (prefers-reduced-motion:reduce){a.boton{transition:none}}
`

const GUION = `
var b=document.body,ls;try{ls=localStorage}catch(e){}
if(ls&&ls.getItem('camaras-bajada'))b.className='bajada';
var falta=document.getElementById('falta');
document.getElementById('bajar').addEventListener('click',function(){b.className='bajada';falta.hidden=true;try{ls.setItem('camaras-bajada','1')}catch(e){}});
if(/[?&]falta/.test(location.search)){b.className='';falta.hidden=false}
if(/iPad|iPhone/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1))document.getElementById('en-apple').hidden=false;
`

/** `codigo` null: se abrió /puente a secas, o el código no es válido. */
export function paginaTablet({ codigo, servidor, invalido = false }: { codigo: string | null; servidor: string; invalido?: boolean }): string {
  const vuelta = encodeURIComponent(`${servidor}/puente/${codigo ?? ''}?falta`)
  const abrir = `intent://${codigo ? `vincular/${codigo}` : 'abrir'}#Intent;scheme=monacocamaras;package=${APP_TABLET.paquete};S.browser_fallback_url=${vuelta};end`
  const aMano = codigo
    ? `Si no se abre, buscá la app «Cámaras Monaco» y escribí <strong>${codigo.slice(0, 4)} ${codigo.slice(4)}</strong>.`
    : 'La app te pide un código: está en el panel, en Monitoreo, al vincular la tablet de la sucursal.'
  return `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Cámaras Monaco</title>
<style>${ESTILO}</style>
</head>
<body>
<main>
<h1>Conectá las cámaras con esta tablet</h1>
<p>Sigue siendo el kiosko: esto trabaja de fondo.</p>
${invalido ? '<p class="ojo" role="alert">Ese código no es válido. Generá uno nuevo en el panel, en Monitoreo.</p>' : ''}
<p class="ojo" id="en-compu">Esta página es para abrir en la tablet del local. En una compu va el comando que da el panel.</p>
<p class="ojo" id="en-apple" hidden>La app es para tablets Android: en un iPad no se puede instalar.</p>
<ol>
<li>
<h2>1. Instalá la app</h2>
<ul>
<li>Chrome avisa que el archivo puede ser dañino, porque no viene de Play Store: tocá «Descargar de todos modos».</li>
<li>Abrilo. Si Android no deja instalar apps de Chrome, tocá «Configuración» y prendé el permiso.</li>
<li>Instalala y volvé a esta página.</li>
</ul>
<a class="boton" id="bajar" href="${APP_TABLET.ruta}" download>Bajar la app</a>
<p class="chico">Es muy liviana. Necesita Android 8 o más nuevo.</p>
</li>
<li>
<h2>2. Conectala</h2>
<p class="ojo" id="falta" role="alert" hidden>La app todavía no está instalada: hacé primero el paso 1.</p>
<p>${aMano}</p>
<a class="boton" id="conectar" href="${abrir}">${codigo ? 'Conectar esta tablet' : 'Abrir la app'}</a>
</li>
</ol>
</main>
<script>${GUION}</script>
</body>
</html>
`
}
