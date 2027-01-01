import {
  type AutomationToolKind,
  type NotificationRuleInput,
  type NotificationThreshold,
  thresholdMetrics,
} from '@crawlfoundry/contracts/automation'
import { healthBreak, levelCounts, measuredRule, runHealth } from '@crawlfoundry/contracts/audit-stats'
import { weightedByVolume } from '@crawlfoundry/contracts/rankings'
import type { ActionEvent } from '@crawlfoundry/contracts/task-work'
import type { automation } from '@crawlfoundry/database'
import { authorityOf, thresholds } from './backlinks-analysis.ts'
import { clickRates } from './rankings-depth.ts'

export { alertText } from './automation-texts.ts'

type Facts = Pick<automation.AlertFacts, 'audit' | 'rankings' | 'links' | 'index'>
type Budget = Pick<automation.AlertFacts, 'budget' | 'month' | 'low' | 'untracked'>
type Metric = NotificationThreshold['metric']
// Stored with the notification. The web app words it in the member's language.
export type AlertDetail = {
  metric: Metric
  threshold: number
  // The earlier run of the comparison.
  at: number
  before?: number
  now?: number
  depth?: number
  count?: number
  keywords?: {
    phrase: string
    before?: number
    now?: number | null
    // The chosen page and the one that appears instead.
    target?: string
    page?: string
  }[]
  lostPartial?: boolean
  lostLinkCount?: number
  domains?: { domain: string; authority: number }[]
  pages?: { path: string; reason?: number }[]
  // The last day of a comparison of days, which begins at.
  until?: number
  source?: 'search' | 'visits'
  cause?: 'read' | 'late' | 'silent'
  tasks?: Pick<ActionEvent, 'kind' | 'number'>[]
}
type Hit = Omit<AlertDetail, 'metric' | 'threshold'>

const round = (value: number) => Math.round(value * 10) / 10

const click = (position: number | null) =>
  position !== null && position <= clickRates.length ? clickRates[position - 1]! : 0

type LinkRow = NonNullable<Facts['links']>['lost'][number]

function importantDomains(rows: LinkRow[]) {
  const values = new Map<string, number>()
  let count = 0
  for (const { domain, rank, links, nofollow, spam } of rows) {
    const authority = authorityOf(rank ?? undefined) ?? 0
    if (
      authority < thresholds.lostStrong ||
      (nofollow !== null && nofollow >= links) ||
      (spam ?? 0) >= thresholds.spam
    )
      continue
    count++
    const host = domain.toLowerCase()
    values.set(host, Math.max(authority, values.get(host) ?? 0))
  }
  return { values, count }
}

function strongLinks(links: Facts['links'], side: 'lost' | 'gained', limit: number) {
  if (!links) return null
  const { values, count } = importantDomains(links[side] ?? [])
  if (side === 'lost' && links.reported)
    for (const host of importantDomains(links.reported).values.keys()) values.delete(host)
  if (!values.size || values.size < limit) return null
  const domains = Array.from(values, ([domain, authority]) => ({ domain, authority }))
    .sort((a, b) => b.authority - a.authority || a.domain.localeCompare(b.domain))
    .slice(0, 3)
  // Only the supplementary list has one row per link. The threshold stays per source.
  return {
    at: links.at,
    count: values.size,
    domains,
    ...(side === 'lost' && links.partial !== undefined && { lostLinkCount: count }),
    ...(links.partial && { lostPartial: true }),
  }
}

