import type { z } from 'zod'
import type { AgentRight, Missing } from '@crawlfoundry/contracts/agent/common'
import type { Section } from '@crawlfoundry/contracts/agent/reports'
import { DocumentId, type ReportChapter } from '@crawlfoundry/contracts/documents'
import {
  chapterSource,
  effectiveBrand,
  type ReportOutline,
  type ReportSettings,
  ReportSnapshotQuery,
  TemplateId,
  type ReportTemplate,
  type ReportView,
} from '@crawlfoundry/contracts/shared-reports'
import { addresses, dataDays, reportDelivery, reports, sharedReports } from '@crawlfoundry/core'
import { programInput } from '../transport.ts'
import { wrong } from './execute.ts'
import { periodOf } from './paging.ts'
import { unlessClosed } from './market.ts'
import type { Call } from './registry.ts'

// What the capabilities for reports share.
export const page = addresses.sitePaths.reports
// The same call for another right on reports. Every right includes reading.
export const by = ({ actor }: Pick<Call, 'actor'>, right: AgentRight) => ({ ...actor, right })

export async function open(call: Call, id: string) {
  const report = await reports.view(call.db, by(call, 'read'), call.site.id, DocumentId.parse(id))
  return { ...report, link: addresses.sitePaths.report(report.number) }
}
export async function openFinished(call: Call, id: string) {
  const report = await open(call, id)
  if (report.body.draft) throw wrong('reportId', 'still_a_draft')
  return report
}

type View = {
  only?: ReportChapter[] | undefined
  rows?: number | undefined
  charts?: boolean | undefined
}
// Every section with its place. only leaves the others out and keeps the places.
export function sectionsOf(
  sections: ReportView['body']['sections'],
  { only, rows = 0, charts = false }: View,
): Section[] {
  return sections.flatMap((section, index): Section[] => {
    const { heading, date, chapter = null } = section
    if (only && !(chapter && only.includes(chapter))) return []
    const base = { index, chapter, heading, date: date ?? null }
    if ('withheld' in section) return [{ ...base, withheld: true }]
    const { text, metrics, table, chart, next } = section
    return [
      {
        ...base,
        ...(text && { text }),
        ...(metrics?.length && {
          metrics: metrics.map(({ label, value, previous, change }) => ({
            label,
            value,
            ...(previous !== undefined && { previous }),
            ...(change !== undefined && { change }),
          })),
        }),
        ...(table && {
          table: {
            columns: table.columns,
            rows: table.rows.slice(0, rows),
            total: table.total ?? table.rows.length,
          },
        }),
        ...(charts && chart && { chart: { labels: chart.labels, series: chart.series } }),
        ...(next && { next }),
      },
    ]
  })
}
export const outlineOf = (sections: ReportView['body']['sections']) =>
  sections.map(({ chapter = null, heading }, index) => ({ index, chapter, heading }))
export const withheldSections = (sections: Section[]): Missing[] => {
  const fields = sections.flatMap(({ index, withheld }) => (withheld ? [`sections.${index}`] : []))
  return fields.length ? [{ fields, reason: 'not_shared' }] : []
}
// What is behind a reason that no step for the source of the chapter explains.
const behind: Partial<Record<Missing['reason'], string>> = {
  no_comparison:
    'Nothing is stored to compare with: rankings were measured on one day only, or clicks and visits do not reach back to the period before.',
  not_delivered:
    'Search terms, pages and channels are stored only for periods that were read as a whole. period 1m has them.',
  nothing_found: 'The stored data of the period holds no such case. That is not an error.',
  left_out:
    'depth changes and theme work show fewer chapters. summary needs at least two other chapters.',
}
// A report is written for a client, so more than the way of this connection has to be covered.
const heldLinks =
  'Purchased backlinks are not available in reports yet. backlinks_get shows them. Buying more changes nothing here.'
