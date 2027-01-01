import type {
  ActivityChange,
  ActivityDay,
  ActivityJob,
  ActivityJobKind,
  ActivityJobs,
  ActivityOverview,
  ActivityTask,
  TaskSubject,
  Trigger,
} from '@crawlfoundry/contracts/activity'
import type { CheckKind } from '@crawlfoundry/contracts/domain-checks'
import type { OrderCounts, OrderStatus } from '@crawlfoundry/contracts/orders'
import type { SymbolName } from '@crawlfoundry/ui'
import type { Label, Translate } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { agentName } from './agents-labels.ts'
import { sourceLabel } from './work-labels.ts'
import { exportRows } from './delimited.ts'
import { euro } from './order-money-data.ts'
import { pdfStyleName } from './export-style-data.ts'

type Words = Pick<OrganizationPage, 't' | 'locale' | 'view'>
// Every step into the archive and the trash and back. They name what was closed.
const closing = {
  archiveSite: 'arcEventArchiveSite',
  archiveCustomer: 'arcEventArchiveClient',
  archiveOrganization: 'arcEventArchiveOrg',
  deleteSite: 'arcEventDeleteSite',
  deleteCustomer: 'arcEventDeleteClient',
  deleteOrganization: 'arcEventDeleteOrg',
  restoreSite: 'arcEventRestoreSite',
  restoreCustomer: 'arcEventRestoreClient',
  restoreOrganization: 'arcEventRestoreOrg',
  purgeSite: 'arcEventPurgeSite',
  purgeCustomer: 'arcEventPurgeClient',
  purgeOrganization: 'arcEventPurgeOrg',
} as const
const closes = (action: string): action is keyof typeof closing => action in closing
const names = {
  ...closing,
  program: 'actvProgram',
  dailyLimit: 'brLimitEvent',
  monthlyLimit: 'brMonthlyLimitEvent',
  customerBudget: 'brClientBudgetEvent',
  siteBudget: 'brSiteBudgetEvent',
  budgetCeiling: 'brCeilingEvent',
  budgetDelegate: 'brDelegateEvent',
  customerMarkup: 'brMarkupEvent',
  created: 'orgEventCreated',
  rename: 'orgEventRename',
  pdfStyle: 'orgEventPdfStyle',
  addSite: 'orgEventSite',
  correctDomain: 'orgEventDomain',
  addCustomer: 'orgEventClient',
  renameCustomer: 'orgEventClientRename',
  assign: 'orgEventAssign',
  invite: 'orgEventInvite',
  renew: 'orgEventRenew',
  revoke: 'orgEventRevoke',
  join: 'orgEventJoin',
  permissions: 'orgEventPermissions',
  spending: 'orgEventSpending',
  credit: 'orgEventCredit',
  payment: 'payment_bank',
  refund: 'refund_approved',
  refundDeclined: 'refund_declined',
  remove: 'orgEventRemove',
  leave: 'orgEventLeave',
  transferOwner: 'orgEventOwner',
  offerSite: 'orgEventOfferSite',
  withdrawSite: 'orgEventWithdrawSite',
  transferSite: 'orgEventTransferSite',
  receiveSite: 'orgEventReceiveSite',
  releaseReport: 'orgEventPublish',
  withdrawReport: 'orgEventWithdraw',
  shareGithub: 'orgEventShareGithub',
  removeGithub: 'orgEventRemoveGithub',
  operatorIssue: 'orgEventOperatorIssue',
} as const satisfies Record<ActivityChange['action'], Label>

