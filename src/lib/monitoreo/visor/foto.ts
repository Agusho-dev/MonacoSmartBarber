// Un cuadro clave H.264 suelto → una imagen. Es el respaldo de Monitoreo: el
// puente manda el último cuadro clave tal como salió de la cámara (Annex B) y acá
// se decodifica con WebCodecs, sin pedirle nada a la compu del local.

export const puedeDecodificarFotos = () => typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function'

export async function decodificarFoto(codec: string, base64: string): Promise<ImageBitmap | null> {
  if (!puedeDecodificarFotos()) return null
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    return await new Promise<ImageBitmap | null>((ok) => {
      let hecha: Promise<ImageBitmap> | null = null
      const d = new VideoDecoder({
        output: (cuadro) => {
          hecha ??= createImageBitmap(cuadro).finally(() => cuadro.close())
        },
        error: () => ok(null),
      })
      d.configure({ codec, optimizeForLatency: true })
      d.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data: bytes }))
      d.flush().then(
        () => {
          d.close()
          ok(hecha)
        },
        () => ok(null),
      )
    })
  } catch {
    return null
  }
}
