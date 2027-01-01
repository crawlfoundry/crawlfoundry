import { fileURLToPath } from 'node:url'
import { type SiteImport, exportBytes } from '@crawlfoundry/contracts/audit'
import { ExportAnalysis } from '@crawlfoundry/contracts/evidence'
import { Fault } from './fault.ts'
import { fileProcess, type FileScope } from './file-process.ts'

export async function analyzeExport(domain: string, input: SiteImport, scope: FileScope) {
  const url = new URL(
    import.meta.url.endsWith('.ts') ? './analyze-export.ts' : './analyze-export.mjs',
    import.meta.url,
  )
  const bytes = () => Buffer.from(JSON.stringify({ domain, input }))
  const output = await fileProcess([fileURLToPath(url)], bytes, exportBytes * 0.8, {
    timeoutMs: 10_000,
    scope,
    html: true,
  })
  let raw: unknown
  try {
    raw = JSON.parse(output)
  } catch {
    throw new Fault('unavailable')
  }
  const result = ExportAnalysis.safeParse(raw)
  if (!result.success || Buffer.byteLength(JSON.stringify(result.data)) > exportBytes * 0.8)
    throw new Fault('too_large')
  return result.data
}
