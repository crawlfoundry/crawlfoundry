import { platformHosts } from '@crawlfoundry/contracts/competitors'
import {
  comparableClicks,
  contentKind,
  legalPath,
  linkable,
  lossEvidence,
  readablePath,
  recommendation,
  searchCoverage,
  sitePath,
  stop,
} from '@crawlfoundry/contracts/content-signals'
import type { DataSnapshot, Rule } from '@crawlfoundry/contracts/evidence'
import { fold } from '@crawlfoundry/contracts/keyword-discovery'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import type { TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import {
  competitors,
  content,
  marketAccess,
  modules,
  sources,
  taskWork,
  websiteKnowledge,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { inventory, optional, searchSnapshot } from './content.ts'
import { pageGroup } from './knowledge-analysis.ts'
import { placeKey } from './place-key.ts'
import { places } from './places.ts'

const day = 86_400_000
type Page = {
  path: string
  url?: string
  topic: string
  labels?: string[]
  words?: Set<string>
  status: number | null
  blocked: boolean
  merge: boolean
  group?: ReturnType<typeof pageGroup>
}
export type Context = {
  domain: string
  country?: string
  pages: Map<string, Page>
  business: string[]
  area: string
  rivals: Set<string>
  search: GoogleReport | 'unknown' | null
  impressions?: Map<string, number | undefined> | undefined
  now: number
  sources?: {
    source: 'content' | 'search' | 'competition'
    connected: boolean
    quantity: number
    checkedAt: number | null
  }[]
  searchAt?: number
}
type Benefit = 'low' | 'medium' | 'high'
type Rejection =
  | 'stale'
  | 'unverified'
  | 'small_sample'
  | 'foreign'
  | 'navigation'
  | 'place'
  | 'platform'
  | 'topic'
  | 'wrong_action'
  | 'overlap'
  | 'duplicate'
  | 'search_unknown'
  | 'already_visible'
  | 'unconfirmed'
  | 'no_clicks'
type Decision = { reason: Rejection } | { key: string; benefit: Benefit; targetPage?: string }

// Group spellings conservatively. Only matching against page text uses the wider stem.
function gapKey(phrase: string) {
  const words = phrase.split(' ').map((word) => ([...word].length >= 4 ? word.replace(/s$/, '') : word))
  return 'gap:' + [...new Set(words)].sort().join(' ')
}

const stem = (word: string) => ([...word].length >= 5 ? word.replace(/(?:en|[ens])$/, '') : word)
const vocabulary = (text: string) => new Set(text.split(' ').map(stem))

const topic = (text: string) =>
  fold(text)
    .split(' ')
    .filter(
      (word) =>
        [...word].length >= 3 &&
        !stop.has(word) &&
        !/^(?:fuer|online|shop|service|seite|page|home|info|best|beste|kaufen|buy|kostenlos|free)$/.test(
          word,
        ),
    )
const mentions = (body: string, word: string) => (' ' + body + ' ').includes(' ' + word + ' ')
const directory =
  /(?:^|[./_-])(?:directory|verzeichnis|branchenbuch|portal|platform|plattform|listings?|firmen|anbieter|search|suche|profiles?|profile|bewertung|reviews?|marktplatz)(?:[./_-]|$)/i
const navigation =
  /\b(?:login|log in|anmelden|kontakt|contact|telefon|address|adresse|anfahrt|route|oeffnungszeiten|website|homepage|official|impressum|near me|nearby|in (?:der|meiner) naehe|in der umgebung|in meiner umgebung|maps|gmbh|ltd|ag|inc)\b/
const platform = (host: string) => platformHosts.some((p) => host === p || host.endsWith('.' + p))

// What the website itself writes about: its confirmed offer and its readable pages.
const ownTexts = (c: Context) => [
  ...c.business,
  ...[...c.pages.values()].filter((p) => !p.blocked).map((p) => p.topic),
]

async function localTerms(phrase: string, c: Context) {
  const index = await places()
  if (!index) return null
  const local = new Set<string>()
  const own = ownTexts(c)
  const words = phrase.split(' ')
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(4, words.length - i); n > 0; n--) {
      const term = words.slice(i, i + n).join(' ')
      if (term.length < 3 || stop.has(term)) continue
      const city = index.exact(term, c.country)
      if (!city) continue
      if (
        !mentions(c.area, term) &&
        !mentions(c.area, placeKey(city.name)) &&
        !(city.region && mentions(c.area, placeKey(city.region)))
      ) {
        // Small places share their name with everyday words, such as "bauen".
        if (own.some((text) => mentions(text, term))) continue
        return null
      }
      for (const word of term.split(' ')) local.add(word)
      i += n - 1
      break
    }
  }
  return local
}

