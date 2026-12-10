# El puente de cámaras

Lo que corre en cada sucursal y conecta sus cámaras con **Monitoreo**
(`/dashboard/monitoreo`). La Mercusys MC210 entrega su video (RTSP) y su giro (ONVIF) sólo
adentro del wifi del local; el puente está ahí, los lee y se los manda al navegador de
quien mira, por WebRTC. No hay que abrir puertos en el router: todas las conexiones salen
del local hacia afuera.

```
panel ──latido (HTTPS, una vez por minuto)──► qué cámaras hay, con su cuenta, y si se graba
panel ──orden firmada (Supabase Realtime)───► «atendé a esta persona»
navegador ◄───── video directo (WebRTC) ─────► puente ◄── RTSP / ONVIF ── cámara
Google Drive ◄── archivos de 15 min (HTTPS) ── puente      (sólo si se conectó un Drive)
```

El video no pasa por Vercel ni por Supabase. Por Realtime viajan las señales y alguna
foto suelta: la primera imagen y, si las redes no dejan pasar el video, una cada tres
segundos. Si la organización conectó un Google Drive, el puente además graba cada cámara
y la sube directo a Drive (ver «La grabación»).

Hay uno por sucursal y puede ser:

- **Una tablet Android** (lo normal: la de la entrada, que sigue siendo el kiosko), con la
  app «Cámaras Monaco».
- **Una compu** que quede prendida (Windows, Mac o Linux), con un programa de Node.

Las dos corren el mismo código de `src/`. Vincular una reemplaza a la que estaba.

Es un proyecto aparte: tiene su `package.json`, sus `tsconfig` y no entra en el build del
dashboard. Comparte con él cuatro módulos puros de `src/lib/monitoreo/`: `protocolo.ts` (los
mensajes), `firma.ts` (las órdenes firmadas), `direccion.ts` (qué direcciones son de la red
del local) y `cuadros.ts` (el video que manda una tablet).

## Cambiar algo

```bash
cd puente
npm install            # una vez
npm run tipos          # TypeScript, de la compu y de la tablet
npm run probar         # las pruebas
npm run armar          # genera ../public/puente/ y ../src/lib/monitoreo/programa.json
npm run verificar      # ¿lo publicado es lo que sale del código?
npm run app            # sólo si cambió android/: arma y firma la app
```

**Todo lo que genera `armar` se commitea junto.** Con el deploy, cada puente se entera en su
próximo latido y se actualiza solo cuando nadie está mirando (o a los 45 minutos, si siempre
hay alguien): la compu baja el archivo, compara la huella y, si la versión nueva se cae tres
veces sin llegar a latir, vuelve a la anterior; la tablet recarga su página.

Los puentes se actualizan a distinto ritmo que el panel: un mensaje nuevo se **agrega**, no
se cambia la forma de uno que existe. El latido del servidor (`latido.ts`) acepta datos de
más y de menos a propósito.

## Los archivos

| | |
|---|---|
| `principal` | los comandos de la compu: `instalar`, `correr`, `trabajar`, `estado`, `buscar`, `desinstalar` |
| `supervisor` | mantiene andando al puente, lo actualiza y vuelve atrás si la versión nueva no sirve |
| `instalar` | vincula la compu y la deja arrancando sola (tarea de Windows, LaunchAgent, systemd) |
| `puente` | junta todo: cámaras, sesiones, latido, cámaras que cambiaron de dirección |
| `senales` | Supabase Realtime: el buzón de órdenes y el canal de cada sesión |
| `espectador` · `salida` | un navegador conectado, y el video de una cámara hacia él |
| `camara` · `fuente` | una cámara y cada una de sus dos calidades (`/stream2` liviana, `/stream1` 2K) |
| `rtsp` · `h264` | el cliente RTSP y los cuadros H.264 |
| `onvif` · `giro` · `buscador` | preguntarle cosas a una cámara, girarla, encontrarla en la red |
| `grabador` · `mp4` · `almacen` | la grabación: cortar cada cámara en archivos, armar el MP4, guardarlo hasta que suba a Drive |

## La tablet

```
app «Cámaras Monaco» (android/, 33 KB, casi nunca cambia)
 ├─ Servicio   queda de fondo siempre: arranca con la tablet y sobrevive al kiosko
 │   └─ Motor  una página que NO se ve: /puente/tablet.html → el puente entero
 ├─ Red        le presta a esa página conexiones TCP y UDP, sólo a direcciones del local
 └─ Pantalla   lo que se ve al abrirla: /puente/tablet-pantalla.html
```

- **La lógica es la página**, así que se actualiza con cada deploy. `src/tablet/` tiene lo que
  en una compu da Node (`net`, `dgram`, `http`, `crypto`, `os`), hecho con lo que hay en una
  página o pidiéndoselo a la app por un canal (`canal.mts`). `espectador` y `salida` son otros.
