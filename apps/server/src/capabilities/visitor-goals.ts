import type { z } from 'zod'
import {
  GoalEventList,
  GoalEventsInput,
  GoalPages,
  GoalPagesInput,
  GoalSaveInput,
  GoalsSaved,
  VisitorGoalsAnswer,
  VisitorGoalsInput,
} from '@crawlfoundry/contracts/agent/visitor-goals-api'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import { spanOf } from '@crawlfoundry/contracts/agent/search-api'
import {
  GoalChanges,
  goalMeasures,
  GoalSpan,
  type GoalAnswer,
  type GoalEvent,
  type GoalReport,
  type GoalValues,
} from '@crawlfoundry/contracts/visitor-goals'
import { goalEvents, saveGoals, visitorGoalReport } from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { round } from './measured-parts.ts'
import { slice } from './paging.ts'
import { capability, type Call } from './registry.ts'
import { paths } from './audit-parts.ts'

// Goals of a website for programs: the way from the channel to the goal, and what counts as one.
const read = { right: 'read' } as const
const base = '/visitors'
function span(period: z.infer<typeof GoalEventsInput>['period'] = '1m') {
  const { success, data } = GoalSpan.safeParse(spanOf[period])
  if (!success) throw wrong('period', 'use_1m_or_3m')
  return data
}
const money = (cents: number | null) => (cents === null ? null : cents / 100)
const figures = ({ visits, goals, rate, purchases, revenue }: GoalValues) => ({
  ...{ visits, goals, goalsPer100: rate, purchases, revenue: money(revenue) },
})

const reasons = {
  not_connected: 'not_connected',
  unsupported: 'not_delivered',
  not_measured: 'not_measured',
  not_delivered: 'not_delivered',
} as const satisfies Record<Exclude<GoalAnswer['state'], 'ready'>, Missing['reason']>
function frame(found: GoalAnswer, ...fields: string[]) {
  const { report } = found
  return {
    ...{ source: 'analytics' as const, link: paths.visitorGoals, asOf: found.readAt },
    ...(found.state !== 'ready' && { missing: [{ fields, reason: reasons[found.state] }] }),
    ...(report && {
      period: { period: report.section ?? report.period, compare: report.compare },
    }),
  }
}
async function load(call: Call, input: z.infer<typeof VisitorGoalsInput>) {
  const { period, from, to, interval, ...rest } = input
  if (interval === 'month') throw wrong('interval', 'day_or_week')
  if (!from !== !to) throw wrong(from ? 'to' : 'from', 'from_and_to')
  if (from && to && from > to) throw wrong('from', 'after_to')
  const query = { ...rest, interval, span: span(period), ...(from && to && { from, to }) }
  const found = await visitorGoalReport(call.db, call.actor, call.site.id, query)
  // A misspelled name would answer for all channels.
  if (found.report && input.channel && found.report.channel === null)
    throw wrong('channel', 'unknown_channel')
  return found
}
// Percent, and points for the share of visits that reached a goal.
function moved({ totals }: GoalReport) {
  return Object.fromEntries(
    goalMeasures.map((key) => {
      const { value, before } = totals[key]
      const name = key === 'rate' ? ('goalsPer100' as const) : key
      if (value === null || before === null) return [name, null]
      if (key === 'rate') return [name, round(value - before)]
      return [name, before > 0 ? round(((value - before) / before) * 100) : null]
    }),
  ) as Record<Exclude<(typeof goalMeasures)[number], 'rate'> | 'goalsPer100', number | null>
}
const side = ({ totals }: GoalReport, which: 'value' | 'before') =>
  figures({
    visits: totals.visits[which] ?? 0,
    goals: totals.goals[which] ?? 0,
    rate: totals.rate[which],
    purchases: totals.purchases[which] ?? 0,
    revenue: totals.revenue[which],
  })