function pageImpressions(report: Context['search']) {
  // Google always marks its reports as partial and delivers the last days late. Both hold for every
  // page alike, so the pages stay comparable.
  if (!report || report === 'unknown' || !searchCoverage(report, 'page')) return
  const { availableFrom, availableTo, period } = report.current
  if ((availableFrom && availableFrom !== period.from) || (availableTo && availableTo < period.from))
    return
  const readings = new Map<string, number | undefined>()
  for (const { name, impressions } of report.groups.page ?? [])
    readings.set(name, readings.has(name) ? undefined : impressions)
  return readings
}

const pageUrl = (page: Page, c: Context) => page.url ?? 'https://' + c.domain + page.path

function topicFits(phrase: string, c: Context, local = new Set<string>()) {
  const terms = [...new Set(topic(phrase))]
  if (terms.length < 2) return false
  const queries =
    c.search && c.search !== 'unknown' && searchCoverage(c.search, 'query')
      ? (c.search.groups.query ?? [])
      : []
  const seen = queries.some((q) => placeKey(q.name) === phrase && q.impressions >= 30)
  const relevant = terms.filter((word) => !local.has(word))
  if (!relevant.length) return false
  const wanted = [...new Set(relevant.map(stem))]
  const own = (words: Set<string>) => wanted.every((word) => words.has(word))
  const business = c.business.map(vocabulary)
  if (wanted.length === 1 && !(seen && business.some(own))) return false
  const rows = [...business]
  const impressions = c.impressions ?? pageImpressions(c.search)
  let match: Page | undefined
  let best = -1
  let tie = -Infinity
  let matched = false
  for (const page of c.pages.values()) {
    if (page.blocked) continue
    const words = page.words ?? vocabulary(page.topic)
    const group = page.group ?? pageGroup(page.path)
    if (seen && group !== 'guide') rows.push(words)
    if (!own(words)) continue
    matched = true
    if (group === 'guide' || page.path.startsWith('//')) continue
    const score = Number(mentions(page.topic, phrase)) * 2 + Number(group === 'offer')
    // Recorded zero still counts as a reading. Missing rows keep the old focus order.
    const rank = impressions?.get(pageUrl(page, c)) ?? -words.size
    if (
      score > best ||
      (score === best && (rank > tie || (rank === tie && match && page.path < match.path)))
    ) {
      match = page
      best = score
      tie = rank
    }
  }
  if (match) {
    const url = pageUrl(match, c)
    return PublicPage.safeParse(url).success && marketNames(c.domain).includes(new URL(url).hostname)
      ? url
      : false
  }
  if (matched) return false
  if (business.some(own) || (seen && wanted.every((word) => rows.some((row) => row.has(word)))))
    return true
  return false
}

