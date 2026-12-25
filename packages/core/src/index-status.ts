import type { Inspection } from '@crawlfoundry/contracts/google'
import type { IndexStatus } from '@crawlfoundry/contracts/index-monitor'

type Facts = Pick<Inspection, 'verdict' | 'coverage' | 'robots' | 'indexing' | 'fetch'>

// Google names the reason only as an English sentence, so inspections of the watch always ask in
// English. The typed fields decide first where they are exact. An unknown sentence is `other`,
// never a guess. An empty answer is no reading at all.
export function indexStatus({ verdict, coverage, robots, indexing, fetch }: Facts): IndexStatus | null {
  const text = coverage?.toLowerCase() ?? ''
  if (verdict === 'PASS' || /^(?:submitted and )?indexed\b/.test(text)) return 'indexed'
  if (!verdict && !text) return null
  if (/\bunknown to google\b/.test(text)) return 'unknown'
  if (/^crawled\b.*\bnot indexed\b/.test(text)) return 'crawled'
  if (/^discovered\b.*\bnot indexed\b/.test(text)) return 'discovered'
  if (/\bduplicate\b|\balternate page\b/.test(text)) return 'canonical'
  if (/^page with redirect\b/.test(text)) return 'redirect'
  if (
    indexing === 'BLOCKED_BY_META_TAG' ||
    indexing === 'BLOCKED_BY_HTTP_HEADER' ||
    /\bnoindex\b/.test(text)
  )
    return 'noindex'
  if (
    robots === 'DISALLOWED' ||
    indexing === 'BLOCKED_BY_ROBOTS_TXT' ||
    fetch === 'BLOCKED_ROBOTS_TXT' ||
    /\brobots\.txt\b/.test(text)
  )
    return 'robots'
  if (fetch === 'SOFT_404' || /\bsoft 404\b/.test(text)) return 'soft404'
  if (fetch === 'NOT_FOUND' || /\bnot found\b/.test(text)) return 'missing'
  if (
    (fetch && fetch !== 'SUCCESSFUL') ||
    /\bredirect error\b|\bserver error\b|\bunauthorized\b|\bforbidden\b|\b4xx\b/.test(text)
  )
    return 'fetch'
  return 'other'
}
