import { build, defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { browserBoundary } from '../../tools/boundary.mjs'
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
  plugins: [react(), browserBoundary()],
  ...(local ? { cacheDir: 'node_modules/.vite-developer' } : {}),
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
            { name: 'messages', test: /[\\/]web[\\/]src[\\/](?:[\w-]+-)?messages\.ts$/ },
            // Configure Zod in its own dependency before constructing any contract.
            // Otherwise a split chunk can probe dynamic code under the browser CSP.
            // The priorities keep Zod out of a chunk that merely depends on it: a
            // message dictionary importing a contract once pulled both into `messages`.
            {
              name: 'validation',
              priority: 30,
              test: /[\\/](?:web[\\/]src[\\/]validation\.ts$|node_modules[\\/]zod[\\/])/,
            },
            { name: 'contracts', priority: 20, test: /[\\/]packages[\\/]contracts[\\/]src[\\/]/ },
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
      '^/(api|mcp|health)(/|$)': {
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
