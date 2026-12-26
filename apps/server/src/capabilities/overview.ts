import { OrganizationId } from '@crawlfoundry/contracts/access'
import type {
  AgentArea,
  Comparison,
  DataSource,
  MissingReason,
  Period,
  PeriodLimit,
  PeriodName,
} from '@crawlfoundry/contracts/agent/common'
import type { AreaOverview, Figure } from '@crawlfoundry/contracts/agent/sites'
import {
  addresses,
  agentContext,
  auditOverview,
  contentState,
  dataDays,
  Fault,
  library,
  readLocalSummary,
  readVisibilitySummary,
  reportTemplates,
  researchOf,
  searchPerformance,
  visitorPerformance,
  withheldAnswers,
  withheldLocalMeasurements,
} from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import { workSummary } from '@crawlfoundry/core/task-work'
import { StorageError } from '@crawlfoundry/database'
import { choiceOf } from './measured-parts.ts'
import { marketParts } from './overview-market.ts'
import { reach } from './paging.ts'
import { query } from './ranking-query.ts'
import type { Actor, Call } from './registry.ts'

// The figures of every area in sites_overview. An area adds its own part here.
type Step = NonNullable<AreaOverview['next']>['step']
type Summary = {
  figures: Figure[]
  asOf: number | null
  // The days behind the figures, if the source chose them itself.
  period?: Period | undefined
  missing?: MissingReason | undefined
  // What helps most now. Without a link the page of the area.
  next?: { step: Step; link?: string } | null
}
type Span = { period: Period; compare: Period | null }
export type Asked = {
  period?: PeriodName | undefined
  from?: string | undefined
  to?: string | undefined
  compare?: Comparison | undefined
}
export type OverviewPart = {
  area: AgentArea
  source: DataSource
  // Path inside the website.
  link: string
  // The last day with data, for an area whose figures follow the period. A period that is only
  // named ends there. Without it the figures are the state now.
  through?: (call: Call, actor: Actor) => Promise<string | null>
  // The day it is where the area counts its days, UTC if left out.
  today?: (call: Call, actor: Actor) => Promise<string>
  // How long its period may be, any length if left out.
  limit?: PeriodLimit
  // actor carries the right to read this area.
  read: (call: Call, actor: Actor, span: Span, asked: Asked) => Promise<Summary>
}
// What an area answers when its module is off or the person behind the connection lost it.
export const refused = (error: unknown) => {
  if ((error instanceof Fault || error instanceof StorageError) && error.code === 'forbidden')
    return undefined
  throw error
}
export const count = (name: string, value: number | null, previous: number | null = null): Figure => ({
  name,
  value,
  previous,
  unit: 'count',
})

const measured =
  (kind: Parameters<typeof dataDays.lastMeasured>[3]) =>
  ({ db, site }: Call, actor: Actor) =>
    dataDays.lastMeasured(db, actor, site.id, kind)

