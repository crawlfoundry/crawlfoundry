import { StudyId, type StudyResult } from '@crawlfoundry/contracts/competitor-study'
import { studyService } from './competitor-study.ts'
import { Fault } from './fault.ts'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AnalysisQuery, DuelQuery } from '@crawlfoundry/contracts/competitors'
import {
  CompetitorHeatmapQuery,
  exportLimit,
  ExportQuery,
  type CompetitorHeatmap,
} from '@crawlfoundry/contracts/rankings'
import type { Database, Principal } from '@crawlfoundry/database'
import { withheldKeywordData } from './agent-context.ts'
import { competitorAnalysisService } from './competitors.ts'
import { columnsOf, type Words } from './export-columns.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { exportableKeywords } from './ranking-exports.ts'
import { rankingService } from './rankings.ts'

// What the own rank tracking says about the website and its competitors, as files: topics, places
// per keyword and two domains head to head. Each domain is a column of its own.

const relations = {
  ahead: ['Vorne', 'Ahead'],
  behind: ['Dahinter', 'Behind'],
  onlyThem: ['Nur Wettbewerber', 'Only competitors'],
  onlyUs: ['Nur du', 'Only you'],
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
    studyExport(db),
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
        const first = await rankings.competitorFile(actor, site, filter)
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
          pages: [first.rows],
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

type StudyLine = {
  section: string
  day: string
  subject: string
  url?: string | null
  target?: string | null
  value?: number | null
  comparison?: number | null
  count?: number | null
  otherCount?: number | null
  unit?: string
  status?: string
  detail?: string
  step?: string
  check?: string
  effect?: number | null
  chance?: number | null
  delta?: number | null
}
const study = columnsOf<StudyLine>()
const studyColumns = [
  study('section', ['Bereich', 'Section'], 'text', (r) => r.section),
  study('day', ['Stand', 'As of'], 'text', (r) => r.day),
  study('subject', ['Thema', 'Subject'], 'text', (r) => r.subject),
  study('url', ['Beleg', 'Evidence'], 'text', (r) => r.url ?? null),
  study('target', ['Deine Zielseite', 'Your target'], 'text', (r) => r.target ?? null),
  study('unit', ['Messgröße', 'Measure'], 'text', (r) => r.unit ?? null),
  study('value', ['Wert', 'Value'], 'number', (r) => r.value ?? null),
  study('comparison', ['Vergleich', 'Comparison'], 'number', (r) => r.comparison ?? null),
  study('delta', ['Veränderung', 'Change'], 'number', (r) => r.delta ?? null),
  study('count', ['Anzahl', 'Count'], 'number', (r) => r.count ?? null),
  study('other_count', ['Vergleichsgruppe', 'Comparison size'], 'number', (r) => r.otherCount ?? null),
  study('effect', ['Stärke des Unterschieds', 'Effect size'], 'number', (r) => r.effect ?? null),
  study('chance', ['Korrigierter p-Wert', 'Adjusted p-value'], 'number', (r) => r.chance ?? null),
  study('status', ['Stand der Prüfung', 'Status'], 'text', (r) => r.status ?? null),
  study('detail', ['Begründung', 'Reason'], 'text', (r) => r.detail ?? null),
  study('step', ['Erster Schritt', 'First step'], 'text', (r) => r.step ?? null),
  study('check', ['Prüfung', 'Check'], 'text', (r) => r.check ?? null),
]

function studyLines(result: StudyResult): StudyLine[] {
  const { day, coverage } = result
  const lines: StudyLine[] = [
    {
      section: 'coverage',
      day,
      subject: result.rival,
      count: coverage.listed,
      otherCount: coverage.total,
      value: coverage.visitsListed,
      comparison: coverage.visitsTotal,
      unit: 'estimated_visits',
    },
  ]
  for (const gap of coverage.gaps) lines.push({ section: 'gap', day, subject: gap })
  for (const source of result.sources)
    lines.push({
      section: 'source',
      day: source.day,
      subject: source.kind,
      status: source.partial ? 'partial' : 'complete',
    })
  for (const topic of result.topics)
    lines.push({
      section: 'topic',
      day,
      subject: topic.label || topic.id,
      count: topic.listed,
      otherCount: topic.pages,
      value: topic.strong,
      comparison: topic.covered,
      unit: 'strong_vs_covered',
    })
  for (const pattern of result.patterns) {
    const { feature, level, strong, weak, effect, chance } = pattern
    lines.push({
      section: 'pattern',
      day,
      subject: feature,
      status: level,
      effect,
      chance,
      value: strong?.value ?? null,
      comparison: weak?.value ?? null,
      unit: 'strong_vs_weak',
      count: strong?.pages ?? null,
      otherCount: weak?.pages ?? null,
    })
    for (const url of pattern.examples) lines.push({ section: 'example', day, subject: feature, url })
  }
  for (const idea of result.ideas) {
    const { title: subject, target, firstStep: step, check, confidence: status, why: detail } = idea
    lines.push({
      section: 'strategy',
      day,
      subject,
      target,
      step,
      check,
      status,
      detail,
      unit: idea.effort,
    })
    for (const proof of idea.evidence)
      lines.push({
        section: 'evidence',
        day: proof.day ?? day,
        subject,
        target,
        url: proof.url,
        value: proof.visits ?? proof.top10Terms ?? null,
        unit: proof.visits === null ? 'top10' : 'estimated_visits',
      })
  }
  return lines
}

function studyExport(db: Database) {
  return exportSource<StudyLine, typeof StudyId>({
    kind: 'competitors.study',
    filter: StudyId,
    async open({ actor, owner, filter }) {
      const service = studyService(db)
      const site = siteOf(owner)
      const { run, result } = await service.detail(actor, site, filter)
      if (!result) throw new Fault('not_found')
      if (result.sources.some((source) => source.kind === 'rankings')) {
        const { period, filter: selection } = run.scope
        await exportableKeywords(db, actor, site, ExportQuery.parse({ period, filter: selection }))
      }
      const day = result.day
      async function* rows() {
        for (let page = 1; ; page++) {
          const { items, total } = await service.rows(actor, site, {
            id: filter.id,
            page,
            descending: true,
            sort: 'strength',
          })
          yield items.map((p): StudyLine => ({
            section: 'page',
            day,
            subject: p.topic,
            url: p.url,
            target: p.ownUrl,
            status: p.standing,
            unit: p.basis,
            value: p.basis === 'top10' ? p.top10Terms : p.visits,
            comparison: p.previous,
            delta: p.delta,
            detail: p.course,
          }))
          if (page * 50 >= total) break
        }
      }
      const summary = studyLines(result)
      async function* pages() {
        yield summary
        yield* rows()
      }
      return { file: 'competitors-study-' + run.number, columns: studyColumns, pages: pages() }
    },
  })
}