function gapIssue(f: Extract<DataSnapshot, { source: 'gap' }>, c: Context): Rejection | undefined {
  const host = f.url && URL.parse(f.url)?.hostname
  if (!host || !marketNames(f.rival).includes(host) || marketNames(c.domain).includes(host))
    return 'foreign'
  if (platform(host) || directory.test(f.url ?? '') || !c.rivals.has(placeKey(f.rival)))
    return 'platform'
  const phrase = placeKey(f.keyword)
  if (navigation.test(phrase) || /\.[a-z]{2,}\b/i.test(f.keyword)) return 'navigation'
  const own = ownTexts(c)
  const unknown = (word: string) =>
    word.length < 3 &&
    !/^(in|am|an|im|zu|of|on|to)$/.test(word) &&
    !own.some((text) => mentions(text, word))
  if (phrase.split(' ').some(unknown)) return 'navigation'
  const brand = placeKey(host.replace(/^www\./, '').split('.')[0] ?? '')
  if (mentions(phrase, brand) || phrase.replaceAll(' ', '') === brand.replaceAll(' ', ''))
    return 'navigation'
  for (const rival of c.rivals) {
    const name = rival.replace(/^www /, '').split(' ')[0]
    if (name && mentions(phrase, name)) return 'navigation'
  }
  if (!f.position || f.position > 10 || !f.volume) return 'small_sample'
  if (c.search === 'unknown') return 'search_unknown'
  if (
    c.search?.groups.query?.some(
      (q) => placeKey(q.name) === phrase && q.impressions > 0 && q.position !== null && q.position <= 20,
    )
  )
    return 'already_visible'
  return undefined
}

function pageMatches(keyword: string, page?: Page) {
  if (!page) return false
  const words = page.words ?? vocabulary(page.topic)
  const terms = new Set(topic(keyword).map(stem))
  return terms.size >= 2 && [...terms].every((word) => words.has(word))
}

function measuredIssue(
  f: Extract<DataSnapshot, { source: 'ranking' | 'market' }>,
  c: Context,
  path: string,
): Rejection | undefined {
  const report = c.search
  const market = f.source === 'market'
  if (!f.position || f.position > 20 || f.position < 4) return 'unconfirmed'
  if (market && !pageMatches(f.keyword, c.pages.get(path))) return 'topic'
  if (
    market &&
    f.signal === 'authority' &&
    ((f.volume ?? 0) < 100 || f.own == null || f.average == null || f.average - f.own < 50)
  )
    return 'wrong_action'
  if (report === 'unknown') return 'search_unknown'
  if (!report) {
    if (market && f.signal === 'feature') return 'no_clicks'
    if (market && (f.volume ?? 0) < 30) return 'small_sample'
    return undefined
  }
  if (!searchCoverage(report, 'queryPage') || (report.partial && report.totals !== 'direct'))
    return 'search_unknown'
  const word = fold(f.keyword)
  const pairs = report.queryPages?.filter(
    (q) => fold(q.name) === word && sitePath(q.page, c.domain) === path,
  )
  const pair = pairs?.[0]
  if (!pair || pairs?.length !== 1 || pair.impressions < 30) return 'small_sample'
  if (pair.position === null || pair.position < 4 || pair.position > 20) return 'unconfirmed'
  if (
    market &&
    ((!pair.clicks && pair.position <= 10) || (f.signal === 'feature' && !f.features?.length))
  )
    return 'no_clicks'
  return undefined
}

function fullPeriod(series: GoogleReport['current'], direct: boolean) {
  const { period, availableTo, days } = series
  if (availableTo && availableTo !== period.to) return false
  if (!days.length) return direct
  const count = (Date.parse(period.to) - Date.parse(period.from)) / day + 1
  const dates = new Set(days.map((row) => row.date))
  return dates.size === count && days.every(({ date }) => date >= period.from && date <= period.to)
}

function measuredLoss(f: DataSnapshot, c: Context): TaskSuggestion['loss'] {
  const report = c.search
  if (f.source !== 'ranking' || !report || report === 'unknown' || !report.previous) return
  const { current, previous } = report
  if (
    !comparableClicks(report) ||
    !searchCoverage(report, 'page') ||
    Date.parse(current.period.from) - Date.parse(previous.period.from) < 28 * day ||
    !fullPeriod(current, report.totals === 'direct') ||
    !fullPeriod(previous, report.totals === 'direct')
  )
    return
  const i =
    report.queryPages?.findIndex((q) => q.page === f.url && placeKey(q.name) === placeKey(f.keyword)) ??
    -1
  const pair = report.queryPages?.[i]
  if (
    !pair?.previous ||
    pair.previous.position == null ||
    pair.position == null ||
    pair.position - pair.previous.position < 1 ||
    pair.clicks >= pair.previous.clicks ||
    !lossEvidence(report, 'queryPage', i)
  )
    return
  return {
    clicks: pair.clicks,
    previousClicks: pair.previous.clicks,
    position: pair.position,
    previousPosition: pair.previous.position,
    from: current.period.from,
    to: current.period.to,
    previousFrom: previous.period.from,
    previousTo: previous.period.to,
  }
}