type Topic = 'sites' | 'team' | 'money' | 'reports' | 'organization' | 'programs'
export const topicLook = {
  sites: ['actvTopicSites', 'globe'],
  team: ['actvTopicTeam', 'team'],
  money: ['actvTopicMoney', 'wallet'],
  reports: ['actvTopicReports', 'chart'],
  organization: ['actvTopicOrganization', 'org'],
  programs: ['actvTopicPrograms', 'plug'],
} as const satisfies Record<Topic, [Label, SymbolName]>
const moneyTopics = {
  dailyLimit: 'money',
  monthlyLimit: 'money',
  customerBudget: 'money',
  siteBudget: 'money',
  budgetCeiling: 'money',
  budgetDelegate: 'money',
  customerMarkup: 'money',
  spending: 'money',
  credit: 'money',
  payment: 'money',
  refund: 'money',
  refundDeclined: 'money',
  operatorIssue: 'money',
} as const
const concernsMoney = (action: string): action is keyof typeof moneyTopics => action in moneyTopics
export const topics = {
  program: 'programs',
  created: 'organization',
  rename: 'organization',
  pdfStyle: 'organization',
  addSite: 'sites',
  correctDomain: 'sites',
  addCustomer: 'sites',
  renameCustomer: 'sites',
  assign: 'sites',
  offerSite: 'sites',
  withdrawSite: 'sites',
  transferSite: 'sites',
  receiveSite: 'sites',
  archiveSite: 'sites',
  archiveCustomer: 'sites',
  archiveOrganization: 'organization',
  deleteSite: 'sites',
  deleteCustomer: 'sites',
  deleteOrganization: 'organization',
  restoreSite: 'sites',
  restoreCustomer: 'sites',
  restoreOrganization: 'organization',
  purgeSite: 'sites',
  purgeCustomer: 'sites',
  purgeOrganization: 'organization',
  invite: 'team',
  renew: 'team',
  revoke: 'team',
  join: 'team',
  permissions: 'team',
  remove: 'team',
  leave: 'team',
  transferOwner: 'team',
  ...moneyTopics,
  releaseReport: 'reports',
  withdrawReport: 'reports',
  shareGithub: 'sites',
  removeGithub: 'organization',
} as const satisfies Record<ActivityChange['action'], Topic>

// The two topics with the most changes, for the line below their number.
export function topicNote(t: Translate, actions: ActivityOverview['actions']) {
  const sums = new Map<Topic, number>()
  for (const [action, topic] of Object.entries(topics)) {
    const n = actions[action as ActivityChange['action']] ?? 0
    if (n) sums.set(topic, (sums.get(topic) ?? 0) + n)
  }
  const list = [...sums]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([topic, n]) => t(topicLook[topic][0]) + ' ' + n)
    .join(', ')
  return sums.size > 2 ? t('actvMostly', { list }) : list || t('actvNone')
}

export function accessText(t: Translate, role: string, scope: string, level: string, billing: boolean) {
  const access =
    role === 'owner'
      ? 'orgAccessOwner'
      : role === 'admin'
        ? 'orgAccessAdmin'
        : level === 'manage'
          ? 'orgAccessManage'
          : level === 'edit'
            ? 'orgAccessEdit'
            : level === 'read'
              ? 'orgAccessRead'
              : 'orgAccessCustomer'
  const target =
    scope === 'all'
      ? 'orgAccessAll'
      : scope === 'site'
        ? 'orgAccessSite'
        : scope === 'customer'
          ? 'orgAccessClient'
          : 'orgAccessNone'
  return [t(access), t(target), billing && role === 'member' ? t('orgAccessBilling') : null]
    .filter(Boolean)
    .join(' · ')
}

function access({ t, view }: Words, text: string) {
  const [role, scope, level, billing, ...targets] = text.split('/')
  if (!role || !scope || !level) return role === 'owner' ? t('orgAccessOwner') : text
  const named = targets.map(
    (id) =>
      view.customers.find((c) => c.id === id)?.name ??
      view.sites.find((s) => s.workspaceId === id)?.domain ??
      t(scope === 'customer' ? 'orgUnknownClient' : 'orgUnknownSite'),
  )
  return [accessText(t, role, scope, level, billing === 'true'), ...named].join(' · ')
}

// What a connected program did carries the title of its capability.
export const changeName = (
  { t, locale }: Pick<Words, 't' | 'locale'>,
  { action, title }: ActivityChange,
) => title?.[locale === 'de' ? 'de' : 'en'] ?? t(names[action])

// The website has its own column, so its domain is not repeated here.
function changeTarget({ sites }: Words['view'], { target, workspaceId }: ActivityChange) {
  return target === sites.find((s) => s.workspaceId === workspaceId)?.domain ? null : target
}

const refusedArea = (t: Words['t'], area: string | null) =>
  area === 'market' ? t('actvMarketData') : area === 'visibility' ? t('actvAiAnswers') : ''

