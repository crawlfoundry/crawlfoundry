import { Worker } from 'node:worker_threads'
import { type SiteImport, exportBytes } from '@crawlfoundry/contracts/audit'
import { ExportAnalysis } from '@crawlfoundry/contracts/evidence'
import { Fault } from './access.ts'

let parsing = 0
// Contain deeply nested or expensive input outside the request event loop.
// The parser needs no service credentials. Never forward the process environment.
export async function analyzeExport(domain: string, input: SiteImport) {
  // Two parses at a time. A third waits briefly and sends again.
  if (parsing >= 2) throw new Fault('rate_limited', { retryAfter: 5 })
  const url = new URL(
    import.meta.url.endsWith('.ts') ? './analyze-export.ts' : './analyze-export.mjs',
    import.meta.url,
  )
  const parser = new Worker(url, {
    workerData: { domain, input },
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 4 },
  })
  parsing++
  const output = Promise.withResolvers<unknown>()
  const timeout = setTimeout(() => output.reject(new Fault('too_large')), 10000)
  try {
    parser.once('message', (raw: unknown) => output.resolve(raw))
    parser.once('error', () => output.reject(new Fault('invalid_request')))
    parser.once('exit', () => output.reject(new Fault('unavailable')))
    const result = ExportAnalysis.safeParse(await output.promise)
    if (!result.success || Buffer.byteLength(JSON.stringify(result.data)) > exportBytes * 0.8)
      throw new Fault('too_large')
    return result.data
  } finally {
    clearTimeout(timeout)
    await parser.terminate()
    parsing--
  }
}