export function evidenceAge(at: number, now: number): Rejection | undefined {
  return at > now || now - at > 30 * day ? 'stale' : undefined
}

export function auditIssue(
  rule: Rule,
  at: number,
  unsupported: boolean,
  now: number,
): Rejection | undefined {
  if (evidenceAge(at, now)) return 'stale'
  if (['noindex', 'link_noindex', 'content_thin'].includes(rule)) return 'wrong_action'
  if (unsupported) return 'unverified'
  return undefined
}

async function assessGap(
  f: Extract<DataSnapshot, { source: 'gap' }>,
  c: Context,
  chosen: boolean,
): Promise<Decision> {
  const reason = gapIssue(f, c)
  if (reason) return { reason }
  const term = fold(f.keyword)
  const local = await localTerms(term, c)
  if (!local && !chosen) return { reason: 'place' }
  const match = topicFits(term, c, local ?? undefined)
  if (!match && !chosen) return { reason: 'topic' }
  return {
    key: gapKey(term),
    benefit: 'medium',
    ...(typeof match === 'string' && { targetPage: match }),
  }
}

// chosen: a person picked exactly this finding, so the topic is their decision.
export async function assess(
  f: DataSnapshot,
  at: number,
  c: Context,
  chosen = false,
): Promise<Decision> {
  const stale = evidenceAge(at, c.now)
  if (stale) return { reason: stale }
  if (f.source === 'spam') {
    if (marketNames(c.domain).includes(f.domain)) return { reason: 'foreign' }
    if (f.links < 10 || (f.spam ?? 0) < 80) return { reason: 'small_sample' }
    return { key: 'review-links', benefit: 'low' }
  }
  if (f.source === 'gap') {
    return assessGap(f, c, chosen)
  }
  // A comparison without an own page still names the question to answer.
  if (f.source === 'comparison' && !f.url)
    return { key: 'question:' + placeKey(f.question), benefit: 'medium' }
  if (!f.url) return { reason: 'unverified' }
  const url = URL.parse(f.url)
  if (!url || !marketNames(c.domain).includes(url.hostname)) return { reason: 'foreign' }
  const path = sitePath(f.url, url.hostname)
  if (!path) return { reason: 'unverified' }
  const page = c.pages.get(path)

  if (f.source === 'link') {
    if (![404, 410].includes(f.status) || !f.links || (page && page.status !== f.status))
      return { reason: 'unverified' }
    return { key: 'restore:' + path, benefit: 'high' }
  }
  if (page?.merge) return { reason: 'overlap' }
  if (page?.blocked || legalPath.test(path)) return { reason: 'wrong_action' }
  if (f.source === 'study') {
    if (url.hostname !== c.domain) return { reason: 'foreign' }
    if (!f.evidence.length || platform(f.rival) || !f.check.trim()) return { reason: 'unverified' }
    return { key: f.strategy + ':' + path, benefit: 'medium' }
  }
  if (f.source === 'comparison')
    return { key: 'question:' + placeKey(f.question) + ':' + path, benefit: 'medium' }
  if (f.source === 'answer_lab') {
    if (!f.passage.trim() || f.cited) return { reason: 'unverified' }
    return { key: f.gap + ':' + path, benefit: 'medium' }
  }
  if (f.source === 'market' && !page) return { reason: 'unverified' }
  const reason = measuredIssue(f, c, path)
  if (reason) return { reason }
  return { key: 'improve:' + path, benefit: 'medium' }
}