// Whom it concerns, before and after in one line.
export function changeText(page: Words, change: ActivityChange) {
  const { t, locale, view } = page
  const { action, before, after } = change
  const target = changeTarget(view, change) ?? ''
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(', ')
  const arrow = (a: string, b: string) => a + ' → ' + b
  const name = (text: string | null) => text ?? '–'
  const rights = (text: string | null) => (text ? access(page, text) : '–')
  const client = (text: string | null) => text ?? t('actvNoClient')
  const style = (text: string | null) => {
    const name = text ? pdfStyleName(text) : undefined
    return name ? t(name) : (text ?? '–')
  }
  function moneyChange(action: keyof typeof moneyTopics) {
    const limit = (text: string | null) =>
      text && /^\d+$/.test(text) ? euro(Number(text), locale) : t('actvNoLimit')
    const allowance = (text: string | null) =>
      text && /^\d+$/.test(text)
        ? euro(Number(text), locale)
        : t(text === 'unlimited' ? 'orgSpendUnlimited' : 'orgSpendNone')
    switch (action) {
      case 'customerBudget':
      case 'siteBudget':
      case 'budgetCeiling':
        return join(target, arrow(limit(before), limit(after)))
      case 'budgetDelegate':
      case 'customerMarkup':
        return target
      case 'dailyLimit':
      case 'monthlyLimit':
        return arrow(limit(before), limit(after))
      case 'spending':
        return join(target, arrow(allowance(before), allowance(after)))
      case 'credit':
      case 'payment':
      case 'refund':
      case 'refundDeclined':
        return join(target, after && euro(Number(after), locale))
      case 'operatorIssue':
        return refusedArea(t, after)
    }
  }

  if (closes(action)) return target
  if (concernsMoney(action)) return moneyChange(action)
  switch (action) {
    case 'pdfStyle':
      return arrow(style(before), style(after))
    case 'rename':
    case 'renameCustomer':
      return arrow(name(before), name(after))
    case 'offerSite':
    case 'withdrawSite':
    case 'transferSite':
    case 'receiveSite':
      return join(target, arrow(name(before), name(after)))
    case 'permissions':
    case 'transferOwner':
      return join(target, arrow(rights(before), rights(after)))
    case 'invite':
    case 'renew':
    case 'join':
      return join(target, after && rights(after))
    case 'revoke':
    case 'remove':
    case 'leave':
      return join(target, before && t('actvFormer', { access: rights(before) }))
    case 'assign':
      return join(
        target,
        t('actvClient', { name: before ? arrow(before, client(after)) : client(after) }),
      )
    case 'correctDomain':
      return arrow(name(before), name(after))
    case 'addSite':
      return join(target, t('actvSiteAdded'))
    case 'releaseReport':
      return join(target, t('actvShared'))
    case 'withdrawReport':
      return join(target, t('actvUnshared'))
    case 'shareGithub':
      return join(target, after)
    case 'created':
    case 'addCustomer':
    case 'removeGithub':
    case 'program':
      return target
  }
}

const taskNames = {
  created: ['actvTaskNew', 'plus'],
  applied: ['actvTaskDone', 'check'],
  declined: ['actvTaskDeclined', 'close'],
} as const satisfies Record<ActivityTask['event'], [Label, SymbolName]>
export const taskLook = (event: ActivityTask['event']) => taskNames[event]

// The same words as on the card of the task (taskTitle). Null: its evidence expired.
export function subjectText(t: Translate, subject: TaskSubject | null) {
  if (!subject) return null
  if (subject.from === 'agent') return subject.title
  const [title, detail] =
    subject.from === 'audit'
      ? [t(subject.rule), subject.path]
      : subject.from === 'search'
        ? [t(subject.criterion === 'position' ? 'acLostPosition' : 'acLostClicks'), subject.detail]
        : [t(sourceLabel[subject.source]), subject.detail]
  return detail ? title + ' · ' + detail : title
}

export const jobLook = {
  audit: ['actvAudit', 'audit'],
  metrics: ['actvMetrics', 'search'],
  serp: ['actvSerp', 'list'],
  tracking: ['actvTracking', 'trend'],
  domainSnapshot: ['actvDomain', 'dashboard'],
  marketLinks: ['actvLinks', 'link'],
  visibility: ['actvQuery', 'bot'],
  companyBrief: ['odBrief', 'bot'],
  reviewAnswer: ['odReviewAnswer', 'edit'],
  websiteAnalysis: ['odWebsiteAnalysis', 'bot'],
  answerLab: ['odAnswerLab', 'bot'],
  contentComparison: ['actvComparison', 'compare'],
  studyWording: ['odStudyWording', 'edit'],
  domainCheck: ['actvCheck', 'tools'],
  localVolume: ['actvVolume', 'place'],
  discovery: ['actvDiscovery', 'search'],
  area: ['actvArea', 'target'],
} as const satisfies Record<ActivityJobKind, [Label, SymbolName]>
// A check is named after its tool.
const checkName = {
  links: 'linkCheck',
  mentions: 'aiCheck',
  brand: 'bcTitle',
  prompt: 'aiExplorer',
} as const satisfies Record<CheckKind, Label>
export const jobName = (
  t: Translate,
  kind: ActivityJobKind,
  { recheck, check }: Pick<ActivityJob, 'recheck' | 'check'> = {},
) => (recheck ? t('actvRecheck') : check ? t(checkName[check.kind]) : t(jobLook[kind][0], { count: 1 }))

