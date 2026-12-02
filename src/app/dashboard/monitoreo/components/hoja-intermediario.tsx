'use client'

// El intermediario (TURN), para ver en video desde redes que no dejan pasar la
// conexión directa, como algunos 4G. Sin él Monitoreo anda igual: en esas redes
// muestra fotos cada tres segundos.

import { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { guardarIntermediario, quitarIntermediario } from '@/lib/actions/monitoreo'

export function DialogoIntermediario({ abierto, puesto, alCerrar, alCambiar }: { abierto: boolean; puesto: boolean; alCerrar: () => void; alCambiar: () => void }) {
  const [keyId, setKeyId] = useState('')
  const [token, setToken] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const correr = async (f: () => Promise<{ ok: true } | { ok: false; error: string }>, listo: string) => {
    setOcupado(true)
    setError(null)
    try {
      const r = await f()
      if (!r.ok) return setError(r.error)
      toast.success(listo)
      setKeyId('')
      setToken('')
      alCambiar()
      alCerrar()
    } catch {
      setError('No pudimos guardar. Probá de nuevo.')
    } finally {
      setOcupado(false)
    }
  }

  return (
    <Dialog open={abierto} onOpenChange={(a) => !a && alCerrar()}>
      <DialogContent>
        <DialogHeader className="text-left">
          <DialogTitle>Ver en video desde cualquier red</DialogTitle>
          <DialogDescription className="leading-relaxed text-pretty">
            El video viaja directo del local a tu pantalla. Algunas redes de celular no lo dejan pasar, y ahí se ven fotos cada tres segundos. Con un intermediario de Cloudflare se ve en video también en esas. Los primeros 1.000 GB de cada mes son gratis.
          </DialogDescription>
        </DialogHeader>
        {puesto ? (
          <div className="flex flex-col items-start gap-4 text-sm">
            <p>El intermediario está puesto. Se usa sólo cuando hace falta.</p>
            <Button variant="outline" disabled={ocupado} onClick={() => correr(quitarIntermediario, 'Se quitó el intermediario.')}>
              {ocupado && <Loader2 className="animate-spin" />} Quitarlo
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              void correr(() => guardarIntermediario({ keyId, token }), 'Listo: ahora se ve en video desde cualquier red.')
            }}
          >
            <p className="text-sm leading-relaxed text-pretty">
              En tu cuenta de Cloudflare entrá a Realtime → TURN Server, creá una clave y copiá los dos datos. El segundo se muestra una sola vez.{' '}
              <a href="https://dash.cloudflare.com/?to=/:account/realtime/turn" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
                Abrir Cloudflare <ExternalLink className="size-3" aria-hidden />
              </a>
            </p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="turn-id">Turn Token ID</Label>
              <Input id="turn-id" value={keyId} onChange={(e) => setKeyId(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono text-[13px]" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="turn-token">API Token</Label>
              <Input id="turn-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" className="font-mono text-[13px]" />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
            )}
            <Button type="submit" className="self-start" disabled={ocupado || !keyId.trim() || !token.trim()}>
              {ocupado && <Loader2 className="animate-spin" />} Probar y guardar
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
