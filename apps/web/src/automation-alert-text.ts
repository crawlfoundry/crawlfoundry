import { z } from 'zod'
import {
  NotificationThreshold,
  thresholdMetrics,
  type AutomationToolKind,
  type MeasuredMetric,
  type NotificationItem,
} from '@crawlfoundry/contracts/automation'
import type { Label, Locale, Translate } from './messages.ts'

type Metric = NotificationThreshold['metric']

// Other tools get no limit to choose, so no member switches on an alert that can never fire.
export const alertMetrics = (tool: AutomationToolKind) => thresholdMetrics[tool] ?? []

// The metric to use for a tool: the wanted one if the tool measures it.
export const fittingMetric = (tool: AutomationToolKind, wanted: Metric | undefined) =>
  alertMetrics(tool).find((metric) => metric === wanted) ?? alertMetrics(tool)[0]

export const metricLabels = {
  errors_min: 'autoThresholdErrorsMin',
  score_drop: 'autoThresholdScoreDrop',
  rank_drop: 'autoThresholdRankDrop',
  visibility_drop: 'autoThresholdVisibilityDrop',
  links_lost: 'autoThresholdLinksLost',
  index_dropped: 'autoThresholdIndexDropped',
} as const satisfies Record<MeasuredMetric, Label>
export const metricHints = {
  errors_min: 'autoThresholdErrorsHint',
  score_drop: 'autoThresholdScoreHint',
  rank_drop: 'autoThresholdRankHint',
  visibility_drop: 'autoThresholdVisibilityHint',
  links_lost: 'autoThresholdLinksHint',
  index_dropped: 'autoThresholdIndexHint',
} as const satisfies Record<MeasuredMetric, Label>

// The saved limit of a schedule in words. A limit its tool cannot measure is named as such.
export function limitText(
  tool: AutomationToolKind,
  limit: NotificationThreshold | null,
  locale: Locale,
  t: Translate,
) {
  const metric = alertMetrics(tool).find((name) => name === limit?.metric)
  return metric && limit
    ? `${t(metricLabels[metric])} ${limit.value.toLocaleString(locale)}`
    : t('autoThresholdUnfit')
}

const Alert = z.object({
  metric: NotificationThreshold.shape.metric,
  before: z.number().optional(),
  now: z.number().optional(),
  depth: z.number().optional(),
  count: z.number().optional(),
  keywords: z
    .array(z.object({ phrase: z.string(), before: z.number(), now: z.number().nullable() }))
    .optional(),
  domains: z.array(z.object({ domain: z.string(), authority: z.number() })).optional(),
  pages: z.array(z.object({ path: z.string() })).optional(),
})
const Low = z.object({ low: z.array(z.enum(['balance', 'cap', 'quota'])).min(1) })
const lowLabels = {
  balance: 'autoAlertLowBalance',
  cap: 'autoAlertLowCap',
  quota: 'autoAlertLowQuota',
} as const satisfies Record<string, Label>
const changeLabels = {
  errors_min: 'autoAlertErrors',
  score_drop: 'autoAlertScore',
  visibility_drop: 'autoAlertVisibility',
} as const satisfies Partial<Record<Metric, Label>>

// What happened, in the member's language. The server stores the numbers of a comparison
// with the notification. Older ones carry only its German text.
export function notificationText(
  { event, detail, message }: Pick<NotificationItem, 'event' | 'detail' | 'message'>,
  locale: Locale,
  t: Translate,
) {
  const low = event === 'budget_low' ? Low.safeParse(detail).data : undefined
  if (low) return low.low.map((key) => t(lowLabels[key])).join(' ')
  const alert = event === 'threshold_reached' ? Alert.safeParse(detail).data : undefined
  if (!alert) return message
  const { metric, before, now, depth, count, keywords, domains, pages } = alert
  if (metric === 'rank_drop') {
    if (!keywords?.length || !count) return message
    const list = keywords.map((row) =>
      row.now === null
        ? t('autoAlertRankOut', { phrase: row.phrase, before: row.before, depth: depth ?? 100 })
        : t('autoAlertRankRow', { phrase: row.phrase, before: row.before, now: row.now }),
    )
    return t('autoAlertRank', { count, list: list.join(', ') })
  }
  if (metric === 'links_lost') {
    if (!domains?.length || !count) return message
    const list = domains.map((row) => t('autoAlertLinksRow', row)).join(', ')
    const more = count - domains.length
    return t('autoAlertLinks', { count, list: more > 0 ? t('autoAlertMore', { list, more }) : list })
  }
  if (metric === 'index_dropped') {
    if (!pages?.length || !count) return message
    const list = pages.map(({ path }) => path).join(', ')
    const more = count - pages.length
    return t('autoAlertIndex', { count, list: more > 0 ? t('autoAlertMore', { list, more }) : list })
  }
  if (metric === 'budget_below_pct' || before === undefined || now === undefined) return message
  const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 1 })
  return t(changeLabels[metric], { before: number(before), now: number(now) })
}
