import {
  instant,
  monthsBefore,
  type Interval,
  type Missing,
  type Period,
} from '@crawlfoundry/contracts/agent/common'
import {
  Chances,
  ChancesInput,
  Groups,
  GroupsInput,
  KeywordCourse,
  KeywordHistoryInput,
  Overlaps,
  OverlapsInput,
  sample,
  TargetPagesInput,
} from '@crawlfoundry/contracts/agent/keywords'
import type { Gap } from '@crawlfoundry/contracts/keyword-answer'
import type { GroupBy, GroupSort, HistoryPoint } from '@crawlfoundry/contracts/keyword-insights'
import {
  addresses,
  agentContext,
  Fault,
  findKeyword,
  keywordChances,
  keywordGroups,
  keywordHistory,
  keywordOverlaps,
} from '../index.ts'
import type { z } from 'zod'
import { asked } from './keyword-filter.ts'
import { offset, periodOf, reach } from './paging.ts'
import { capability, connecting, type Call } from './registry.ts'
import { secondHeld } from './second-source.ts'

// What the saved keywords say together: where to start, what competes with itself, and how
// groups and single keywords developed. Everything is calculated from stored data.
const link = addresses.sitePaths.keywords

// Why figures (metrics) or places (serp) are null: they exist but stay in the app, or for the
// reason of the service. names: the fields of the answer that carry them.
export async function reasons(
  { db, actor, site, leading }: Pick<Call, 'db' | 'actor' | 'site' | 'leading'>,
  gaps: readonly Gap[],
  names: { metrics?: string[]; serp?: string[] },
): Promise<Missing[]> {
  const withheld = await agentContext.withheldKeywordData(db, actor, site.id, false)
  const open = gaps.some(({ fields }) => fields.includes('volume'))
  const second = names.metrics && (await secondHeld({ db, actor, site, leading }, open))
  return (['metrics', 'serp'] as const).flatMap((kind): Missing[] => {
    const fields = names[kind]
    if (!fields) return []
    if (withheld.includes(kind)) return [{ fields, reason: 'not_shared' }]
    if (kind === 'metrics' && second) return [{ fields, reason: 'not_shared', next: connecting.second }]
    const gap = gaps.find((entry) => entry.fields.includes('volume') === (kind === 'metrics'))
    return gap ? [{ fields, reason: gap.reason }] : []
  })
}
// Services of this area count rows, the frame of a call hands out a cursor.
export const span = (page: Call['page']) => ({ limit: page.limit, offset: offset(page, 1_000_000) })
export const following = (next: number | null) => (next === null ? null : String(next))

export const chances = capability({
  id: 'keywords.chances',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  brief: ['phrase', 'score', 'next', 'reasons', 'volume', 'difficulty', 'position', 'url'],
  title: { de: 'Keywords mit Chancen', en: 'Keywords worth work' },
  text: {
    de: 'Welche Keywords sich jetzt lohnen, mit Grund, Bewertung und nächstem Schritt. Der Einstieg für die Frage, welche Seiten zuerst überarbeitet werden sollten.',
    en: 'Which keywords are worth work now, with reasons, a score and the next step. Start here to decide which pages to improve first.',
  },
  input: ChancesInput,
  output: Chances,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/chances' },
  untrusted: ['items.phrase', 'items.url', 'items.topic', 'items.targetPage'],
  example: { reasons: ['near_top', 'wrong_page'] },
  async run(call, { reasons: wanted, sort, ...input }) {
    const found = await keywordChances(call.db, call.actor, call.site.id, {
      filter: asked(input),
      ...span(call.page),
      ...(wanted && { reasons: wanted }),
      ...(sort && { sort }),
    })
    const missing = await reasons(call, found.missing, {
      metrics: ['items.volume', 'items.difficulty'],
      serp: ['items.position'],
    })
    return {
      data: {
        reasons: found.reasons,
        items: found.rows.map((row) => ({
          id: row.id,
          phrase: row.phrase,
          topic: row.topic,
          score: row.chance.score,
          next: row.chance.next,
          reasons: row.reasons,
          volume: row.volume,
          demandChange: row.demandChange,
          potential: row.potential,
          difficulty: row.difficulty,
          intent: row.intent,
          position: row.position,
          previousPosition: row.previous,
          previousDay: row.previousDay,
          url: row.url,
          targetPage: row.targetPage,
        })),
      },
      total: found.total,
      next: following(found.next),
      period: { period: found.period },
      asOf: found.asOf,
      source: found.source,
      coverage: found.coverage,
      // Coverage includes keywords outside the results. Only positive volumes qualify.
      missing: missing.flatMap((gap) => {
        if (gap.reason !== 'not_measured' || !gap.fields.includes('items.volume')) return [gap]
        return found.rows.some((row) => row.difficulty === null)
          ? [{ ...gap, fields: ['items.difficulty'] }]
          : []
      }),
      link,
    }
  },
})

