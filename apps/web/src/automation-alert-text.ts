import { z } from 'zod'
import {
  NotificationThreshold,
  thresholdMetrics,
  type AutomationToolKind,
  type MeasuredMetric,
  type NotificationItem,
} from '@crawlfoundry/contracts/automation'
import { ActionEvent } from '@crawlfoundry/contracts/task-work'
import type { Label, Locale, Translate } from './messages.ts'

type Metric = NotificationThreshold['metric']

// Other tools get no limit to choose, so no member switches on an alert that can never fire.
export const alertMetrics = (tool: AutomationToolKind) => thresholdMetrics[tool] ?? []

// What a limit starts with when somebody switches it on.
export const usualValues: Partial<Record<MeasuredMetric, number>> = {
  links_lost: 1,
  links_gained: 1,
  index_dropped: 1,
  top10_lost: 1,
  target_changed: 1,
  citations_lost: 1,
  tasks_waiting: 1,
  measurement_stopped: 2,
  clicks_drop: 20,
  visits_drop: 20,
}

export const metricLabels = {
  errors_min: 'autoThresholdErrorsMin',
  score_drop: 'autoThresholdScoreDrop',
  rank_drop: 'autoThresholdRankDrop',
  visibility_drop: 'autoThresholdVisibilityDrop',
  links_lost: 'autoThresholdLinksLost',
  links_gained: 'autoThresholdLinksGained',
  index_dropped: 'autoThresholdIndexDropped',
  top10_lost: 'autoThresholdTop10',
  target_changed: 'autoThresholdTarget',
  mentions_drop: 'autoThresholdMentions',
  voice_drop: 'autoThresholdVoice',
  citations_lost: 'autoThresholdCitations',
  clicks_drop: 'autoThresholdClicks',
  visits_drop: 'autoThresholdVisits',
  measurement_stopped: 'autoThresholdStopped',
  local_found_drop: 'autoThresholdLocalFound',
  local_top3_drop: 'autoThresholdLocalTop3',
  tasks_waiting: 'autoThresholdTasks',
} as const satisfies Record<MeasuredMetric, Label>
export const metricHints = {
  errors_min: 'autoThresholdErrorsHint',
  score_drop: 'autoThresholdScoreHint',
  rank_drop: 'autoThresholdRankHint',
  visibility_drop: 'autoThresholdVisibilityHint',
  links_lost: 'autoThresholdLinksHint',
  links_gained: 'autoThresholdGainedHint',
  index_dropped: 'autoThresholdIndexHint',
  top10_lost: 'autoThresholdTop10Hint',
  target_changed: 'autoThresholdTargetHint',
  mentions_drop: 'autoThresholdMentionsHint',
  voice_drop: 'autoThresholdVoiceHint',
  citations_lost: 'autoThresholdCitationsHint',
  clicks_drop: 'autoThresholdClicksHint',
  visits_drop: 'autoThresholdVisitsHint',
  measurement_stopped: 'autoThresholdStoppedHint',
  local_found_drop: 'autoThresholdLocalFoundHint',
  local_top3_drop: 'autoThresholdLocalTop3Hint',
  tasks_waiting: 'autoThresholdTasksHint',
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
    .array(
      z.object({
        phrase: z.string(),
        before: z.number().optional(),
        now: z.number().nullish(),
        page: z.string().optional(),
      }),
    )
    .optional(),
  lostPartial: z.boolean().optional(),
  lostLinkCount: z.int().positive().optional(),
  domains: z.array(z.object({ domain: z.string(), authority: z.number() })).optional(),
  pages: z.array(z.object({ path: z.string() })).optional(),
  at: z.number().optional(),
  source: z.enum(['search', 'visits']).optional(),
  cause: z.enum(['read', 'late', 'silent']).optional(),
  tasks: z.array(ActionEvent.pick({ kind: true, number: true })).optional(),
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
  mentions_drop: 'autoAlertMentions',
  voice_drop: 'autoAlertVoice',
  clicks_drop: 'autoAlertClicks',
  visits_drop: 'autoAlertVisits',
  local_found_drop: 'autoAlertLocalFound',
  local_top3_drop: 'autoAlertLocalTop3',
} as const satisfies Partial<Record<Metric, Label>>
const stoppedLabels = {
  search: {
    read: 'autoAlertSearchRead',
    late: 'autoAlertSearchLate',
    silent: 'autoAlertSearchSilent',
  },
  visits: {
    read: 'autoAlertVisitsRead',
    late: 'autoAlertVisitsLate',
    silent: 'autoAlertVisitsSilent',
  },
} as const satisfies Record<string, Record<string, Label>>
const taskLabels = {
  result_waiting: 'autoAlertTaskResult',
  question_open: 'autoAlertTaskQuestion',
  run_failed: 'autoAlertTaskFailed',
  not_live: 'autoAlertTaskNotLive',
} as const satisfies Record<ActionEvent['kind'], Label>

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
  const { metric, before, now, depth, count, keywords, domains, pages, at, tasks } = alert
  const listed = (label: Label, rows: string[] | undefined, amount = count) => {
    if (!rows?.length || !count) return message
    const list = rows.join(', ')
    const more = count - rows.length
    return t(label, {
      count: amount ?? count,
      list: more > 0 ? t('autoAlertMore', { list, more }) : list,
    })
  }
  if (metric === 'rank_drop' || metric === 'top10_lost') {
    const rows = keywords?.map(({ phrase, before = 0, now }) =>
      now == null
        ? t('autoAlertRankOut', { phrase, before, depth: depth ?? 100 })
        : t('autoAlertRankRow', { phrase, before, now }),
    )
    if (metric === 'top10_lost') return listed('autoAlertTop10', rows)
    return rows?.length && count ? t('autoAlertRank', { count, list: rows.join(', ') }) : message
  }
  if (metric === 'target_changed')
    return listed(
      'autoAlertTarget',
      keywords?.map(({ phrase, page = '–' }) => t('autoAlertTargetRow', { phrase, page })),
    )
  if (metric === 'tasks_waiting')
    return listed(
      'autoAlertTasks',
      tasks?.map(({ kind, number }) => t(taskLabels[kind], { number })),
    )
  if (metric === 'measurement_stopped') {
    const { source, cause } = alert
    if (!source || !cause || at === undefined) return message
    const date = new Date(at).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })
    return t(stoppedLabels[source][cause], { date })
  }
  if (metric === 'links_lost' || metric === 'links_gained') {
    const text = listed(
      metric === 'links_gained'
        ? 'autoAlertGained'
        : alert.lostLinkCount
          ? 'autoAlertLostLinks'
          : 'autoAlertLinks',
      domains?.map((row) => t('autoAlertLinksRow', row)),
      alert.lostLinkCount,
    )
    return alert.lostPartial ? text + ' ' + t('autoLostExcerpt') : text
  }
  if (metric === 'index_dropped' || metric === 'citations_lost')
    return listed(
      metric === 'index_dropped' ? 'autoAlertIndex' : 'autoAlertCitations',
      pages?.map(({ path }) => path),
    )
  if (metric === 'budget_below_pct' || before === undefined || now === undefined) return message
  const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 1 })
  return t(changeLabels[metric], { before: number(before), now: number(now) })
}
