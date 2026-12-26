import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ruleSeverity } from '@crawlfoundry/contracts/evidence'
import { KeywordId, SerpType } from '@crawlfoundry/contracts/keywords'
import {
  type DiagnosisCounter,
  type DiagnosisGap,
  DiagnosisQuery,
  DiagnosisSignal,
  DiagnosisStrength,
  RankingDiagnosis,
} from '@crawlfoundry/contracts/rankings'
import {
  rankingDiagnosis,
  rankings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { lostLinks } from './link-insights.ts'
import { pagesAhead, rankingCourse } from './ranking-course.ts'
import { pageKey, traffic, type Query } from './rankings-depth.ts'

type Around = rankingDiagnosis.Around
type Signal = z.input<typeof DiagnosisSignal>
const dayMs = 86400000
const searched = 90
// Smaller differences are normal between two checks or two periods.
const noticeable = 0.7
const lost = ({ before, after }: Around) =>
  before?.pos && after ? (after.pos ?? after.depth + 1) - before.pos : 0
const same = (a: string, b: string) => pageKey(a) === pageKey(b)

// The most frequent value of a list with its number.
function most<T>(values: T[], key: (value: T) => string) {
  const groups = new Map<string, T[]>()
  for (const value of values) groups.set(key(value), [...(groups.get(key(value)) ?? []), value])
  const [first] = [...groups.values()].sort((a, b) => b.length - a.length)
  return first?.[0] === undefined ? undefined : { value: first[0], keywords: first.length }
}

// What the measurements of the lost keywords say about the pages of the website.
function pageSignals(rows: Around[]): Signal[] {
  const signals: Signal[] = []
  const half = (keywords: number) => keywords * 2 >= rows.length
  const moved = most(
    rows.flatMap(({ before, after }) =>
      before?.url && after?.url && !same(before.url, after.url)
        ? [{ from: before.url, to: after.url }]
        : [],
    ),
    ({ from, to }) => pageKey(from) + ' ' + pageKey(to),
  )
  if (moved)
    signals.push({
      cause: 'pageChanged',
      strength: half(moved.keywords) ? 'strong' : 'medium',
      ...moved.value,
      keywords: moved.keywords,
    })
  const wrong = most(
    rows.flatMap(({ after, target_page: targetPage }) =>
      after?.url && targetPage && !same(after.url, targetPage) ? [{ url: after.url, targetPage }] : [],
    ),
    ({ url, targetPage }) => pageKey(url) + ' ' + pageKey(targetPage),
  )
  if (wrong)
    signals.push({
      cause: 'wrongPage',
      strength: 'medium',
      ...wrong.value,
      keywords: wrong.keywords,
    })
  const several = rows.filter(
    ({ before, after }) => (after?.own_urls ?? 0) > 1 && (before?.own_urls ?? 0) <= 1,
  ).length
  if (several) signals.push({ cause: 'severalPages', strength: 'medium', keywords: several })
  return signals
}

function elementSignals(rows: Around[]): Signal[] {
  const items = SerpType.options.flatMap((type, i) => {
    const has = (bits: bigint) => (bits >> BigInt(i)) & 1n
    const keywords = rows.filter(
      ({ before, after }) =>
        before?.serp != null && after?.serp != null && has(after.serp) && !has(before.serp),
    ).length
    return keywords ? [{ type, keywords }] : []
  })
  return items.length
    ? [
        {
          cause: 'newElements',
          strength: 'weak',
          items: items.sort((a, b) => b.keywords - a.keywords),
        },
      ]
    : []
}

// The page itself in the website checks before and after the day.
function checkSignals(
  url: string,
  before: rankingDiagnosis.Check | null,
  after: rankingDiagnosis.Check | null,
): Signal[] {
  if (!after) return []
  const seen = { url, checkedAt: after.checked_at }
  if (after.status === null) return before ? [{ cause: 'pageMissing', strength: 'medium', ...seen }] : []
  if (after.status >= 400)
    return before && before.status! >= 400
      ? []
      : [{ cause: 'pageFailed', strength: 'strong', ...seen, status: after.status }]
  const signals: Signal[] = []
  if (after.noindex && !before?.noindex)
    signals.push({ cause: 'notIndexable', strength: 'strong', ...seen })
  if (!before || before.status !== 200) return signals
  if (before.title !== after.title)
    signals.push({
      cause: 'titleChanged',
      strength: 'medium',
      ...seen,
      before: before.title,
      after: after.title,
    })
  const fell = (a: number | null, b: number | null, least: number): a is number =>
    a !== null && b !== null && a >= least && b <= a * noticeable
  if (fell(before.words, after.words, 100))
    signals.push({
      cause: 'lessText',
      strength: 'medium',
      ...seen,
      before: before.words,
      after: after.words!,
    })
  // A partial check does not see every link.
  if (before.complete && after.complete && fell(before.incoming, after.incoming, 3))
    signals.push({
      cause: 'fewerLinks',
      strength: 'weak',
      ...seen,
      before: before.incoming,
      after: after.incoming!,
    })
  // Another rule set finds other things without any change to the page.
  if (before.rule_version === after.rule_version) {
    const known = new Set(rankingDiagnosis.knownRules(before.issues))
    const rules = rankingDiagnosis
      .knownRules(after.issues)
      .filter((rule) => ruleSeverity(rule) === 'error' && !known.has(rule))
    if (rules.length)
      signals.push({ cause: 'newFindings', strength: 'medium', ...seen, rules: rules.slice(0, 50) })
  }
  return signals
}

type Rival = Awaited<ReturnType<typeof rankingDiagnosis.passed>>[number]
function rivalSignals(rows: Around[], rivals: readonly Rival[]): Signal[] {
  if (!rivals.length) return []
  // Every website moves up by one place when the own one falls. Only more than that says something.
  const depth = Math.min(...rows.map(({ before }) => before?.depth ?? 100))
  const gained = (r: Rival) => (r.before ?? depth + 1) - r.after > 1
  const clear = rivals.some((r) => r.fixed || (gained(r) && r.keywords * 2 >= rows.length))
  const sorted = [...rivals].sort((a, b) => b.keywords - a.keywords || +gained(b) - +gained(a))
  const items = sorted.map(({ host, fixed, keywords, before, after }) => ({
    ...{ host, fixed, keywords, before, after },
  }))
  return [{ cause: 'rivalsPassed', strength: clear ? 'medium' : 'weak', items }]
}

function demandSignals(search: rankingDiagnosis.Search): Signal[] {
  const { from, to, previousFrom, previousTo, impressions } = search
  if (impressions.before < 50 || impressions.after > impressions.before * noticeable) return []
  const period = { from, to, previousFrom, previousTo }
  return [{ cause: 'lessDemand', strength: 'medium', ...impressions, ...period }]
}

// A loss of many keywords at once rarely comes from a single page.
function websiteSignals(website: { compared: number; lost: number }): Signal[] {
  if (website.compared < 10 || website.lost / website.compared < 0.3) return []
  const strength = website.lost * 2 >= website.compared ? 'strong' : 'medium'
  return [{ cause: 'wholeWebsite', strength, ...website }]
}

type Evidence = {
  rivals: readonly Rival[]
  url: string | undefined
  before: rankingDiagnosis.Check | null
  after: rankingDiagnosis.Check | null
  search: rankingDiagnosis.Search | null
  website: { compared: number; lost: number }
}
const strengths = DiagnosisStrength.options
const causes = DiagnosisSignal.options.map(({ shape }) => shape.cause.value)
const strongestFirst = (a: Signal, b: Signal) =>
  strengths.indexOf(a.strength) - strengths.indexOf(b.strength) ||
  causes.indexOf(a.cause) - causes.indexOf(b.cause)
// Every possible reason, strongest first. The list of losses names the first one, so both answer alike.
function signalsOf(rows: Around[], { rivals, url, before, after, search, website }: Evidence) {
  return [
    ...pageSignals(rows),
    ...elementSignals(rows),
    ...rivalSignals(rows, rivals),
    ...(url ? checkSignals(url, before, after) : []),
    ...(search ? demandSignals(search) : []),
    ...websiteSignals(website),
  ].sort(strongestFirst)
}

// What was looked at without a finding. A cause is only as good as what speaks against it.
function counterFacts(
  rows: Around[],
  signals: Signal[],
  { url, before, after, search, website }: Evidence,
): DiagnosisCounter[] {
  const facts: DiagnosisCounter[] = []
  const found = new Set(signals.map(({ cause }) => cause))
  const every = (value: (row: Around) => unknown) => rows.length > 0 && rows.every(value)
  const page = [
    ...(['pageFailed', 'notIndexable', 'titleChanged'] as const),
    ...(['lessText', 'fewerLinks', 'newFindings'] as const),
  ]
  if (url && before?.status === 200 && after?.status === 200 && !page.some((cause) => found.has(cause)))
    facts.push({
      fact: 'pageSame',
      url,
      checkedBefore: before.checked_at,
      checkedAt: after.checked_at,
    })
  if (every((row) => row.before?.url && row.after?.url && same(row.before.url, row.after.url)))
    facts.push({ fact: 'rankingPageSame', keywords: rows.length })
  if (website.compared >= 10 && website.lost / website.compared <= 0.1)
    facts.push({ fact: 'websiteStable', ...website })
  if (!found.has('rivalsPassed') && every((row) => row.before?.results && row.after?.results))
    facts.push({ fact: 'noNewRivals', keywords: rows.length })
  if (!found.has('newElements') && every((row) => row.before?.serp != null && row.after?.serp != null))
    facts.push({ fact: 'elementsSame', keywords: rows.length })
  if (search && rows.length) {
    const { clicks, impressions, position, from, to, previousFrom, previousTo } = search
    const period = { from, to, previousFrom, previousTo }
    if (impressions.before >= 50 && impressions.after > impressions.before * noticeable)
      facts.push({ fact: 'demandSame', ...impressions, ...period })
    if (
      clicks.before >= 10 &&
      clicks.after >= clicks.before * 0.9 &&
      position.before !== null &&
      position.after !== null &&
      position.after <= position.before + 0.5
    )
      facts.push({ fact: 'clicksSame', ...clicks, ...period })
  }
  return facts
}

// What the measurements around the day cannot answer.
function measurementGaps(all: Around[], rows: Around[]): DiagnosisGap[] {
  const gaps: DiagnosisGap[] = []
  if (!all.some(({ before }) => before)) gaps.push('noMeasurementBefore')
  if (!all.some(({ after }) => after)) gaps.push('noMeasurementAfter')
  if (!gaps.length && !all.some(({ before, after }) => before && after)) gaps.push('noMeasurementBefore')
  if (all.some(({ doubtful }) => doubtful)) gaps.push('unconfirmed')
  else if (!rows.length && !gaps.length) gaps.push('noLoss')
  if (rows.some(({ before, after }) => before!.serp === null || after!.serp === null))
    gaps.push('noElements')
  if (rows.some(({ before, after }) => !before!.results || !after!.results)) gaps.push('noResultList')
  return gaps
}

// Without these the comparison itself has no footing.
const first = new Set<DiagnosisGap>([
  'noLoss',
  'unconfirmed',
  'noMeasurementAfter',
  'noMeasurementBefore',
])
const nextOf = (gaps: DiagnosisGap[], signals: Signal[]) =>
  gaps.find((gap) => first.has(gap)) ?? signals[0]?.cause ?? gaps[0] ?? null
const measured = (side: Around['before']) =>
  side && { day: rankings.isoDay(side.day), position: side.pos, depth: side.depth, url: side.url }

// The keywords in question. A page nobody measured is an answer, an unknown keyword is not.
async function subject(tx: Tx, s: Scope, q: DiagnosisQuery, from: number, to: number) {
  if (q.url) return rankingDiagnosis.pageKeywords(tx, s, q.url, from, to)
  const ids = q.phrase ? await rankingDiagnosis.phraseKeywords(tx, s, q.phrase) : [q.keywordId!]
  if (!ids.length || (q.keywordId && !(await rankings.keyword(tx, s, q.keywordId))))
    throw new Fault('not_found')
  return ids
}

const firstPage = (row: Around | undefined) => row?.before?.url ?? row?.after?.url ?? undefined
// A monthly measurement lies further back than the days people ask for.
const reach = (days: number, fall: rankingDiagnosis.Fall) =>
  Math.min(searched, Math.max(days, fall.day - fall.before))
export type Ask = {
  ids: string[]
  page?: string | undefined
  // The day to look at. Without one the gap says why there is none.
  at: { day: number; days: number } | DiagnosisGap
  detected: boolean
  days: number
  // The time axis of the course.
  from: number
  to: number
}
// Everything the stored data says about the time around the day, and what it does not say.
async function evidenceOf(
  tx: Tx,
  s: Scope,
  ask: Ask,
  { day, days }: { day: number; days: number },
  { rows, lead, url }: { rows: Around[]; lead: Around | undefined; url: string | undefined },
): Promise<{ found: Evidence; gaps: DiagnosisGap[] }> {
  const gaps: DiagnosisGap[] = []
  const checks = url ? await rankingDiagnosis.checks(tx, s, [{ url, from: day }]) : undefined
  const before = checks?.pages[0]?.before ?? null
  const after = checks?.pages[0]?.since[0] ?? null
  if (checks?.open) {
    if (!before) gaps.push('noCheckBefore')
    if (!after) gaps.push('noCheckAfter')
  } else if (checks) gaps.push('checksClosed')
  const date = rankings.isoDay(day)
  const [search = null] = ask.page
    ? await rankingDiagnosis.search(tx, s, 'page', [{ key: ask.page, day: date }])
    : await rankingDiagnosis.search(tx, s, 'query', [{ key: lead?.normalized ?? '', day: date }])
  if (!search) gaps.push(await rankingDiagnosis.searchGap(tx, s, date))
  const rivals = await rankingDiagnosis.passed(tx, s, rows)
  const website = await rankingDiagnosis.websiteLoss(tx, s, day, days)
  return { found: { rivals, url, before, after, search, website }, gaps }
}

export async function diagnose(tx: Tx, s: Scope, ask: Ask): Promise<z.input<typeof RankingDiagnosis>> {
  const moment = typeof ask.at === 'string' ? undefined : ask.at
  const day = moment?.day
  const all = moment
    ? await rankingDiagnosis.around(
        tx,
        s,
        ask.ids.map((id) => ({ id, ...moment })),
      )
    : []
  const rows = all.filter((row) => lost(row) > 0).sort((a, b) => lost(b) - lost(a))
  const lead = rows[0] ?? all[0]
  const url = ask.page ?? firstPage(lead)
  const evidence = moment && (await evidenceOf(tx, s, ask, moment, { rows, lead, url }))
  const gaps = [
    ...(typeof ask.at === 'string' ? [ask.at] : measurementGaps(all, rows)),
    ...(evidence?.gaps ?? []),
  ]
  const found = evidence?.found
  const signals = found ? signalsOf(rows, found) : []
  const [id] = ask.ids
  const alone = id !== undefined && ask.ids.length === 1 ? id : undefined
  const course = alone
    ? await rankingCourse(tx, s, {
        ...{ id: alone, day, url, from: ask.from, to: ask.to },
        ...{ rivals: found?.rivals ?? [], search: found?.search ?? null },
      })
    : null
  const volume = alone && (await rankings.marketMetrics(tx, s, [alone])).volumes.get(alone)
  return {
    workspaceId: s.site,
    changeDate: day === undefined ? null : rankings.isoDay(day),
    detected: ask.detected,
    days: moment?.days ?? ask.days,
    keywords: (rows.length ? rows : all).slice(0, 25).map((row) => ({
      ...{ id: KeywordId.parse(row.id), phrase: row.phrase },
      ...{ before: measured(row.before), after: measured(row.after) },
    })),
    compared: all.filter(({ before, after }) => before && after).length,
    lost: rows.length,
    search: found?.search ?? null,
    signals,
    against: found ? counterFacts(rows, signals, found) : [],
    gaps,
    next: nextOf(gaps, signals),
    course,
    estimate: volume && rows[0] ? visits(volume, rows[0]) : null,
    ahead: alone ? await pagesAhead(tx, s, alone) : null,
  }
}
const visits = (volume: number, { before, after }: Around) => ({
  volume,
  before: traffic(volume, before!.pos, true)!,
  after: traffic(volume, after!.pos, true)!,
})

// The links to the page from other websites. They belong to an area with a right of its own, so
// they join afterwards. Their effect is slow and never sure, that keeps them a weak reason.
export async function withLinks(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  found: RankingDiagnosis,
  page?: string,
): Promise<RankingDiagnosis> {
  const [lead] = found.keywords
  const url = page ?? lead?.before?.url ?? lead?.after?.url
  if (!url || !found.changeDate) return found
  const links = await lostLinks(db, actor, id, url, found.changeDate)
  const signals = [...found.signals]
  const against = [...found.against]
  const gaps = [...found.gaps]
  if (links === 'no_right') gaps.push('linksClosed')
  else if (!links) gaps.push('noLinkLists')
  else if (links.domains.length)
    signals.push({
      ...{ cause: 'linksLost', strength: 'weak', url, before: links.before, after: links.after },
      ...{ domains: links.domains.length, items: links.domains.slice(0, 5) },
    })
  else if (links.before)
    against.push({ fact: 'linksSame', url, before: links.before, after: links.after })
  signals.sort(strongestFirst)
  return { ...found, signals, against, gaps, next: nextOf(gaps, signals) }
}

// Possible reasons for a loss of a keyword or a page, from stored data only.
export const diagnosisQuery =
  (db: Database, query: Query) =>
  (actor: Principal, id: WorkspaceId, input: z.input<typeof DiagnosisQuery>) => {
    const q = DiagnosisQuery.parse(input)
    const day = (iso: string | undefined) => (iso === undefined ? undefined : Date.parse(iso) / dayMs)
    const found = query(actor, id, RankingDiagnosis, async (tx, s) => {
      const today = Math.floor(Date.now() / dayMs)
      const [given, since, until] = [day(q.changeDate), day(q.from), day(q.to)]
      for (const [path, value] of Object.entries({ changeDate: given, from: since }))
        if (value !== undefined && value > today)
          throw new Fault('invalid_request', { fields: [{ path, issue: 'too_big' }] })
      const span = {
        from: (since ?? today) - searched,
        to: until ?? today,
        ...(since !== undefined && { least: since }),
      }
      const ids =
        given === undefined
          ? await subject(tx, s, q, span.from - q.days, span.to)
          : await subject(tx, s, q, given - q.days, given + q.days)
      const fall =
        given === undefined && ids.length ? await rankingDiagnosis.lossDay(tx, s, ids, span) : undefined
      const at =
        given === undefined
          ? fall && { day: fall.day, days: reach(q.days, fall) }
          : { day: given, days: q.days }
      const compared = !at && ids.length > 0 && (await rankingDiagnosis.measuredTwice(tx, s, ids, span))
      const center = at?.day ?? today
      return diagnose(tx, s, {
        ...{ ids, page: q.url, detected: fall !== undefined, days: q.days },
        at: at ?? (compared ? 'noLoss' : 'noMeasurementBefore'),
        from: since ?? center - q.days,
        to: until ?? Math.min(today, center + q.days),
      })
    })
    return found.then((value) => withLinks(db, actor, id, value, q.url))
  }

// The strongest possible reason of every loss on one page of the list, each around its own day.
export type Lost = { id: string; from: number; to: number }
export const lossMoments = async (tx: Tx, s: Scope, rows: readonly Lost[], days = 28) => {
  const found = await rankingDiagnosis.lossDays(tx, s, rows)
  return rows.map(({ id, from, to }) => {
    const fall = found.get(id) ?? { day: to, before: from }
    return { id, day: fall.day, days: reach(days, fall) }
  })
}
export async function lossCauses(tx: Tx, s: Scope, rows: readonly Lost[]) {
  const moments = await lossMoments(tx, s, rows)
  const at = new Map(moments.map((moment) => [moment.id, moment]))
  const around = (await rankingDiagnosis.around(tx, s, moments)).filter((row) => lost(row) > 0)
  const cases = around.map((row) => ({ row, url: firstPage(row), ...at.get(row.id)! }))
  const rivals = await rankingDiagnosis.passed(tx, s, around, true)
  const paged = cases.filter(({ url }) => url)
  const { pages } = await rankingDiagnosis.checks(
    tx,
    s,
    paged.map(({ url, day }) => ({ url: url!, from: day })),
  )
  const values = await rankingDiagnosis.search(
    tx,
    s,
    'query',
    cases.map(({ row, day }) => ({ key: row.normalized, day: rankings.isoDay(day) })),
  )
  // Most keywords are measured on the same days.
  const websites = new Map<string, { compared: number; lost: number }>()
  for (const { day, days } of cases)
    if (!websites.has(`${day} ${days}`))
      websites.set(`${day} ${days}`, await rankingDiagnosis.websiteLoss(tx, s, day, days))
  return new Map(
    cases.map((item, i) => {
      const checks = pages[paged.indexOf(item)]
      const [strongest] = signalsOf([item.row], {
        rivals: rivals.filter(({ id }) => id === item.id),
        url: item.url,
        ...{ before: checks?.before ?? null, after: checks?.since[0] ?? null },
        search: values[i] ?? null,
        website: websites.get(`${item.day} ${item.days}`)!,
      })
      return [item.id, strongest?.cause ?? null]
    }),
  )
}
