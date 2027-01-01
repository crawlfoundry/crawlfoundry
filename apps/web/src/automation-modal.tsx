import { reversedDates } from './input-issues.ts'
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
import { Button, Check, CheckMenu, Field, Notice, Segments, Select, StepDialog } from '@crawlfoundry/ui'
import { useAuditSchedule } from './automation-crawl.tsx'
import { errorLabel } from './api.ts'
import { alertMetrics, metricHints, metricLabels, usualValues } from './automation-alert-text.ts'
import { automationApi, managesSite, plansTool, useAutomationMembers } from './automation-api.ts'
import { AuditQuota, FreeOfCharge, NextDates, PriceGrid, useScheduleCosts } from './automation-costs.tsx'
import { toolLabel } from './automation-helpers.tsx'
import { usePage } from './context.ts'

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
  if (toolKind === 'tracking') {
    return { kind: 'tracking', depth: 10, filter: 'all', protect: true }
  }
  // Its own dialog opens on the page for AI answers and chooses the providers there.
  if (toolKind === 'visibility') return { kind: 'visibility', prompts: 'tracked', providers: [] }
  if (toolKind === 'index' || toolKind === 'watch') return { kind: toolKind }
  if (toolKind === 'local' || toolKind === 'metrics' || toolKind === 'audit')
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
    'links_gained',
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
      on: rule
        ? rule.enabled
        : !existing && ((reportsLosses && metric !== 'links_gained') || usualWatch.includes(metric)),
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
    trackingDepth,
    trackingFilter,
    trackingTag,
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
  const hasPrice = !isFree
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
  const audit = useAuditSchedule(
    !!target && !target.offline,
    existing?.scope.kind === 'audit' ? existing.scope : undefined,
  )
  const [trackingDepth, setTrackingDepth] = useState<RankDepth>(initialScope.trackingDepth)
  const [trackingFilter, setTrackingFilter] = useState<'all' | 'starred' | 'tag' | 'selected'>(
    initialScope.trackingFilter,
  )
  const [trackingTag, setTrackingTag] = useState(initialScope.trackingTag)
  const [metricsAge, setMetricsAge] = useState(initialScope.metricsAge)
  const { chosenKeywords, freshChecks } = initialScope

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
  const [lostLinks, setLostLinks] = useState(stored?.kind === 'links' && !!stored.lostLinks)
  const scope: ScheduleScope = useMemo(() => {
    if (effectiveTool === 'audit') return audit.scope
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
    if (effectiveTool === 'links') {
      const current =
        stored?.kind === 'links' ? stored : { kind: 'links' as const, domain: domain ?? site.domain }
      return lostLinks || (stored?.kind === 'links' && stored.lostLinks)
        ? { ...current, lostLinks }
        : current
    }
    return defaultScope(effectiveTool, domain ?? site.domain)
  }, [
    stored,
    lostLinks,
    scheduledReport,
    effectiveTool,
    audit.scope,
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
  const reversed = reversedDates(startDate, endDate ?? existing?.rhythm.endDate)
  const costs = useScheduleCosts(
    workspaceId,
    newTool(effectiveTool),
    settings,
    existing,
    preset?.capPerRunCents,
    reversed || (effectiveTool === 'audit' && !audit.valid),
  )
  const { access, shown } = costs
  const consent = () => (saving || !name.trim() || reversed ? undefined : costs.consent())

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
      setSaveError(t(errorLabel(err)))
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

  const row = (label: string, field: ReactNode, look = '') => (
    <div className={'auto-form-row' + look}>
      <span>{label}</span>
      {field}
    </div>
  )
  // The hint says what a limit means and what it is compared with.
  const ruleRow = (
    label: string,
    on: boolean,
    change: (v: boolean) => void,
    hint?: string,
    extra?: ReactNode,
  ) => (
    <div className="auto-toggle-row" title={hint}>
      <Check label={label} checked={on} change={change} />
      {extra}
    </div>
  )

  function alertFields() {
    const compares = !isIndex && !isWatch ? ' ' + t('autoThresholdCompares') : ''
    const [only] = recipients
    const receivers =
      recipients.length > 1
        ? t('autoRecipientsCount', { count: recipients.length })
        : (members.find((m) => m.userId === only)?.name ?? '–')
    return (
      <>
        <div className="auto-toggles">
          {!isWatch && ruleRow(t('autoEventFinished'), evFinished, setEvFinished)}
          {ruleRow(t('autoEventFailed'), evFailed, setEvFailed)}
          {alertMetrics(effectiveTool).map((metric) => {
            const { on = false, value = '' } = limits[metric] ?? {}
            const set = (next: Partial<{ on: boolean; value: string }>) =>
              setChanged((before) => ({ ...before, [metric]: { on, value, ...next } }))
            return (
              <Fragment key={metric}>
                {ruleRow(
                  t(metricLabels[metric]),
                  on,
                  (next) => set({ on: next }),
                  t(metricHints[metric]) + compares,
                  on && (
                    <span className="auto-field-tiny">
                      <Field
                        type="text"
                        label={`${t(metricLabels[metric])} ${t('autoThresholdValue')}`}
                        value={value}
                        maxLength={5}
                        inputMode="numeric"
                        change={(next) => set({ value: next.replace(/\D/g, '') })}
                      />
                    </span>
                  ),
                )}
              </Fragment>
            )
          })}
          {hasBudget && ruleRow(t('autoEventBudgetLow'), evBudgetLow, setEvBudgetLow)}
        </div>
        <div className="auto-fields">
          {row(
            t('autoChannels'),
            <div className="auto-form-pair">
              <Check label={t('autoChannelInApp')} checked={chInApp} change={setChInApp} />
              <Check label={t('autoChannelEmail')} checked={chEmail} change={setChEmail} />
            </div>,
          )}
          {row(
            t('autoRecipients'),
            <div className="auto-form-pair is-recipients">
              <CheckMenu<string>
                label={t('autoRecipients')}
                face={receivers}
                options={members.map((m) => ({ value: m.userId, label: m.name }))}
                selected={recipients}
                change={setRecipients}
                texts={{ all: t('autoRecipientsAll'), none: t('autoRecipientsNone') }}
                disabled={!members.length}
              />
              <Select<NotificationBundling>
                label={t('autoBundling')}
                value={bundling}
                options={[
                  { value: 'immediate', label: t('autoBundlingImmediate') },
                  { value: 'daily_08', label: t('autoBundlingDaily08') },
                  { value: 'weekly', label: t('autoBundlingWeekly') },
                ]}
                change={setBundling}
              />
            </div>,
          )}
        </div>
      </>
    )
  }

  function targetFields() {
    if (!choices || existing) return null
    return (
      <>
        {row(
          t('autoFilterWebsite'),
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
          />,
        )}
        {row(
          t('autoFilterTool'),
          <Select<AutomationToolKind>
            label={t('autoFilterTool')}
            value={effectiveTool}
            options={(['audit', 'tracking', 'metrics', 'watch'] as const)
              .filter((kind) => kind === 'audit' || kind === 'watch' || plans(kind))
              .map((kind) => ({ value: kind, label: toolLabel(kind, t) }))}
            change={setTool}
          />,
        )}
      </>
    )
  }

  // One place for the day, whatever the rhythm: nothing below it moves.
  function dayFields() {
    if (frequency === 'monthly')
      return (
        <Select<string>
          label={t('autoMonthDay')}
          value={String(monthDay)}
          options={Array.from({ length: evenRhythm(effectiveTool) ? 28 : 31 }, (_, i) => ({
            value: String(i + 1),
            label: t('autoOnDay', { day: i + 1 }),
          }))}
          change={(v) => setMonthDay(Number(v))}
        />
      )
    const start = new Date(startDate).getUTCDay() || 7
    const runs = (day: WeekdayNumber) =>
      frequency === 'daily' || (frequency === 'once' ? day === start : weekdays.includes(day))
    return (
      <div className="auto-weekdays" role="group" aria-label={t('autoWeekdays')}>
        {WEEKDAYS.map((w) => (
          <Button
            key={w.n}
            variant="ghost"
            aria-pressed={runs(w.n)}
            disabled={frequency !== 'weekly'}
            className={'auto-day-chip' + (runs(w.n) ? ' is-on' : '')}
            onClick={() => toggleWeekday(w.n)}
          >
            {locale === 'de' ? w.de : w.en}
          </Button>
        ))}
      </div>
    )
  }

  function scopeFields() {
    if (effectiveTool === 'audit') return null
    if (isReport)
      return row(
        t('autoReportEdition'),
        <span>{t(frequency === 'monthly' ? 'autoReportMonthly' : 'autoReportWeekly')}</span>,
      )
    if (isIndex) return row(t('autoIndexScope'), <span>{t('autoIndexScopeAll')}</span>)
    if (effectiveTool === 'links')
      return (
        <>
          {row(
            t('autoLinksScope'),
            <span>{t('autoLinksScopeAll', { domain: domain ?? site.domain })}</span>,
            ' is-wide',
          )}
          <Check
            label={t('autoLostList')}
            note={t('autoLostListHint')}
            checked={lostLinks}
            change={setLostLinks}
          />
        </>
      )
    if (effectiveTool === 'metrics')
      return (
        <>
          {row(t('autoTrackingTarget'), <span>{t('autoMetricsScope')}</span>)}
          {row(
            t('autoMetricsAge'),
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
            />,
          )}
        </>
      )
    if (effectiveTool !== 'tracking') return null
    return (
      <>
        {row(
          t('autoTrackingTarget'),
          <div className="auto-form-pair">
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
            {trackingFilter === 'tag' && (
              <Field
                type="text"
                label={t('autoTrackingTag')}
                value={trackingTag}
                placeholder={t('autoTrackingTagPlaceholder')}
                change={setTrackingTag}
              />
            )}
          </div>,
        )}
        {row(
          t('autoTrackingDepth'),
          <Select
            label={t('autoTrackingDepth')}
            value={String(trackingDepth)}
            options={rankDepths.map((n) => ({ value: String(n), label: 'Top ' + n }))}
            change={(v) => setTrackingDepth(RankDepth.parse(Number(v)))}
          />,
        )}
      </>
    )
  }

  function scheduleFields() {
    return (
      <div className="auto-fields">
        {targetFields()}
        {row(
          t('autoNameLabel'),
          <Field
            type="text"
            optional
            label={t('autoNameLabel')}
            value={name}
            maxLength={120}
            placeholder={t('autoNamePlaceholder')}
            change={setName}
          />,
          ' is-wide',
        )}
        {row(
          t('autoFrequency'),
          <div className="auto-rhythm">
            <Segments<ScheduleFrequency>
              label={t('autoFrequency')}
              value={frequency}
              options={[
                ...(evenRhythm(effectiveTool)
                  ? []
                  : [
                      { value: 'once' as const, label: t('autoFreqOnce') },
                      { value: 'daily' as const, label: t('autoFreqDaily') },
                    ]),
                { value: 'weekly', label: t('autoFreqWeekly') },
                { value: 'monthly', label: t('autoFreqMonthly') },
              ]}
              change={setFrequency}
            />
            {dayFields()}
          </div>,
          ' is-wide is-rhythm',
        )}
        {row(
          t('autoTimeOfDay'),
          <div className="auto-form-pair is-time">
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
          </div>,
        )}
        {row(
          t('autoRuntime'),
          <div className="auto-form-pair">
            <Field type="date" label={t('autoStartDate')} value={startDate} change={setStartDate} />
            {/* A paid schedule gets its end from the preview, one from before may have none. */}
            <Field
              type="date"
              optional
              label={t('autoEndDate')}
              invalid={reversed}
              value={endDate ?? (shown?.rhythm ?? existing?.rhythm)?.endDate ?? ''}
              change={(day) => setEndDate(day || (isFree ? '' : null))}
            />
          </div>,
        )}
        {reversed && <p role="alert">{t('autoEndBeforeStart')}</p>}
        {scopeFields()}
        <FreeOfCharge tool={effectiveTool} />
        {row(t('autoNextDates'), <NextDates costs={costs} zone={timezone} />, ' is-wide')}
      </div>
    )
  }

  // As many steps as the tool has something to ask. What costs money ends with its price and
  // its limits, right where it is agreed to.
  const problem = saveError ? <Notice tone="red" icon="error" title={saveError} alert /> : null
  const alertStep = {
    id: 'alerts',
    label: t('autoNotificationsBell'),
    content: (
      <>
        {alertFields()}
        {effectiveTool === 'audit' && <AuditQuota costs={costs} />}
        {!hasPrice && problem}
      </>
    ),
  }
  const scheduleStep = {
    id: 'schedule',
    label: t('autoSchedule'),
    ready: !!name.trim() && !reversed && !costs.stopped,
    content: scheduleFields(),
  }
  const priceStep = {
    id: 'costs',
    label: t('autoCosts'),
    content: (
      <>
        <PriceGrid costs={costs} />
        {problem}
      </>
    ),
  }
  const together = {
    ...scheduleStep,
    content: (
      <>
        {scheduleStep.content}
        <h3 className="auto-part">{t('autoSectionNotify')}</h3>
        {alertStep.content}
      </>
    ),
  }
  const steps =
    isReport || isIndex
      ? [together]
      : [
          scheduleStep,
          ...(effectiveTool === 'audit' ? [audit.step(costs.error)] : []),
          alertStep,
          ...(hasPrice ? [priceStep] : []),
        ]

  // Opened from a page head too, whose compact controls would squeeze the fields.
  return createPortal(
    <StepDialog
      wide
      title={`${t('autoTitle')} · ${toolLabel(effectiveTool, t)}`}
      close={close}
      closeLabel={t('close')}
      busy={saving}
      steps={steps}
      finish={{
        label: costs.submitLabel,
        ready: !!consent(),
        run: () => {
          handleSubmit().catch(() => undefined)
        },
      }}
    />,
    document.body,
  )
}
