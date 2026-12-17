import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Cents, WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AutomationSchedule,
  AutomationToolKind,
  CostPreviewResponse,
  NotificationBundling,
  NotificationChannel,
  NotificationEvent,
  NotificationRuleInput,
  NotificationThreshold,
  ScheduleFrequency,
  ScheduleRhythm,
  ScheduleScope,
  WeekdayNumber,
} from '@crawlfoundry/contracts/automation'
import { Button, Check, Dialog, Field, Icon, Notice, Segments, Select } from '@crawlfoundry/ui'
import { auditPageLimit } from '@crawlfoundry/contracts/fetch'
import { RequestError, errorLabel } from './api.ts'
import { siteAccess, automationApi, useAutomationMembers } from './automation-api.ts'
import { AutoMeter, euroCents, formatRhythm, toolLabel } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'

type Props = {
  workspaceId: WorkspaceId
  domain?: string
  toolKind: AutomationToolKind
  existing?: AutomationSchedule | null
  close: () => void
  saved?: (schedule: AutomationSchedule) => void
  // Offered when the dialog opens outside a website, such as in "Planned".
  choices?: Array<{ workspaceId: WorkspaceId; domain: string; label: string }>
  // A scheduled report issues editions of this report.
  reportId?: string
  // A ranking schedule for chosen keywords, opened from a priced check.
  preset?: { keywordIds: string[]; depth: 10 | 100; capPerRunCents: Cents }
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
    return { kind: 'tracking', depth: 10, filter: 'all' }
  }
  return { kind: toolKind, ...(domain ? { domain } : {}) }
}

function parseEurInput(raw: string): Cents | null {
  const trimmed = raw.trim().replace(',', '.')
  if (!trimmed) return null
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < 0) return null
  return Math.round(num * 100) as Cents
}

function formatEurInput(cents: number | null): string {
  if (cents === null || cents === undefined) return ''
  return (cents / 100).toFixed(2).replace('.', ',')
}

