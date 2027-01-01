import { build, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { browserBoundary } from '../../tools/boundary.mjs'
import { displays } from './displays.mjs'
import { firstLook } from './first-look.mjs'
import { lazySchemas } from './lazy-schemas.mjs'
import { reportPage } from './report-page.mjs'
import { texts } from './texts.mjs'
const local = process.env.CF_DEVELOPER === '1'
const backend = 'http://127.0.0.1:' + (local ? '3101' : '3100')
const port = local ? 5174 : 5173

// Give the disposable previous shell its own real lazy imports.
export function buildPredecessor(outDir) {
  const output = {
    entryFileNames: 'assets/previous-[name]-[hash].js',
    chunkFileNames: 'assets/previous-[name]-[hash].js',
  }
  return build({
    root: import.meta.dirname,
    logLevel: 'error',
    build: { outDir, emptyOutDir: false, rolldownOptions: { output } },
  })
}
export default defineConfig({
  plugins: [
    react(),
    browserBoundary(),
    lazySchemas(),
    texts(),
    firstLook(),
    reportPage(),
    displays(),
    {
      name: 'starter',
      apply: 'build',
      async generateBundle() {
        const url = new URL('../external-agent/src/starter/build.mjs', import.meta.url)
        const { buildStarter } = await import(url.href)
        this.emitFile({ type: 'asset', ...(await buildStarter()) })
      },
    },
  ],
  ...(local ? { cacheDir: 'node_modules/.vite-developer' } : {}),
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Configure Zod in its own dependency before any module builds a schema.
            // Otherwise a split chunk can probe dynamic code under the browser CSP.
            {
              name: 'validation',
              priority: 30,
              test: /[\\/](?:web[\\/]src[\\/]validation\.ts$|node_modules[\\/]zod[\\/])/,
            },
            // What every page needs, as few files. Packages change less often than the app.
            { name: 'vendor', priority: 20, tags: ['$initial'], test: /[\\/]node_modules[\\/]/ },
            { name: 'start', priority: 10, tags: ['$initial'] },
            // Small modules most screens share come in one file instead of a dozen.
            { name: 'common', minShareCount: 5, maxModuleSize: 8000 },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.agent-work/**', '**/.local/**'] },
    strictPort: true,
    proxy: {
      '^/((api|mcp|health)(/|$)|starter-)': {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (req) => {
            if (req.getHeader('origin') === 'http://127.0.0.1:' + port) req.setHeader('origin', backend)
          })
        },
      },
    },
  },
})
