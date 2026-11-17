/**
 * The base path the release site is published at. `vite.config.ts` builds the
 * bundle on top of it, the router mounts under it, and the few links that must
 * bypass the router read it from here. Kept free of build inputs, since the
 * config reads it before Vite runs.
 */
export const productionBase = '/vibe/'
