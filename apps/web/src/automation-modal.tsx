import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { Cents, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type AutomationSchedule,
  type AutomationToolKind,
  type MeasuredMetric,
  type NotificationBundling,
  type NotificationChannel,
  type NotificationEvent,
  type ScheduleFrequency,
  type ScheduleRhythm,
  type ScheduleScope,
  type WeekdayNumber,
} from '@crawlfoundry/contracts/automation'
import { RankDepth, rankDepths } from '@crawlfoundry/contracts/keyword-orders'
import { type AlertInput, NewTool } from '@crawlfoundry/contracts/schedules'
import { Button, Check, Dialog, Field, Icon, Notice, Segments, Select } from '@crawlfoundry/ui'
import { auditPageLimit } from '@crawlfoundry/contracts/fetch'
import { RequestError, errorLabel } from './api.ts'
import { alertMetrics, metricHints, metricLabels, usualValues } from './automation-alert-text.ts'
import { automationApi, managesSite, plansTool, useAutomationMembers } from './automation-api.ts'
import { ScheduleCosts, useScheduleCosts } from './automation-costs.tsx'
import { formatRhythm, toolLabel } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'

type Props = {
  workspaceId: WorkspaceId
  domain?: string
  toolKind: AutomationToolKind
  existing?: AutomationSchedule | null
  close: () => void
  saved?: () => void
  // Offered when the dialog opens outside a website, such as in "Planned".
  choices?: Array<{ workspaceId: WorkspaceId; domain: string; label: string }>
  // A scheduled report issues editions of this report.
  reportId?: string
  // A ranking schedule for chosen keywords, opened from a priced check.
  preset?: { keywordIds: string[]; depth: RankDepth; capPerRunCents: Cents }
}

const WEEKDAYS: Array<{ n: WeekdayNumber; de: string; en: string }> = [
  { n: 1, de: 'Mo', en: 'Mon' },
  { n: 2, de: 'Di', en: 'Tue' },
  { n: 3, de: 'Mi', en: 'Wed' },
  { n: 4, de: 'Do', en: 'Thu' },
  { n: 5, de: 'Fr', en: 'Fri' },
  { n: 6, de: 'Sa', en: 'Sat' },
  { n: 7, de: 'So', en: 'Sun' },
]

const TIMEZONES = [
  'Europe/Berlin',
  'Europe/Vienna',
  'Europe/Zurich',
  'UTC',
  'Europe/London',
  'America/New_York',
]

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function defaultScope(toolKind: AutomationToolKind, domain?: string): ScheduleScope {
  if (toolKind === 'audit') {
    return { kind: 'audit', mode: 'standard', maxPages: auditPageLimit }
  }
  if (toolKind === 'tracking') {
    return { kind: 'tracking', depth: 10, filter: 'all', protect: true }
  }
  // Its own dialog opens on the page for AI answers and chooses the providers there.
  if (toolKind === 'visibility') return { kind: 'visibility', prompts: 'tracked', providers: [] }
  if (toolKind === 'index' || toolKind === 'watch') return { kind: toolKind }
  if (toolKind === 'local' || toolKind === 'metrics')
    throw new Error('This kind describes its scope itself')
  return { kind: toolKind, ...(domain ? { domain } : {}) }
}

// Local rankings and domain data have their own dialogs.
const newTool = (tool: AutomationToolKind) => (tool === 'links' ? 'backlinks' : NewTool.parse(tool))