// The chapters that show nothing, by reason: kept from this connection, not measured or empty.
export function emptyChapters(
  ...lists: (readonly { chapter: string; reason: Missing['reason'] }[] | undefined)[]
): Missing[] {
  const reasons = new Map<Missing['reason'], string[]>()
  for (const { chapter, reason } of lists.flatMap((list) => list ?? []))
    reasons.set(reason, [...(reasons.get(reason) ?? []), chapter])
  return [...reasons].map(([reason, fields]) => {
    const next = reason === 'not_shared' && fields.join() === 'links' ? heldLinks : behind[reason]
    return { fields, reason, ...(next && { next }) }
  })
}
// Figures without the values before or without their table.
export const gapsOf = (gaps: ReportOutline['gaps']) =>
  gaps.map(({ chapter, gap }) => ({
    chapter: `${chapter}.${gap}`,
    reason: gap === 'previous' ? ('no_comparison' as const) : ('not_delivered' as const),
  }))
// One next step for each source, however many of its chapters are empty.
// What to measure for the sources that gave the report no chapter at all.
export function stepsOf(
  missing: ReportOutline['missing'],
  sections: readonly { chapter?: ReportChapter | null | undefined }[] = [],
) {
  const used = new Set(sections.map(({ chapter }) => chapter && chapterSource(chapter)))
  // Competitors tell nothing about links, so each of the two keeps its own step.
  const steps = missing.flatMap(({ next }) =>
    next && (next.source === 'domains' || !used.has(next.source)) ? [next] : [],
  )
  return [...new Map(steps.map((step) => [step.code, step])).values()]
}

// Clicks and visits come day by day and arrive later, so a report ends where they do.
export async function lastReported({ db, as, site }: Call) {
  for (const [area, feature] of [
    ['search_console', 'googleSearch'],
    ['visitors', 'monitoring'],
  ] as const) {
    const reader = as(area, 'read')
    const day = reader && (await unlessClosed(dataDays.lastDelivered(db, reader, site.id, feature)))
    if (day) return day
  }
  return null
}
type Span = Parameters<typeof periodOf>[1]
// The last full month, unless the caller names a period.
export function spanOf(call: Call, { period, from, to }: Span) {
  const span =
    period || from || to
      ? periodOf(call, { period, from, to }, '1m').period
      : sharedReports.lastPeriod('monthly', Date.now())
  if (span.to > call.today) throw wrong('to', 'in_the_future')
  if (!ReportSnapshotQuery.shape.period.safeParse(span).success) throw wrong('from', 'too_long_ago')
  return span
}

type Choices = { [K in keyof ReportSettings]?: ReportSettings[K] | undefined }
// Only what the caller named. Everything else comes from the template or the usual choice.
export const chosen = ({ theme, depth, layout, language, chapters, compare }: Choices) =>
  named({ theme, depth, layout, language, chapters, compare })
export const named = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>
  }

type About = Span &
  Choices &
  Partial<Record<'templateId' | 'rivalId' | 'title' | 'intro', string | undefined>> & {
    texts?: ReportTemplate['texts']
  }
export const requestOf = (call: Call, value: About) => ({
  period: spanOf(call, value),
  settings: chosen(value),
  ...named({
    template: value.templateId === undefined ? undefined : TemplateId.parse(value.templateId),
    rival: value.rivalId === undefined ? undefined : DocumentId.parse(value.rivalId),
    title: value.title,
    intro: value.intro,
    texts: value.texts,
  }),
})

// The look and the usual recipients. A question about a report nearly always needs both.
export async function around(call: Call) {
  const actor = by(call, 'read')
  const [state, usualRecipients] = await Promise.all([
    reportDelivery.brand(call.db, actor, call.site.id),
    usual(call),
  ])
  const brand = effectiveBrand(state)?.brand
  return {
    brand: brand
      ? {
          ...{ agency: brand.agency, logo: brand.logoLight !== null },
          ...{ primary: brand.primary, accent: brand.accent, font: brand.font },
        }
      : null,
    usualRecipients,
  }
}
// Who got the last report. Before the first one, the allowed addresses if there are only a few.
export async function usual(call: Call) {
  const { items } = await reportDelivery.recipients(call.db, by(call, 'read'), call.site.id)
  const allowed = items.filter(({ state }) => state === 'allowed')
  const last = Math.max(0, ...allowed.map(({ lastSentAt }) => lastSentAt ?? 0))
  const list = last ? allowed.filter(({ lastSentAt }) => lastSentAt === last) : allowed
  return list.length > 5 ? [] : list.map(({ address }) => address).sort()
}
// A schema of a service, with its refusals as fields of the request.
export const valid = <S extends z.ZodType>(schema: S, raw: unknown) => programInput(schema, raw)