export const overlaps = capability({
  id: 'keywords.overlaps',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Überschneidungen', en: 'Overlaps' },
  text: {
    de: 'Wo sich die Website selbst Konkurrenz macht, auf eine von drei Arten in kind.',
    en: 'Where the website competes with itself, in one of the three ways of kind.',
  },
  input: OverlapsInput,
  output: Overlaps,
  rest: { method: 'GET', path: '/keywords/insights/overlaps' },
  untrusted: ['items.keyword', 'items.other', 'items.pages'],
  example: { kind: 'wrong_page' },
  async run(call, { kind = 'own_pages', ...input }) {
    const { checked, rows, ...found } = await keywordOverlaps(call.db, call.actor, call.site.id, {
      kind,
      filter: asked(input),
      ...span(call.page),
    })
    const missing = await reasons(call, found.missing, { serp: ['items'] })
    if (!checked && missing.some(({ reason }) => reason === 'not_shared')) throw new Fault('not_shared')
    return {
      data: { checked, items: rows },
      total: found.total,
      next: following(found.next),
      asOf: found.asOf,
      source: 'mixed',
      coverage: found.coverage,
      missing,
      link,
    }
  },
})

async function grouped(
  call: Call,
  by: GroupBy,
  { sort, ...input }: Parameters<typeof asked>[0] & { sort?: z.infer<typeof GroupSort> | undefined },
) {
  const { db, actor, site, page } = call
  const { rows, ...found } = await keywordGroups(db, actor, site.id, {
    by,
    filter: asked(input),
    ...span(page),
    ...(sort && { sort }),
  })
  return {
    data: {
      items: rows.map(({ measured, topTen, position, ...row }) => ({
        ...row,
        withVolume: measured,
        top10: topTen,
        averagePosition: position,
      })),
    },
    total: found.total,
    next: following(found.next),
    asOf: found.asOf,
    source: 'mixed' as const,
    coverage: found.coverage,
    missing: await reasons(call, found.missing, {
      metrics: ['items.volume', 'items.difficulty'],
      serp: ['items.averagePosition', 'items.top10'],
    }),
    link,
  }
}
export const groups = capability({
  id: 'keywords.groups',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Gruppen vergleichen', en: 'Compare groups' },
  text: {
    de: 'Themen, Tags, Listen oder Zielseiten im Vergleich.',
    en: 'Topics, tags, lists or planned pages compared.',
  },
  input: GroupsInput,
  output: Groups,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/groups' },
  untrusted: ['items.name', 'items.best'],
  example: { by: 'topic' },
  run: (call, { by, ...input }) => grouped(call, by, input),
})
export const targetPages = capability({
  id: 'keywords.target_pages',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Zielseiten', en: 'Planned pages' },
  text: {
    de: 'Die geplanten Zielseiten mit ihren Keywords, Suchvolumen und Plätzen. Ohne Namen stehen die Keywords ohne Zielseite.',
    en: 'The planned pages with their keywords, search volume and places. Without a name are the keywords without a planned page.',
  },
  input: TargetPagesInput,
  output: Groups,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/target-pages' },
  untrusted: ['items.name', 'items.best'],
  example: {},
  run: (call, input) => grouped(call, 'target_page', input),
})

// Fine enough to see the course, coarse enough to stay short.
export function usualInterval({ from, to }: Period): Interval {
  if (from > monthsBefore(to, 1)) return 'day'
  return from >= monthsBefore(to, 6) ? 'week' : 'month'
}
const point = ({ at, position, depth, url }: HistoryPoint) => ({
  measuredAt: instant(at),
  position,
  depth,
  url,
})
export const history = capability({
  id: 'keywords.history',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Verlauf eines Keywords', en: 'Course of a keyword' },
  text: {
    de: 'Positionen je Tag, Woche oder Monat mit bestem und schlechtestem Platz, Veränderung, Seiten und Nachfrage.',
    en: 'Positions per day, week or month with the best and worst place, the change, the pages that ranked and the demand.',
  },
  input: KeywordHistoryInput,
  output: KeywordCourse,
  rest: { method: 'GET', path: '/keywords/{keywordId}/history' },
  untrusted: ['phrase', 'positions.url', 'summary'],
  example: { keywordId: sample.measured, period: '6m' },
  async run(call, { keywordId, ...input }) {
    const { db, actor, site } = call
    const chosenPeriod = periodOf(call, input, '6m', reach.open)
    const { from, to } = chosenPeriod.period
    const asked = chosenPeriod.interval ?? usualInterval(chosenPeriod.period)
    // Every day of several years would fill the memory of a model.
    const long = call.channel === 'mcp' && asked === 'day' && from < monthsBefore(to, 6)
    const interval = long ? 'week' : asked
    const id = await findKeyword(db, actor, site.id, keywordId)
    const found = await keywordHistory(db, actor, site.id, { id, ...chosenPeriod.period, interval })
    const { phrase, summary, positions, demand } = found
    return {
      data: {
        keywordId: id,
        phrase,
        summary: summary && {
          ...summary,
          first: point(summary.first),
          last: point(summary.last),
          pages: summary.pages.slice(0, 10),
        },
        positions: positions.map(point),
        demand,
      },
      period: { ...chosenPeriod, interval },
      asOf: found.asOf,
      source: found.source,
      missing: await reasons(call, found.missing, { serp: ['positions'], metrics: ['demand'] }),
      link: addresses.sitePaths.keyword(phrase),
    }
  },
})