const goals = capability({
  id: 'visitors.goals',
  ...read,
  title: { de: 'Vom Kanal zum Ziel', en: 'From channel to goal' },
  text: {
    de: 'Erreichte Ziele, Käufe und Umsatz mit Vergleich, je Kanal und Ziel, mit interval der Verlauf. Zählt die Ereignisse, die für diese Website als Ziel gelten. Nur mit Google Analytics.',
    en: 'Goals reached, purchases and revenue with comparison, by channel and goal, with interval the course. Counts the events that are goals of this website. Only with Google Analytics.',
  },
  input: VisitorGoalsInput,
  output: VisitorGoalsAnswer,
  rest: { method: 'GET', path: base + '/goals' },
  untrusted: ['goals', 'channels', 'searches'],
  example: { period: '1m' },
  async run(call, input) {
    const found = await load(call, input)
    const { report, outdated } = found
    if (!report)
      return {
        data: {
          ...{ figures: null, before: null, change: null, currency: null, since: null, outdated },
          ...{ goals: [], channels: [], searches: [], fromAi: null },
          ...{ series: null, seriesBefore: null },
        },
        ...frame(found, 'figures', 'goals', 'channels'),
      }
    const { compare, currency, since } = report
    const course = report.series.map(({ from, to, now }) => ({ from, to, ...figures(now) }))
    const earlier = report.series.flatMap(({ from, to, before }) =>
      before ? [{ from, to, ...figures(before) }] : [],
    )
    return {
      data: {
        figures: side(report, 'value'),
        before: compare && side(report, 'before'),
        change: compare && moved(report),
        ...{ currency, since, outdated },
        goals: report.goals.map(({ event, label, value, before }) => ({
          ...{ event, label, count: value, before },
        })),
        channels: report.channels.map(({ name, visitsBefore, ...values }) => ({
          ...{ name, ...figures(values), visitsBefore },
        })),
        searches: report.searches,
        fromAi: {
          ...{ visits: report.ai.visits, share: report.ai.share },
          services: report.ai.services.map(({ id, visits }) => ({ service: id, visits })),
        },
        series: input.interval ? course : null,
        // The days are those of the period itself, the values one period older.
        seriesBefore: input.interval && earlier.length ? earlier : null,
      },
      ...frame(found),
    }
  },
})
const goalPages = capability({
  id: 'visitors.goal_pages',
  ...read,
  paged: true,
  title: { de: 'Ziele je Einstiegsseite', en: 'Goals per first page' },
  text: {
    de: 'Besuche, Ziele, Käufe und Umsatz nach der ersten Seite des Besuchs, die meistbesuchten zuerst. Die Zeile ohne Pfad fasst alle weiteren Seiten zusammen.',
    en: 'Visits, goals, purchases and revenue by the first page of the visit, the most visited first. The row without a path sums up all other pages.',
  },
  input: GoalPagesInput,
  output: GoalPages,
  rest: { method: 'GET', path: base + '/goals/pages' },
  untrusted: ['items.path'],
  example: { period: '1m' },
  async run(call, input) {
    const found = await load(call, input)
    const { items, ...rest } = slice(call.page, found.report?.pages ?? [])
    return {
      data: {
        items: items.map(({ path, ...values }) => ({ path, ...figures(values) })),
        currency: found.report?.currency ?? null,
      },
      ...rest,
      ...frame(found, 'items'),
    }
  },
})

const eventOf = ({ event, label, counts, ownCounts, marked, count, before }: GoalEvent) => ({
  ...{ event, label, counts, chosen: ownCounts, marked, count, before },
})
const events = capability({
  id: 'visitors.goal_events',
  ...read,
  paged: true,
  title: { de: 'Was als Ziel zählt', en: 'What counts as a goal' },
  text: {
    de: 'Die Ereignisse der Website, welche davon als Ziel zählen und ob das hier gewählt oder in Google Analytics markiert ist.',
    en: 'The events of the website, which of them count as goals and whether that was chosen here or marked in Google Analytics.',
  },
  input: GoalEventsInput,
  output: GoalEventList,
  rest: { method: 'GET', path: base + '/goals/events' },
  untrusted: ['items.event', 'items.label'],
  example: {},
  async run(call, { period }) {
    const { db, actor, site, page } = call
    const query = { span: span(period) }
    const about = await visitorGoalReport(db, actor, site.id, query)
    const found = await goalEvents(db, actor, site.id, query.span)
    // Goals first, then what happens most.
    const rows = found.events.toSorted(
      (a, b) => Number(b.counts) - Number(a.counts) || (b.count ?? 0) - (a.count ?? 0),
    )
    const { items, ...rest } = slice(page, rows)
    return { data: { items: items.map(eventOf) }, ...rest, ...frame(about, 'items') }
  },
})
const save = capability({
  id: 'visitors.goal_save',
  right: 'write',
  idempotent: true,
  title: { de: 'Ziele festlegen', en: 'Choose the goals' },
  text: {
    de: 'Legt fest, welche Ereignisse hier als Ziel zählen und wie sie heißen. In Google Analytics ändert sich nichts.',
    en: 'Chooses which events count as goals here and what they are called. Nothing changes in Google Analytics.',
  },
  input: GoalSaveInput,
  output: GoalsSaved,
  rest: { method: 'PATCH', path: base + '/goals/events' },
  untrusted: ['goals'],
  example: { goals: [{ event: 'newsletter_signup', counts: true, label: 'Newsletter' }] },
  async run({ db, actor, site }, input) {
    const parsed = GoalChanges.safeParse(input)
    if (!parsed.success) throw wrong('goals', 'each_event_once')
    const { goals: changes } = parsed.data
    const saved = await saveGoals(db, actor, site.id, parsed.data)
    const names = new Set(changes.map(({ event }) => event))
    const about = await visitorGoalReport(db, actor, site.id, { span: 30 })
    return {
      data: {
        goals: saved.events.filter(({ event }) => names.has(event)).map(eventOf),
        outdated: about.outdated,
      },
      ...frame(about, 'goals.count', 'goals.before'),
    }
  },
})

// The visitors tools offer these views and this action beside their own.
export const goalViews = { goals, goal_pages: goalPages, goal_events: events }
export const goalActions = { goals: save }
