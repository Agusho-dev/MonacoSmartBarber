'use client'

// Las posiciones guardadas de una cámara que gira: un toque y va. Viven en la
// cámara, así que son las mismas para todos y para la app de Mercusys.

import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { PosicionGuardada } from '@/lib/monitoreo/protocolo'
import type { ConexionLocal, RespuestaPosiciones } from '@/lib/monitoreo/visor/conexion'
import { cn } from '@/lib/utils'

/** Se monta con `key={camaraId}`: otra cámara empieza de cero. */
export function Posiciones({ conexion, camaraId, className }: { conexion: ConexionLocal; camaraId: string; className?: string }) {
  const [lista, setLista] = useState<PosicionGuardada[] | null>(null)
  const [nombrando, setNombrando] = useState<string | null>(null)
  const [ocupada, setOcupada] = useState(false)
  const [quitando, setQuitando] = useState(false)

  useEffect(() => {
    let vivo = true
    conexion.posiciones(camaraId).then((r) => vivo && setLista(r.lista))
    return () => {
      vivo = false
    }
  }, [conexion, camaraId])

  const aplicar = async (pedido: Promise<RespuestaPosiciones>, siFalla: string) => {
    setOcupada(true)
    const r = await pedido
    setOcupada(false)
    if (r.error) toast.error(siFalla)
    else setLista(r.lista)
    return !r.error
  }

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault()
    const nombre = nombrando?.trim()
    if (!nombre) return
    if (await aplicar(conexion.guardarPosicion(camaraId, nombre), 'La cámara no guardó la posición.')) {
      setNombrando(null)
      toast.success(`Guardada: ${nombre}`)
    }
  }

  if (lista === null) return <div className={cn('h-8', className)} />
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {lista.map((p) => (
        <span key={p.id} className="relative">
          <button
            type="button"
            disabled={ocupada}
            onClick={() => (quitando ? void aplicar(conexion.olvidarPosicion(camaraId, p.id), 'La cámara no la quitó.') : conexion.irA(camaraId, p.id))}
            aria-label={quitando ? `Quitar ${p.nombre}` : `Ir a ${p.nombre}`}
            className={cn(
              'flex h-8 items-center gap-1 rounded-full border px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-50 max-lg:h-9',
              quitando ? 'border-red-400/40 text-red-300 hover:bg-red-400/10' : 'border-white/15 hover:bg-white/8',
            )}
          >
            {p.nombre}
            {quitando && <X className="size-3.5" aria-hidden />}
          </button>
        </span>
      ))}
      {nombrando === null ? (
        <>
          <button
            type="button"
            onClick={() => setNombrando('')}
            className="flex h-8 items-center gap-1 rounded-full border border-dashed border-white/20 px-3 text-[13px] text-muted-foreground outline-none transition-colors hover:border-white/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-white/70 max-lg:h-9"
          >
            <Plus className="size-3.5" aria-hidden /> Guardar vista
          </button>
          {lista.length > 0 && (
            <button type="button" onClick={() => setQuitando(!quitando)} className="h-8 rounded-md px-2 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-white/70">
              {quitando ? 'Listo' : 'Quitar'}
            </button>
          )}
        </>
      ) : (
        <form onSubmit={guardar} className="flex items-center gap-1.5">
          <Input autoFocus value={nombrando} onChange={(e) => setNombrando(e.target.value)} maxLength={30} placeholder="Sillones, Entrada…" aria-label="Nombre de la posición" className="h-8 w-40 text-[13px]" />
          <Button type="submit" size="sm" disabled={ocupada || !nombrando.trim()}>
            Guardar
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setNombrando(null)}>
            Cancelar
          </Button>
        </form>
      )}
    </div>
  )
}