function contextSources(
  site: Awaited<ReturnType<typeof inventory>> | undefined,
  connected: boolean,
  report: Extract<ReturnType<typeof searchSnapshot>, { report: unknown }> | undefined,
  rivals: Awaited<ReturnType<typeof competitors.confirmed>>,
): NonNullable<Context['sources']> {
  const audit = site?.basis.audit
  return [
    {
      source: 'content',
      connected: !!audit,
      quantity: site?.pages.length ?? 0,
      checkedAt: audit?.checkedAt ?? null,
    },
    {
      source: 'search',
      connected,
      quantity: report?.report.groups.page?.length ?? 0,
      checkedAt: report?.fetchedAt ?? null,
    },
    {
      source: 'competition',
      connected: rivals.length > 0,
      quantity: rivals.length,
      checkedAt: rivals.length ? Math.max(...rivals.map((r) => r.updated_at)) : null,
    },
  ]
}

// Null means Search Console is not connected. Anything we could not read stays unknown.
function searchReading(search: ReturnType<typeof searchSnapshot> | undefined): Context['search'] {
  if (!search) return 'unknown'
  if ('reason' in search) return search.reason === 'not_connected' ? null : 'unknown'
  return search.stale ? 'unknown' : search.report
}

// Read each area under its own grant. Missing access cannot stand in for zero clicks.
export async function actionContext(tx: Tx, s: Scope): Promise<Context> {
  const now = Date.now()
  const site = (await optional(tx, s, 'content', (inner) => inventory(inner, s)))?.value
  const pages = new Map<string, Page>()
  const business: string[] = []
  const area: string[] = []
  if (site?.basis.audit && !evidenceAge(site.basis.audit.checkedAt, now)) {
    for (const p of site.pages) {
      const reading = site.search.values(p.path)
      const advice = recommendation(p, reading)
      const topic = fold([p.facts?.title, p.facts?.heading, readablePath(p.path)].join(' '))
      const blocked = !linkable(p) || p.status !== 200 || legalPath.test(p.path)
      pages.set(p.path, {
        path: p.path,
        url: p.url,
        topic,
        labels: [p.facts?.title ?? '', p.facts?.heading ?? ''].map(literal),
        words: vocabulary(topic),
        status: p.status,
        blocked,
        merge: advice.action === 'ctMerge',
        group: ['ctArticle', 'ctGuide'].includes(contentKind(p)) ? 'guide' : pageGroup(p.path),
      })
      if (!blocked && p.path === '/') area.push(topic)
    }
  }
  const known = await optional(tx, s, 'knowledge', (inner) =>
    websiteKnowledge.statements(inner, s, { state: 'confirmed', limit: 100, offset: 0 }),
  )
  for (const item of known?.value.items ?? []) {
    if (
      item.evidenceMissing === 'outdated' ||
      (item.validUntil && item.validUntil < new Date(now).toISOString().slice(0, 10))
    )
      continue
    if (['locations', 'offer', 'brand'].includes(item.area)) area.push(item.text)
    if (['products_prices', 'offer', 'questions'].includes(item.area)) business.push(fold(item.text))
  }
  // The pool belongs to the keyword module. Only the keyword area tells a program whether the
  // comparison module is on, and the competitors need their own right.
  const pool = await optional(tx, s, 'keywords', async (part) => {
    await modules.ensure(part, s, 'competition')
    return content.inArea(part, s, 'competitors', (inner) => competitors.confirmed(inner, s))
  })
  const rivals = pool?.value
  const own = await optional(tx, s, 'googleSearch', (inner) => sources.status(inner, s, 'googleSearch'))
  const search = own && searchSnapshot(own.value)
  const report = search && 'report' in search ? search : undefined
  return {
    sources: contextSources(site, own?.value?.provider === 'gsc', report, rivals?.value ?? []),
    ...(report && { searchAt: report.fetchedAt }),
    domain: s.domain,
    country: (await marketAccess.siteMarket(tx, s)).market,
    now,
    pages,
    business,
    area: placeKey(area.join(' ')),
    rivals: new Set(rivals?.value.map((r) => placeKey(r.host))),
    search: searchReading(search),
  }
}