function timeOptions(current: string): string[] {
  const steps = Array.from(
    { length: 48 },
    (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
  )
  return steps.includes(current) ? steps : [...steps, current].sort()
}

type Limits = Partial<Record<MeasuredMetric, { on: boolean; value: string }>>
const usualWatch: MeasuredMetric[] = ['clicks_drop', 'visits_drop', 'measurement_stopped']
// A share is never more than everything.
const highest = (metric: MeasuredMetric) =>
  [
    'errors_min',
    'links_lost',
    'index_dropped',
    'citations_lost',
    'top10_lost',
    'target_changed',
  ].includes(metric)
    ? 99_999
    : metric === 'measurement_stopped'
      ? 28
      : 100
function defaultNotifications(existing: Props['existing'], tool: AutomationToolKind) {
  // These checks exist to report losses, not to tell that they ran.
  const reportsLosses = tool === 'links' || tool === 'index'
  const initRule = (ev: NotificationEvent, fallbackOn: boolean) => {
    const r = existing?.rules.find((x) => x.event === ev)
    return r ? r.enabled : fallbackOn
  }
  const limits: Limits = {}
  for (const metric of alertMetrics(tool)) {
    const rule = existing?.rules.find((x) => x.threshold?.metric === metric)
    limits[metric] = {
      on: rule ? rule.enabled : !existing && (reportsLosses || usualWatch.includes(metric)),
      value: String(rule?.threshold?.value ?? usualValues[metric] ?? 5),
    }
  }
  // Further limits, such as a second value of the same metric, stay as they are.
  const others = (existing?.rules ?? []).filter(
    (rule, i, all) =>
      rule.event === 'threshold_reached' &&
      (!rule.threshold ||
        !((rule.threshold.metric as MeasuredMetric) in limits) ||
        all.findIndex((x) => x.threshold?.metric === rule.threshold?.metric) !== i),
  )
  const enabled = existing?.rules.find((x) => x.enabled)
  const channels = enabled?.channels ?? ['in_app']
  return {
    evFinished: initRule('finished', !reportsLosses && tool !== 'watch'),
    evFailed: initRule('failed', true),
    evBudgetLow: initRule('budget_low', tool !== 'audit'),
    limits,
    others,
    chInApp: channels.includes('in_app'),
    chEmail: channels.includes('email'),
    bundling: enabled?.bundling ?? 'immediate',
    recipients: enabled?.recipients ?? Array<string>(),
  } as const
}

function scopeDefaults(existing: Props['existing'], preset: Props['preset']) {
  // A scheduled audit runs the "New crawl" website crawl. The mode stays as stored.
  const auditMode = existing?.scope.kind === 'audit' ? existing.scope.mode : 'standard'
  const maxPages = existing?.scope.kind === 'audit' ? existing.scope.maxPages : auditPageLimit
  const trackingDepth =
    existing?.scope.kind === 'tracking' ? existing.scope.depth : (preset?.depth ?? 10)
  const trackingFilter =
    existing?.scope.kind === 'tracking' ? existing.scope.filter : preset ? 'selected' : 'all'
  // Chosen keywords and fresh checks stay as saved. Former rank campaigns use both.
  const chosenKeywords =
    existing?.scope.kind === 'tracking' ? existing.scope.keywordIds : preset?.keywordIds
  const freshChecks = existing?.scope.kind === 'tracking' ? existing.scope.fresh : preset && true
  const trackingTag = existing?.scope.kind === 'tracking' ? (existing.scope.tag ?? '') : ''
  const metricsAge = existing?.scope.kind === 'metrics' ? existing.scope.olderThanDays : 27

  return {
    metricsAge,
    maxPages,
    trackingDepth,
    trackingFilter,
    trackingTag,
    auditMode,
    chosenKeywords,
    freshChecks,
  } as const
}

// Figures stay current for about a month, so no shorter age is offered.
const metricsAges = [27, 90, 180, 365]
// Watching costs nothing and notices a silent source only on the day it looks. Figures of keywords
// change once a month.
const usualFrequency: Partial<Record<AutomationToolKind, ScheduleFrequency>> = {
  watch: 'daily',
  metrics: 'monthly',
}

// Reports and backlink checks run weekly on one day or monthly on a day every month has.
const evenRhythm = (tool: AutomationToolKind) => tool === 'reports' || tool === 'links'

function defaultRhythm(existing: Props['existing'], toolKind: AutomationToolKind) {
  // Site Audit defaults to one crawl a week, so a new schedule stays inside the monthly quota.
  const weekly = toolKind === 'audit' || evenRhythm(toolKind)
  const frequency: ScheduleFrequency = existing?.rhythm.frequency ?? (weekly ? 'weekly' : 'daily')
  const weekdays: WeekdayNumber[] = existing?.rhythm.weekdays ?? (weekly ? [1] : [1, 2, 3, 4, 5])
  const monthDay = existing?.rhythm.monthDay ?? 1
  const timeOfDay = existing?.rhythm.timeOfDay ?? '06:00'
  const timezone = existing?.rhythm.timezone ?? 'Europe/Berlin'
  const startDate = existing?.rhythm.startDate ?? todayIso()
  return { frequency, weekdays, monthDay, timeOfDay, timezone, startDate } as const
}

export function AutomationModal({
  workspaceId: initialWorkspace,
  domain: initialDomain,
  toolKind,
  existing,
  close,
  saved,
  choices,
  reportId,
  preset,
}: Props) {
  const { data, locale, site, t } = usePage()
  const qc = useQueryClient()
  const [targetId, setTargetId] = useState<WorkspaceId>(initialWorkspace)
  const [tool, setTool] = useState<AutomationToolKind>(toolKind)
  const { workspaceId, domain } = selectedWorkspace()
  function selectedWorkspace() {
    const workspaceId = existing?.workspaceId ?? targetId
    const domain =
      existing?.domain ?? choices?.find((c) => c.workspaceId === targetId)?.domain ?? initialDomain
    return { workspaceId, domain }
  }
  const membersQuery = useAutomationMembers(workspaceId, true)
  const members = membersQuery.data?.items ?? []

  // Outside a website the tool is chosen here. Paid ones need the manage level.
  const target = data.sites.find((entry) => entry.workspaceId === workspaceId)
  const plans = (kind: AutomationToolKind) =>
    !target || plansTool(kind, target.canStart, managesSite(data, target))
  const effectiveTool = existing?.toolKind ?? (choices && !plans(tool) ? 'audit' : tool)
  // Report editions are composed from stored data. They cost nothing and need no ceilings.
  const isReport = effectiveTool === 'reports'
  const isIndex = effectiveTool === 'index'
  const isWatch = effectiveTool === 'watch'
  const hasBudget = !isReport && !isIndex && !isWatch
  const isFree = !hasBudget || effectiveTool === 'audit'
  const scheduledReport =
    existing?.scope.kind === 'reports' && 'reportId' in existing.scope
      ? existing.scope.reportId
      : reportId

  const [customName, setCustomName] = useState(existing?.name ?? '')
  const name = customName || `${toolLabel(effectiveTool, t)} · ${domain ?? site.domain}`
  const setName = setCustomName
  const initialRhythm = defaultRhythm(existing, toolKind)
  const [chosenFrequency, setFrequency] = useState<ScheduleFrequency | null>(null)
  const usual = existing ? undefined : usualFrequency[effectiveTool]
  const frequency = chosenFrequency ?? usual ?? initialRhythm.frequency
  const [weekdays, setWeekdays] = useState<WeekdayNumber[]>(initialRhythm.weekdays)
  const [monthDay, setMonthDay] = useState<number>(initialRhythm.monthDay)
  const [timeOfDay, setTimeOfDay] = useState(initialRhythm.timeOfDay)
  const [timezone, setTimezone] = useState(initialRhythm.timezone)
  const [startDate, setStartDate] = useState(initialRhythm.startDate)
  // Null: as stored, or for a paid schedule as the preview chooses it.
  const [endDate, setEndDate] = useState<string | null>(null)

  const initialScope = scopeDefaults(existing, preset)
  const [maxPages, setMaxPages] = useState<number>(initialScope.maxPages)
  const [trackingDepth, setTrackingDepth] = useState<RankDepth>(initialScope.trackingDepth)
  const [trackingFilter, setTrackingFilter] = useState<'all' | 'starred' | 'tag' | 'selected'>(
    initialScope.trackingFilter,
  )
  const [trackingTag, setTrackingTag] = useState(initialScope.trackingTag)
  const [metricsAge, setMetricsAge] = useState(initialScope.metricsAge)
  const { auditMode, chosenKeywords, freshChecks } = initialScope

  // A new list on every render would ask for the price again and again.
  const initialNotifications = useMemo(
    () => defaultNotifications(existing, effectiveTool),
    [existing, effectiveTool],
  )
  const [evFinished, setEvFinished] = useState(initialNotifications.evFinished)
  const [evFailed, setEvFailed] = useState(initialNotifications.evFailed)
  const [evBudgetLow, setEvBudgetLow] = useState(initialNotifications.evBudgetLow)
  // Follows the tool, also when it changes in the open dialog. Reports measure nothing and
  // cost nothing, so they offer neither a limit nor a budget warning.
  const [changed, setChanged] = useState<Limits>({})
  const limits = useMemo<Limits>(
    () => ({ ...initialNotifications.limits, ...changed }),
    [initialNotifications, changed],
  )
  const metrics = alertMetrics(effectiveTool)
  const { others } = initialNotifications
  const [chInApp, setChInApp] = useState(initialNotifications.chInApp)
  const [chEmail, setChEmail] = useState(initialNotifications.chEmail)
  const [bundling, setBundling] = useState<NotificationBundling>(initialNotifications.bundling)
  const [recipients, setRecipients] = useState<string[]>(initialNotifications.recipients)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (recipients.length === 0 && members.length > 0 && !existing) {
      const me = members.find((m) => m.userId === data.identity.subject) ?? members[0]
      if (me) setRecipients([me.userId])
    }
  }, [members, recipients.length, existing, data.identity.subject])

  const rhythm = useMemo<ScheduleRhythm>(
    () => ({
      frequency,
      ...(frequency === 'weekly'
        ? { weekdays: weekdays.length > 0 ? weekdays : ([1] as WeekdayNumber[]) }
        : {}),
      ...(frequency === 'monthly' ? { monthDay } : {}),
      timeOfDay,
      timezone,
      startDate,
      ...(endDate !== null && { endDate: endDate || null }),
    }),
    [frequency, weekdays, monthDay, timeOfDay, timezone, startDate, endDate],
  )

  const stored = existing?.scope
  const scope: ScheduleScope = useMemo(() => {
    if (effectiveTool === 'audit') {
      return {
        kind: 'audit',
        mode: auditMode,
        maxPages: Math.max(1, Math.min(auditPageLimit, maxPages || auditPageLimit)),
      }
    }
    if (effectiveTool === 'tracking') {
      return {
        kind: 'tracking',
        depth: trackingDepth,
        // An older schedule shows its new costs here before anyone agrees to them.
        protect: true,
        filter: trackingFilter,
        ...(trackingFilter === 'tag' && trackingTag.trim() ? { tag: trackingTag.trim() } : {}),
        ...(trackingFilter === 'selected' ? { keywordIds: chosenKeywords ?? [] } : {}),
        ...(freshChecks ? { fresh: true } : {}),
      }
    }
    if (effectiveTool === 'metrics') {
      const kept = stored?.kind === 'metrics' ? stored : { kind: 'metrics' as const }
      return { ...kept, olderThanDays: metricsAge }
    }
    if (effectiveTool === 'reports') {
      return { kind: 'reports', ...(scheduledReport ? { reportId: scheduledReport } : {}) }
    }
    return defaultScope(effectiveTool, domain ?? site.domain)
  }, [
    stored,
    scheduledReport,
    effectiveTool,
    auditMode,
    maxPages,
    trackingDepth,
    trackingFilter,
    trackingTag,
    metricsAge,
    chosenKeywords,
    freshChecks,
    domain,
    site.domain,
  ])

  const alerts = useMemo(() => {
    const channels: NotificationChannel[] = []
    if (chInApp) channels.push('in_app')
    if (chEmail) channels.push('email')
    const chosenRecipients =
      recipients.length > 0 ? recipients : data.identity.subject ? [data.identity.subject] : []

    const shared = {
      channels: channels.length > 0 ? channels : (['in_app'] as NotificationChannel[]),
      recipients: chosenRecipients,
      bundling,
    }
    const plain = (event: NotificationEvent, enabled: boolean): AlertInput => ({
      ...{ event, enabled, threshold: null, ...shared },
    })
    return [
      // It only has something to say when a limit is crossed.
      ...(isWatch ? [] : [plain('finished', evFinished)]),
      plain('failed', evFailed),
      ...alertMetrics(effectiveTool).flatMap((metric): AlertInput[] => {
        const { on = false, value = '' } = limits[metric] ?? {}
        const stored = existing?.rules.some((rule) => rule.threshold?.metric === metric)
        if (!on && !stored) return []
        const number = Math.min(highest(metric), Math.max(1, Number.parseInt(value, 10) || 1))
        return [
          {
            ...{ event: 'threshold_reached', enabled: on, threshold: { metric, value: number } },
            ...shared,
          },
        ]
      }),
      ...others.flatMap(({ threshold, event, enabled, channels, recipients, bundling }): AlertInput[] =>
        threshold && threshold.metric !== 'budget_below_pct'
          ? [
              {
                ...{ event, enabled, channels, recipients, bundling },
                threshold: { ...threshold, metric: threshold.metric },
              },
            ]
          : [],
      ),
      ...(hasBudget ? [plain('budget_low', evBudgetLow)] : []),
    ]
  }, [
    chInApp,
    chEmail,
    recipients,
    data.identity.subject,
    evFinished,
    evFailed,
    evBudgetLow,
    hasBudget,
    isWatch,
    effectiveTool,
    limits,
    others,
    existing,
    bundling,
  ])
  const settings = useMemo(
    () => ({ ...(name.trim() && { name: name.trim() }), scope, rhythm, alerts }),
    [name, scope, rhythm, alerts],
  )
  const costs = useScheduleCosts(
    workspaceId,
    newTool(effectiveTool),
    settings,
    existing,
    preset?.capPerRunCents,
  )
  const { access, nextRun, shown } = costs
  const consent = () => (saving || !name.trim() ? undefined : costs.consent())

  async function handleSubmit() {
    const input = consent()
    if (!input) return
    setSaving(true)
    setSaveError(null)
    try {
      await automationApi.save(data.identity.session, access, workspaceId, input)
      await qc.invalidateQueries({ queryKey: ['automation-schedules'] })
      await qc.invalidateQueries({ queryKey: ['automation-org-schedules'] })
      await qc.invalidateQueries({ queryKey: ['automation-calendar'] })
      saved?.()
      close()
    } catch (err) {
      setSaveError(err instanceof RequestError ? t(errorLabel(err)) : t('unavailable'))
    } finally {
      setSaving(false)
    }
  }

  const toggleWeekday = (d: WeekdayNumber) => {
    if (evenRhythm(effectiveTool)) {
      setWeekdays([d])
      return
    }
    setWeekdays((prev) =>
      prev.includes(d)
        ? prev.length > 1
          ? prev.filter((x) => x !== d)
          : prev
        : [...prev, d].sort((a, b) => a - b),
    )
  }

  const toggleRecipient = (id: string) => {
    setRecipients((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const ruleStates = [
    ...(isWatch ? [] : [evFinished]),
    evFailed,
    ...metrics.map((metric) => limits[metric]?.on ?? false),
    ...(hasBudget ? [evBudgetLow] : []),
  ]
  const activeRules = ruleStates.filter(Boolean).length
  const ruleRow = (label: string, on: boolean, change: (v: boolean) => void, extra?: ReactNode) => (
    <div className="auto-toggle-row">
      <Check label={label} checked={on} change={change} />
      {extra}
    </div>
  )

  function deliveryFields() {
    return (
      <>
        <div className="auto-field-block">
          <span className="sub">{t('autoChannels')}</span>
          <div className="auto-channels">
            <Button
              variant="ghost"
              icon="monitor"
              aria-pressed={chInApp}
              className={'auto-chip' + (chInApp ? ' is-on' : '')}
              onClick={() => setChInApp((v) => !v)}
            >
              {t('autoChannelInApp')}
            </Button>
            <Button
              variant="ghost"
              icon="mail"
              aria-pressed={chEmail}
              className={'auto-chip' + (chEmail ? ' is-on' : '')}
              onClick={() => setChEmail((v) => !v)}
            >
              {t('autoChannelEmail')}
            </Button>
            <span className="auto-chip is-disabled" aria-disabled="true">
              {t('autoChannelWebhook')} · {t('autoSoonBadge')}
            </span>
          </div>
        </div>
        <div className="auto-field-block">
          <span className="sub">{t('autoRecipients')}</span>
          <div className="auto-channels">
            {members.map((m) => {
              const on = recipients.includes(m.userId)
              return (
                <Button
                  key={m.userId}
                  variant="ghost"
                  aria-pressed={on}
                  className={'auto-chip' + (on ? ' is-on' : '')}
                  onClick={() => toggleRecipient(m.userId)}
                >
                  {m.name}
                </Button>
              )
            })}
          </div>
        </div>
        <div className="auto-field-block">
          <span className="sub">{t('autoBundling')}</span>
          <Segments<NotificationBundling>
            label={t('autoBundling')}
            value={bundling}
            options={[
              { value: 'immediate', label: t('autoBundlingImmediate') },
              { value: 'daily_08', label: t('autoBundlingDaily08') },
              { value: 'weekly', label: t('autoBundlingWeekly') },
            ]}
            change={setBundling}
          />
        </div>
      </>
    )
  }

  function notificationFields() {
    return (
      <section className="auto-modal-sec">
        <h3>
          <Icon name="mail" />
          {t('autoSectionNotify')}
          <small className="sub">
            {t('autoRulesActive', { count: activeRules, total: ruleStates.length })}
          </small>
        </h3>
        <div className="auto-toggles">
          {!isWatch && ruleRow(t('autoEventFinished'), evFinished, setEvFinished)}
          {ruleRow(t('autoEventFailed'), evFailed, setEvFailed)}
          {metrics.map((metric) => {
            const { on = false, value = '' } = limits[metric] ?? {}
            const set = (next: Partial<{ on: boolean; value: string }>) =>
              setChanged((before) => ({ ...before, [metric]: { on, value, ...next } }))
            return (
              <Fragment key={metric}>
                {ruleRow(
                  t(metricLabels[metric]),
                  on,
                  (next) => set({ on: next }),
                  on && (
                    <span className="auto-field-tiny">
                      <Field
                        type="text"
                        label={`${t(metricLabels[metric])} ${t('autoThresholdValue')}`}
                        value={value}
                        maxLength={5}
                        change={(next) => set({ value: next.replace(/\D/g, '') })}
                      />
                    </span>
                  ),
                )}
                {on && <small className="sub">{t(metricHints[metric])}</small>}
              </Fragment>
            )
          })}
          {!isIndex && !isWatch && metrics.some((metric) => limits[metric]?.on) && (
            <small className="sub">{t('autoThresholdCompares')}</small>
          )}
          {hasBudget && ruleRow(t('autoEventBudgetLow'), evBudgetLow, setEvBudgetLow)}
        </div>
        {!isWatch && deliveryFields()}
      </section>
    )
  }

  function scheduleFields() {
    return (
      <section className="auto-modal-sec">
        <h3>
          <Icon name="clock" />
          {t('autoSchedule')}
        </h3>
        {choices && !existing && (
          <>
            <div className="auto-form-row">
              <span>{t('autoFilterWebsite')}</span>
              <Select<string>
                label={t('autoFilterWebsite')}
                value={targetId}
                options={choices.map((c) => ({ value: c.workspaceId, label: c.label }))}
                change={(v) => {
                  const next = choices.find((c) => c.workspaceId === v)
                  if (next) {
                    setTargetId(next.workspaceId)
                    setRecipients([])
                  }
                }}
              />
            </div>
            <div className="auto-form-row">
              <span>{t('autoFilterTool')}</span>
              <Segments<AutomationToolKind>
                label={t('autoFilterTool')}
                value={effectiveTool}
                options={[
                  { value: 'audit', label: t('autoToolAudit') },
                  ...(plans('tracking')
                    ? [{ value: 'tracking' as const, label: t('autoToolTracking') }]
                    : []),
                  ...(plans('metrics')
                    ? [{ value: 'metrics' as const, label: t('autoToolMetrics') }]
                    : []),
                  { value: 'watch', label: t('autoToolWatch') },
                ]}
                change={setTool}
              />
            </div>
          </>
        )}
        <div className="auto-form-row">
          <span>{t('autoNameLabel')}</span>
          <Field
            type="text"
            optional
            label={t('autoNameLabel')}
            value={name}
            maxLength={120}
            placeholder={t('autoNamePlaceholder')}
            change={setName}
          />
        </div>
        <div className="auto-form-row">
          <span>{t('autoFrequency')}</span>
          <Segments<ScheduleFrequency>
            label={t('autoFrequency')}
            value={frequency}
            options={
              evenRhythm(effectiveTool)
                ? [
                    { value: 'weekly', label: t('autoFreqWeekly') },
                    { value: 'monthly', label: t('autoFreqMonthly') },
                  ]
                : [
                    { value: 'once', label: t('autoFreqOnce') },
                    { value: 'daily', label: t('autoFreqDaily') },
                    { value: 'weekly', label: t('autoFreqWeekly') },
                    { value: 'monthly', label: t('autoFreqMonthly') },
                  ]
            }
            change={setFrequency}
          />
        </div>
        {frequency === 'weekly' && (
          <div className="auto-form-row">
            <span>{t('autoWeekdays')}</span>
            <div className="auto-weekdays">
              {WEEKDAYS.map((w) => (
                <Button
                  key={w.n}
                  variant="ghost"
                  aria-pressed={weekdays.includes(w.n)}
                  className={'auto-day-chip' + (weekdays.includes(w.n) ? ' is-on' : '')}
                  onClick={() => toggleWeekday(w.n)}
                >
                  {locale === 'de' ? w.de : w.en}
                </Button>
              ))}
            </div>
          </div>
        )}
        {frequency === 'monthly' && (
          <div className="auto-form-row">
            <span>{t('autoMonthDay')}</span>
            <Select<string>
              label={t('autoMonthDay')}
              value={String(monthDay)}
              options={Array.from({ length: evenRhythm(effectiveTool) ? 28 : 31 }, (_, i) => ({
                value: String(i + 1),
                label: `${i + 1}.`,
              }))}
              change={(v) => setMonthDay(Number(v))}
            />
          </div>
        )}
        <div className="auto-form-row">
          <span>{t('autoTimeOfDay')}</span>
          <div className="auto-form-pair">
            <Select<string>
              label={t('autoTimeOfDay')}
              value={timeOfDay}
              options={timeOptions(timeOfDay).map((v) => ({ value: v, label: v }))}
              change={setTimeOfDay}
            />
            <Select<string>
              label={t('autoTimezone')}
              value={timezone}
              options={TIMEZONES.map((z) => ({ value: z, label: z }))}
              change={setTimezone}
            />
          </div>
        </div>
        <div className="auto-form-row">
          <span>{t('autoRuntime')}</span>
          <div className="auto-form-pair">
            <Field type="date" label={t('autoStartDate')} value={startDate} change={setStartDate} />
            <Field
              type="date"
              optional={isFree}
              label={t('autoEndDate')}
              value={endDate ?? (shown?.rhythm ?? existing?.rhythm)?.endDate ?? ''}
              change={(day) => setEndDate(day || (isFree ? '' : null))}
            />
          </div>
        </div>

        {/* It looks at everything that is stored, so there is nothing to choose. */}
        {isWatch ? (
          <>
            <h3 className="auto-sec-split">
              <Icon name="mail" />
              {t('autoSectionDelivery')}
            </h3>
            {deliveryFields()}
          </>
        ) : (
          <h3 className="auto-sec-split">
            <Icon
              name={
                effectiveTool === 'audit'
                  ? 'audit'
                  : isReport
                    ? 'chart'
                    : effectiveTool === 'links'
                      ? 'link'
                      : isIndex
                        ? 'search'
                        : 'trend'
              }
            />
            {t('autoSectionScope')}
          </h3>
        )}
        {effectiveTool === 'audit' && (
          <>
            <div className="auto-form-row">
              <span>{t('autoMaxPages')}</span>
              <span className="auto-field-short">
                <Field
                  type="text"
                  label={t('autoMaxPages')}
                  value={String(maxPages)}
                  maxLength={4}
                  change={(v) =>
                    setMaxPages(
                      Math.max(1, Math.min(auditPageLimit, Number.parseInt(v || '1', 10) || 1)),
                    )
                  }
                />
              </span>
            </div>
            <div className="auto-form-row">
              <span>{t('autoAuditMode')}</span>
              <span>{t('autoAuditModeSite')}</span>
            </div>
          </>
        )}
        {isReport && (
          <div className="auto-form-row">
            <span>{t('autoReportEdition')}</span>
            <span>{t(frequency === 'monthly' ? 'autoReportMonthly' : 'autoReportWeekly')}</span>
          </div>
        )}
        {isIndex && (
          <div className="auto-form-row">
            <span>{t('autoIndexScope')}</span>
            <span>{t('autoIndexScopeAll')}</span>
          </div>
        )}
        {effectiveTool === 'links' && (
          <div className="auto-form-row">
            <span>{t('autoLinksScope')}</span>
            <span>{t('autoLinksScopeAll', { domain: domain ?? site.domain })}</span>
          </div>
        )}
        {effectiveTool === 'metrics' && (
          <>
            <div className="auto-form-row">
              <span>{t('autoTrackingTarget')}</span>
              <span>{t('autoMetricsScope')}</span>
            </div>
            <div className="auto-form-row">
              <span>{t('autoMetricsAge')}</span>
              <Select
                label={t('autoMetricsAge')}
                value={String(metricsAge)}
                options={[...new Set([...metricsAges, initialScope.metricsAge])]
                  .sort((a, b) => a - b)
                  .map((days) => ({
                    value: String(days),
                    label: metricsAges.includes(days)
                      ? t('autoMonthsCount', { count: Math.round(days / 30) })
                      : t('autoDaysCount', { count: days }),
                  }))}
                change={(days) => setMetricsAge(Number(days))}
              />
            </div>
          </>
        )}
        {effectiveTool === 'tracking' && (
          <>
            <div className="auto-form-row">
              <span>{t('autoTrackingTarget')}</span>
              <Select<'all' | 'starred' | 'tag' | 'selected'>
                label={t('autoTrackingTarget')}
                value={trackingFilter}
                options={[
                  { value: 'all', label: t('autoTrackingAll') },
                  { value: 'starred', label: t('autoTrackingStarred') },
                  { value: 'tag', label: t('autoTrackingTag') },
                  ...(chosenKeywords?.length
                    ? [
                        {
                          value: 'selected' as const,
                          label: t('autoTrackingSelected', { count: chosenKeywords.length }),
                        },
                      ]
                    : []),
                ]}
                change={setTrackingFilter}
              />
            </div>
            {trackingFilter === 'tag' && (
              <div className="auto-form-row">
                <span>{t('autoTrackingTag')}</span>
                <Field
                  type="text"
                  label={t('autoTrackingTag')}
                  value={trackingTag}
                  placeholder={t('autoTrackingTagPlaceholder')}
                  change={setTrackingTag}
                />
              </div>
            )}
            <div className="auto-form-row">
              <span>{t('autoTrackingDepth')}</span>
              <Select
                label={t('autoTrackingDepth')}
                value={String(trackingDepth)}
                options={rankDepths.map((n) => ({ value: String(n), label: 'Top ' + n }))}
                change={(v) => setTrackingDepth(RankDepth.parse(Number(v)))}
              />
            </div>
          </>
        )}
      </section>
    )
  }

  // Opened from a page head too, whose compact controls would squeeze the fields.
  return createPortal(
    <Dialog
      title={`${t('autoTitle')} · ${toolLabel(effectiveTool, t)}`}
      close={close}
      closeLabel={t('close')}
      dismissible
    >
      <div className="auto-modal-shell">
        {saveError && <Notice tone="red" icon="error" title={saveError} />}
        <div className="auto-modal-grid">
          {scheduleFields()}

          {notificationFields()}
        </div>

        <ScheduleCosts costs={costs} domain={domain ?? site.domain} maxPages={maxPages} />

        <footer className="auto-modal-foot">
          <span className="sub auto-inline-gap">
            <Icon name="clock" />
            {formatRhythm(rhythm, locale)}
            {nextRun !== null && (
              <> · {t('autoNextShort', { date: displayDate(nextRun, locale, timezone) })}</>
            )}
          </span>
          <div className="actions">
            <Button variant="plain" onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!consent()}
              onClick={() => {
                handleSubmit().catch(() => undefined)
              }}
            >
              {costs.submitLabel}
            </Button>
          </div>
        </footer>
      </div>
    </Dialog>,
    document.body,
  )
}