const keywords: OverviewPart = {
  area: 'keywords',
  source: 'mixed',
  link: addresses.sitePaths.keywords,
  async read({ db, site }, actor) {
    const { total, tracked, withSerp, topTen, summary } = await library(db, actor, site.id, {
      order: 'volume',
      desc: true,
      page: 1,
      size: 5,
    })
    const { metrics, serp } = await agentContext.newestReadings(db, actor, site.id)
    // Nobody measured a position yet, so nothing is known about the first ten.
    const ranked = (value: number | undefined) => (withSerp ? (value ?? null) : null)
    return {
      figures: [
        count('keywords', total),
        count('tracked', tracked),
        count('search_volume', summary?.volume ?? null),
        count('top3', ranked(summary?.topThree)),
        count('top10', ranked(topTen)),
      ],
      asOf: Math.max(metrics ?? 0, serp ?? 0) || null,
      next: total ? (metrics === null ? { step: 'measure' } : null) : { step: 'add' },
    }
  },
}
const knowledge: OverviewPart = {
  area: 'knowledge',
  source: 'entered',
  link: addresses.sitePaths.knowledge,
  async read({ db, site }, actor) {
    const { entries, confirmed, newest } = await agentContext.noteCounts(db, actor, site.id)
    return {
      figures: [count('entries', entries), count('confirmed', confirmed)],
      asOf: newest,
      next: entries ? (confirmed < entries ? { step: 'confirm' } : null) : { step: 'add' },
    }
  },
}
const steps = { approve: 'review', answer: 'answer', start: 'work' } as const
const actions: OverviewPart = {
  area: 'actions',
  source: 'calculated',
  link: addresses.sitePaths.actions,
  through: ({ today }) => Promise.resolve(today),
  limit: reach.usual,
  async read({ db, site }, actor, span) {
    const work = await workSummary(db, actor, site.id, span)
    return {
      figures: [
        count('open', work.open),
        count('in_progress', work.running),
        count('waiting_results', work.results),
        count('waiting_questions', work.questions),
        count('created', work.created.value, work.created.previous),
        count('live', work.live.value, work.live.previous),
      ],
      asOf: work.changedAt,
      next: work.next && {
        step: steps[work.next.step],
        link: addresses.sitePaths.task(work.next.number),
      },
    }
  },
}
const research: OverviewPart = {
  area: 'research',
  source: 'mixed',
  link: addresses.sitePaths.research,
  async read({ db, site }, actor) {
    const { total, runs } = await researchOf(db).list(actor, site.id, { page: 1, pageSize: 1 })
    return { figures: [count('researches', total)], asOf: runs[0]?.updatedAt ?? null }
  },
}
const content: OverviewPart = {
  area: 'content',
  source: 'mixed',
  link: addresses.sitePaths.content,
  async read({ db, site }, actor) {
    const { audit, search, care, urgent, losing } = await contentState(db, actor, site.id)
    if (!audit) return { figures: [], asOf: null, missing: 'not_measured' }
    return {
      figures: [
        count('pages', audit.pages),
        count('pages_to_improve', care),
        count('pages_urgent', urgent),
        count('pages_losing_clicks', losing),
      ],
      asOf: Math.max(audit.checkedAt, search?.fetchedAt ?? 0),
    }
  },
}
const audit: OverviewPart = {
  area: 'audit',
  source: 'crawl',
  link: addresses.sitePaths.audit,
  async read({ db, site }, actor) {
    const found = await auditOverview(db, actor, site.id, {}).catch((error: unknown) => {
      if (error instanceof Fault && error.code === 'not_found') return null
      throw error
    })
    if (!found) return { figures: [], asOf: null, missing: 'not_measured' }
    const { health, findings, pages, run } = found
    return {
      figures: [
        { name: 'health_score', value: health.score, previous: health.previous, unit: 'score' },
        count('errors', findings.errors),
        count('warnings', findings.warnings),
        count('pages', pages.checked),
      ],
      asOf: run.checkedAt,
    }
  },
}
// Clicks and visits of the days search_performance and visitors read as well, with the period
// before like the other areas, unless the caller asked for another one. Without equally many
// delivered days before there is no earlier value.
const searchConsole: OverviewPart = {
  area: 'search_console',
  source: 'search_console',
  link: addresses.sitePaths.search,
  async read(call, actor, _span, asked) {
    const found = await searchPerformance(
      call.db,
      actor,
      call.site.id,
      choiceOf(call, { compare: 'previous', ...asked }),
    )
    if ('missing' in found) return { figures: [], asOf: null, missing: found.missing }
    const { values } = found.current
    const before = found.change && found.compare?.values
    if (!values) return { figures: [], asOf: null, missing: found.current.missing ?? 'not_measured' }
    return {
      figures: [
        count('clicks', values.clicks, before?.clicks ?? null),
        count('impressions', values.impressions, before?.impressions ?? null),
      ],
      period: { from: found.current.from, to: found.current.to },
      asOf: found.source.fetchedAt,
    }
  },
}
const visitors: OverviewPart = {
  area: 'visitors',
  source: 'analytics',
  link: addresses.sitePaths.visitors,
  async read(call, actor, _span, asked) {
    const found = await visitorPerformance(
      call.db,
      actor,
      call.site.id,
      choiceOf(call, { compare: 'previous', ...asked }),
    )
    if ('missing' in found) return { figures: [], asOf: null, missing: found.missing }
    const { values } = found.current
    const before = found.change && found.compare?.values
    if (!values) return { figures: [], asOf: null, missing: found.current.missing ?? 'not_measured' }
    return {
      figures: [
        count('visits', values.visits, before?.visits ?? null),
        count('views', values.views, before?.views ?? null),
      ],
      period: { from: found.current.from, to: found.current.to },
      asOf: found.source.fetchedAt,
    }
  },
}
const reports: OverviewPart = {
  area: 'reports',
  source: 'entered',
  link: addresses.sitePaths.reports,
  async read({ db, site, connection }, actor) {
    const { items, nextCursor } = await reportTemplates.directory(
      db,
      actor,
      OrganizationId.parse(connection.organizationId),
      { site: site.id, limit: 500 },
    )
    // Above 500 the numbers would be too small, so the overview names none.
    const some = (test: (entry: (typeof items)[number]) => boolean) =>
      nextCursor === null ? items.filter(test).length : null
    return {
      figures: [
        count(
          'reports',
          some(() => true),
        ),
        count(
          'drafts',
          some(({ draft }) => draft),
        ),
        count(
          'scheduled',
          some(({ schedule }) => schedule?.state === 'active'),
        ),
      ],
      asOf: items[0]?.updatedAt ?? null,
    }
  },
}
const rankings: OverviewPart = {
  area: 'rankings',
  source: 'calculated',
  link: addresses.sitePaths.rankings,
  through: measured('positions'),
  limit: reach.ranks,
  async read({ db, site }, actor, { period }) {
    const found = await rankingService(db).summary(actor, site.id, query(period, undefined))
    const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
    const { current, previous, comparison, keywords, lastMeasuredAt } = found
    const now = current.measured ? current : null
    // Keywords measured for the first time would look like a change.
    const same = comparison?.keywords === current.measured
    const then = previous.measured && same ? previous : null
    const both = previous.measured && !same ? comparison : null
    return {
      figures: [
        count('watched_keywords', keywords),
        {
          ...{ name: 'visibility', unit: 'percent' },
          ...{ value: now && now.visibility, previous: then && then.visibility },
        },
        {
          ...{ name: 'average_position', unit: 'position' },
          ...{ value: now && now.averagePosition, previous: then && then.averagePosition },
        },
        count('top3', now && now.top3, then && then.top3),
        count('top10', now && now.top10, then && then.top10),
        ...(both
          ? [
              count('compared_keywords', both.keywords),
              {
                ...{ name: 'compared_visibility', unit: 'percent' as const },
                ...{ value: both.now.visibility, previous: both.before.visibility },
              },
            ]
          : []),
      ],
      asOf: lastMeasuredAt,
      ...(!now &&
        keywords > 0 && { missing: withheld.includes('serp') ? 'not_shared' : 'not_measured' }),
    }
  },
}
const local: OverviewPart = {
  area: 'local',
  source: 'mixed',
  link: addresses.sitePaths.local,
  through: measured('local'),
  async read({ db, site }, actor, { period }) {
    const { items, total } = await readLocalSummary(db, actor, site.id, period)
    const sum = (of: (row: (typeof items)[number]['figures']) => number) =>
      items.reduce((all, { figures }) => all + of(figures), 0)
    const share = (hits: number, points: number) => (points ? Math.round((hits / points) * 100) : null)
    // The figure before counts only when every point of today was measured then, too.
    const percent = (name: 'found' | 'top3', hits: number, points: number): Figure => {
      const [before, both] = (['previous', 'eligible'] as const).map((key) =>
        items.reduce((all, { change }) => all + (change?.[name][key] ?? 0), 0),
      )
      const previous = both === points ? share(before ?? 0, both) : null
      return { name: 'points_' + name, unit: 'percent', value: share(hits, points), previous }
    }
    return {
      figures: [
        count('places', total),
        percent(
          'found',
          sum(({ found }) => found),
          sum(({ measured }) => measured),
        ),
        percent(
          'top3',
          sum(({ top3 }) => top3.hits),
          sum(({ top3 }) => top3.eligible),
        ),
      ],
      asOf: items.length ? Math.max(...items.map(({ observedAt }) => observedAt)) : null,
      ...(!total && {
        missing: (await withheldLocalMeasurements(db, actor, site.id)) ? 'not_shared' : 'not_measured',
      }),
    }
  },
}
const aiVisibility: OverviewPart = {
  area: 'ai_visibility',
  source: 'calculated',
  link: addresses.sitePaths.aiTracking,
  through: ({ db, site }, actor) => dataDays.lastAnswered(db, actor, site.id),
  today: ({ db, site }, actor) => dataDays.answerDay(db, actor, site.id),
  limit: reach.window,
  async read({ db, site }, actor, { period }) {
    const found = await readVisibilitySummary(db, actor, site.id, { period })
    const { total, change, questions, points } = found
    const percent = (name: string, of: 'mentioned' | 'cited'): Figure => {
      const value = total?.answers ? Math.round((100 * total[of]) / total.answers) : null
      // The summary compares the same questions only, so the figure before follows from its change.
      const previous = value !== null && change ? value - change[of] : null
      return { name, unit: 'percent', value, previous }
    }
    const hidden = !total && (await withheldAnswers(db, actor, site.id, period)).length > 0
    return {
      figures: [
        count('watched_questions', questions),
        percent('answers_naming_brand', 'mentioned'),
        percent('answers_linking_website', 'cited'),
      ],
      asOf: points.at(-1)?.at ?? null,
      ...(!total && questions > 0 && { missing: hidden ? 'not_shared' : 'not_measured' }),
    }
  },
}
export const overviewParts: OverviewPart[] = [
  actions,
  keywords,
  research,
  rankings,
  local,
  aiVisibility,
  ...marketParts,
  knowledge,
  content,
  audit,
  searchConsole,
  visitors,
  reports,
]
