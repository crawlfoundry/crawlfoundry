import { z } from 'zod'
import { PeriodChoice } from '@crawlfoundry/contracts/agent/measurement'
import {
  SearchOpportunityQuery,
  SearchTableQuery,
  type SearchOpportunities,
  type SearchTable,
} from '@crawlfoundry/contracts/agent/search'
import {
  BehaviorPagesQuery,
  VisitorBreakdownQuery,
  type BehaviorPages,
  type VisitorBreakdown,
} from '@crawlfoundry/contracts/agent/visitors'
import { IndexExport, IndexFilter, type IndexPage } from '@crawlfoundry/contracts/index-monitor'
import { indexMonitor, measuredReports, type Database } from '@crawlfoundry/database'
import { columns } from './audit-exports.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { Fault } from './fault.ts'
import { allWindows } from './listing.ts'
import { moduleQuery } from './modules.ts'
import { searchOpportunities, searchPerformance, searchTable } from './search-reader.ts'
import { behaviorPages, visitorBreakdown, visitorPerformance } from './visitor-reader.ts'

// Search Console, index, visitors and behavior as files, from the same lists the app and
// programs read. An unmeasured value stays empty and never becomes zero.
type Item<T> = T extends { items: (infer R)[] } ? R : never
const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString())
const { last, period } = PeriodChoice.shape
const course = z.strictObject({ last, period })

type Hit = Pick<
  Item<SearchTable>,
  'query' | 'page' | 'clicks' | 'impressions' | 'ctr' | 'position' | 'change' | 'searchAi'
>
function searchColumns<R extends Hit>(by: SearchTableQuery['by']) {
  const column = columns<R>()
  return [
    ...(by === 'page'
      ? []
      : [column('query', ['Suchanfrage', 'Search query'], 'text', 45, (r) => r.query)]),
    ...(by === 'query' ? [] : [column('page', ['Seite', 'Page'], 'text', 60, (r) => r.page)]),
    column('clicks', ['Klicks', 'Clicks'], 'number', 10, (r) => r.clicks),
    column('impressions', ['Impressionen', 'Impressions'], 'number', 14, (r) => r.impressions),
    ...(by === 'page'
      ? [
          column(
            'ai_from',
            ['Google-KI ab', 'Google AI from'],
            'date',
            14,
            (r) => r.searchAi?.current.period.from ?? null,
          ),
          column(
            'ai_to',
            ['Google-KI bis', 'Google AI to'],
            'date',
            14,
            (r) => r.searchAi?.current.period.to ?? null,
          ),
          column(
            'ai_clicks',
            ['Google-KI-Klicks', 'Google AI clicks'],
            'number',
            18,
            (r) => r.searchAi?.current.values.clicks ?? null,
          ),
          column(
            'ai_impressions',
            ['Google-KI-Einblendungen', 'Google AI impressions'],
            'number',
            24,
            (r) => r.searchAi?.current.values.impressions ?? null,
          ),
        ]
      : []),
    column('ctr', ['Klickrate in %', 'CTR in %'], 'number', 14, (r) => r.ctr),
    column('position', ['Position', 'Position'], 'number', 10, (r) => r.position),
    column(
      'clicks_change',
      ['Klicks in %', 'Clicks change in %'],
      'number',
      16,
      (r) => r.change?.clicks ?? null,
    ),
    column(
      'position_change',
      ['Plätze gewonnen', 'Places gained'],
      'number',
      16,
      (r) => r.change?.position ?? null,
    ),
  ]
}
const day = <T>() => columns<{ from: string; values: T | null }>()
const searchDay = columns<{
  from: string
  searchAi?: { clicks: number; impressions: number } | undefined
  values: {
    clicks: number
    impressions: number
    ctr: number | null
    position: number | null
  } | null
}>()
const visitorDay = day<Record<'visitors' | 'visits' | 'views' | 'bounce' | 'duration', number | null>>()
const indexRow = columns<IndexPage>()
const share = columns<Item<VisitorBreakdown>>()
const activity = columns<Item<BehaviorPages>>()