// What a check or search volume cost and when it ended. While it runs, the most it can cost.
export function checkParts(
  { t, locale }: Pick<Words, 't' | 'locale'>,
  check: Pick<NonNullable<ActivityJob['check']>, 'cents' | 'maximumCents' | 'endedAt'> | undefined,
) {
  if (!check) return []
  const { cents, maximumCents, endedAt } = check
  const time = (at: number) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(at)
  return [
    cents !== null
      ? euro(cents, locale)
      : maximumCents !== null && t('actvCheckMost', { amount: euro(maximumCents, locale) }),
    endedAt !== null && t('actvCheckEnd', { time: time(endedAt) }),
  ].filter((part) => part !== false)
}

// How jobs ended, in the order they are listed.
const outcomes = {
  completed: ['actvFinished', 'calm'],
  running: ['actvRunning', 'live'],
  failed: ['actvFailed', 'bad'],
  blocked: ['actvBlocked', 'bad'],
  partial: ['actvPartial', 'warn'],
  unclear: ['actvUnclear', 'warn'],
  cancelled: ['actvCancelled', 'calm'],
} as const satisfies Record<string, [Label, 'calm' | 'live' | 'bad' | 'warn']>
type Outcome = keyof typeof outcomes
const outcomeOf = {
  queued: 'running',
  running: 'running',
  waiting: 'running',
  checking: 'running',
  acceptance_unknown: 'running',
  completed: 'completed',
  partial: 'partial',
  blocked: 'blocked',
  failed: 'failed',
  unresolved: 'unclear',
  cancelled: 'cancelled',
} as const satisfies Record<OrderStatus, Outcome>

// "done" for one job, "all done" for several or "6 done, 1 failed".
// brief leaves out the finished ones, problems shows only what went wrong.
export function outcomeParts(
  t: Translate,
  states: OrderCounts,
  show?: 'brief' | 'problems',
): { key: Outcome; tone: 'calm' | 'live' | 'bad' | 'warn'; text: string }[] {
  const sums = new Map<Outcome, number>()
  for (const [status, n] of Object.entries(states))
    if (n)
      sums.set(outcomeOf[status as OrderStatus], (sums.get(outcomeOf[status as OrderStatus]) ?? 0) + n)
  const total = [...sums.values()].reduce((a, b) => a + b, 0)
  return (Object.keys(outcomes) as Outcome[]).flatMap((key) => {
    const count = sums.get(key)
    const [label, tone] = outcomes[key]
    if (!count) return []
    if (show === 'problems' && (tone === 'calm' || tone === 'live')) return []
    if (show === 'brief' && sums.size > 1 && key === 'completed') return []
    const state = t(label, { count })
    const text =
      show === 'problems' || sums.size > 1
        ? t('actvCount', { count, state })
        : total > 1
          ? t('actvAllOf', { state })
          : state
    return [{ key, tone, text }]
  })
}
export function addStates(list: readonly OrderCounts[]) {
  const sum: OrderCounts = {}
  for (const states of list)
    for (const [status, n] of Object.entries(states))
      sum[status as OrderStatus] = (sum[status as OrderStatus] ?? 0) + n
  return sum
}

// Only what is stored. A connection names its program and whose access it uses.
export function triggerName(t: Translate, trigger: Trigger) {
  switch (trigger.by) {
    case 'person':
      return trigger.name ?? t('actvUnknown')
    case 'agent':
      return trigger.name ?? t(agentName[trigger.type])
    case 'connection':
      return trigger.name ? trigger.client + ' · ' + trigger.name : trigger.client
    case 'schedule':
      return t('actvSchedule')
  }
}

export type JobRow = ActivityJob & { kind: ActivityJobKind }
export type JobBundle = {
  key: string
  count: number
  states: OrderCounts
  from: number
  to: number
  rows: JobRow[]
  // Several kinds share this row. further: the day has rows of one kind as well.
  kind: ActivityJobKind | null
  further: boolean
  // Of all jobs, also the ones without a row.
  sites: number
  triggers: number
}
export type DayItem =
  | { key: string; change: ActivityChange }
  | { key: string; task: ActivityTask }
  | { key: string; jobs: JobBundle }

