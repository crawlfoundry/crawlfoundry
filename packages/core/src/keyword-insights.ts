import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { nextOffset, sorted, type Gap } from '@crawlfoundry/contracts/keyword-answer'
import {
  historyPoints,
  KeywordChances,
  KeywordChancesQuery,
  KeywordGroups,
  KeywordGroupsQuery,
  KeywordHistory,
  KeywordHistoryQuery,
  KeywordOverlaps,
  KeywordOverlapsQuery,
  KeywordOverview,
  KeywordOverviewQuery,
  monthChange,
  StoredPage,
  StoredPageQuery,
  summaryOf,
  thinned,
} from '@crawlfoundry/contracts/keyword-insights'
import { KeywordId, Results } from '@crawlfoundry/contracts/keywords'
import {
  keywordInsights,
  keywords,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { rankedMonth } from './data-days.ts'
import { bestOrganic, ownPage } from './keywords.ts'
import { readingMetrics } from './keyword-discovery-sources.ts'
import { opportunity } from './keyword-discovery-text.ts'
import { moduleQuery } from './modules.ts'

// What the saved keywords say together (contracts/keyword-insights.ts). The figures come
// from the same selection as the keyword table and nothing is bought.

const day = 86400000
const dayStart = (date: string | undefined) =>
  date === undefined ? undefined : Date.parse(date + 'T00:00:00Z')
const dayEnd = (date: string | undefined) => {
  const start = dayStart(date)
  return start === undefined ? undefined : start + day
}
const gaps = (open: Partial<Record<'volume' | 'position', boolean>>): Gap[] => [
  ...(open.volume ? [{ fields: ['volume', 'difficulty'], reason: 'not_measured' as const }] : []),
  ...(open.position ? [{ fields: ['position'], reason: 'not_measured' as const }] : []),
]
const answered = (s: Scope, asOf: number | null) => ({
  workspaceId: s.site,
  asOf,
  source: 'mixed' as const,
})

// Programs name a keyword by its ID or its phrase. Undefined: no keyword has that name.
export async function namedKeyword(tx: Tx, s: Scope, reference: string) {
  const matches = await keywordInsights.find(tx, s, reference)
  if (matches.length > 1)
    throw new Fault('invalid_request', {
      fields: [{ path: 'keywordId', issue: 'ambiguous', matches }],
    })
  return matches[0]?.id
}
export function findKeyword(db: Database, actor: Principal, site: WorkspaceId, reference: string) {
  return moduleQuery('keywords', db, actor, site, KeywordId, (tx, s) => namedKeyword(tx, s, reference))
}

export function keywordOverview(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: KeywordOverviewQuery,
): Promise<KeywordOverview> {
  const { filter } = KeywordOverviewQuery.parse(input)
  return moduleQuery('keywords', db, actor, site, KeywordOverview, async (tx, s) => {
    const table = await keywords.library(tx, s, { ...filter, order: 'phrase', desc: false, page: 1 })
    const { open, positions, at } = await keywordInsights.open(tx, s, filter)
    const { summary } = table
    return {
      ...answered(s, at),
      coverage: { known: summary.volumeCount, total: table.total },
      missing: gaps({ volume: open.withoutVolume > 0, position: open.withoutPosition > 0 }),
      total: table.total,
      tracked: table.tracked,
      figures: {
        volume: summary.volume,
        volumeCount: summary.volumeCount,
        difficulty: summary.difficulty,
        difficultyCount: summary.difficultyCount,
        withFigures: table.withMetrics,
        withPosition: table.withSerp,
        topThree: summary.topThree,
        topTen: table.topTen,
        unconfirmed: table.unconfirmed,
      },
      movement: { up: summary.up, down: summary.down, new: summary.new },
      positions,
      intents: table.intents,
      stages: table.stages,
      demand: table.demand,
      demandChange: monthChange(table.demand),
      open,
    }
  })
}

export function keywordGroups(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: KeywordGroupsQuery,
): Promise<KeywordGroups> {
  const query = KeywordGroupsQuery.parse(input)
  const { by, offset } = query
  return moduleQuery('keywords', db, actor, site, KeywordGroups, async (tx, s) => {
    const { state, total, rows } = await keywordInsights.groups(tx, s, {
      ...query,
      sort: sorted(query.sort),
    })
    return {
      ...answered(s, state.at),
      coverage: { known: state.known, total: state.keywords },
      missing: gaps({ volume: state.known < state.keywords }),
      by,
      keywords: state.keywords,
      total,
      next: nextOffset(offset, rows.length, total),
      rows,
    }
  })
}

export function keywordHistory(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: KeywordHistoryQuery,
): Promise<KeywordHistory> {
  const { id, from, to, interval } = KeywordHistoryQuery.parse(input)
  return moduleQuery('keywords', db, actor, site, KeywordHistory, async (tx, s) => {
    const phrase = await keywordInsights.name(tx, s, id)
    if (phrase === undefined) throw new Fault('not_found')
    const newestFirst = await keywordInsights.positions(tx, s, id, {
      from: dayStart(from),
      until: dayEnd(to),
      limit: historyPoints,
    })
    const positions = thinned(newestFirst.reverse(), interval)
    const readings = (await keywordInsights.figures(tx, s, id)).flatMap(({ at, value }) => {
      const found = readingMetrics(value)
      return found ? [{ at, found }] : []
    })
    readings.reverse()
    // Every reading brings its own months. A newer one corrects an older one.
    const months = new Map(
      readings.flatMap(({ found }) => found.trend.map(({ month, volume }) => [month, volume] as const)),
    )
    const demand = [...months]
      .map(([month, volume]) => ({ month, volume }))
      .filter(({ month }) => (!from || month >= from.slice(0, 8) + '01') && (!to || month <= to))
      .sort((a, b) => a.month.localeCompare(b.month))
    return {
      ...answered(s, Math.max(0, positions.at(-1)?.at ?? 0, readings.at(-1)?.at ?? 0) || null),
      coverage: {
        known: positions.filter((point) => point.position !== null).length,
        total: positions.length,
      },
      missing: gaps({ volume: !readings.length, position: !positions.length }),
      id,
      phrase,
      interval,
      positions,
      summary: summaryOf(positions),
      demand: demand.slice(-120),
      figures: readings.map(({ at, found: { volume, difficulty, cpc, competition } }) => ({
        at,
        volume,
        difficulty,
        cpc,
        competition,
      })),
    }
  })
}

export function storedPage(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: StoredPageQuery,
): Promise<StoredPage> {
  const { id, day: wanted } = StoredPageQuery.parse(input)
  return moduleQuery('keywords', db, actor, site, StoredPage, async (tx, s) => {
    const phrase = await keywordInsights.name(tx, s, id)
    if (phrase === undefined) throw new Fault('not_found')
    const days = await keywordInsights.days(tx, s, id)
    const from = dayStart(wanted)
    const reading = await keywordInsights.page(tx, s, id, from)
    // The full page is deleted after a while, its position stays.
    const [point] = await keywordInsights.positions(tx, s, id, {
      from: from ?? reading?.at,
      until: dayEnd(wanted),
      limit: 1,
    })
    const page = reading && Results.parse(reading.value)
    const own = page && bestOrganic(s.domain, { kind: 'serp', value: page })
    const position = page ? (own?.organic ?? null) : (point?.position ?? null)
    const at = reading?.at ?? point?.at ?? null
    const results = page?.results ?? []
    return {
      ...answered(s, at),
      coverage: { known: page ? 1 : 0, total: 1 },
      missing: page
        ? []
        : [{ fields: ['results'], reason: point ? ('expired' as const) : ('not_measured' as const) }],
      id,
      phrase,
      day: at === null ? null : new Date(at).toISOString().slice(0, 10),
      days,
      position,
      url: own && !own.cut ? own.url : page ? null : (point?.url ?? null),
      depth: page?.depth ?? point?.depth ?? null,
      ...(page?.unknown && { unknown: page.unknown }),
      results: results.map(({ absolute, organic, url, title, cut }) => ({
        absolute,
        position: organic,
        url,
        host: new URL(url).hostname,
        title,
        own: ownPage(s.domain, url),
        cut: cut === true,
      })),
      types: page?.types ?? null,
      questions: page?.questions ?? [],
      related: page?.related ?? [],
    }
  })
}

export function keywordOverlaps(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: KeywordOverlapsQuery,
): Promise<KeywordOverlaps> {
  const { kind, filter, limit, offset } = KeywordOverlapsQuery.parse(input)
  const read = {
    own_pages: keywordInsights.ownPages,
    wrong_page: keywordInsights.wrongPages,
    same_results: keywordInsights.sameResults,
  }[kind]
  return moduleQuery('keywords', db, actor, site, KeywordOverlaps, async (tx, s) => {
    const { state, total, rows } = await read(tx, s, { filter, limit, offset })
    return {
      ...answered(s, state.at),
      coverage: { known: state.known, total: state.checked },
      missing: state.checked ? [] : gaps({ position: true }),
      kind,
      checked: state.checked,
      total,
      next: nextOffset(offset, rows.length, total),
      rows,
    }
  })
}

export function keywordChances(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: KeywordChancesQuery,
): Promise<KeywordChances> {
  const query = KeywordChancesQuery.parse(input)
  return moduleQuery('keywords', db, actor, site, KeywordChances, async (tx, s) => {
    const period = await rankedMonth(tx, s)
    const { state, reasons, total, rows } = await keywordInsights.chances(tx, s, {
      ...query,
      from: period.from,
      sort: sorted(query.sort),
    })
    return {
      ...answered(s, state.at),
      source: 'calculated' as const,
      coverage: { known: state.known, total: state.total },
      missing: gaps({ volume: state.known < state.total }),
      period,
      reasons,
      total,
      next: nextOffset(query.offset, rows.length, total),
      rows: rows.map((row) => ({ ...row, chance: opportunity(row) })),
    }
  })
}
