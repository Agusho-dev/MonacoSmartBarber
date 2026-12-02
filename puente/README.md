# El puente de cámaras

Un programa que corre en una compu de cada sucursal y conecta sus cámaras con
**Monitoreo** (`/dashboard/monitoreo`). La Mercusys MC210 entrega su video (RTSP) y su
giro (ONVIF) sólo adentro del wifi del local; el puente está ahí, los lee y se los manda
al navegador de quien mira, por WebRTC. No hay que abrir puertos en el router: todas las
conexiones salen del local hacia afuera.

```
panel ──latido (HTTPS, una vez por minuto)──► qué cámaras hay, con su cuenta
panel ──orden firmada (Supabase Realtime)───► «atendé a esta persona»
navegador ◄───── video directo (WebRTC) ─────► puente ◄── RTSP / ONVIF ── cámara
```

El video no pasa por Vercel ni por Supabase y no se graba en ningún lado. Por Realtime
viajan las señales y alguna foto suelta: la primera imagen y, si las redes no dejan pasar
el video, una cada tres segundos.

Es un proyecto de Node aparte: tiene su `package.json`, su `tsconfig.json` y no entra en
el build del dashboard. Comparte con él tres módulos puros: `src/lib/monitoreo/`
`protocolo.ts` (los mensajes), `firma.ts` (las órdenes firmadas) y `direccion.ts` (qué
direcciones son de la red del local).

## Cambiar algo

```bash
cd puente
npm install            # una vez
npm run tipos          # TypeScript
npm run probar         # las pruebas
npm run armar          # genera ../public/puente/puente.mjs y ../src/lib/monitoreo/programa.json
npm run verificar      # ¿lo publicado es lo que sale del código?
```

**Los dos archivos de `armar` se commitean juntos.** Con el deploy, cada puente se entera
en su próximo latido, baja el archivo, compara la huella y se actualiza solo cuando nadie
está mirando (o a los 45 minutos, si siempre hay alguien). Si la versión nueva no llega a
latir y se cae tres veces, el supervisor vuelve a la anterior y no la prueba de nuevo.

Las compus se actualizan a distinto ritmo que el panel: un mensaje nuevo se **agrega**, no
se cambia la forma de uno que existe. El latido del servidor (`latido.ts`) acepta datos de
más y de menos a propósito.

## Los archivos

| | |
|---|---|
| `principal` | los comandos: `instalar`, `correr`, `trabajar`, `estado`, `buscar`, `desinstalar` |
| `supervisor` | mantiene andando al puente, lo actualiza y vuelve atrás si la versión nueva no sirve |
| `instalar` | vincula la compu y la deja arrancando sola (tarea de Windows, LaunchAgent, systemd) |
| `puente` | junta todo: cámaras, sesiones, latido, cámaras que cambiaron de dirección |
| `senales` | Supabase Realtime: el buzón de órdenes y el canal de cada sesión |
| `espectador` · `salida` | un navegador conectado, y el video de una cámara hacia él |
| `camara` · `fuente` | una cámara y cada una de sus dos calidades (`/stream2` liviana, `/stream1` 2K) |
| `rtsp` · `h264` | el cliente RTSP y los cuadros H.264 |
| `onvif` · `giro` · `buscador` | preguntarle cosas a una cámara, girarla, encontrarla en la red |

## Probar sin cámaras

Hace falta `ffmpeg`. Una cámara simulada contesta RTSP y ONVIF como la MC210 (dos
calidades, sonido, giro, posiciones guardadas, buscador):

```bash
npm run camara -- --escena foto.jpg --host <IP de tu compu> --rtsp 554 --onvif 2020
node pruebas/camaras.mts 8 carpeta-con-fotos 1024           # ocho juntas, en 127.0.0.1:5541…
```

Con la IP de tu compu y los puertos de fábrica se comporta como una de verdad: aparece en
«Buscar las cámaras» y se carga desde la pantalla (usuario `camara`, clave `Clave123!`). Las
de `camaras.mts` usan otros puertos y sólo sirven cargadas con su puerto en la base.

Para verlas en la pantalla: con el dashboard en desarrollo, en Monitoreo → configurar →
**Test** → «Vincular una compu», corré el comando de Mac así:

```bash
HOME=/tmp/puente PUENTE_SIN_SERVICIO=1 sh -c "curl -fsSL http://localhost:3000/puente/CODIGO | sh"
C="/tmp/puente/Library/Application Support/MonacoPuente"
PUENTE_PRUEBAS=1 "$C"/node-*/node "$C/puente.mjs" correr --carpeta "$C"
```

`PUENTE_SIN_SERVICIO=1` no toca el arranque de tu compu; `PUENTE_PRUEBAS=1` permite
cámaras en 127.0.0.1; `PUENTE_CANDADO=<puerto>` deja correr dos puentes a la vez. Al
terminar, quitá las cámaras y desvinculá la compu desde la misma pantalla: la base es la
de producción.

## En la compu de un local

| | Carpeta | Cómo arranca |
|---|---|---|
| Windows | `C:\ProgramData\MonacoPuente` | tarea programada «Monaco Puente» |
| Mac | `~/Library/Application Support/MonacoPuente` | LaunchAgent `com.monaco.puente` |
| Linux | `/opt/monaco-puente` | servicio `monaco-puente` |

Adentro está `puente.log` (dice qué cámara se cortó y por qué), el Node portátil y
`config.json` con el secreto de ese puente. En Windows, como administrador:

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