const newest = <T extends { at: number }>(rows: T[]) => rows.sort((a, b) => b.at - a.at)
const withKind = ({ kind, rows }: ActivityJobs) => rows.map((row): JobRow => ({ ...row, kind }))

// Changes and tasks stay single, newest first. Jobs of one kind become one row,
// kinds with a single job share another. Jobs stand at the end of the day.
export function dayItems(day: ActivityDay): DayItem[] {
  const single = newest([
    ...day.changes.map((change) => ({ key: 'change/' + change.id, at: change.at, change })),
    ...day.tasks.map((task) => ({ key: task.event + '/' + task.id, at: task.at, task })),
  ])
  const bundles = day.jobs
    .filter((group) => group.count > 1)
    .sort((a, b) => b.count - a.count)
    .map((group): JobBundle => ({ ...group, key: group.kind, rows: withKind(group), further: false }))
  const rest = newest(day.jobs.filter((group) => group.count === 1).flatMap(withKind))
  const [last, first] = [rest[0], rest.at(-1)]
  if (last && first)
    bundles.push({
      key: 'rest',
      count: rest.length,
      states: addStates(rest.map((row) => ({ [row.status]: 1 }))),
      from: first.at,
      to: last.at,
      rows: rest,
      kind: rest.length === 1 ? last.kind : null,
      further: bundles.length > 0,
      sites: new Set(rest.flatMap((row) => row.workspaceId ?? [])).size,
      triggers: new Set(rest.map((row) => JSON.stringify(row.trigger))).size,
    })
  return [...single, ...bundles.map((jobs) => ({ key: 'jobs/' + jobs.key, jobs }))]
}

// Before the first day of a young organization there is nothing to show.
// Seven days always stay, so a few entries still read as a course.
export function shownDays({ first, days }: ActivityOverview) {
  const age = first ? days.filter((day) => day.date >= first).length : days.length
  return { days: days.slice(-Math.max(7, age)), young: age < days.length, today: days.at(-1)!.date }
}
export const dayJobs = (day: Pick<ActivityOverview['days'][number], 'states'>) =>
  Object.values(day.states).reduce((sum, n) => sum + n, 0)

export function dayText(date: string, locale: string, form: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(locale, { ...form, timeZone: 'UTC' }).format(Date.parse(date))
}
// today is the last day of the overview, in the time zone the server counted in.
export function nearDay(t: Translate, date: string, today: string) {
  const distance = (Date.parse(today) - Date.parse(date)) / 86_400_000
  return distance === 0 ? t('actvToday') : distance === 1 ? t('actvYesterday') : null
}

export function exportActivity(page: Words, days: ActivityDay[]) {
  const { t, view } = page
  const domains = new Map<string | null, string>(view.sites.map((s) => [s.workspaceId, s.domain]))
  const domain = (id: string | null) => domains.get(id) ?? null
  const time = (at: number) => new Date(at).toISOString()
  exportRows('activity', [
    [
      t('actvTime') + ' (UTC)',
      t('actvGroup'),
      t('actvWhat'),
      t('actvDetails'),
      t('orgWorkspace'),
      t('actvBy'),
    ],
    ...days.flatMap((day) => {
      const missing =
        day.changeCount -
        day.changes.length +
        (day.taskCount - day.tasks.length) +
        day.jobs.reduce((sum, group) => sum + group.count - group.rows.length, 0)
      return [
        ...dayItems(day).flatMap((item) =>
          'change' in item
            ? [
                [
                  time(item.change.at),
                  t('actvChanges'),
                  changeName(page, item.change),
                  changeText(page, item.change) || null,
                  domain(item.change.workspaceId),
                  triggerName(t, item.change.trigger),
                ],
              ]
            : 'task' in item
              ? [
                  [
                    time(item.task.at),
                    t('actvTasks'),
                    t(taskLook(item.task.event)[0]),
                    subjectText(t, item.task.subject),
                    domain(item.task.workspaceId),
                    triggerName(t, item.task.trigger),
                  ],
                ]
              : item.jobs.rows.map((job) => [
                  time(job.at),
                  t('jobs'),
                  jobName(t, job.kind, job),
                  [
                    job.check?.domain,
                    job.model,
                    ...outcomeParts(t, { [job.status]: 1 }).map((part) => part.text),
                    ...checkParts(page, job.check),
                  ]
                    .filter(Boolean)
                    .join(', '),
                  domain(job.workspaceId),
                  triggerName(t, job.trigger),
                ]),
        ),
        ...(missing
          ? [[day.date, null, t('actvNotIncluded', { count: missing }), null, null, null]]
          : []),
      ]
    }),
  ])
}
