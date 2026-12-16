import type { AuditSummary } from '@crawlfoundry/contracts/audit'

// An older network audit can outlive the configured origin. Keep its label
// neutral when the workspace has returned to local HTML imports.
export function auditSourceLabel(
  source: AuditSummary['source'],
  origin: string | null,
  publicHttps = false,
  renderFallback = false,
) {
  if (renderFallback) return 'renderFallbackSource' as const
  if (source !== 'http') return `${source}Source` as const
  if (publicHttps) return 'faPublic'
  if (origin?.startsWith('https://')) return 'httpsSource'
  return origin?.startsWith('http://') ? 'faHttp' : 'httpSource'
}

// A result saved before a worker stopped differs from a deliberately limited
// crawl. Both remain partial and neither may be read as the whole site.
export function coverageLabel(run: Pick<AuditSummary, 'coverage' | 'interrupted'>) {
  if (run.coverage !== 'partial') return null
  return run.interrupted ? ('auInterrupted' as const) : ('partial' as const)
}