function timeOptions(current: string): string[] {
  const steps = Array.from(
    { length: 48 },
    (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
  )
  return steps.includes(current) ? steps : [...steps, current].sort()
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
  const workspaceId = existing?.workspaceId ?? targetId
  const domain =
    existing?.domain ?? choices?.find((c) => c.workspaceId === targetId)?.domain ?? initialDomain
  const membersQuery = useAutomationMembers(workspaceId, true)
  const members = membersQuery.data?.items ?? []

  const effectiveTool = existing?.toolKind ?? tool
  const isQuotaTool = effectiveTool === 'audit'
  // Report editions are composed from stored data. They cost nothing and need no ceilings.
  const isReport = effectiveTool === 'reports'
  const isFree = isQuotaTool || isReport
  const scheduledReport =
    existing?.scope.kind === 'reports' && 'reportId' in existing.scope
      ? existing.scope.reportId
      : reportId

  const [customName, setCustomName] = useState(existing?.name ?? '')
  const name = customName || `${toolLabel(effectiveTool, t)} · ${domain ?? site.domain}`
  const setName = setCustomName
  // Site Audit defaults to one crawl a week, so a new schedule stays inside the monthly quota.
  const [frequency, setFrequency] = useState<ScheduleFrequency>(
    existing?.rhythm.frequency ?? (toolKind === 'audit' || toolKind === 'reports' ? 'weekly' : 'daily'),
  )
  const [weekdays, setWeekdays] = useState<WeekdayNumber[]>(
    existing?.rhythm.weekdays ??
      (toolKind === 'audit' || toolKind === 'reports' ? [1] : [1, 2, 3, 4, 5]),
  )
  const [monthDay, setMonthDay] = useState<number>(existing?.rhythm.monthDay ?? 1)
  const [timeOfDay, setTimeOfDay] = useState(existing?.rhythm.timeOfDay ?? '06:00')
  const [timezone, setTimezone] = useState(existing?.rhythm.timezone ?? 'Europe/Berlin')
  const [startDate, setStartDate] = useState(existing?.rhythm.startDate ?? todayIso())
  const [endDate, setEndDate] = useState(existing?.rhythm.endDate ?? '')

  // A scheduled audit runs the "New crawl" website crawl. The mode stays as stored.
  const auditMode = existing?.scope.kind === 'audit' ? existing.scope.mode : 'standard'
  const [maxPages, setMaxPages] = useState<number>(
    existing?.scope.kind === 'audit' ? existing.scope.maxPages : auditPageLimit,
  )
  const [trackingDepth, setTrackingDepth] = useState<10 | 100>(
    existing?.scope.kind === 'tracking' ? existing.scope.depth : (preset?.depth ?? 10),
  )
  const [trackingFilter, setTrackingFilter] = useState<'all' | 'starred' | 'tag' | 'selected'>(
    existing?.scope.kind === 'tracking' ? existing.scope.filter : preset ? 'selected' : 'all',
  )
  // Chosen keywords and fresh checks stay as saved. Former rank campaigns use both.
  const chosenKeywords =
    existing?.scope.kind === 'tracking' ? existing.scope.keywordIds : preset?.keywordIds
  const freshChecks = existing?.scope.kind === 'tracking' ? existing.scope.fresh : preset && true
  const [trackingTag, setTrackingTag] = useState(
    existing?.scope.kind === 'tracking' ? (existing.scope.tag ?? '') : '',
  )

  // A priced check suggests its maximum per run and room for a daily run all month.
  const [capPerRunRaw, setCapPerRunRaw] = useState(
    existing
      ? formatEurInput(existing.capPerRunCents)
      : preset
        ? formatEurInput(preset.capPerRunCents)
        : '5,00',
  )
  const [capPerMonthRaw, setCapPerMonthRaw] = useState(
    existing
      ? formatEurInput(existing.capPerMonthCents)
      : preset
        ? formatEurInput(preset.capPerRunCents * 31)
        : '50,00',
  )

  const initRule = (ev: NotificationEvent, fallbackOn: boolean) => {
    const r = existing?.rules.find((x) => x.event === ev)
    return r ? r.enabled : fallbackOn
  }
  const [evFinished, setEvFinished] = useState(initRule('finished', true))
  const [evFailed, setEvFailed] = useState(initRule('failed', true))
  const [evThreshold, setEvThreshold] = useState(initRule('threshold_reached', false))
  const [evBudgetLow, setEvBudgetLow] = useState(initRule('budget_low', !isQuotaTool))
  const existingThresh = existing?.rules.find((x) => x.event === 'threshold_reached')?.threshold
  const [threshMetric, setThreshMetric] = useState<NotificationThreshold['metric']>(
    existingThresh?.metric ?? (isQuotaTool ? 'errors_min' : 'rank_drop'),
  )
  const [threshValue, setThreshValue] = useState<number>(existingThresh?.value ?? 5)

  const existingChannels = existing?.rules.find((x) => x.enabled)?.channels ?? ['in_app']
  const [chInApp, setChInApp] = useState(existingChannels.includes('in_app'))
  const [chEmail, setChEmail] = useState(existingChannels.includes('email'))
  const [bundling, setBundling] = useState<NotificationBundling>(
    existing?.rules.find((x) => x.enabled)?.bundling ?? 'immediate',
  )
  const [recipients, setRecipients] = useState<string[]>(
    existing?.rules.find((x) => x.enabled)?.recipients ?? [],
  )

  const [preview, setPreview] = useState<CostPreviewResponse | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (recipients.length === 0 && members.length > 0 && !existing) {
      const me = members.find((m) => m.userId === data.identity.subject) ?? members[0]
      if (me) setRecipients([me.userId])
    }
  }, [members, recipients.length, existing, data.identity.subject])

  const rhythm: ScheduleRhythm = useMemo(
    () => ({
      frequency,
      ...(frequency === 'weekly'
        ? { weekdays: weekdays.length > 0 ? weekdays : ([1] as WeekdayNumber[]) }
        : {}),
      ...(frequency === 'monthly' ? { monthDay } : {}),
      timeOfDay,
      timezone,
      startDate,
      ...(endDate.trim() ? { endDate: endDate.trim() } : { endDate: null }),
    }),
    [frequency, weekdays, monthDay, timeOfDay, timezone, startDate, endDate],
  )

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
        filter: trackingFilter,
        ...(trackingFilter === 'tag' && trackingTag.trim() ? { tag: trackingTag.trim() } : {}),
        ...(trackingFilter === 'selected' ? { keywordIds: chosenKeywords ?? [] } : {}),
        ...(freshChecks ? { fresh: true } : {}),
      }
    }
    if (effectiveTool === 'reports') {
      return { kind: 'reports', ...(scheduledReport ? { reportId: scheduledReport } : {}) }
    }
    return defaultScope(effectiveTool, domain ?? site.domain)
  }, [
    scheduledReport,
    effectiveTool,
    auditMode,
    maxPages,
    trackingDepth,
    trackingFilter,
    trackingTag,
    chosenKeywords,
    freshChecks,
    domain,
    site.domain,
  ])

  const capPerRunCents = isFree ? null : parseEurInput(capPerRunRaw)
  const capPerMonthCents = isFree ? null : parseEurInput(capPerMonthRaw)

  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      automationApi
        .preview(data.identity.session, workspaceId, {
          toolKind: effectiveTool,
          scope,
          rhythm,
          capPerRunCents,
          capPerMonthCents,
          ...(existing ? { excludeScheduleId: existing.id } : {}),
        })
        .then((res) => {
          if (!active) return
          setPreview(res)
          setPreviewError(null)
        })
        .catch((err) => {
          if (!active) return
          setPreviewError(err instanceof RequestError ? t(errorLabel(err)) : t('unavailable'))
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [
    data.identity.session,
    workspaceId,
    effectiveTool,
    scope,
    rhythm,
    capPerRunCents,
    capPerMonthCents,
    existing,
    t,
  ])

  function buildRules(): NotificationRuleInput[] {
    const channels: NotificationChannel[] = []
    if (chInApp) channels.push('in_app')
    if (chEmail) channels.push('email')
    const chosenRecipients =
      recipients.length > 0 ? recipients : data.identity.subject ? [data.identity.subject] : []

    const entries: Array<{ ev: NotificationEvent; on: boolean }> = [
      { ev: 'finished', on: evFinished },
      { ev: 'failed', on: evFailed },
      { ev: 'threshold_reached', on: evThreshold },
      { ev: 'budget_low', on: evBudgetLow },
    ]
    return entries.map(({ ev, on }) => ({
      event: ev,
      enabled: on,
      threshold: ev === 'threshold_reached' && on ? { metric: threshMetric, value: threshValue } : null,
      channels: channels.length > 0 ? channels : ['in_app'],
      recipients: chosenRecipients,
      bundling,
    }))
  }

  async function handleSubmit() {
    if (!name.trim()) return
    setSaving(true)
    setSaveError(null)
    try {
      const rules = buildRules()
      const res = existing
        ? await automationApi.update(
            data.identity.session,
            siteAccess(data.sites, workspaceId),
            workspaceId,
            existing.id,
            {
              name: name.trim(),
              scope,
              rhythm,
              capPerRunCents,
              capPerMonthCents,
              rules,
            },
          )
        : await automationApi.create(
            data.identity.session,
            siteAccess(data.sites, workspaceId),
            workspaceId,
            {
              toolKind: effectiveTool,
              name: name.trim(),
              scope,
              rhythm,
              state: 'active',
              capPerRunCents,
              capPerMonthCents,
              rules,
            },
          )
      await qc.invalidateQueries({ queryKey: ['automation-schedules'] })
      await qc.invalidateQueries({ queryKey: ['automation-org-schedules'] })
      await qc.invalidateQueries({ queryKey: ['automation-calendar'] })
      saved?.(res)
      close()
    } catch (err) {
      setSaveError(err instanceof RequestError ? t(errorLabel(err)) : t('unavailable'))
    } finally {
      setSaving(false)
    }
  }

  const toggleWeekday = (d: WeekdayNumber) => {
    if (isReport) {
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

  const nextRun = preview?.nextDates[0] ?? null
  // The cost section shows only a preview of the chosen tool, never an empty box.
  const shown = preview && (preview.mode === 'quota') === isQuotaTool ? preview : null
  const activeRules = [evFinished, evFailed, evThreshold, evBudgetLow].filter(Boolean).length
  const monthCap = capPerMonthCents ?? 0
  const submitLabel = existing
    ? t('autoSaveSchedule')
    : isFree
      ? t('autoActivateFree', { amount: euroCents(0, locale) })
      : t('autoActivatePaid', { amount: euroCents(monthCap, locale) })
  const missingCaps = !isFree && (capPerRunCents === null || capPerMonthCents === null)
  const dateChips = (dates: number[]) => (
    <span className="auto-date-chips">
      {dates.length > 0
        ? dates.slice(0, 4).map((d) => <span key={d}>{displayDate(d, locale)}</span>)
        : '–'}
    </span>
  )
  const ruleRow = (label: string, on: boolean, change: (v: boolean) => void, extra?: ReactNode) => (
    <div className="auto-toggle-row">
      <Check label={label} checked={on} change={change} />
      {extra}
    </div>
  )

  return (
    <Dialog
      title={`${t('autoTitle')} · ${toolLabel(effectiveTool, t)}`}
      close={close}
      closeLabel={t('close')}
      dismissible
    >
      <div className="auto-modal-shell">
        {saveError && <Notice tone="red" icon="error" title={saveError} />}
        <div className="auto-modal-grid">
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
                    value={tool}
                    options={[
                      { value: 'audit', label: t('autoToolAudit') },
                      { value: 'tracking', label: t('autoToolTracking') },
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
                  isReport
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
                  options={Array.from({ length: isReport ? 28 : 31 }, (_, i) => ({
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
                  optional
                  label={t('autoEndDate')}
                  value={endDate}
                  change={setEndDate}
                />
              </div>
            </div>

            <h3 className="auto-sec-split">
              <Icon name={effectiveTool === 'audit' ? 'audit' : isReport ? 'chart' : 'trend'} />
              {t('autoSectionScope')}
            </h3>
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
                  <Segments<'10' | '100'>
                    label={t('autoTrackingDepth')}
                    value={String(trackingDepth) as '10' | '100'}
                    options={[
                      { value: '10', label: 'Top 10' },
                      { value: '100', label: 'Top 100' },
                    ]}
                    change={(v) => setTrackingDepth(v === '100' ? 100 : 10)}
                  />
                </div>
              </>
            )}
          </section>

          <section className="auto-modal-sec">
            <h3>
              <Icon name="mail" />
              {t('autoSectionNotify')}
              <small className="sub">{t('autoRulesActive', { count: activeRules, total: 4 })}</small>
            </h3>
            <div className="auto-toggles">
              {ruleRow(t('autoEventFinished'), evFinished, setEvFinished)}
              {ruleRow(t('autoEventFailed'), evFailed, setEvFailed)}
              {ruleRow(
                t('autoEventThreshold'),
                evThreshold,
                setEvThreshold,
                evThreshold && (
                  <span className="auto-form-pair">
                    <Select<NotificationThreshold['metric']>
                      label={t('autoThresholdMetric')}
                      value={threshMetric}
                      options={(isQuotaTool
                        ? (['errors_min', 'score_drop'] as const)
                        : (['rank_drop', 'visibility_drop'] as const)
                      ).map((m) => ({
                        value: m,
                        label: t(
                          m === 'errors_min'
                            ? 'autoThresholdErrorsMin'
                            : m === 'score_drop'
                              ? 'autoThresholdScoreDrop'
                              : m === 'rank_drop'
                                ? 'autoThresholdRankDrop'
                                : 'autoThresholdVisibilityDrop',
                        ),
                      }))}
                      change={setThreshMetric}
                    />
                    <span className="auto-field-tiny">
                      <Field
                        type="text"
                        label={t('autoThresholdValue')}
                        value={String(threshValue)}
                        maxLength={5}
                        change={(v) => setThreshValue(Math.max(1, Number.parseInt(v || '1', 10) || 1))}
                      />
                    </span>
                  </span>
                ),
              )}
              {ruleRow(t('autoEventBudgetLow'), evBudgetLow, setEvBudgetLow)}
            </div>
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
          </section>
        </div>

        {isReport && <Notice tone="teal" icon="wallet" title={t('autoReportFree')} />}
        {!isReport && (shown || previewError || missingCaps) && (
          <section className="auto-modal-cost" aria-label={t('autoSectionCostsQuota')}>
            <h3>
              <Icon name="wallet" />
              {isQuotaTool ? t('autoTariffRules') : t('autoCosts')}
              <small className="sub">
                {shown?.mode === 'quota'
                  ? t('autoQuotaRule', { site: shown.siteLimit, account: shown.accountLimit })
                  : shown?.mode === 'cents' && shown.priceValidUntil
                    ? t('autoPriceBinding', { date: displayDate(shown.priceValidUntil, locale) })
                    : ''}
              </small>
            </h3>
            {previewError && <Notice tone="amber" icon="warning" title={previewError} />}
            {shown?.mode === 'quota' && (
              <div className="auto-cost-grid">
                <dl className="auto-cost-box">
                  <div>
                    <dt>{t('autoQuotaSiteMonth', { domain: domain ?? site.domain })}</dt>
                    <dd>
                      {t('autoQuotaOf', {
                        used: shown.siteUsedThisMonth,
                        planned: shown.sitePlannedThisMonth,
                        limit: shown.siteLimit,
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('autoAccountQuota')}</dt>
                    <dd>
                      {t('autoQuotaOf', {
                        used: shown.accountUsedThisMonth,
                        planned: shown.accountPlannedThisMonth,
                        limit: shown.accountLimit,
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('autoThisScheduleMonth')}</dt>
                    <dd>{t('autoRunsCount', { count: shown.thisScheduleRunsInMonth })}</dd>
                  </div>
                  <div>
                    <dt>{t('autoPagesPerRun')}</dt>
                    <dd>{maxPages}</dd>
                  </div>
                  <div className="is-total">
                    <dt>{t('autoCosts')}</dt>
                    <dd>{euroCents(0, locale)}</dd>
                  </div>
                </dl>
                <dl className="auto-cost-box">
                  <div className="is-meter">
                    <dt>{t('autoSiteQuota')}</dt>
                    <dd>
                      <AutoMeter
                        used={shown.siteUsedThisMonth}
                        planned={shown.sitePlannedThisMonth}
                        limit={shown.siteLimit}
                      />
                    </dd>
                  </div>
                  <div className="is-meter">
                    <dt>{t('autoAccountQuota')}</dt>
                    <dd>
                      <AutoMeter
                        used={shown.accountUsedThisMonth}
                        planned={shown.accountPlannedThisMonth}
                        limit={shown.accountLimit}
                      />
                    </dd>
                  </div>
                  <div className="is-total">
                    <dt>{t('autoQuotaLeft')}</dt>
                    <dd>
                      {t('autoRunsCount', {
                        count: Math.max(
                          0,
                          shown.siteLimit - shown.siteUsedThisMonth - shown.sitePlannedThisMonth,
                        ),
                      })}
                    </dd>
                  </div>
                </dl>
                <dl className="auto-cost-box">
                  <div className="is-stack">
                    <dt>{t('autoNextDates')}</dt>
                    <dd>{dateChips(shown.nextDates)}</dd>
                  </div>
                  <div className="is-total">
                    <dt>{t('autoIncludedTariff')}</dt>
                    <dd>{euroCents(0, locale)}</dd>
                  </div>
                </dl>
              </div>
            )}
            {shown?.mode === 'cents' && (
              <div className="auto-cost-grid">
                <dl className="auto-cost-box">
                  <div>
                    <dt>{t('autoPricePerRun')}</dt>
                    <dd>{euroCents(shown.pricePerRunCents, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t('autoKeywordsMatched', { count: shown.itemCount })}</dt>
                    <dd>{t('autoCachedFree', { count: shown.cachedCount })}</dd>
                  </div>
                  <div className="is-total">
                    <dt>{t('autoMonthRuns', { count: shown.runsInMonth })}</dt>
                    <dd>{euroCents(shown.thisScheduleMonthCents, locale)}</dd>
                  </div>
                </dl>
                <dl className="auto-cost-box">
                  <div>
                    <dt>{t('autoCapPerMonth')}</dt>
                    <dd>
                      <span className="auto-field-tiny">
                        <Field
                          type="text"
                          label={t('autoCapPerMonth')}
                          value={capPerMonthRaw}
                          maxLength={9}
                          change={setCapPerMonthRaw}
                        />
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('autoCapPerRun')}</dt>
                    <dd>
                      <span className="auto-field-tiny">
                        <Field
                          type="text"
                          label={t('autoCapPerRun')}
                          value={capPerRunRaw}
                          maxLength={9}
                          change={setCapPerRunRaw}
                        />
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('autoPayer')}</dt>
                    <dd>{shown.payerName}</dd>
                  </div>
                  <div>
                    <dt>{t('autoAvailable')}</dt>
                    <dd>{euroCents(shown.availableCents, locale)}</dd>
                  </div>
                </dl>
                <dl className="auto-cost-box">
                  <div className="is-stack">
                    <dt>{t('autoNextDates')}</dt>
                    <dd>{dateChips(shown.nextDates)}</dd>
                  </div>
                  <div className="is-meter">
                    <dt>
                      {t('autoBudgetUsed', {
                        spent: euroCents(shown.monthSpentCents, locale),
                        planned: euroCents(shown.monthPlannedCents, locale),
                      })}
                    </dt>
                    <dd>
                      <AutoMeter
                        used={shown.monthSpentCents}
                        planned={shown.monthPlannedCents}
                        limit={Math.max(1, monthCap)}
                      />
                    </dd>
                  </div>
                  <div className="is-total">
                    <dt>
                      {shown.exceedsMonthCap || shown.exceedsRunCap || shown.exceedsBalance
                        ? t('autoBudgetWarn')
                        : t('autoStaysUnderCap')}
                    </dt>
                    <dd>{euroCents(monthCap, locale)}</dd>
                  </div>
                </dl>
              </div>
            )}
            {shown?.mode === 'quota' && (shown.exceedsSiteQuota || shown.exceedsAccountQuota) && (
              <Notice tone="amber" icon="warning" title={t('autoQuotaWarn')} />
            )}
            {missingCaps && <Notice tone="amber" icon="warning" title={t('autoCapsRequired')} />}
          </section>
        )}

        <footer className="auto-modal-foot">
          <span className="sub auto-inline-gap">
            <Icon name="clock" />
            {formatRhythm(rhythm, locale)}
            {nextRun !== null && <> · {t('autoNextShort', { date: displayDate(nextRun, locale) })}</>}
          </span>
          <div className="actions">
            <Button variant="plain" onClick={close}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={saving || !name.trim() || missingCaps}
              onClick={() => {
                handleSubmit().catch(() => undefined)
              }}
            >
              {submitLabel}
            </Button>
          </div>
        </footer>
      </div>
    </Dialog>
  )
}