export function measurementExports(db: Database): ExportSource[] {
  const table = (kind: string, by: SearchTableQuery['by']) =>
    exportSource({
      kind,
      filter: z.strictObject(SearchTableQuery.shape).omit({ limit: true, offset: true, by: true }),
      open: ({ actor, owner, filter, missing }) => ({
        columns: searchColumns(by),
        pages: allWindows(
          (range) => searchTable(db, actor, siteOf(owner), { ...filter, by, ...range }),
          missing,
        ),
      }),
    })
  return [
    table('search_console.queries', 'query'),
    table('search_console.pages', 'page'),
    table('search_console.query_pages', 'queryPage'),
    exportSource({
      kind: 'search_console.opportunities',
      filter: SearchOpportunityQuery.omit({ limit: true, offset: true, locale: true }),
      open: ({ actor, owner, filter, locale, missing }) => {
        const column = columns<Item<SearchOpportunities>>()
        return {
          columns: [
            column('kind', ['Art', 'Kind'], 'text', 12, (r) => r.kind),
            ...searchColumns<Item<SearchOpportunities>>('queryPage'),
            column('advice', ['Nächster Schritt', 'Next step'], 'text', 80, (r) => r.advice),
          ],
          pages: allWindows(
            (range) => searchOpportunities(db, actor, siteOf(owner), { ...filter, locale, ...range }),
            missing,
          ),
        }
      },
    }),
    exportSource({
      kind: 'search_console.days',
      filter: course,
      open: ({ actor, owner, filter, missing }) => ({
        columns: [
          searchDay('date', ['Tag', 'Day'], 'date', 12, (r) => r.from),
          searchDay('clicks', ['Klicks', 'Clicks'], 'number', 10, (r) => r.values?.clicks ?? null),
          searchDay(
            'impressions',
            ['Impressionen', 'Impressions'],
            'number',
            14,
            (r) => r.values?.impressions ?? null,
          ),
          searchDay(
            'ai_clicks',
            ['Google-KI-Klicks', 'Google AI clicks'],
            'number',
            18,
            (r) => r.searchAi?.clicks ?? null,
          ),
          searchDay(
            'ai_impressions',
            ['Google-KI-Einblendungen', 'Google AI impressions'],
            'number',
            24,
            (r) => r.searchAi?.impressions ?? null,
          ),
          searchDay('ctr', ['Klickrate in %', 'CTR in %'], 'number', 14, (r) => r.values?.ctr ?? null),
          searchDay(
            'position',
            ['Position', 'Position'],
            'number',
            10,
            (r) => r.values?.position ?? null,
          ),
        ],
        pages: allWindows(async () => {
          const found = await searchPerformance(db, actor, siteOf(owner), { ...filter, interval: 'day' })
          if (!('current' in found)) return found
          const days = new Map(found.searchAi?.days?.map((row) => [row.date, row]))
          const items = (found.series ?? []).map((row) => ({ ...row, searchAi: days.get(row.from) }))
          return { items, next: null }
        }, missing),
      }),
    }),
    exportSource({
      kind: 'search_console.index',
      filter: IndexFilter,
      open: ({ actor, owner, filter, missing }) => ({
        columns: [
          indexRow('path', ['Seite', 'Page'], 'text', 60, (r) => r.path),
          indexRow('status', ['Indexstatus', 'Index status'], 'text', 16, (r) => r.status),
          indexRow('checked_at', ['Geprüft am', 'Checked at'], 'date', 20, (r) => iso(r.checkedAt)),
          indexRow('crawled_at', ['Von Google besucht', 'Crawled by Google'], 'date', 20, (r) =>
            iso(r.crawledAt),
          ),
          indexRow('clicks', ['Klicks', 'Clicks'], 'number', 10, (r) => r.clicks),
          indexRow('impressions', ['Impressionen', 'Impressions'], 'number', 14, (r) => r.impressions),
          indexRow('change', ['Veränderung', 'Change'], 'text', 14, (r) => r.move?.kind ?? null),
        ],
        pages: (async function* () {
          for (let after: number | null = 0; after !== null;) {
            const from: number = after
            const found = await moduleQuery(
              'googleSearch',
              db,
              actor,
              siteOf(owner),
              IndexExport,
              async (tx, s) => {
                const source = (await measuredReports.report(tx, s, 'googleSearch'))?.source.id
                const rows = source && (await indexMonitor.rows(tx, s, { source, filter, after: from }))
                if (!rows) {
                  if (!missing || from) throw new Fault('not_found')
                  missing(source ? 'not_measured' : 'not_connected')
                  return { workspaceId: s.site, rows: [], next: null }
                }
                return { workspaceId: s.site, ...rows }
              },
            )
            yield found.rows
            after = found.next
          }
        })(),
      }),
    }),
    exportSource({
      kind: 'visitors.breakdown',
      filter: VisitorBreakdownQuery.omit({ limit: true, offset: true }),
      open: ({ actor, owner, filter, missing }) => ({
        file: 'visitors-' + filter.by,
        columns: [
          share('name', ['Name', 'Name'], 'text', 60, (r) => r.name),
          share('value', ['Wert', 'Value'], 'number', 12, (r) => r.value),
          share('before', ['Vorzeitraum', 'Previous period'], 'number', 16, (r) => r.before),
          share('share', ['Anteil in %', 'Share in %'], 'number', 14, (r) => r.share),
          share('change', ['Veränderung in %', 'Change in %'], 'number', 18, (r) => r.change),
        ],
        pages: allWindows(
          (range) => visitorBreakdown(db, actor, siteOf(owner), { ...filter, ...range }),
          missing,
        ),
      }),
    }),
    exportSource({
      kind: 'visitors.days',
      filter: course,
      open: ({ actor, owner, filter, missing }) => ({
        columns: [
          visitorDay('date', ['Tag', 'Day'], 'date', 12, (r) => r.from),
          visitorDay(
            'visitors',
            ['Besucher', 'Visitors'],
            'number',
            12,
            (r) => r.values?.visitors ?? null,
          ),
          visitorDay('visits', ['Besuche', 'Visits'], 'number', 12, (r) => r.values?.visits ?? null),
          visitorDay(
            'views',
            ['Seitenaufrufe', 'Page views'],
            'number',
            14,
            (r) => r.values?.views ?? null,
          ),
          visitorDay(
            'bounce',
            ['Absprungrate in %', 'Bounce rate in %'],
            'number',
            18,
            (r) => r.values?.bounce ?? null,
          ),
          visitorDay(
            'duration',
            ['Dauer in Sekunden', 'Duration in seconds'],
            'number',
            18,
            (r) => r.values?.duration ?? null,
          ),
        ],
        pages: allWindows(async () => {
          const found = await visitorPerformance(db, actor, siteOf(owner), {
            ...filter,
            interval: 'day',
          })
          return 'current' in found ? { items: found.series ?? [], next: null } : found
        }, missing),
      }),
    }),
    exportSource({
      kind: 'behavior.pages',
      filter: BehaviorPagesQuery.omit({ limit: true, offset: true, locale: true }),
      open: ({ actor, owner, filter, locale, missing }) => ({
        columns: [
          activity('path', ['Seite', 'Page'], 'text', 60, (r) => r.path),
          activity('views', ['Seitenaufrufe', 'Page views'], 'number', 14, (r) => r.views),
          activity('reach', ['Weit gelesen in %', 'Read far in %'], 'number', 18, (r) => r.reach),
          activity('clicks', ['Klicks', 'Clicks'], 'number', 10, (r) => r.clicks),
          activity('dead', ['Klicks ohne Wirkung', 'Dead clicks'], 'number', 18, (r) => r.dead),
          activity('rage', ['Mehrfachklicks', 'Rage clicks'], 'number', 16, (r) => r.rage),
          activity('hint', ['Hinweis', 'Hint'], 'text', 12, (r) => r.hint),
          activity('advice', ['Nächster Schritt', 'Next step'], 'text', 80, (r) => r.advice),
        ],
        pages: allWindows(
          (range) => behaviorPages(db, actor, siteOf(owner), { ...filter, locale, ...range }),
          missing,
        ),
      }),
    }),
  ]
}
