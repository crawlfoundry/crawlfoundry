import type { DataSnapshot } from '@crawlfoundry/contracts/evidence'
import type { ReviewCard, TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import { searchCoverage } from '@crawlfoundry/contracts/content-signals'
import { literal, suggestionPage, type Context } from './action-evidence.ts'
import type { AuditSuggestion } from './audit-suggestions.ts'
import { digest } from './digest.ts'

type Fact = ReviewCard['statement']
type Proof = ReviewCard['evidence'][number]
type Advice = Pick<ReviewCard, 'action' | 'reason' | 'steps'>
export type Candidate = { card: ReviewCard; item: TaskSuggestion | AuditSuggestion }
const recheck = { code: 'reviewRecheck' } as const

export function auditCard(item: AuditSuggestion, checkedAt: number): ReviewCard {
  const { finding, related = [] } = item
  const pages = [item, ...related]
  const statement = { code: 'reviewIssue', rule: finding.rule, pages: pages.length } as const
  const ids = pages.map((row) => row.finding.urlId)
  return {
    ref: digest(JSON.stringify([finding.auditId, related.length ? ids : finding.urlId, finding.rule])),
    pages: pages.slice(0, 5).map((row) => row.path),
    action: 'fix',
    statement,
    steps: [{ code: 'reviewFix', rule: finding.rule }, recheck],
    reason: { code: 'reviewFixWhy' },
    benefit: 'medium',
    evidence: [{ source: 'crawl', checkedAt, fact: statement }],
  }
}

function proof(f: DataSnapshot, checkedAt: number): Proof | undefined {
  switch (f.source) {
    case 'link':
      return {
        source: 'backlinks',
        checkedAt,
        fact: { code: 'reviewBroken', links: f.links, status: f.status },
      }
    case 'spam':
      return {
        source: 'backlinks',
        checkedAt,
        fact: { code: 'reviewSpam', links: f.links, domain: f.domain },
      }
    case 'gap':
      if (!f.volume) return
      return {
        source: 'competition',
        checkedAt,
        fact: { code: 'reviewGap', term: f.keyword, volume: f.volume },
      }
    case 'comparison':
    case 'answer_lab':
      return {
        source: 'content',
        checkedAt,
        fact: { code: 'reviewAnswer', question: f.question, passages: 1 },
      }
    case 'study':
      return {
        source: 'competition',
        checkedAt,
        fact: { code: 'reviewExample', rival: f.rival, examples: f.evidence.length },
      }
    case 'market':
      if (f.signal === 'authority' && f.own != null && f.average != null)
        return {
          source: 'competition',
          checkedAt,
          fact: { code: 'reviewStrength', own: f.own, average: f.average },
        }
      if (!f.position) return
      return {
        source: 'competition',
        checkedAt,
        fact: { code: 'reviewPosition', term: f.keyword, position: f.position },
      }
    case 'ranking':
      if (!f.position) return
      return {
        source: 'rankings',
        checkedAt,
        fact: { code: 'reviewPosition', term: f.keyword, position: f.position },
      }
  }
}

function advice(f: DataSnapshot, loss: boolean, targetPage?: string): Advice {
  switch (f.source) {
    case 'link':
      return {
        action: 'redirect',
        steps: [{ code: 'reviewForward' }, recheck],
        reason: { code: 'reviewRedirectWhy' },
      }
    case 'spam':
      return {
        action: 'checkLinks',
        steps: [{ code: 'reviewInspect', domain: f.domain }],
        reason: { code: 'reviewCheckWhy' },
      }
    case 'study':
      return {
        action: 'compare',
        steps: [{ code: 'reviewCompare', rival: f.rival }, recheck],
        reason: { code: 'reviewCompareWhy' },
      }
    case 'comparison':
    case 'answer_lab':
      return {
        action: 'answer',
        steps: [{ code: 'reviewReply', question: f.question }],
        reason: { code: 'reviewAnswerWhy' },
      }
    case 'gap':
      return {
        action: targetPage ? 'improve' : 'write',
        steps: [{ code: targetPage ? 'reviewImprove' : 'reviewCover', term: f.keyword }, recheck],
        reason: { code: 'reviewWriteWhy' },
      }
    case 'market':
    case 'ranking':
      if (f.source === 'market' && f.signal === 'authority')
        return {
          action: 'earnLinks',
          steps: [{ code: 'reviewFindLinks' }],
          reason: { code: 'reviewEarnWhy' },
        }
      return {
        action: loss ? 'recover' : 'improve',
        steps: [{ code: 'reviewCover', term: f.keyword }, recheck],
        reason: { code: loss ? 'reviewRecoverWhy' : 'reviewImproveWhy' },
      }
  }
}

// Compare pages in the same position band, weighting by actual impressions.
function comparison(f: DataSnapshot, { search }: Context) {
  if (!search || search === 'unknown' || !searchCoverage(search, 'page')) return
  if (f.source !== 'ranking' && f.source !== 'market') return
  const pages = search.groups.page ?? []
  const page = pages.find((row) => row.name === f.url)
  if (!page?.position || page.impressions < 30) return
  const rank = Math.round(page.position)
  const others = pages.filter(
    (row) =>
      row.name !== page.name &&
      row.position !== null &&
      Math.round(row.position) === rank &&
      row.impressions >= 30,
  )
  if (!others.length) return
  const clicks = others.reduce((n, row) => n + row.clicks, 0)
  const impressions = others.reduce((n, row) => n + row.impressions, 0)
  return {
    page: (100 * page.clicks) / page.impressions,
    others: (100 * clicks) / impressions,
    pages: others.length,
  }
}

export function dataCard(
  item: TaskSuggestion,
  context: Context,
  chart: NonNullable<ReviewCard['chart']>,
): ReviewCard {
  const { ref, finding: f, checkedAt, support, loss, targetPage } = item
  const first = proof(f, checkedAt)
  if (!first) throw new Error('Reviewed finding lacks its measurement')
  const evidence = [first]
  if (loss && context.searchAt) {
    const { clicks, previousClicks, from, to, previousFrom, previousTo } = loss
    const fact: Fact = {
      code: 'reviewLoss',
      before: previousClicks,
      clicks,
      from,
      to,
      previousFrom,
      previousTo,
    }
    evidence.unshift({ source: 'search', checkedAt: context.searchAt, fact })
  }
  // One search volume per keyword. Older ones of the same keyword only contradict the newest.
  const named = new Set(f.source === 'gap' ? [literal(f.keyword)] : [])
  const rows = (support ?? []).toSorted((a, b) => b.checkedAt - a.checkedAt)
  for (const row of rows) {
    if (evidence.length === 3) break
    const term = row.finding.source === 'gap' ? literal(row.finding.keyword) : undefined
    if (term !== undefined && named.has(term)) continue
    if (term !== undefined) named.add(term)
    const next = proof(row.finding, row.checkedAt)
    if (next) evidence.push(next)
  }
  const rate = comparison(f, context)
  if (rate) chart.clicksPerHundred = rate
  const page = suggestionPage(item)
  const identity = [ref, checkedAt, f, loss]
  if (targetPage) identity.push(targetPage)
  return {
    ref: digest(JSON.stringify(identity)),
    ...advice(f, !!loss, targetPage),
    statement: evidence[0]?.fact ?? first.fact,
    pages: page ? [page] : [],
    benefit: item.benefit ?? 'medium',
    evidence,
    ...(Object.keys(chart).length && { chart }),
  }
}
