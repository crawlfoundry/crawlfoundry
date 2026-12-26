import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { lazySchemas } from './lazy-schemas.mjs'
import { texts } from './texts.mjs'

const path = (to) => JSON.stringify(fileURLToPath(new URL(to, import.meta.url)).replaceAll('\\', '/'))
const entry = 'report-page-entry'
// Writes one report with its styles as text (packages/core/src/report-page.ts).
const page = {
  name: entry,
  resolveId: (id) => (id === entry ? '\0' + entry : undefined),
  load: (id) =>
    id === '\0' + entry
      ? `import { parentPort, workerData } from 'node:worker_threads'
         import styles from ${path('../../packages/ui/src/report-file.css').replace(/"$/, '?inline"')}
         import { reportDocument } from ${path('./src/report-file.tsx')}
         parentPort.postMessage(reportDocument(workerData, styles))`
      : undefined,
}

// Builds src/report-file.tsx for Node into report/page.js beside the web app. The server writes
// reports as files with it. The app never loads it and static.ts never serves it.
export function reportPage() {
  let outDir
  return {
    name: 'report-page',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    async closeBundle() {
      await build({
        configFile: false,
        root: import.meta.dirname,
        logLevel: 'error',
        publicDir: false,
        plugins: [page, react(), lazySchemas(), texts()],
        ssr: { noExternal: true },
        define: { 'process.env.NODE_ENV': '"production"' },
        build: {
          ssr: true,
          outDir: join(outDir, 'report'),
          emptyOutDir: true,
          minify: true,
          // Fonts travel inside the file.
          assetsInlineLimit: () => true,
          rolldownOptions: { input: entry, output: { entryFileNames: 'page.js', codeSplitting: false } },
        },
      })
    },
  }
}
