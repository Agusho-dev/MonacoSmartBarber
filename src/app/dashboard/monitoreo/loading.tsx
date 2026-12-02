import { Skeleton } from '@/components/ui/skeleton'

// Monitoreo: cuatro locales con sus dos cámaras, en el lugar donde van a aparecer.
export default function MonitoreoLoading() {
  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-background">
      <div className="flex h-11 shrink-0 items-center gap-3 px-3 lg:h-15 lg:px-6">
        <Skeleton className="hidden h-9 w-96 rounded-lg lg:block" />
        <Skeleton className="h-4 w-36 rounded" />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 content-start gap-3.5 px-3 lg:grid-cols-2 lg:gap-7 lg:px-6">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i}>
            <div className="flex h-8.5 items-center justify-between">
              <Skeleton className="h-4 w-24 rounded" />
              <Skeleton className="h-3.5 w-28 rounded" />
            </div>
            <div className="grid grid-cols-2 gap-1.5 lg:gap-2">
              <Skeleton className="aspect-video rounded-[10px]" />
              <Skeleton className="aspect-video rounded-[10px]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