export function suggestionPage({ finding, targetPage }: TaskSuggestion) {
  if (finding.source === 'gap') return targetPage
  return 'url' in finding ? finding.url : undefined
}

// “SEO-Tool” on a page is the same spelling as “seo tool” in a search.
export const literal = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

function pageSpelling({ finding, targetPage }: TaskSuggestion, context: Context) {
  if (!targetPage || finding.source !== 'gap') return false
  const page = context.pages.get(new URL(targetPage).pathname)
  const phrase = literal(finding.keyword)
  return !!page && (page.labels ?? [page.topic]).some((text) => mentions(text, phrase))
}

function preferSpelling(next: TaskSuggestion, first: TaskSuggestion, context: Context) {
  if (next.finding.source !== 'gap' || first.finding.source !== 'gap') return false
  const difference = (next.finding.volume ?? 0) - (first.finding.volume ?? 0)
  return (
    difference > 0 || (difference === 0 && pageSpelling(next, context) && !pageSpelling(first, context))
  )
}

export async function review(
  candidates: TaskSuggestion[],
  base: Context,
  chosen?: (finding: DataSnapshot) => boolean,
) {
  const context = { ...base, impressions: pageImpressions(base.search) }
  const newest = new Map<string, number>()
  for (const { finding, checkedAt } of candidates)
    if (finding.source === 'gap') {
      const term = literal(finding.keyword)
      newest.set(term, Math.max(newest.get(term) ?? 0, checkedAt))
    }
  // An older figure of the same keyword never leads, however high it was.
  const outdated = ({ finding, checkedAt }: TaskSuggestion) =>
    finding.source === 'gap' && checkedAt < (newest.get(literal(finding.keyword)) ?? 0)
  const rejected = new Map<string, Rejection>()
  const kept = new Map<string, TaskSuggestion>()
  const refs = new Set<string>()
  for (const candidate of candidates) {
    const { finding, checkedAt, ref } = candidate
    if (refs.has(ref)) continue
    const verdict = await assess(finding, checkedAt, context, chosen?.(finding))
    if ('reason' in verdict) {
      rejected.set(ref, verdict.reason)
      continue
    }
    refs.add(ref)
    rejected.delete(ref)
    const first = kept.get(verdict.key)
    const { key, ...details } = verdict
    const loss = measuredLoss(finding, context)
    const next = { ...candidate, ...details, ...(loss && { loss }) }
    if (!first) kept.set(key, next)
    else if (!outdated(next) && (outdated(first) || preferSpelling(next, first, context))) {
      rejected.set(first.ref, 'duplicate')
      next.support = [
        { finding: first.finding, checkedAt: first.checkedAt },
        ...(first.support ?? []),
      ].slice(0, 20)
      kept.set(key, next)
    } else {
      rejected.set(ref, 'duplicate')
      if ((first.support?.length ?? 0) < 20) (first.support ??= []).push({ finding, checkedAt })
    }
  }
  return { suggestions: [...kept.values()], rejected }
}

export async function reviewedData(
  tx: Tx,
  s: Scope,
  context: Context,
  raw: TaskSuggestion[],
  chosen?: (finding: DataSnapshot) => boolean,
) {
  const held = await taskWork.reviewHolds(tx, s, raw)
  const { suggestions, rejected } = await review(
    raw.filter(({ ref }) => !held[ref]),
    context,
    chosen,
  )
  return { suggestions, held: [...rejected.values(), ...Object.values(held)] }
}

export async function recommendations(
  tx: Tx,
  s: Scope,
  chosen?: (finding: DataSnapshot) => boolean,
): Promise<TaskSuggestion[]> {
  return content.asRead(tx, async (part) => {
    const raw = await taskWork.suggestions(part, s)
    if (!raw.length) return []
    return (await reviewedData(part, s, await actionContext(part, s), raw, chosen)).suggestions
  })
}
