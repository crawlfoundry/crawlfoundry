import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AnalysisQuery, DuelQuery } from '@crawlfoundry/contracts/competitors'
import {
  CompetitorHeatmapQuery,
  exportLimit,
  ExportQuery,
  rankingPageLimit,
  type CompetitorHeatmap,
} from '@crawlfoundry/contracts/rankings'
import type { Database, Principal } from '@crawlfoundry/database'
import { withheldKeywordData } from './agent-context.ts'
import { competitorAnalysisService } from './competitors.ts'
import { columnsOf, pagesOf, type Words } from './export-columns.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { exportableKeywords } from './ranking-exports.ts'
import { rankingService } from './rankings.ts'

// What the own rank tracking says about the website and its competitors, as files: topics, places
// per keyword and two domains head to head. Each domain is a column of its own.

const relations = {
  ahead: ['Vorne', 'Ahead'],
  behind: ['Dahinter', 'Behind'],
  onlyThem: ['Nur Wettbewerber', 'Only competitors'],
  onlyUs: ['Nur eigene Website', 'Only own website'],
} as const satisfies Record<string, Words>

const TopicFilter = AnalysisQuery.extend({ groupBy: z.enum(['topics', 'lists', 'terms']) })
const DuelFilter = z.strictObject(DuelQuery.shape)

type Place = CompetitorHeatmap['rows'][number]
type Topic = { name: string | null; keywords: number; gap: number | null; top10: number[] }
type Point = { phrase: string; volume: number | null; a: number | null; b: number | null }
const place = columnsOf<Place>()
const topic = columnsOf<Topic>()
const point = columnsOf<Point>()
const named = (host: string): Words => [host, host]
const phrase = ['Keyword', 'Keyword'] as const
const volume = ['Suchvolumen im Monat', 'Monthly searches'] as const

export function competitorExports(db: Database): ExportSource[] {
  const analysis = competitorAnalysisService(db)
  const rankings = rankingService(db)
  // A program sees search volume only if its agreement covers its own way.
  const volumes = async (actor: Principal, site: WorkspaceId) =>
    actor.kind === 'session' || !(await withheldKeywordData(db, actor, site)).includes('metrics')
  const release = (
    actor: Principal,
    site: WorkspaceId,
    { period, filter }: z.output<typeof AnalysisQuery>,
  ) => exportableKeywords(db, actor, site, ExportQuery.parse({ period, filter }))
  return [
    exportSource({
      kind: 'competitors.topics',
      filter: TopicFilter,
      async open({ actor, owner, filter: { groupBy, ...query } }) {
        const site = siteOf(owner)
        await release(actor, site, query)
        const shown = await volumes(actor, site)
        const data = await analysis.analysis(actor, site, query)
        return {
          file: 'competitors-topics',
          columns: [
            topic('name', ['Thema', 'Topic'], 'text', (r) => r.name),
            topic('keywords', ['Keywords', 'Keywords'], 'number', (r) => r.keywords),
            topic(
              'gap_volume',
              ['Entgangene Suchen im Monat', 'Missed monthly searches'],
              'number',
              (r) => r.gap,
            ),
            ...data.hosts.map(({ host }, i) =>
              topic(
                'top10_' + host,
                [`Top 10 ${host}`, `Top 10 ${host}`],
                'number',
                (r) => r.top10[i] ?? 0,
              ),
            ),
          ],
          pages: [
            data[groupBy].map((row) => ({
              name: row.topic,
              keywords: row.keywords,
              gap: shown ? row.gapVolume : null,
              top10: row.top10,
            })),
          ],
        }
      },
    }),
    exportSource({
      kind: 'competitors.keywords',
      filter: CompetitorHeatmapQuery.omit({ page: true, pageSize: true }),
      async open({ actor, owner, filter }) {
        const site = siteOf(owner)
        await release(actor, site, filter)
        const shown = await volumes(actor, site)
        const load = (page: number) =>
          rankings.competitorHeatmap(actor, site, { ...filter, page, pageSize: rankingPageLimit })
        const first = await load(1)
        return {
          file: 'competitors-keywords',
          columns: [
            place('keyword', phrase, 'text', (r) => r.phrase),
            place('volume', volume, 'number', (r) => (shown ? r.volume : null)),
            place('relation', ['Verhältnis', 'Relation'], 'text', (r) => r.relation, relations),
            place(
              'gap',
              ['Abstand zum besten Wettbewerber', 'Distance to the best competitor'],
              'number',
              (r) => r.gap,
            ),
            place(
              'position',
              ['Eigene Position', 'Own position'],
              'number',
              (r) => r.own?.position ?? null,
            ),
            ...first.hosts.map((host, i) =>
              place('position_' + host, named(host), 'number', (r) => r.cells[i]?.position ?? null),
            ),
          ],
          pages: pagesOf<Place>(async function* () {
            for (let page = 1; ; page++) {
              const { rows, total } = page === 1 ? first : await load(page)
              yield rows
              if (page * rankingPageLimit >= total) return
            }
          }),
        }
      },
    }),
    exportSource({
      kind: 'competitors.duel',
      filter: DuelFilter,
      async open({ actor, owner, filter }) {
        const site = siteOf(owner)
        await release(actor, site, filter)
        const shown = await volumes(actor, site)
        const { a, b, points } = await analysis.duelPoints(actor, site, filter, exportLimit)
        return {
          file: 'competitors-duel',
          columns: [
            point('keyword', phrase, 'text', (r) => r.phrase),
            point('volume', volume, 'number', (r) => (shown ? r.volume : null)),
            point('position_' + a, named(a), 'number', (r) => r.a),
            point('position_' + b, named(b), 'number', (r) => r.b),
          ],
          pages: [points],
        }
      },
    }),
  ]
}