// Every measure answers one question: did this run cross the limit against the earlier
// comparable run? Without such a run it stays silent. A different scope never reaches
// this module, because the database only returns comparable runs.
const measures: Partial<Record<Metric, (facts: Facts, limit: number) => Hit | null>> = {
  errors_min({ audit }, limit) {
    if (!audit?.before) return null
    const prior = audit.before
    const problems = (rules: Record<string, number>) => {
      const { error, warning } = levelCounts(rules, (rule) => measuredRule(prior, audit, rule))
      return error + warning
    }
    const before = problems(prior.stats.rules)
    const now = problems(audit.stats.rules)
    return before < limit && now >= limit && now > before ? { at: audit.before.at, before, now } : null
  },
  // Two rule sets rate the same pages differently, so only equal ones compare.
  score_drop({ audit }, limit) {
    if (!audit?.before || healthBreak(audit.before, audit) !== undefined) return null
    const before = runHealth(audit.before.stats)
    const now = runHealth(audit.stats)
    if (before === null || now === null || now >= before) return null
    return before - now >= limit ? { at: audit.before.at, before, now } : null
  },
  // Outside the checked depth the keyword lost at least the places up to its end.
  rank_drop({ rankings }, limit) {
    if (!rankings) return null
    const { depth } = rankings
    const lost = rankings.keywords
      .flatMap(({ phrase, before, now, at }) => {
        const drop = before === null ? 0 : (now ?? depth + 1) - before
        return before !== null && drop > 0 && drop >= limit ? [{ phrase, before, now, at, drop }] : []
      })
      .sort((a, b) => b.drop - a.drop || a.before - b.before)
    if (!lost.length) return null
    return {
      at: Math.max(...lost.map(({ at }) => at)),
      depth,
      count: lost.length,
      keywords: lost.slice(0, 3).map(({ phrase, before, now }) => ({ phrase, before, now })),
    }
  },
  // The same keywords with the same weights on both sides, like the visibility chart.
  visibility_drop({ rankings }, limit) {
    const pairs =
      rankings?.keywords.flatMap(({ whole, now, at }) => (whole ? [{ ...whole, now, at }] : [])) ?? []
    if (!pairs.length) return null
    const known = pairs.filter(({ volume }) => volume !== null).length
    const byVolume = weightedByVolume(pairs.length, known) && pairs.some(({ volume }) => volume)
    const share = (side: 'before' | 'now') => {
      let sum = 0
      let total = 0
      for (const pair of pairs) {
        const weight = byVolume ? (pair.volume ?? 0) : 1
        sum += weight * click(pair[side])
        total += weight
      }
      return total ? (100 * sum) / (total * clickRates[0]!) : null
    }
    const [before, now] = [share('before'), share('now')]
    if (before === null || now === null || now >= before) return null
    if (before - now < limit) return null
    return {
      at: Math.max(...pairs.map(({ at }) => at)),
      before: round(before),
      now: round(now),
      count: pairs.length,
    }
  },
  links_lost({ links }, limit) {
    return strongLinks(links, 'lost', limit)
  },
  links_gained({ links }, limit) {
    return strongLinks(links, 'gained', limit)
  },
  // Only losses a second check on another day confirmed. Without a check there are no facts.
  index_dropped({ index }, limit) {
    if (!index?.dropped || index.dropped < limit) return null
    return { at: index.since, count: index.dropped, pages: index.pages }
  },
}

export function evaluateAlert(facts: Facts, threshold: NotificationThreshold | null) {
  const hit = threshold && measures[threshold.metric]?.(facts, threshold.value)
  return hit ? { ...hit, metric: threshold.metric, threshold: threshold.value } : null
}

export const lowBalanceCents = 500
// Which limits are nearly used up after this run, and which of them are new. The month's
// limits start again with every month. Runs from before the update left no state, so the
// first run after it only takes note.
export function lowBudget({ budget, month, low, untracked }: Budget) {
  if (!budget) return { state: null, fresh: [] }
  const nearly = (used: number, limit: number) => used >= limit * 0.8
  const spending = 'spentCents' in budget ? budget : null
  const state: automation.AlertLow = {
    month,
    balance: spending?.availableCents != null && spending.availableCents < lowBalanceCents,
    cap: !!spending?.capCents && nearly(spending.spentCents, spending.capCents),
    quota:
      'siteUsed' in budget &&
      (nearly(budget.siteUsed, budget.siteLimit) || nearly(budget.accountUsed, budget.accountLimit)),
  }
  const before = low ?? (untracked ? state : { month, balance: false, cap: false, quota: false })
  const sameMonth = before.month === month
  const fresh = (['balance', 'cap', 'quota'] as const).filter(
    (key) => state[key] && !(before[key] && (key === 'balance' || sameMonth)),
  )
  return { state, fresh }
}

// An enabled limit must be one its tool measures. Otherwise it would never fire.
export const measurable = (tool: AutomationToolKind, rules: NotificationRuleInput[] | undefined) =>
  !rules?.some(
    ({ enabled, event, threshold }) =>
      enabled &&
      event === 'threshold_reached' &&
      !(
        threshold &&
        threshold.value > 0 &&
        thresholdMetrics[tool]?.some((metric) => metric === threshold.metric)
      ),
  )
