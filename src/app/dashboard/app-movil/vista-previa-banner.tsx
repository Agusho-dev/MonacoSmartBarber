'use client'

// Cómo se ve un banner en la app de clientes. Copia las medidas y los degradés
// de Monaco-mobile: `_BillboardCard` (home_screen.dart: 260×180, radio 22,
// título de 2 renglones y subtítulo de 2) y `_BillboardPage` + `_CaptionCard`
// (billboard_screen.dart: la foto a pantalla completa con la leyenda en vidrio
// abajo). Si cambian allá, cambian acá: es lo que le permite a quien carga la
// foto ver el recorte antes de publicar.

import { ArrowRight, ChevronLeft, Megaphone } from 'lucide-react'
import { cn } from '@/lib/utils'

/** `MonacoColors.deepBlue`: el color que usa la app cuando el banner no trae uno. */
export const COLOR_POR_DEFECTO = '#1E3A8A'

interface Props {
  titulo: string
  subtitulo: string
  imagenUrl: string | null
  color: string | null
  conDestino: boolean
}

function Foto({ url }: { url: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" className="absolute inset-0 size-full object-cover" draggable={false} />
}

/** La tarjeta del carrusel «Cartelera» del Inicio, en su tamaño real. */
export function BannerEnElInicio({ titulo, subtitulo, imagenUrl, className }: Omit<Props, 'color' | 'conDestino'> & { className?: string }) {
  return (
    <div
      className={cn(
        'relative h-[180px] w-[260px] shrink-0 overflow-hidden rounded-[22px] border border-white/10 bg-[#141414]',
        className,
      )}
    >
      {imagenUrl && <Foto url={imagenUrl} />}
      <div className="absolute inset-0 bg-[linear-gradient(to_bottom,transparent_40%,rgba(0,0,0,0.65)_100%)]" />
      <div className="absolute inset-0 flex flex-col justify-end p-4">
        <p className="line-clamp-2 break-words text-base font-extrabold leading-tight tracking-[-0.2px] text-white [text-shadow:0_1px_4px_rgba(0,0,0,0.54)]">
          {titulo || <span className="text-white/40">Título del banner</span>}
        </p>
        {subtitulo && (
          <p className="mt-1 line-clamp-2 break-words text-[12.5px] font-medium leading-snug text-white/85 [text-shadow:0_1px_3px_rgba(0,0,0,0.45)]">
            {subtitulo}
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * La tarjeta del Inicio en el editor: a tamaño real desde `sm`; en el celular,
 * al 75 %, para que entre al lado de la pantalla completa y la vista previa
 * siga a la vista mientras se escribe el título.
 */
export function BannerEnElInicioAdaptable(props: Omit<Props, 'color' | 'conDestino'>) {
  return (
    <div className="relative h-[135px] w-[195px] shrink-0 sm:h-[180px] sm:w-[260px]">
      <div className="absolute left-0 top-0 origin-top-left scale-75 sm:scale-100">
        <BannerEnElInicio {...props} />
      </div>
    </div>
  )
}

/**
 * La pantalla `/billboard` de un iPhone de 393×852 pt, achicada (30 % en el
 * celular, 45 % desde `sm`). Se dibuja en puntos reales y se escala entera, así
 * los textos cortan donde cortan en el teléfono.
 */
export function BannerAPantallaCompleta({ titulo, subtitulo, imagenUrl, color, conDestino, className }: Props & { className?: string }) {
  const tinte = color ?? COLOR_POR_DEFECTO
  return (
    <div
      className={cn(
        'relative h-[256px] w-[118px] shrink-0 overflow-hidden rounded-[16px] border border-white/10 bg-[#0A0A0A] sm:h-[383px] sm:w-[177px] sm:rounded-[22px]',
        className,
      )}
      aria-hidden
    >
      <div className="absolute left-0 top-0 h-[852px] w-[393px] origin-top-left scale-[0.3] sm:scale-[0.45]">
        {imagenUrl ? (
          <Foto url={imagenUrl} />
        ) : (
          <div
            className="absolute inset-0 flex items-center justify-center"
            style={{ background: `linear-gradient(135deg, ${tinte}8c, #0A0A0A)` }}
          >
            <Megaphone className="size-24 text-white/20" />
          </div>
        )}
        <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.45)_0%,transparent_30%,rgba(0,0,0,0.35)_60%,rgba(0,0,0,0.88)_100%)]" />

        {/* Barra de arriba de la app */}
        <div className="absolute inset-x-0 top-0 flex items-center gap-2 px-4 pt-[62px] text-white">
          <ChevronLeft className="size-7" />
          <span className="text-lg font-bold">Cartelera</span>
        </div>

        {/* Leyenda en vidrio */}
        <div className="absolute inset-x-5 bottom-[58px] rounded-[24px] border border-white/15 bg-white/10 px-[18px] py-4 backdrop-blur-xl">
          <span className="inline-flex rounded-full bg-[#22C55E]/20 px-2.5 py-1 text-[11px] font-bold tracking-wide text-[#22C55E]">
            NOVEDAD
          </span>
          <p className="mt-3 line-clamp-3 break-words text-2xl font-black leading-[1.1] tracking-[-0.6px] text-white">
            {titulo || <span className="text-white/40">Título del banner</span>}
          </p>
          {subtitulo && (
            <p className="mt-2 line-clamp-4 break-words text-sm font-medium leading-[1.4] text-white/70">{subtitulo}</p>
          )}
          {conDestino && (
            <span className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-[18px] py-3 text-sm font-extrabold text-white">
              Ver más <ArrowRight className="size-[17px]" />
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
