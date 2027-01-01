import { discoveryPage } from './keyword-discovery-groups.ts'
import type { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { nextOffset, pageRows, sorted, type Gap } from '@crawlfoundry/contracts/keyword-answer'
import {
  type CandidateSort,
  DiscoverySource,
  type StartMarket,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Intent, metricDetails, normalize } from '@crawlfoundry/contracts/keywords'
import {
  askedModels,
  CompareRunsQuery,
  ComparedRuns,
  orderTopics,
  researchKeyword,
  ResearchKeywords,
  ResearchKeywordsQuery,
  ResearchQuestions,
  ResearchRunQuery,
  ResearchStarts,
  ResearchSubqueries,
  ResearchTopics,
  ResearchTopicsQuery,
  startQueries,
  StoredFigures,
  StoredFiguresQuery,
  SubqueriesQuery,
  subqueries,
  trendChange,
} from '@crawlfoundry/contracts/research'
import {
  keywordDiscovery as store,
  keywordInsights,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { candidateFilter } from './keyword-discovery-enrich.ts'
import { currentRun, findRun } from './keyword-discovery-runs.ts'
import { readingMetrics } from './keyword-discovery-sources.ts'
import { fold } from './keyword-discovery-text.ts'
import { fanoutMatrix, runTopics, searchStarts } from './keyword-discovery-views.ts'
import { moduleQuery } from './modules.ts'

// Keyword research as short answers for programs (contracts/research.ts). They read the
// same stored rows and use the same calculations as the page. Nothing here buys anything.

const figures = ['volume', 'difficulty', 'cpc', 'intent']
const gapOf: Record<z.infer<typeof store.Held>[number], Gap> = {
  keywords: { fields: ['rows'], reason: 'not_shared' },
  figures: { fields: figures, reason: 'not_shared' },
  positions: { fields: ['position'], reason: 'not_shared' },
  search_console: { fields: ['rows', 'position'], reason: 'no_right' },
}
// Why rows or figures of a run are missing. more: some of its rows have no figures.
async function missing(tx: Tx, run: store.RunRow, more: boolean): Promise<Gap[]> {
  const held = await store.gaps(tx, run.id)
  return [
    ...held.map((part) => gapOf[part]),
    ...(more && !held.includes('figures') ? [{ fields: figures, reason: 'not_measured' as const }] : []),
  ]
}
// Volumes of a run are bought or were stored with a saved keyword.
async function measured(tx: Tx, s: Scope, run: store.RunRow) {
  const { total, known, at } = await store.measuredState(tx, s.site, run)
  return {
    workspaceId: s.site,
    asOf: at,
    source: 'purchased' as const,
    coverage: { known, total },
    missing: await missing(tx, run, known < total),
  }
}

export function researchKeywords(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResearchKeywordsQuery,
): Promise<ResearchKeywords> {
  const { run: number, filter, sort, limit, offset } = ResearchKeywordsQuery.parse(input)
  const { by, desc } = sorted<CandidateSort>(sort)
  const query = { ...candidateFilter({ ...filter, sort: by, desc }), pageSize: limit, offset }
  return currentRun(db, actor, site, number, ResearchKeywords, async (tx, s, run) => {
    const page = await discoveryPage(tx, s.site, run, query)
    const { rows } = page
    const all = rows.flatMap((row) => ('variants' in row ? [row, ...row.variants] : [row]))
    const names = await store.topicNames(tx, s.site, run.id, [
      ...new Set(all.flatMap((row) => row.topic ?? [])),
    ])
    return {
      ...(await measured(tx, s, run)),
      run: run.number,
      total: page.total,
      next: nextOffset(offset, rows.length, page.total),
      ...('groups' in page && { groups: page.groups }),
      rows: rows.map((row) => ({
        ...researchKeyword(row, names),
        ...('variants' in row && {
          group: row.group,
          variants: row.variants.map((variant) => researchKeyword(variant, names)),
        }),
      })),
      counts: {
        excluded: page.excluded,
        tabs: page.tabs,
        sources: Object.fromEntries(
          DiscoverySource.options.map((k) => [k, page.sources[k] ?? 0]),
        ) as Record<DiscoverySource, number>,
        intents: Object.fromEntries(Intent.options.map((k) => [k, page.intents[k] ?? 0])) as Record<
          Intent,
          number
        >,
      },
    }
  })
}

export function researchTopics(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResearchTopicsQuery,
): Promise<ResearchTopics> {
  const { run: number, sort, ...page } = ResearchTopicsQuery.parse(input)
  return currentRun(db, actor, site, number, ResearchTopics, async (tx, s, run) => {
    const { topics, unassigned } = await runTopics(tx, s, run)
    return {
      ...(await measured(tx, s, run)),
      run: run.number,
      unassigned,
      ...pageRows(orderTopics(topics, sort), page),
    }
  })
}

export function researchQuestions(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ResearchRunQuery,
): Promise<ResearchQuestions> {
  const { run: number, ...page } = ResearchRunQuery.parse(input)
  return currentRun(db, actor, site, number, ResearchQuestions, async (tx, s, run) => {
    const words = await store.questionWords(tx, s.site, run)
    const total = words.reduce((sum, row) => sum + row.count, 0)
    const known = words.reduce((sum, row) => sum + row.measured, 0)
    return {
      workspaceId: s.site,
      asOf: Math.max(0, ...words.map((row) => row.at ?? 0)) || null,
      source: 'mixed' as const,
      coverage: { known, total },
      missing: await missing(tx, run, known < total),
      run: run.number,
      ...pageRows(
        words.map(({ word, count, volume, measured, examples }) => ({
          word,
          count,
          volume,
          measured,
          examples,
        })),
        page,
      ),
    }
  })
}

export function researchSubqueries(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: SubqueriesQuery,
): Promise<ResearchSubqueries> {
  const { run: number, origin, model, ...page } = SubqueriesQuery.parse(input)
  return moduleQuery('keywords', db, actor, site, ResearchSubqueries, async (tx, s) => {
    const run = await findRun(tx, s, number)
    const matrix = await fanoutMatrix(tx, s, run)
    const models = askedModels(matrix)
    const rows = subqueries(matrix).filter(
      (row) => (!origin || row.origin === origin) && (!model || row.models.includes(model)),
    )
    const known = rows.filter((row) => row.volume !== null).length
    // Models that never name their searches leave no rows, which is not the same as none.
    const silent = models.some((x) => x.notExposed > 0)
    return {
      workspaceId: s.site,
      asOf: await store.fanoutAt(tx, s.site, run.id),
      source: 'purchased' as const,
      coverage: { known, total: rows.length },
      missing: [
        ...(models.length ? [] : [{ fields: ['rows', 'models'], reason: 'not_measured' as const }]),
        ...(silent ? [{ fields: ['rows'], reason: 'not_delivered' as const }] : []),
        ...(known < rows.length ? [{ fields: ['volume'], reason: 'not_measured' as const }] : []),
      ],
      run: run.number,
      models,
      ...pageRows(rows, page),
    }
  })
}

export function researchStarts(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  region?: StartMarket,
): Promise<ResearchStarts> {
  return moduleQuery('keywords', db, actor, site, ResearchStarts, async (tx, s) => {
    const starts = await searchStarts(tx, s, region)
    const rows = region ? (starts.untracked ?? []) : startQueries(starts)
    return {
      workspaceId: s.site,
      asOf: starts.fetchedAt,
      source: 'search_console' as const,
      coverage: { known: rows.length, total: starts.queries },
      missing: starts.source === 'none' ? [{ fields: ['rows'], reason: 'not_connected' as const }] : [],
      period: starts.period,
      rows,
    }
  })
}

export function compareRuns(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: CompareRunsQuery,
): Promise<ComparedRuns> {
  const { run: number, other: against, side, limit, offset } = CompareRunsQuery.parse(input)
  return currentRun(db, actor, site, number, ComparedRuns, async (tx, s, run) => {
    const other = await findRun(tx, s, against)
    // Volumes of two countries or languages do not belong into one table.
    if (other.id === run.id || other.market !== run.market || other.language !== run.language)
      throw new Fault('invalid_request', { fields: [{ path: 'other', issue: 'invalid_value' }] })
    const found = await store.comparedRuns(tx, s.site, run, other, { side, limit, offset })
    const total = found.sides[side]
    return {
      workspaceId: s.site,
      asOf: found.state.at,
      source: 'purchased' as const,
      coverage: { known: found.state.known, total },
      missing: await missing(tx, run, found.state.known < total),
      run: run.number,
      other: other.number,
      sides: found.sides,
      total,
      next: nextOffset(offset, found.rows.length, total),
      rows: found.rows,
    }
  })
}

// Figures the website already holds for any phrases, free of charge. Saved keywords
// answer as in the keyword database, everything else from earlier research.
export function storedFigures(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof StoredFiguresQuery>,
): Promise<StoredFigures> {
  const { market, language, phrases } = StoredFiguresQuery.parse(input)
  return moduleQuery('keywords', db, actor, site, StoredFigures, async (tx, s) => {
    const found = await keywordInsights.stored(tx, s, {
      market,
      language,
      phrases: phrases.map((phrase) => ({ normalized: normalize(phrase), key: fold(phrase) })),
    })
    const held = await store.heldFigures(tx, market, language, phrases.map(fold))
    const rows = phrases.map((phrase) => {
      const hit = found.get(normalize(phrase))
      const value = hit && readingMetrics(hit.value)
      return {
        phrase,
        volume: value?.volume ?? null,
        change: value ? trendChange(value.trend) : null,
        difficulty: value?.difficulty ?? null,
        cpc: value?.cpc ?? null,
        competition: value?.competition ?? null,
        intent: value?.intent ?? null,
        ...metricDetails(value),
        trend: value?.trend ?? [],
        measuredAt: value ? hit.at : null,
        withheld: !value && held.has(fold(phrase)),
      }
    })
    if (rows.every((row) => row.withheld)) throw new Fault('not_shared')
    const known = rows.filter((row) => row.volume !== null).length
    const open = rows.filter((row) => row.volume === null && !row.withheld).length
    return {
      workspaceId: s.site,
      asOf: Math.max(0, ...rows.map((row) => row.measuredAt ?? 0)) || null,
      source: 'mixed' as const,
      coverage: { known, total: rows.length },
      missing: [
        ...(rows.some((row) => row.withheld) ? [gapOf.figures] : []),
        ...(open ? [{ fields: figures, reason: 'not_measured' as const }] : []),
      ],
      rows,
    }
  })
}
