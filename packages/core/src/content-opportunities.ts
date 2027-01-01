import type { UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { instant, type MissingReason } from '@crawlfoundry/contracts/agent/common'
import {
  Opportunities,
  OpportunityInput,
  OpportunityReason,
  PageScore,
  ScoreInput,
  ScorePart,
  type Opportunity,
  type OpportunityFilter,
  type ScorePoint,
} from '@crawlfoundry/contracts/agent/content'
import type { SearchValue } from '@crawlfoundry/contracts/analytics'
import {
  linkable,
  readablePath,
  recommendation,
  searchDrop,
  sharedQuery,
  stop,
  words,
  type PageSearch,
} from '@crawlfoundry/contracts/content-signals'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  agentContext,
  content,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import {
  blockedImprovement,
  decided,
  inventory,
  isLeft,
  optional,
  pagePath,
  type Inventory,
  type Page,
} from './content.ts'
import { filler, stem } from './content-facts.ts'
import {
  days,
  queryCoverage,
  scoreChange,
  scoreContent,
  scoreVersion,
  unscored,
} from './content-score.ts'
import { readingMetrics } from './keyword-discovery-sources.ts'
import { moduleQuery } from './modules.ts'

const partValues = (parts: ReturnType<typeof scoreContent>['parts']) =>
  Object.fromEntries(
    ScorePart.options.map((name) => [name, parts.find(({ part }) => part === name)?.value ?? null]),
  ) as Record<ScorePart, number | null>
const queriesOf = (search: PageSearch) =>
  search.matches
    .filter((m) => m.query.impressions)
    .sort((a, b) => b.query.clicks - a.query.clicks || b.query.impressions - a.query.impressions)
    .slice(0, 5)
    .map(({ query }) => ({ name: query.name, impressions: query.impressions }))

// Every audit is scored with the queries of today, so a change comes from the page. No query and
// no score that depends on one is stored with an audit.
async function readings(tx: Tx, s: Scope, site: Inventory, only?: UrlId) {
  const { audit, missing } = site.basis
  const rows = audit ? await content.scores(tx, s, audit.auditId, only) : []
  const byPage = Map.groupBy(rows, (row) => row.url)
  const searchReason = missing.find((m) => m.part === 'search')?.reason
  // Many websites describe their company as a service on every page. That says nothing about one.
  const services = site.pages.filter((page) => page.facts?.structured?.types.includes('Service'))
  const everywhere = services.length * 2 > site.pages.length
  const typesOf = (types: readonly string[]) =>
    everywhere ? types.filter((type) => type !== 'Service') : types
  return (page: Page, search: PageSearch) => {
    const saved = byPage.get(page.urlId) ?? []
    const queries = queriesOf(search)
    const excluded = unscored(page)
    const scored = (row: content.Reading | undefined, at: number) =>
      scoreContent({
        at,
        unscored: excluded === 'short' && row ? null : excluded,
        home: page.path === '/',
        queries,
        searchReason,
        title: row?.title ?? page.facts?.title ?? null,
        types: typesOf(row?.types ?? page.facts?.structured?.types ?? []),
        incoming: row?.complete ? row.incoming : null,
        changedAt: row?.changedAt ?? null,
        since: row?.since ?? null,
        headings: row?.headings ?? 0,
        words: row?.words ?? null,
        subheadings: row?.subheadings ?? 0,
        text: row?.text ?? null,
        places: row?.profile,
      })
    const now = saved.find((row) => row.audit === audit!.auditId)
    const current = scored(now, audit!.checkedAt)
    current.steps = current.steps.filter(({ action }) => {
      if (action === 'fix_headings')
        return !page.blockedCare?.some(
          (rule) => rule === 'heading_missing' || rule === 'heading_multiple',
        )
      return !blockedImprovement(page) || (action !== 'cover_terms' && action !== 'match_intent')
    })
    current.next = current.steps[0]?.action ?? null
    const point = (at: number, result: ReturnType<typeof scoreContent>): ScorePoint => ({
      version: result.version,
      score: result.score,
      measured: result.measured,
      provisional: result.provisional,
      reason: result.reason,
      unscored: result.unscored,
      at: instant(at),
      values: partValues(result.parts),
    })
    const history = saved
      .filter((row) => row !== now)
      .sort((a, b) => b.checkedAt - a.checkedAt)
      .map((row) => point(row.checkedAt, scored(row, row.checkedAt)))
    const trend = scoreChange(point(audit!.checkedAt, current), now && history[0])
    return { current, now, history, trend, queries, excluded: current.unscored }
  }
}

// Undefined: the newest audit does not know the page.
export async function pageScore(tx: Tx, s: Scope, site: Inventory, pageId: UrlId) {
  const page = site.pages.find((p) => p.urlId === pageId)
  if (!page || !site.basis.audit) return undefined
  const read = await readings(tx, s, site, pageId)
  const search = site.search.values(page.path)
  const { current, now, history, trend } = read(page, search)
  const seen = (at: number | null | undefined) => (at == null ? null : instant(at))
  const { version, score, measured, provisional, unscored, reason, parts, steps } = current
  return {
    ...{ version, score, measured, provisional, unscored, reason, parts, steps },
    ...trend,
    pageId,
    auditId: site.basis.audit.auditId,
    coverage: queryCoverage(
      now?.title ?? page.facts?.title ?? null,
      now?.text ?? null,
      search.matches.map(({ query }) => query),
    ),
    url: page.url,
    at: instant(site.basis.audit.checkedAt),
    changedAt: seen(now?.changedAt),
    unchangedSince: seen(now?.since),
    history,
    features: now?.profile ? PageScore.shape.features.unwrap().strip().parse(now.profile) : null,
  }
}
export function contentScore(db: Database, actor: Principal, workspace: WorkspaceId, id: UrlId) {
  const { pageId } = ScoreInput.parse({ pageId: id })
  return moduleQuery('content', db, actor, workspace, PageScore, async (tx, s) =>
    pageScore(tx, s, await inventory(tx, s), pageId),
  )
}

// Below this many impressions on better places a click rate is chance.
const enoughImpressions = 100
// The clicks a page could add if people clicked it as often as they click the pages of this
// website on better places of page one. An estimate from own data, never a promise.
export function possibleClicks(rows: readonly SearchValue[]) {
  const ranks = new Map<number, { clicks: number; impressions: number }>()
  for (const { position, clicks, impressions } of rows) {
    if (position === null || position > 10 || !impressions) continue
    const rank = Math.ceil(position)
    const group = ranks.get(rank) ?? { clicks: 0, impressions: 0 }
    group.clicks += clicks
    group.impressions += impressions
    ranks.set(rank, group)
  }
  return (row: SearchValue | null | undefined) => {
    if (!row?.impressions || row.position === null) return null
    let clicks = 0
    let impressions = 0
    for (const [rank, group] of ranks) {
      if (rank >= Math.ceil(row.position)) continue
      clicks += group.clicks
      impressions += group.impressions
    }
    if (impressions < enoughImpressions) return null
    const rate = clicks / impressions
    return {
      clicks: Math.max(0, Math.round(row.impressions * rate) - row.clicks),
      basis: { rate: Math.round(rate * 10_000) / 10_000, impressions },
    }
  }
}

// Saved keywords no page of the website is about: none is found for it, none is planned for it
// and none names all its words in title or address. Compounds count in both directions.
export function uncovered(site: Inventory, keywords: readonly content.Target[]) {
  const pages = new Map<string, Set<string>>()
  const parts = new Map<string, Set<string>>()
  const paths = new Set<string>()
  const matched = new Set<string>()
  const put = (map: Map<string, Set<string>>, key: string, value: string) => {
    const set = map.get(key)
    if (set) set.add(value)
    else map.set(key, new Set([value]))
  }
  for (const page of site.pages) {
    if (!linkable(page)) continue
    paths.add(page.path)
    for (const { query } of site.search.values(page.path).matches)
      if (query.impressions) matched.add(normalize(query.name))
    for (const word of new Set(words((page.facts?.title ?? '') + ' ' + readablePath(page.path)))) {
      const term = stem(word)
      if (word.length >= 8 && !pages.has(term))
        for (let cut = 4; cut <= word.length - 4; cut++) {
          put(parts, stem(word.slice(0, cut)), term)
          put(parts, stem(word.slice(cut)), term)
        }
      put(pages, term, page.path)
    }
  }
  const named = new Map<string, Set<string>>()
  const about = (word: string) => {
    const term = stem(word)
    const known = named.get(term)
    if (known) return known
    const found = new Set(pages.get(term))
    for (const whole of parts.get(term) ?? []) for (const path of pages.get(whole) ?? []) found.add(path)
    for (let cut = 4; cut <= word.length - 4; cut++) {
      const end = pages.get(stem(word.slice(cut)))
      if (end)
        for (const path of pages.get(stem(word.slice(0, cut))) ?? []) if (end.has(path)) found.add(path)
    }
    named.set(term, found)
    return found
  }
  const missing = new Map<string, content.Target>()
  for (const keyword of keywords) {
    const { phrase, target, landing } = keyword
    const key = normalize(phrase)
    if (matched.has(key)) continue
    if ([target, landing].some((url) => url && paths.has(pagePath(site, url)))) {
      matched.add(key)
      continue
    }
    const groups = words(phrase)
      .filter((word) => word.length > 1 && !stop.has(word) && !filler.has(word))
      .map(about)
      .sort((a, b) => a.size - b.size)
    const [first] = groups
    if (!first || [...first].some((path) => groups.every((group) => group.has(path)))) continue
    if (!missing.has(key)) missing.set(key, keyword)
  }
  return [...missing].flatMap(([key, keyword]) => (matched.has(key) ? [] : [keyword]))
}

type Reason = OpportunityReason
type Known<T> = Record<Reason, T>
const each = <T>(value: (reason: Reason) => T) =>
  Object.fromEntries(OpportunityReason.options.map((reason) => [reason, value(reason)])) as Known<T>

function missingPage(page: Page, data: PageSearch) {
  const { action } = recommendation(page, data)
  if (action === 'ctRemove') return 'remove' as const
  if (action === 'ctRedirect' && !page.blockedCare?.includes('redirect')) return 'redirect' as const
  return undefined
}

type Seen = {
  careAction: ReturnType<typeof missingPage>
  page: Page
  data: PageSearch
  reading: ReturnType<Awaited<ReturnType<typeof readings>>>
  // The text has been the same for a year or more.
  old: boolean
  left: boolean
  estimated: ReturnType<ReturnType<typeof possibleClicks>>
}
function reasonOf({ page, data, careAction, reading: { excluded }, old, left }: Seen): Reason | null {
  if (left) return null
  if (careAction) return 'gone'
  // Nobody improves an imprint or a cart for search. A page that left the search may matter.
  if (excluded === 'legal' || excluded === 'service') return null
  const drop = searchDrop(data)
  if (!blockedImprovement(page) && (drop.clicks || drop.position))
    return data.overlap && sharedQuery(data.overlap) ? 'overlap' : 'lost'
  if (excluded === 'not_indexable' || !page.facts) return null
  const position = data.row?.position ?? null
  if (data.stale || data.seasonal) return null
  if (
    !blockedImprovement(page) &&
    (data.row?.impressions ?? 0) >= 30 &&
    position !== null &&
    position > 10 &&
    position <= 20
  )
    return 'near'
  if (old) return 'stale'
  return page.issues.some(
    (rule) => (rule === 'content_thin' || rule === 'content_short') && !page.blockedCare?.includes(rule),
  )
    ? 'thin'
    : null
}

function pageRow(seen: Seen, site: Inventory, noSearch: MissingReason): Opportunity {
  const { page, data, reading, estimated } = seen
  const { row, previous } = data
  const { version, score, measured, provisional, reason, next, parts } = reading.current
  const { report } = site
  const searchReason = row ? null : noSearch
  const position = row?.position ?? null
  const potential = estimated?.clicks ?? null
  return {
    ...{ version, score, measured, provisional, reason, next },
    ...reading.trend,
    unscored: reading.excluded,
    ...{ primary: reasonOf(seen), left: seen.left },
    ...(!seen.left && seen.careAction && { careAction: seen.careAction }),
    values: partValues(parts),
    ...{ pageId: page.urlId, url: page.url, title: page.facts?.title ?? null },
    keyword: reading.queries[0]?.name ?? null,
    clicks: row?.clicks ?? null,
    clickHistory:
      row && previous && report?.previous
        ? [
            { period: report.previous.period, clicks: previous.clicks },
            { period: report.current.period, clicks: row.clicks },
          ]
        : null,
    impressions: row?.impressions ?? null,
    position,
    previousPosition: previous?.position ?? null,
    potential,
    basis: estimated?.basis ?? null,
    ...{ volume: null, difficulty: null, intent: null },
    searchReason,
    previousReason: previous ? null : (searchReason ?? 'no_comparison'),
    positionReason: position === null ? (searchReason ?? 'not_measured') : null,
    potentialReason: potential === null ? (searchReason ?? 'no_comparison') : null,
  }
}
function missingRow(
  { phrase, figures, keywordId, market }: content.Target,
  noVolume: MissingReason,
): Opportunity {
  const metrics = readingMetrics(figures)
  return {
    ...{
      primary: 'missing',
      left: false,
      keyword: phrase,
      keywordId,
      market,
      title: null,
      url: null,
      pageId: null,
      next: null,
    },
    ...{ score: null, version: scoreVersion, provisional: true, measured: 0, unscored: null },
    ...{ reason: 'not_measured', change: null, comparisonReason: 'no_comparison' },
    values: partValues([]),
    ...{ clicks: null, clickHistory: null, impressions: null, potential: null, basis: null },
    ...{ position: null, previousPosition: null },
    volume: metrics?.volume ?? null,
    difficulty: metrics?.difficulty ?? null,
    intent: metrics?.intent ?? null,
    ...{ searchReason: 'not_measured', previousReason: 'no_comparison' },
    ...{ positionReason: 'not_measured', potentialReason: metrics ? 'no_comparison' : noVolume },
  }
}

// Google shows it, but the audit did not find it, or there is no audit yet.
function unseenRow(
  url: string,
  data: PageSearch,
  { report }: Inventory,
  estimated: Seen['estimated'],
): Opportunity {
  const { row, previous } = data
  const position = row?.position ?? null
  const potential = estimated?.clicks ?? null
  return {
    ...{ primary: null, left: false, pageId: null, url, title: null, next: null },
    ...{ score: null, version: scoreVersion, provisional: true, measured: 0, unscored: null },
    ...{ reason: 'not_measured', change: null, comparisonReason: 'no_comparison' },
    values: partValues([]),
    keyword: queriesOf(data)[0]?.name ?? null,
    clicks: row?.clicks ?? null,
    clickHistory:
      row && previous && report?.previous
        ? [
            { period: report.previous.period, clicks: previous.clicks },
            { period: report.current.period, clicks: row.clicks },
          ]
        : null,
    impressions: row?.impressions ?? null,
    ...{ position, previousPosition: previous?.position ?? null },
    ...{ potential, basis: estimated?.basis ?? null },
    ...{ volume: null, difficulty: null, intent: null },
    searchReason: row ? null : 'not_measured',
    previousReason: previous ? null : 'no_comparison',
    positionReason: position === null ? 'not_measured' : null,
    potentialReason: potential === null ? 'no_comparison' : null,
  }
}

// The whole website, whatever is filtered.
function summing({ report, compare }: Inventory) {
  const compared = compare ? report?.previous : null
  const sum = {
    ...{ pages: 0, scored: 0, good: 0, fair: 0, weak: 0 },
    clicks: report ? report.current.values.clicks : null,
    previousClicks: compared ? compared.values.clicks : null,
    firstPage: null as number | null,
    previousFirstPage: null as number | null,
    potential: null as number | null,
  }
  const total = { score: 0, change: 0, compared: 0 }
  return {
    period: report?.current.period ?? null,
    previousPeriod: compared ? compared.period : null,
    add({ data, reading, estimated }: Seen) {
      const { score } = reading.current
      sum.pages++
      if (score !== null) {
        sum.scored++
        total.score += score
        sum[score >= 75 ? 'good' : score >= 50 ? 'fair' : 'weak']++
      }
      if (reading.trend.change !== null) {
        total.change += reading.trend.change
        total.compared++
      }
      const [now, before] = [data.row?.position, data.previous?.position]
      if (now != null) sum.firstPage = (sum.firstPage ?? 0) + Number(now <= 10)
      if (compared && before != null)
        sum.previousFirstPage = (sum.previousFirstPage ?? 0) + Number(before <= 10)
      if (estimated) sum.potential = (sum.potential ?? 0) + estimated.clicks
    },
    result: () => ({
      ...sum,
      score: sum.scored ? Math.round(total.score / sum.scored) : null,
      change: total.compared ? Math.round(total.change / total.compared) : null,
    }),
  }
}

// Which groups could be looked at, and why one could not.
function groups({ pages, basis }: Inventory, saved: readonly unknown[] | undefined) {
  const gap = (...parts: string[]) => basis.missing.find((m) => parts.includes(m.part))?.reason
  const noPages: MissingReason | null = pages.length ? null : (gap('pages', 'audit') ?? 'not_measured')
  const noSearch = gap('search') ?? 'not_measured'
  const reasons: Known<MissingReason | null> = {
    gone: noPages,
    lost: noPages ?? (basis.search ? 'no_comparison' : noSearch),
    near: noPages ?? noSearch,
    stale: noPages ?? 'no_comparison',
    overlap: noPages ?? noSearch,
    thin: noPages,
    missing: noPages ?? (saved ? (saved.length ? null : 'not_measured') : 'no_right'),
  }
  const counts = each((reason): number | null => (reasons[reason] === null ? 0 : null))
  const potentials = each((): number | null => null)
  const known = (reason: Reason) => {
    counts[reason] ??= 0
    reasons[reason] = null
  }
  return {
    ...{ noSearch, reasons, counts, potentials },
    look({ data, reading, old }: Seen) {
      if (data.previous) known('lost')
      if (data.row?.position != null) known('near')
      if (old || reading.now?.changedAt != null) known('stale')
      if (data.matches.length) known('overlap')
    },
    count({ primary, potential }: Opportunity) {
      if (!primary) return
      counts[primary] = (counts[primary] ?? 0) + 1
      if (potential !== null) potentials[primary] = (potentials[primary] ?? 0) + potential
    },
  }
}

function sorted(rows: Opportunity[], { sort: key = 'potential', direction }: OpportunityFilter) {
  const down = direction
    ? direction === 'desc'
    : ['potential', 'clicks', 'volume', 'changed'].includes(key)
  const by = (row: Opportunity) =>
    key === 'title' ? (row.title ?? row.keyword) : key === 'changed' ? (row.changedAt ?? null) : row[key]
  const name = (row: Opportunity) => row.url ?? row.keyword ?? ''
  // Small websites have few estimates. Pages with a reason and many searches still come first.
  const weight = (row: Opportunity) => [row.primary ? 1 : 0, row.volume ?? -1, row.impressions ?? -1]
  return rows.sort((a, b) => {
    const [x, y] = [by(a), by(b)]
    if (x === y) {
      const [other, own] = [weight(a), weight(b)]
      const difference = own.map((value, i) => value - (other[i] ?? 0)).find(Boolean)
      return difference ?? (name(a) < name(b) ? -1 : 1)
    }
    if (x === null || y === null) return x === null ? 1 : -1
    return x < y === down ? 1 : -1
  })
}

export function contentOpportunities(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  raw: OpportunityInput,
) {
  const filter = OpportunityInput.parse(raw)
  const term = filter.search?.toLowerCase()
  return moduleQuery('content', db, actor, workspace, Opportunities, async (tx, s) => {
    const site = await inventory(tx, s)
    const { audit, search } = site.basis
    const keywords = site.pages.length
      ? await optional(tx, s, 'keywords', async (part) => ({
          rows: await content.targets(part, s),
          withheld: (await agentContext.withheldKeywordData(part, s)).includes('metrics'),
        }))
      : undefined
    const saved = keywords?.value.rows
    const read = await readings(tx, s, site)
    const decisions = await decided(tx, s, 'page')
    // People find the home page by the name of the company. Its click rate says nothing about others.
    const estimate = possibleClicks(
      site.search.landings().flatMap(({ path, row }) => (row && path !== '/' ? [row] : [])),
    )
    const found = groups(site, saved)
    const total = summing(site)
    const rows: Opportunity[] = []
    const add = (row: Opportunity, inInventory = true) => {
      if (filter.path && (!row.url || pagePath(site, row.url) !== filter.path)) return
      if (term && ![row.title, row.url, row.keyword].some((v) => v?.toLowerCase().includes(term))) return
      if (filter.maxScore !== undefined && (row.score === null || row.score > filter.maxScore)) return
      found.count(row)
      const inScope = filter.scope === 'all' ? inInventory : row.primary
      const wanted = filter.reason ? row.primary === filter.reason : inScope
      if (filter.pageId ? row.pageId === filter.pageId : wanted) rows.push(row)
    }
    for (const page of audit ? site.pages : []) {
      const data = site.search.values(page.path)
      // A broken link can need work even when neither the audit nor Google has page data.
      const inInventory = Boolean(page.facts || data.row)
      const careAction = missingPage(page, data)
      if (!inInventory && !careAction) continue
      const reading = read(page, data)
      const from = reading.now && (reading.now.changedAt ?? reading.now.since)
      const old = from != null && audit!.checkedAt - from >= 365 * days
      const left = isLeft(page, decisions)
      const seen = { page, data, reading, old, left, careAction, estimated: estimate(data.row) }
      if (page.facts) total.add(seen)
      found.look(seen)
      const changed = filter.sort === 'changed' && reading.now?.changedAt
      // Keep deferred pages available to reopen.
      add(
        { ...pageRow(seen, site, found.noSearch), ...(changed && { changedAt: instant(changed) }) },
        inInventory || left,
      )
    }
    for (const { path } of site.search.landings()) {
      if (site.byPath.has(path)) continue
      const data = site.search.values(path)
      const url = path.startsWith('//') ? 'https:' + path : site.origin + path
      // Without a total of its own the page still shows its queries.
      if (data.row || data.matches.length) add(unseenRow(url, data, site, estimate(data.row)))
    }
    const noVolume = keywords?.value.withheld ? 'not_shared' : 'not_measured'
    for (const keyword of saved ? uncovered(site, saved) : []) add(missingRow(keyword, noVolume))
    const { period, previousPeriod } = total
    return {
      total: rows.length,
      ...{ counts: found.counts, countReasons: found.reasons, potentials: found.potentials },
      ...{ summary: total.result(), period, previousPeriod },
      auditAt: audit && instant(audit.checkedAt),
      complete: audit && audit.complete,
      searchAt: search && instant(search.fetchedAt),
      searchStale: search && search.stale,
      items: sorted(rows, filter).slice(filter.offset, filter.offset + filter.limit),
    }
  })
}