- **El video va por canales de datos**, cuadro por cuadro y como salió de la cámara: un
  navegador no deja meter video ya comprimido en una pista de WebRTC, y volver a comprimirlo
  le comería la tablet al kiosko. Lo descomprime quien mira (`visor/lector.ts`, WebCodecs).
  Si la conexión no da, se saltea hasta el próximo cuadro clave. El sonido sí es una pista.
- **El motor nunca tiene ventana, y eso es lo que lo deja andando.** Android frena al
  instante una página que se mostró y se guardó, y la congela a los cinco minutos; a una que
  nunca se mostró la trata como activa, con la pantalla apagada y todo. Por eso la pantalla
  de la app es otra página. Si el registro dice «la página arrancó escondida», cambió eso.
- **La app se baja de nuestro panel**, no de Play Store: `/puente/<código>` en la tablet.
  Está firmada con `~/.monaco-keys/monaco-camaras.jks` (la clave, en el `.json` de al lado).
  **Esa carpeta necesita una copia en otro lado**: con otra firma, Android no deja instalar una
  versión nueva encima y hay que desinstalar y vincular de nuevo cada tablet.
- Si cambia algo de `android/java`: subir `VERSION` en `android/armar.mjs`, `npm run app` y
  `npm run armar`. La pantalla de la app ofrece bajar la nueva; hay que tocarla en cada tablet.
- **En 2027** Google extiende a todo el mundo un requisito nuevo: para instalar una app, aunque
  no venga de Play Store, quien la firma tiene que estar verificado. Antes de eso hay que
  registrar `com.monacosmartbarber.camaras` con esta firma en la Play Console que ya existe
  (developer.android.com/developer-verification). Hoy se instala con los avisos de siempre.

## La grabación

Si el panel lo dice en el latido (`grabacion.activa`), `grabador.mts` graba la imagen
LIVIANA de cada cámara (la que ya está conectada siempre: no le pide nada más a la cámara)
en archivos de 15 minutos alineados con el reloj (14.00, 14.15…), sin sonido. Cada archivo
espera en el aparato hasta subir: en una compu en `<carpeta>/grabaciones` (hasta 20 GB),
en la tablet en IndexedDB (hasta 3 GB). Al subir, le pide al panel una «subida» de Drive
(una dirección que sirve sólo para ese archivo) y le manda los bytes directo a Google. Si
se corta internet, espera y retoma donde quedó; si se llena el lugar, tira lo más viejo.

- El MP4 lo arma `mp4.mts` con el índice ADELANTE: se ve mientras baja. Los cuadros se
  guardan sólo agregando al final, cada 2 s: un corte de luz pierde a lo sumo eso.
- La página de la tablet tiene CSP: `connect-src` de `tablet.html` tiene que dejar
  `https://www.googleapis.com`, o el navegador corta la subida (y parece falta de internet).
- Cómo va cada local: `monitoreo_puentes.grabacion` (lo cuenta el latido: qué graba, cuántos
  archivos esperan, el último error) y la hoja «Grabación en Google Drive» de Monitoreo.
- El detalle (el panel, Google, el cron que borra lo vencido) está en
  `.claude/rules/monitoreo.md`.

Para probarla sin Google: `node pruebas/grabacion-e2e.mts --modo tablet` (o `--modo compu`)
corre una cámara simulada, el puente y un panel y un Drive de mentira; en la tablet recarga
la página a mitad de un archivo. Usa lo publicado: antes, `npm run armar`.

## Probar sin cámaras

Hace falta `ffmpeg`. Una cámara simulada contesta RTSP y ONVIF como la MC210 (dos
calidades, sonido, giro, posiciones guardadas, buscador):

```bash
npm run camara -- --anunciada --escena foto.jpg --host <IP de tu compu> --rtsp 554 --onvif 2020
node pruebas/camaras.mts 8 carpeta-con-fotos 1024           # ocho juntas, en 127.0.0.1:5541…
```

Con la IP de tu compu y los puertos de fábrica se comporta como una de verdad: aparece en
«Buscar las cámaras» y se carga desde la pantalla (usuario `camara`, clave `Clave123!`).
**Ojo con `--anunciada`**: si en tu wifi hay un puente andando, también le aparece a él. Las
de `camaras.mts` usan otros puertos y sólo sirven cargadas con su puerto en la base.

Para verlas en la pantalla: con el dashboard en desarrollo, en Monitoreo → configurar →
**Test** → «Vincular la tablet», y con el código que da:

