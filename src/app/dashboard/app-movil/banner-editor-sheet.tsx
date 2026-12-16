'use client'

// Editor lateral de un banner de la cartelera: foto, textos, a dónde lleva y
// cuándo se ve, con la vista previa de los dos lugares donde lo muestra la app.

import { useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { ImagePlus, Loader2, Trash2, Upload } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { guardarBanner, subirImagenBanner } from '@/lib/actions/cartelera'
import { compressToWebP } from '@/lib/image-utils'
import {
  LIMITE_SUBTITULO,
  LIMITE_TITULO,
  PANTALLAS_DE_LA_APP,
  fechaLocalDe,
  type BannerCartelera,
  type BannerInput,
  type TipoDeDestino,
} from '@/lib/app-movil/cartelera'
import { BannerAPantallaCompleta, BannerEnElInicioAdaptable, COLOR_POR_DEFECTO } from './vista-previa-banner'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** null = banner nuevo. El padre remonta el sheet por banner (`key`). */
  banner: BannerCartelera | null
  sucursales: { id: string; name: string }[]
  timezone: string
  onSaved: (banner: BannerCartelera) => void
}

type TipoElegido = 'ninguno' | TipoDeDestino

interface Form {
  titulo: string
  subtitulo: string
  imagenUrl: string
  color: string
  activo: boolean
  desde: string
  hasta: string
  tipo: TipoElegido
  pantalla: string
  sucursal: string
  web: string
}

function aForm(b: BannerCartelera | null, tz: string): Form {
  const tipo: TipoElegido =
    b?.link_type === 'route' || b?.link_type === 'branch' || b?.link_type === 'url' ? b.link_type : 'ninguno'
  const valor = b?.link_value?.trim() ?? ''
  return {
    titulo: b?.title ?? '',
    subtitulo: b?.subtitle ?? '',
    imagenUrl: b?.image_url ?? '',
    color: b?.bg_color && /^#[0-9a-fA-F]{6}$/.test(b.bg_color) ? b.bg_color : COLOR_POR_DEFECTO,
    activo: b?.is_active ?? true,
    desde: b?.starts_at ? fechaLocalDe(b.starts_at, tz) : '',
    hasta: b?.ends_at ? fechaLocalDe(b.ends_at, tz) : '',
    tipo,
    pantalla: tipo === 'route' ? valor : '',
    sucursal: tipo === 'branch' ? valor : '',
    web: tipo === 'url' ? valor : '',
  }
}

/** Con el tipo elegido y el valor vacío, el botón de guardar queda apagado. */
function destinoDe(f: Form): BannerInput['destino'] {
  if (f.tipo === 'route') return { tipo: 'route', valor: f.pantalla }
  if (f.tipo === 'branch') return { tipo: 'branch', valor: f.sucursal }
  if (f.tipo === 'url') return { tipo: 'url', valor: f.web.trim() }
  return null
}

function Contador({ valor, limite }: { valor: string; limite: number }) {
  const n = valor.length
  return (
    <span className={cn('text-[11px] tabular-nums', n > limite * 0.9 ? 'text-amber-400' : 'text-muted-foreground')}>
      {n}/{limite}
    </span>
  )
}

