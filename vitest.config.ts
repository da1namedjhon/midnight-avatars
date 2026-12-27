/** The tests of the page, which run in a made-up browser. Those of the server are programs of their own, see `tests/app/run-all.mjs`. */

import { defineConfig } from 'vitest/config'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['tests/page/**/*.spec.{ts,tsx}'],
    pool: 'forks',
    // Newer versions of Node have a storage of their own that would hide the one of the made-up browser.
    execArgv: process.allowedNodeEnvironmentFlags.has('--webstorage') ? ['--no-webstorage'] : [],
  },
})
