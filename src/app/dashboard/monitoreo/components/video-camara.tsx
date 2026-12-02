'use client'

import { useEffect, useRef, useState } from 'react'
import type { ConexionLocal } from '@/lib/monitoreo/visor/conexion'
import { cn } from '@/lib/utils'
import { useDeAFotos, useEstadoConexion, useVistaCamara } from './hooks'

interface Props {
  conexion: ConexionLocal | null
  camaraId: string
  className?: string
  /** `cubrir` llena el marco; `entera` nunca recorta la imagen. */
  ajuste?: 'cubrir' | 'entera'
  /** De dónde sacar la primera imagen (otro <video> de la misma cámara que ya está andando). */
  arrancarDe?: () => HTMLVideoElement | HTMLCanvasElement | null
  alMontar?: (v: HTMLVideoElement | null) => void
}

/**
 * Una cámara en un <video>, sin parpadeos. Debajo hay un <canvas> con la última
 * imagen: cubre el instante en que cambia la conexión y, si la red no deja pasar
 * el video, es donde se dibujan las fotos de respaldo.
 */
export function VideoCamara({ conexion, camaraId, className, ajuste = 'cubrir', arrancarDe, alMontar }: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const lienzo = useRef<HTMLCanvasElement>(null)
  // El stream cambia de objeto sólo cuando se arma otra conexión, y eso siempre
  // viene con un cambio de estado, que es a lo que está suscripto.
  const estado = useEstadoConexion(conexion)
  const vista = useVistaCamara(conexion, camaraId)
  const deAFotos = useDeAFotos(conexion)
  const stream = estado ? (conexion?.stream(camaraId) ?? null) : null
  const [listoDe, setListoDe] = useState<MediaStream | null>(null)
  const listo = stream !== null && listoDe === stream
  const foto = vista?.foto ?? 0

  // La primera imagen, prestada del mural: agrandar no pasa por negro.
  const prestada = useRef(arrancarDe)
  useEffect(() => {
    const origen = prestada.current?.()
    if (origen) copiar(origen, lienzo.current)
  }, [])

  useEffect(() => {
    const v = video.current
    alMontar?.(v)
    return () => alMontar?.(null)
  }, [alMontar])

  useEffect(() => {
    const v = video.current
    if (!v || !stream) return
    if (v.srcObject !== stream) {
      copiar(v, lienzo.current)
      v.srcObject = stream
    }
    // El aviso del primer cuadro se pide siempre: el efecto puede volver a correr
    // con el mismo stream (y si no, el video andaría sin mostrarse nunca).
    let vivo = true
    const hay = () => {
      if (!vivo) return
      setListoDe(stream)
      conexion?.huboImagen(camaraId, v.videoWidth, v.videoHeight)
    }
    // El primer cuadro dibujado de verdad, no «hay datos».
    if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback(hay)
    else (v as HTMLVideoElement).addEventListener('loadeddata', hay, { once: true })
    const cambioTamano = () => conexion?.huboImagen(camaraId, v.videoWidth, v.videoHeight)
    v.addEventListener('resize', cambioTamano)
    v.play().catch(() => {})
    return () => {
      vivo = false
      v.removeEventListener('resize', cambioTamano)
    }
  }, [stream, conexion, camaraId])

  useEffect(() => {
    const f = foto ? conexion?.fotoDe(camaraId) : null
    if (f) copiar(f, lienzo.current)
  }, [foto, conexion, camaraId])

  const encaje = ajuste === 'cubrir' ? 'object-cover' : 'object-contain'
  return (
    <div className={cn('absolute inset-0', className)}>
      <canvas ref={lienzo} aria-hidden className={cn('absolute inset-0 size-full', encaje)} />
      <video
        ref={video}
        muted
        playsInline
        autoPlay
        disablePictureInPicture
        tabIndex={-1}
        aria-hidden
        className={cn('absolute inset-0 size-full', encaje, listo && !deAFotos ? 'opacity-100' : 'opacity-0')}
      />
    </div>
  )
}

function copiar(origen: HTMLVideoElement | HTMLCanvasElement | ImageBitmap, c: HTMLCanvasElement | null): void {
  if (!c) return
  const [w, h] = origen instanceof HTMLVideoElement ? [origen.videoWidth, origen.videoHeight] : [origen.width, origen.height]
  if (!w || !h) return
  c.width = w
  c.height = h
  try {
    c.getContext('2d')?.drawImage(origen, 0, 0)
  } catch {
    // Un video a medio cargar: queda lo que había.
  }
}
