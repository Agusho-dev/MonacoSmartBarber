import 'server-only'
import { getClientIP, rateLimit } from '@/lib/rate-limit'

export const RateLimitMonitoreo = {
  /** Adivinar un código: 31^8 combinaciones, 30 minutos y 12 intentos cada 10 por IP. */
  vincular: async (): Promise<boolean> => (await rateLimit('monitoreo_vincular', await getClientIP(), { limit: 12, window: 600 })).allowed,
}
