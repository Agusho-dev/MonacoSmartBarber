// Monitoreo: ¿esta dirección es de la red del local? Módulo puro, lo usan el
// servidor (al cargar una cámara) y el puente (antes de conectarse).
//
// Una cámara vive en la red privada. Sin este límite, quien administra cámaras
// podría usar la compu del local para llegar a cualquier máquina de internet.

export function esDireccionDelLocal(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (m) {
    const [a, b, c, d] = m.slice(1).map(Number)
    if ([a, b, c, d].some((n) => n > 255) || d === 255 || d === 0) return false
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
  }
  // El nombre que le da la red del local (camara-entrada.local).
  return /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.(local|lan|home)$/i.test(host)
}
