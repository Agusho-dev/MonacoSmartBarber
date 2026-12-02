// La pone `armar.mjs` al empaquetar. Corriendo desde el código, es 'desarrollo'.
declare const __VERSION_PUENTE__: string | undefined

export const VERSION: string = typeof __VERSION_PUENTE__ === 'string' ? __VERSION_PUENTE__ : 'desarrollo'
