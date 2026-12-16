import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'

/**
 * Subida de imágenes al bucket público `branding`: fotos de los premios, de las
 * campañas push y de la cartelera de la app.
 *
 * El bucket no tiene policies de escritura desde la mig 205 (las tenía para
 * cualquier `authenticated`, sin org: un cliente de la app podía pisar las fotos
 * de los premios), así que sube el service role y SIEMPRE por acá, después de
 * que la server action validó la sesión, la org y el permiso. El browser achica
 * la imagen antes de mandarla (`compressToWebP`); acá se valida igual el tipo y
 * el peso, porque la action se puede llamar sin pasar por la pantalla.
 */

export const MAX_BYTES_IMAGEN = 5 * 1024 * 1024
const MIMES_IMAGEN = ['image/jpeg', 'image/png', 'image/webp']

/** Carpeta de primer nivel dentro del bucket; adentro va siempre la org. */
export type CarpetaBranding = 'rewards' | 'push' | 'cartelera'

export async function subirImagenBranding(
  formData: FormData,
  carpeta: CarpetaBranding,
  orgId: string,
  contexto: string,
): Promise<{ url: string } | { error: string }> {
  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) return { error: 'No llegó ninguna imagen' }
  if (file.size > MAX_BYTES_IMAGEN) return { error: 'La imagen pesa más de 5 MB. Probá con una más liviana.' }
  const tipo = (file.type || '').toLowerCase()
  if (!MIMES_IMAGEN.includes(tipo)) {
    return {
      error: tipo.includes('heic') || tipo.includes('heif')
        ? 'Ese formato (HEIC de iPhone) no se puede subir. Exportala como JPG.'
        : 'La imagen tiene que ser JPG, PNG o WEBP.',
    }
  }

  const supabase = createAdminClient()
  const ext = tipo.split('/')[1]?.replace('jpeg', 'jpg') ?? 'jpg'
  const path = `${carpeta}/${orgId}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage
    .from('branding')
    .upload(path, await file.arrayBuffer(), { contentType: tipo, cacheControl: '31536000', upsert: false })
  if (error) {
    console.error(`[${contexto}] storage:`, error.message)
    return { error: 'No pudimos subir la imagen: ' + error.message }
  }
  const { data } = supabase.storage.from('branding').getPublicUrl(path)
  return { url: data.publicUrl }
}