export function BannerEditorSheet({ open, onOpenChange, banner, sucursales, timezone, onSaved }: Props) {
  const [form, setForm] = useState<Form>(() => aForm(banner, timezone))
  const [guardando, startSave] = useTransition()
  const [subiendo, setSubiendo] = useState(false)
  const [arrastrando, setArrastrando] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm(f => ({ ...f, [k]: v }))
  const imagen = form.imagenUrl.trim() || null
  const destino = destinoDe(form)
  const destinoCompleto = !destino || destino.valor.length > 0

  // Una pantalla de la lista que ya no existe en la app (o un valor viejo
  // tipeado a mano) se muestra como opción propia para que no se pierda en
  // silencio al abrir el editor.
  const pantallaDesconocida =
    form.tipo === 'route' && form.pantalla && !PANTALLAS_DE_LA_APP.some(p => p.ruta === form.pantalla)
      ? form.pantalla
      : null
  const sucursalDesconocida =
    form.tipo === 'branch' && form.sucursal && !sucursales.some(s => s.id === form.sucursal) ? form.sucursal : null

  async function subir(file: File) {
    if (!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name)) {
      toast.error('Eso no es una imagen. Usá una foto JPG, PNG o WEBP.')
      return
    }
    setSubiendo(true)
    try {
      // Se achica en el browser (como los premios y las campañas): una foto de
      // iPhone pesa 3–10 MB y Next corta la llamada a la action por arriba de
      // 8 MB sin ningún aviso. 1800 px del lado largo alcanzan para la
      // cartelera a pantalla completa, que es donde la foto se ve más grande.
      const { blob, contentType } = await compressToWebP(file, 1800, 0.82)
      if (blob.size > 5 * 1024 * 1024) {
        toast.error('La imagen pesa más de 5 MB. Probá con una más liviana.')
        return
      }
      const fd = new FormData()
      const ext = contentType.includes('png') ? 'png' : contentType.includes('jpeg') ? 'jpg' : 'webp'
      fd.append('file', new File([blob], `banner.${ext}`, { type: contentType }))
      const r = await subirImagenBanner(fd)
      if ('error' in r) {
        toast.error(r.error)
        return
      }
      set('imagenUrl', r.url)
      toast.success('Foto subida')
    } catch (e) {
      console.error('[cartelera] subir foto', e)
      toast.error('No pudimos subir la foto: ' + (e instanceof Error ? e.message : 'probá con una más liviana'))
    } finally {
      setSubiendo(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function guardar() {
    const input: BannerInput = {
      id: banner?.id,
      titulo: form.titulo,
      subtitulo: form.subtitulo,
      imagenUrl: imagen,
      // El color sólo se usa sin foto; con foto se guarda igual por si la sacan.
      color: form.color,
      activo: form.activo,
      desde: form.desde || null,
      hasta: form.hasta || null,
      destino,
    }
    startSave(async () => {
      const r = await guardarBanner(input)
      if ('error' in r) {
        toast.error(r.error)
        return
      }
      toast.success(banner ? 'Banner actualizado' : form.activo ? 'Banner publicado' : 'Banner guardado sin publicar')
      onSaved(r.data)
      onOpenChange(false)
    })
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-3xl">
        <SheetHeader className="border-b border-border px-6 py-4">
          <SheetTitle className="flex items-center gap-2">
            <ImagePlus className="size-4 text-muted-foreground" />
            {banner ? 'Editar banner' : 'Nuevo banner'}
          </SheetTitle>
          <SheetDescription>
            Se ve en el inicio de la app, debajo de los premios, y a pantalla completa al tocar la cartelera. Lo ven todos los clientes.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 px-6 py-5">
          {/* Vista previa + foto */}
          <section
            className={cn(
              'space-y-3 rounded-2xl border border-dashed p-4 transition-colors',
              arrastrando ? 'border-primary bg-primary/5' : 'border-white/10 bg-white/[0.02]',
            )}
            onDragOver={e => {
              if (!e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              setArrastrando(true)
            }}
            onDragLeave={() => setArrastrando(false)}
            onDrop={e => {
              e.preventDefault()
              setArrastrando(false)
              const f = e.dataTransfer.files?.[0]
              if (f) void subir(f)
            }}
          >
            <div className="flex items-end justify-center gap-3 sm:justify-start sm:gap-4">
              <figure className="space-y-1.5">
                <div className="relative">
                  <BannerEnElInicioAdaptable titulo={form.titulo.trim()} subtitulo={form.subtitulo.trim()} imagenUrl={imagen} />
                  {subiendo && (
                    <div className="absolute inset-0 flex items-center justify-center rounded-[16px] bg-black/60 sm:rounded-[22px]">
                      <Loader2 className="size-5 animate-spin" />
                    </div>
                  )}
                </div>
                <figcaption className="text-[11px] text-muted-foreground">En el inicio</figcaption>
              </figure>
              <figure className="space-y-1.5">
                <BannerAPantallaCompleta
                  titulo={form.titulo.trim()}
                  subtitulo={form.subtitulo.trim()}
                  imagenUrl={imagen}
                  color={form.color}
                  conDestino={destino !== null && destino.valor.length > 0}
                />
                <figcaption className="text-[11px] text-muted-foreground">Al tocar la cartelera</figcaption>
              </figure>
            </div>

            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void subir(f)
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={subiendo} onClick={() => fileRef.current?.click()}>
                {subiendo ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
                {imagen ? 'Cambiar foto' : 'Subir foto'}
              </Button>
              {imagen && (
                <Button type="button" variant="ghost" size="sm" disabled={subiendo} onClick={() => set('imagenUrl', '')}>
                  <Trash2 className="size-3.5" /> Quitar
                </Button>
              )}
              <span className="text-[11px] text-muted-foreground">o arrastrala acá</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              JPG, PNG o WEBP. La misma foto se recorta apaisada en el inicio y vertical a pantalla completa: dejá lo importante en el
              centro. El título y el subtítulo los escribe la app encima, así que no hace falta ponerlos en la foto (se cortarían).
            </p>
          </section>

          {/* Textos */}
          <section className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="bn-titulo" className="text-xs">Título</Label>
                <Contador valor={form.titulo} limite={LIMITE_TITULO} />
              </div>
              <Input
                id="bn-titulo"
                value={form.titulo}
                maxLength={LIMITE_TITULO}
                onChange={e => set('titulo', e.target.value)}
                placeholder="2x1 en cortes los martes"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="bn-subtitulo" className="text-xs">Subtítulo <span className="text-muted-foreground">(opcional)</span></Label>
                <Contador valor={form.subtitulo} limite={LIMITE_SUBTITULO} />
              </div>
              <Textarea
                id="bn-subtitulo"
                rows={2}
                value={form.subtitulo}
                maxLength={LIMITE_SUBTITULO}
                onChange={e => set('subtitulo', e.target.value)}
                placeholder="Vení con un amigo y el segundo corte es gratis."
                className="text-sm"
              />
            </div>
          </section>

          {/* Destino */}
          <section className="space-y-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
            <div className="space-y-1">
              <Label className="text-xs">Al tocarlo</Label>
              <Select value={form.tipo} onValueChange={v => set('tipo', v as TipoElegido)}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ninguno">No lleva a ningún lado</SelectItem>
                  <SelectItem value="route">Abre una pantalla de la app</SelectItem>
                  <SelectItem value="branch">Abre una sucursal</SelectItem>
                  <SelectItem value="url">Abre una página web</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.tipo === 'route' && (
              <div className="space-y-1">
                <Label className="text-xs">Pantalla</Label>
                <Select value={form.pantalla} onValueChange={v => set('pantalla', v)}>
                  <SelectTrigger className="w-full"><SelectValue placeholder="Elegí una pantalla" /></SelectTrigger>
                  <SelectContent>
                    {pantallaDesconocida && (
                      <SelectItem value={pantallaDesconocida}>{pantallaDesconocida} (la app no la reconoce)</SelectItem>
                    )}
                    {PANTALLAS_DE_LA_APP.map(p => (
                      <SelectItem key={p.ruta} value={p.ruta}>{p.etiqueta}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  A quien todavía no tiene cuenta, las pantallas personales (puntos, turnos, perfil) lo dejan en el inicio.
                </p>
              </div>
            )}

            {form.tipo === 'branch' && (
              <div className="space-y-1">
                <Label className="text-xs">Sucursal</Label>
                <Select value={form.sucursal} onValueChange={v => set('sucursal', v)}>
                  <SelectTrigger className="w-full"><SelectValue placeholder="Elegí una sucursal" /></SelectTrigger>
                  <SelectContent>
                    {sucursalDesconocida && (
                      <SelectItem value={sucursalDesconocida}>Sucursal que ya no está activa</SelectItem>
                    )}
                    {sucursales.map(s => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">Abre la ficha de la sucursal, con la espera en vivo.</p>
              </div>
            )}

            {form.tipo === 'url' && (
              <div className="space-y-1">
                <Label htmlFor="bn-web" className="text-xs">Dirección</Label>
                <Input
                  id="bn-web"
                  inputMode="url"
                  value={form.web}
                  onChange={e => set('web', e.target.value)}
                  placeholder="https://www.instagram.com/monacobarber"
                />
                <p className="text-[11px] text-muted-foreground">Se abre en el navegador del teléfono.</p>
              </div>
            )}
          </section>

          {/* Vigencia y publicación */}
          <section className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="bn-desde" className="text-xs">Se ve desde</Label>
              <Input id="bn-desde" type="date" value={form.desde} onChange={e => set('desde', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bn-hasta" className="text-xs">Hasta (inclusive)</Label>
              <Input id="bn-hasta" type="date" value={form.hasta} min={form.desde || undefined} onChange={e => set('hasta', e.target.value)} />
            </div>
            <p className="text-[11px] text-muted-foreground sm:col-span-2">
              Sin fechas, se ve desde que lo publicás y hasta que lo pausás. Los días son los de la barbería.
            </p>

            <div className="space-y-1">
              <Label htmlFor="bn-color" className="text-xs">Color de fondo <span className="text-muted-foreground">(sólo sin foto)</span></Label>
              <div className="flex gap-2">
                <input
                  id="bn-color"
                  type="color"
                  value={form.color}
                  onChange={e => set('color', e.target.value)}
                  className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-1"
                />
                <Input
                  value={form.color}
                  onChange={e => set('color', e.target.value)}
                  maxLength={7}
                  className="font-mono uppercase"
                  aria-label="Color en hexadecimal"
                />
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-sm">
              <span>
                Publicado
                <span className="block text-[11px] text-muted-foreground">
                  {form.activo ? 'Se ve en la app (dentro de las fechas).' : 'Queda guardado sin mostrarse.'}
                </span>
              </span>
              <Switch checked={form.activo} onCheckedChange={v => set('activo', v)} />
            </label>
          </section>
        </div>

        <div className="sticky bottom-0 flex justify-end gap-2 border-t border-border bg-background px-6 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={guardando}>Cancelar</Button>
          <Button onClick={guardar} disabled={guardando || subiendo || !form.titulo.trim() || !destinoCompleto}>
            {guardando && <Loader2 className="size-4 animate-spin" />}
            {banner ? 'Guardar cambios' : form.activo ? 'Publicar banner' : 'Guardar banner'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}