```bash
# Como una compu
HOME=/tmp/puente PUENTE_SIN_SERVICIO=1 sh -c "curl -fsSL http://localhost:3000/puente/CODIGO | sh"
C="/tmp/puente/Library/Application Support/MonacoPuente"
PUENTE_PRUEBAS=1 "$C"/node-*/node "$C/puente.mjs" correr --carpeta "$C"

# Como una tablet, sin Android: el motor de verdad en un Chrome, con la app imitada
node pruebas/tablet-simulada.mts --panel http://localhost:3000 --codigo CODIGO --guardado /tmp/tablet.json

# En un emulador de Android (10.0.2.2 es tu compu)
node android/armar.mjs --prueba --servidor http://10.0.2.2:3000 && adb install -r android/build/prueba.apk
adb shell am start -a android.intent.action.VIEW -d monacocamaras://vincular/CODIGO
```

Con `--tandas 300` la tablet simulada recibe todo junto cada 300 ms, como por un wifi cargado.
`PUENTE_SIN_SERVICIO=1` no toca el arranque de tu compu; `PUENTE_PRUEBAS=1` permite
cámaras en 127.0.0.1; `PUENTE_CANDADO=<puerto>` deja correr dos puentes a la vez. Al
terminar, quitá las cámaras y desvinculá la tablet desde la misma pantalla: la base es la
de producción.

## Cuando algo anda mal en un local

**En una tablet**, abrir «Cámaras Monaco»: dice cómo está cada cámara, y «Ver qué fue
pasando» muestra el registro. Vincularla de nuevo es abrir otra vez `/puente/<código>`.

Desde lejos, `monitoreo_puentes.equipo->>'salud'` dice cómo le fue en el último minuto:
`huecos` (lo más que tardó en llegar un cuadro de cada cámara, en ms: si es mucho, es el tramo
cámara–tablet), `traba` (lo más que se colgó la página: la tablet no da abasto), y de cada uno
que mira, `colchon` (cuánto se atrasa el video para ir parejo), `tarde` (cuántos cuadros
llegaron tarde igual), `vuelta` y `camino` (la red entre los dos), `salteos` y `esperaKB` (la
subida del local no alcanza).

**En una compu:**

| | Carpeta | Cómo arranca |
|---|---|---|
| Windows | `C:\ProgramData\MonacoPuente` | tarea programada «Monaco Puente» |
| Mac | `~/Library/Application Support/MonacoPuente` | LaunchAgent `com.monaco.puente` |
| Linux | `/opt/monaco-puente` | servicio `monaco-puente` |

Adentro está `puente.log` (dice qué cámara se cortó y por qué), el Node portátil,
`config.json` con el secreto de ese puente y `grabaciones/` con lo grabado que espera subir. En Windows, como administrador:

```powershell
cd C:\ProgramData\MonacoPuente
.\node-v24.22.3\node.exe puente.mjs estado        # versión y lo último del registro
.\node-v24.22.3\node.exe puente.mjs buscar        # qué cámaras se ven desde esta compu
.\node-v24.22.3\node.exe puente.mjs desinstalar
```

Volver a instalarlo es generar otro código y correr el comando: reemplaza al que estaba.

## Lo que costó encontrar

- **Los cuadros guardados salen de a uno cada 5 ms** (12 en 2K). Todos juntos desbordan el
  decodificador de Chrome, que los tira y pide todo de nuevo.
- **El reloj de la cámara no corre igual que el nuestro.** La diferencia se acumula; se la
  sigue de a 3 ms por cuadro. Corregirla de golpe congelaba la imagen cada tanto.
- **La misma pista de video todo el tiempo.** Al agrandar una cámara se sigue viendo la
  liviana hasta que la 2K tiene su primer cuadro clave: no hay corte.
- **El giro se frena solo** si en 900 ms no llega otro «seguí»: si se corta internet con el
  botón apretado, la cámara no queda girando.
- **Realtime puede quedar conectado y mudo.** El puente se manda un eco a sí mismo cada
  minuto; si dos no vuelven, rehace la conexión.
- **El router puede repartir las direcciones al revés** después de un corte de luz. Cada
  vez que una cámara aparece, el puente le pregunta quién es y, si en su lugar contesta
  otra, las acomoda.
- **La tarea de Windows va con los ajustes a mano**: los de fábrica la cortan a los tres
  días y no la arrancan con la batería.
- **macOS no deja mirar la red del local hasta que se lo permite** («Red local»), y mientras
  tanto toda conexión da `EHOSTUNREACH`: la búsqueda volvía vacía, como si no hubiera
  cámaras. Si fallan TODAS las direcciones así, la pantalla lo explica.
- **El wifi entrega los cuadros de a tandas**, y más con todo en 2,4 GHz (la cámara al router,
  el router a la tablet y de vuelta). En una compu lo empareja el navegador, que sabe de
  WebRTC; con una tablet hay que hacerlo a mano (`src/lib/monitoreo/visor/compas.ts`). La
  primera versión mostraba cuadros desordenados con tandas de más de 160 ms: en el emulador
  llegaba todo parejo y nunca se vio. Para tocar eso: `node pruebas/fluidez.mts`.
- **Android puede avisar dos veces que una página terminó de cargar.** La segunda abría otro
  canal y dejaba a la página hablando por uno muerto.
