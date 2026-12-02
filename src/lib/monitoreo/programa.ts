import 'server-only'
import programa from './programa.json'

// La versión del puente que se publicó con ESTE deploy. El archivo
// (public/puente/puente.mjs) y esta ficha salen juntos de puente/armar.mjs.

export const PROGRAMA_PUENTE: { version: string; sha256: string; bytes: number; ruta: string } = programa

/** La página que corre en una tablet (public/puente/tablet.html). Cuando cambia, se recarga sola. */
export const PROGRAMA_TABLET = { version: programa.tablet, sha256: '', ruta: '/puente/tablet.html' }

/** Una tablet corre la página; todo lo demás, el programa. */
export const programaPara = (plataforma: string) => (plataforma.startsWith('android') ? PROGRAMA_TABLET : PROGRAMA_PUENTE)

/** El Node que se instala en las compus de los locales, con las huellas de nodejs.org. */
export const NODE_PUENTE = {
  version: 'v24.22.3',
  huellas: {
    'win-x64': 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f',
    'win-arm64': 'b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14',
    'darwin-arm64': 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
    'darwin-x64': '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7',
    'linux-arm64': '261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8',
    'linux-x64': '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2',
  },
} as const
