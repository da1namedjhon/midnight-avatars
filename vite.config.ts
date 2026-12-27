/**
 * How the page is made: everything in `page/` becomes a few files in `dist/page/` that load nothing from any other site.
 * `npm run build` uses this, and so does the app when it starts and the page has changed (`server/app/page-build.ts`).
 */

import { fileURLToPath } from 'node:url'
import type { UserConfig } from 'vite'

export default {
  root: fileURLToPath(new URL('page', import.meta.url)),
  publicDir: false,
  logLevel: 'warn',
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: fileURLToPath(new URL('dist/page', import.meta.url)),
    emptyOutDir: true,
    target: 'es2024',
    // One file: it comes from this PC, so there is nothing to be gained by parts. The font alone is over the usual size.
    chunkSizeWarningLimit: 4000,
  },
} satisfies UserConfig
