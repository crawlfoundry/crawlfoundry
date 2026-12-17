import { Fragment, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AutomationToolKind,
  type AutomationSchedule,
  type CalendarDay,
  type CalendarResponse,
  type UnifiedScheduleRow,
} from '@crawlfoundry/contracts/automation'
import { Badge, Button, Check, Field, Icon, Notice, Segments, Select, Table } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import {
  automationApi,
  siteAccess,
  useAutomationCalendar,
  useOrganizationNotifications,
} from './automation-api.ts'
import {
  AutoMeter,
  PauseGlyph,
  RunStatusBadge,
  euroCents,
  formatScope,
  nextSlots,
  runReason,
  toolIcon,
  toolLabel,
  toolTone,
} from './automation-helpers.tsx'
import { AutomationModal } from './automation-modal.tsx'
import { displayDate, usePage } from './context.ts'
import type { Locale, Translate } from './messages.ts'

type DisplayMode = 'calendar' | 'website'
type StateFilter = '' | 'active' | 'paused' | 'ended'
type Creating = { workspaceId: WorkspaceId; domain: string; toolKind: AutomationToolKind }

const dayMs = 86_400_000

function addDaysIso(iso: string, delta: number): string {
  const [y = 2026, m = 1, d = 1] = iso.split('-').map((n) => Number.parseInt(n, 10))
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10)
}

function localIso(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${m}-${d}`
}

// The calendar starts on the Monday of the current week, as in the design.
function currentMonday(): string {
  const today = new Date()
  const offset = (today.getDay() + 6) % 7
  return localIso(new Date(today.getTime() - offset * dayMs))
}

function dayParts(iso: string, locale: Locale) {
  const [y = 2026, m = 1, d = 1] = iso.split('-').map((n) => Number.parseInt(n, 10))
  const date = new Date(Date.UTC(y, m - 1, d))
  const tag = locale === 'de' ? 'de-DE' : 'en-US'
  return {
    day: d,
    month: new Intl.DateTimeFormat(tag, { month: 'short', timeZone: 'UTC' }).format(date),
    weekday: new Intl.DateTimeFormat(tag, { weekday: 'short', timeZone: 'UTC' }).format(date),
    short: new Intl.DateTimeFormat(tag, {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      timeZone: 'UTC',
    }).format(date),
  }
}

function costLevel(cents: number, runs: number): string {
  if (runs === 0) return 'l0'
  if (cents < 30) return 'l1'
  if (cents < 100) return 'l2'
  return 'l3'
}

function rhythmLines(row: UnifiedScheduleRow, locale: Locale, t: Translate): [string, string] {
  const rhythm = row.automationSchedule?.rhythm
  if (!rhythm) return [row.rhythmSummary, row.timeOfDay ?? '']
  const names =
    locale === 'de'
      ? ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
      : ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const time = rhythm.timeOfDay
  switch (rhythm.frequency) {
    case 'once':
      return [t('autoFreqOnce'), `${dayParts(rhythm.startDate, locale).short} · ${time}`]
    case 'daily':
      return [t('autoFreqDaily'), time]
    case 'weekly': {
      const days = [...(rhythm.weekdays ?? [1])].sort((a, b) => a - b)
      if (days.length === 7) return [t('autoFreqDaily'), time]
      return [t('autoFreqWeekly'), `${days.map((d) => names[d]).join(', ')} ${time}`]
    }
    case 'monthly': {
      const day = rhythm.monthDay ?? Number.parseInt(rhythm.startDate.slice(8, 10), 10)
      return [t('autoFreqMonthly'), `${day}. · ${time}`]
    }
  }
}

function slotLines(at: number | null, locale: Locale): [string, string] {
  if (at === null) return ['–', '']
  const date = new Date(at)
  const tag = locale === 'de' ? 'de-DE' : 'en-US'
  return [
    new Intl.DateTimeFormat(tag, { weekday: 'short', day: '2-digit', month: '2-digit' }).format(date),
    new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }).format(date),
  ]
}

function ToolMark({ tool }: { tool: AutomationToolKind }) {
  return (
    <span className="db-icon" data-db-tone={toolTone(tool)}>
      <Icon name={toolIcon(tool)} />
    </span>
  )
}

function Legend({ tools, t }: { tools: AutomationToolKind[]; t: Translate }) {
  return (
    <footer className="auto-cal-foot">
      <span className="auto-legend">
        {tools.map((tool) => (
          <span key={tool}>
            <i className="auto-dot" data-tool={tool} />
            {toolLabel(tool, t)}
          </span>
        ))}
      </span>
      <span className="auto-cost-key">
        <i className="auto-heat-key l1" />
        <i className="auto-heat-key l2" />
        <i className="auto-heat-key l3" />
        {t('autoCostPerDay')}
      </span>
    </footer>
  )
}

function DayCell({
  day,
  today,
  selected,
  dimmed,
  first,
  locale,
  select,
}: {
  day: CalendarDay
  today: string
  selected: boolean
  dimmed: boolean
  first: boolean
  locale: Locale
  select: () => void
}) {
  const past = day.date < today
  const parts = dayParts(day.date, locale)
  const level = past ? 'lp' : costLevel(day.totalCostCents, day.runCount)
  return (
    <Button
      variant="ghost"
      className={
        'auto-heat-cell ' +
        level +
        (day.date === today ? ' is-today' : '') +
        (selected ? ' is-selected' : '') +
        (dimmed ? ' is-dim' : '')
      }
      aria-pressed={selected}
      aria-label={`${parts.short} · ${euroCents(day.totalCostCents, locale)}`}
      onClick={select}
    >
      <span className="auto-heat-date">
        {parts.day}.{(first || parts.day === 1) && <small> {parts.month}</small>}
      </span>
      <span className="auto-heat-dots">
        {day.items.slice(0, 5).map((item, i) => (
          <i key={`${item.scheduleId}-${i}`} className="auto-dot" data-tool={item.toolKind} />
        ))}
      </span>
      <b>
        {past && day.runCount > 0 ? (
          <Icon name="check" />
        ) : day.runCount > 0 ? (
          euroCents(day.totalCostCents, locale)
        ) : null}
      </b>
    </Button>
  )
}

function CalendarGrid({
  cal,
  today,
  selectedDay,
  setSelectedDay,
  monthCap,
}: {
  cal: CalendarResponse
  today: string
  selectedDay: string | null
  setSelectedDay: (day: string | null) => void
  monthCap: number
}) {
  const { locale, t } = usePage()
  const weekdays = cal.days.slice(0, 7).map((d) => dayParts(d.date, locale).weekday)
  const maxWeek = Math.max(1, ...cal.weeks.map((w) => w.totalCostCents))
  const total = cal.weeks.reduce((sum, w) => sum + w.totalCostCents, 0)
  const selectedWeek = selectedDay
    ? cal.weeks.findIndex((w) => w.startDate <= selectedDay && selectedDay <= w.endDate)
    : -1
  return (
    <div className="auto-heat-wrap">
      <div className="auto-heat" role="group" aria-label={t('autoViewCalendar')}>
        <span />
        {weekdays.map((name) => (
          <span key={name} className="auto-heat-head">
            {name}
          </span>
        ))}
        {cal.weeks.map((week, w) => (
          <Fragment key={week.startDate}>
            <span className="auto-heat-week">{t('autoKwWeek', { week: week.isoWeek })}</span>
            {cal.days.slice(w * 7, w * 7 + 7).map((day, i) => (
              <DayCell
                key={day.date}
                day={day}
                today={today}
                first={w === 0 && i === 0}
                selected={selectedDay === day.date}
                dimmed={selectedDay !== null && selectedDay !== day.date}
                locale={locale}
                select={() => setSelectedDay(selectedDay === day.date ? null : day.date)}
              />
            ))}
          </Fragment>
        ))}
      </div>
      <aside className="auto-weeks">
        <h3>{t('autoCostPerWeek')}</h3>
        {cal.weeks.map((week, w) => (
          <div key={week.startDate} className={'auto-week' + (w === selectedWeek ? ' is-on' : '')}>
            <span>{t('autoKwWeek', { week: week.isoWeek })}</span>
            <AutoMeter used={week.totalCostCents} limit={maxWeek} />
            <b>{euroCents(week.totalCostCents, locale)}</b>
          </div>
        ))}
        <div className="auto-week is-total">
          <span>{t('autoSum')}</span>
          <i />
          <b>{euroCents(total, locale)}</b>
        </div>
        <div className="auto-week">
          <span>{t('autoMaxTotal')}</span>
          <i />
          <b>{monthCap > 0 ? t('autoPerMonth', { amount: euroCents(monthCap, locale) }) : '–'}</b>
        </div>
      </aside>
    </div>
  )
}

function WebsiteGrid({
  cal,
  today,
  selectedDay,
  setSelectedDay,
}: {
  cal: CalendarResponse
  today: string
  selectedDay: string | null
  setSelectedDay: (day: string | null) => void
}) {
  const { locale, t } = usePage()
  const groups = cal.byWebsite
  const items = (day: CalendarDay, workspace: WorkspaceId | null) =>
    workspace ? day.items.filter((i) => i.workspaceId === workspace) : day.items
  const cell = (day: CalendarDay, workspace: WorkspaceId | null, key: string) => {
    const own = items(day, workspace)
    const cost = own.reduce((sum, i) => sum + i.estimatedCostCents, 0)
    const past = day.date < today
    return (
      <Button
        key={key}
        variant="ghost"
        className={
          'auto-heat-cell is-small ' +
          (past ? 'lp' : costLevel(cost, own.length)) +
          (day.weekday === 1 ? ' is-monday' : '') +
          (selectedDay === day.date ? ' is-selected' : '')
        }
        aria-label={`${dayParts(day.date, locale).short} · ${euroCents(cost, locale)}`}
        onClick={() => setSelectedDay(selectedDay === day.date ? null : day.date)}
      >
        <span className="auto-heat-dots">
          {own.slice(0, 4).map((item, i) => (
            <i key={`${item.scheduleId}-${i}`} className="auto-dot" data-tool={item.toolKind} />
          ))}
        </span>
        <b>
          {own.length > 0 && !past && cost > 0
            ? (cost / 100).toFixed(2).replace('.', locale === 'de' ? ',' : '.')
            : ''}
        </b>
      </Button>
    )
  }
  const upcoming = cal.days.filter((d) => d.date >= today)
  const windowCost = (workspace: WorkspaceId | null) =>
    upcoming.flatMap((d) => items(d, workspace)).reduce((sum, i) => sum + i.estimatedCostCents, 0)
  const count = (workspace: WorkspaceId | null) => cal.days.flatMap((d) => items(d, workspace)).length
  const row = (
    key: string,
    workspace: WorkspaceId | null,
    name: string,
    sub: string,
    month: number,
    total = false,
  ) => (
    <Fragment key={key}>
      <div className={'auto-sites-name' + (total ? ' is-total' : '')}>
        <b>{name}</b>
        <small className="sub">{sub}</small>
      </div>
      <div className={'auto-sites-row' + (total ? ' is-total' : '')}>
        {cal.days.map((day) => cell(day, workspace, `${key}-${day.date}`))}
      </div>
      <div className={'auto-sites-sum' + (total ? ' is-total' : '')}>
        <b>{euroCents(windowCost(workspace), locale)}</b>
        <small className="sub">{t('autoPerMonth', { amount: euroCents(month, locale) })}</small>
      </div>
    </Fragment>
  )
  return (
    <div className="auto-sites" role="group" aria-label={t('autoViewByWebsite')}>
      <span />
      <div className="auto-sites-weeks">
        {cal.weeks.map((week) => (
          <span key={week.startDate}>
            {t('autoKwWeek', { week: week.isoWeek })} · {dayParts(week.startDate, locale).day}. –{' '}
            {dayParts(week.endDate, locale).day}.
          </span>
        ))}
      </div>
      <span className="auto-sites-sum sub">{t('autoFourWeeks')}</span>
      <span />
      <div className="auto-sites-days">
        {cal.days.map((day) => {
          const parts = dayParts(day.date, locale)
          return (
            <span key={day.date} className={day.date === today ? 'is-today' : undefined}>
              <small>{parts.weekday}</small>
              {parts.day}
            </span>
          )
        })}
      </div>
      <span className="auto-sites-sum sub">{t('autoMonthly')}</span>
      {groups.map((group) =>
        row(
          group.workspaceId,
          group.workspaceId,
          group.siteLabel ?? group.domain,
          `${group.domain} · ${t('autoDatesCount', { count: count(group.workspaceId) })}`,
          group.monthCostCents,
        ),
      )}
      {groups.length > 1 &&
        row(
          'all',
          null,
          t('autoAllWebsites'),
          t('autoDatesCount', { count: count(null) }),
          groups.reduce((sum, g) => sum + g.monthCostCents, 0),
          true,
        )}
      {groups.length === 0 && <p className="auto-sites-empty sub">{t('autoNoSchedulesDesc')}</p>}
    </div>
  )
}

// The page header owns "New schedule", as in the design. It keeps its own dialog state.
function RowNote({ note }: { note: { failed: boolean; text: string } | null | undefined }) {
  if (!note) return null
  return (
    <span
      className={note.failed ? 'auto-row-note failed' : 'auto-row-note'}
      role={note.failed ? 'alert' : 'status'}
    >
      <Icon name={note.failed ? 'error' : 'done'} />
      {note.text}
    </span>
  )
}

// The bulk answer names a fault code per schedule.
const bulkCodes = ['not_found', 'forbidden', 'conflict', 'limit_reached', 'invalid_request'] as const

export function AutomationCreateButton({ organizationId }: { organizationId?: OrganizationId }) {
  const { data, site, t } = usePage()
  const [creating, setCreating] = useState<Creating | null>(null)
  const sites = data.sites.filter(
    (s) => s.canStart && (!organizationId || s.organizationId === organizationId),
  )
  const chosen = sites.find((s) => s.workspaceId === site.workspaceId) ?? sites[0]
  if (!chosen) return null
  return (
    <>
      <Button
        variant="primary"
        icon="plus"
        onClick={() =>
          setCreating({ workspaceId: chosen.workspaceId, domain: chosen.domain, toolKind: 'audit' })
        }
      >
        {t('autoNewSchedule')}
      </Button>
      {creating && (
        <AutomationModal
          workspaceId={creating.workspaceId}
          domain={creating.domain}
          toolKind={creating.toolKind}
          choices={sites.map((s) => ({
            workspaceId: s.workspaceId,
            domain: s.domain,
            label: s.displayName ?? s.domain,
          }))}
          close={() => setCreating(null)}
          saved={() => undefined}
        />
      )}
    </>
  )
}

export function AutomationPlannedView({
  organization,
  organizationId,
  workspaceId,
}: {
  organization?: boolean
  organizationId?: OrganizationId
  workspaceId?: WorkspaceId
}) {
  const { data, locale, t, openSite } = usePage()
  const qc = useQueryClient()

  const [displayMode, setDisplayMode] = useState<DisplayMode>('calendar')
  const [siteFilter, setSiteFilter] = useState<WorkspaceId | ''>('')
  const [toolFilter, setToolFilter] = useState<AutomationToolKind | ''>('')
  const [stateFilter, setStateFilter] = useState<StateFilter>('')
  const [query, setQuery] = useState('')
  const [startDate, setStartDate] = useState<string>(currentMonday)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<AutomationSchedule | null>(null)
  const [showNotifs, setShowNotifs] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  // The outcome of a row or bulk action stays at its rows and the action bar.
  const [rowNotes, setRowNotes] = useState<Record<string, { failed: boolean; text: string }>>({})
  const [bulkNote, setBulkNote] = useState<{ failed: boolean; text: string } | null>(null)
  const [notifError, setNotifError] = useState<string | null>(null)
  const today = localIso(new Date())

  const calQuery = useAutomationCalendar({
    ...(organization && organizationId ? { organizationId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(siteFilter ? { site: siteFilter } : {}),
    ...(toolFilter ? { tool: toolFilter } : {}),
    startDate,
  })
  const notifQuery = useOrganizationNotifications(
    organization && organizationId ? organizationId : undefined,
    true,
  )

  const cal = calQuery.data
  const allSchedules = useMemo(() => cal?.schedules ?? [], [cal])

  // Planned cost per schedule in the visible window, or on the selected day.
  const plannedCost = useMemo(() => {
    const map = new Map<string, { cents: number; runs: number }>()
    for (const day of cal?.days ?? []) {
      if (selectedDay ? day.date !== selectedDay : day.date < today) continue
      for (const item of day.items) {
        const entry = map.get(item.scheduleId) ?? { cents: 0, runs: 0 }
        entry.cents += item.estimatedCostCents
        entry.runs += 1
        map.set(item.scheduleId, entry)
      }
    }
    return map
  }, [cal, selectedDay, today])

  const tableSchedules = useMemo(() => {
    const term = query.trim().toLowerCase()
    return allSchedules
      .filter((s) => !selectedDay || plannedCost.has(s.id))
      .filter((s) => !stateFilter || s.state === stateFilter)
      .filter(
        (s) =>
          !term ||
          s.name.toLowerCase().includes(term) ||
          s.domain.toLowerCase().includes(term) ||
          (s.siteLabel ?? '').toLowerCase().includes(term),
      )
      .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))
  }, [allSchedules, plannedCost, query, selectedDay, stateFilter])

  const selectableRows = tableSchedules.filter((s) => !s.isLegacy && !!s.automationSchedule)
  const allChecked = selectableRows.length > 0 && selectableRows.every((s) => selectedIds.has(s.id))

  const visibleSites = useMemo(
    () =>
      organization && organizationId
        ? data.sites.filter((s) => s.organizationId === organizationId)
        : data.sites,
    [data.sites, organization, organizationId],
  )
  const presentTools = useMemo(() => {
    const kinds = new Set(allSchedules.map((s) => s.toolKind))
    return AutomationToolKind.options.filter((k) => kinds.has(k))
  }, [allSchedules])
  const monthCap = allSchedules
    .filter((s) => s.state === 'active')
    .reduce((sum, s) => sum + (s.capPerMonthCents ?? 0), 0)
  const upcoming = cal?.days.filter((d) => d.date >= today) ?? []
  const windowRuns = upcoming.reduce((n, d) => n + d.runCount, 0)
  const windowCents = upcoming.reduce((n, d) => n + d.totalCostCents, 0)
  const selectedDayData = selectedDay ? cal?.days.find((d) => d.date === selectedDay) : undefined
  const listCents = tableSchedules.reduce((sum, s) => sum + (plannedCost.get(s.id)?.cents ?? 0), 0)
  const selectedCents = tableSchedules
    .filter((s) => selectedIds.has(s.id))
    .reduce((sum, s) => sum + (plannedCost.get(s.id)?.cents ?? 0), 0)

  const notifications = notifQuery.data?.items ?? []
  const unreadCount = notifQuery.data?.unreadCount ?? 0

  async function refreshAll() {
    await qc.invalidateQueries({ queryKey: ['automation-calendar'] })
    await qc.invalidateQueries({ queryKey: ['automation-schedules'] })
    await qc.invalidateQueries({ queryKey: ['automation-org-schedules'] })
    await qc.invalidateQueries({ queryKey: ['automation-notifications'] })
    await qc.invalidateQueries({ queryKey: ['automation-org-notifications'] })
  }

  const failureText = (err: unknown) =>
    err instanceof RequestError && err.code === 'conflict' ? t('autoRunActive') : t(errorLabel(err))

  async function runOnRow(id: string, fn: () => Promise<string | null>, done?: string) {
    setRowNotes({})
    try {
      const failure = await fn()
      await refreshAll()
      const text = failure ?? done
      if (text) setRowNotes({ [id]: { failed: failure !== null, text } })
    } catch (err) {
      setRowNotes({ [id]: { failed: true, text: failureText(err) } })
    }
  }

  // Failed rows stay selected with their reason, so the bar can retry them.
  async function handleBulk(action: 'pause' | 'resume' | 'run_now' | 'delete') {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    if (action === 'delete' && !window.confirm(t('autoConfirmDelete'))) return
    setRowNotes({})
    setBulkNote(null)
    try {
      const result = await automationApi.bulkOrg(
        data.identity.session,
        '',
        organization && organizationId ? organizationId : undefined,
        { action, ids },
      )
      await refreshAll()
      const notes: Record<string, { failed: boolean; text: string }> = {}
      for (const f of result.failed) {
        const code = bulkCodes.find((c) => c === f.reason)
        notes[f.id] = {
          failed: true,
          text: failureText(new RequestError(code ?? 'unavailable')),
        }
      }
      for (const run of result.started)
        if (run.status !== 'started' && run.status !== 'completed')
          notes[run.scheduleId] = { failed: true, text: runReason(run.reason ?? run.status, t) }
      const failed = Object.keys(notes)
      setRowNotes(notes)
      setSelectedIds(new Set(failed))
      if (failed.length > 0)
        setBulkNote({ failed: true, text: t('autoBulkFailed', { count: failed.length }) })
      else
        setNotice(
          action === 'run_now'
            ? t('autoStartedNotice')
            : action === 'delete'
              ? t('autoDeletedNotice')
              : t('autoSavedNotice'),
        )
    } catch (err) {
      setBulkNote({ failed: true, text: failureText(err) })
    }
  }

  async function markAllNotifsRead() {
    const byWs = new Map<WorkspaceId, string[]>()
    for (const n of notifications) {
      if (n.readAt !== null) continue
      const arr = byWs.get(n.workspaceId) ?? []
      arr.push(n.id)
      byWs.set(n.workspaceId, arr)
    }
    setNotifError(null)
    try {
      for (const [ws, ids] of byWs) {
        await automationApi.markRead(data.identity.session, siteAccess(data.sites, ws), ws, ids)
      }
      await refreshAll()
    } catch (err) {
      setNotifError(failureText(err))
    }
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function openTool(row: UnifiedScheduleRow) {
    const target = data.sites.find((s) => s.workspaceId === row.workspaceId)
    if (target) {
      openSite(target, row.toolKind === 'tracking' ? '/rankings' : '/audit', {
        ansicht: 'automation',
      })
    }
  }

  function costCell(row: UnifiedScheduleRow) {
    const planned = plannedCost.get(row.id)
    if (row.toolKind === 'audit') {
      return (
        <>
          <b>{t('autoQuotaShort')}</b>
          <small className="sub">{t('autoRunsCount', { count: planned?.runs ?? 0 })}</small>
        </>
      )
    }
    return (
      <>
        <b>{euroCents(planned?.cents ?? 0, locale)}</b>
        <small className="sub">
          {row.capPerMonthCents !== null
            ? t('autoMaxAmount', { amount: euroCents(row.capPerMonthCents, locale) })
            : t('autoNoCap')}
        </small>
      </>
    )
  }

  function rowActions(row: UnifiedScheduleRow) {
    const sched = row.automationSchedule
    if (!sched) return <Badge tone="neutral">{t('autoLegacyBadge')}</Badge>
    const target = data.sites.find((s) => s.workspaceId === row.workspaceId)
    if (!target?.canStart) return null
    const paused = sched.state !== 'active'
    const ended = sched.state === 'ended'
    const toggle = ended ? t('autoReactivate') : paused ? t('autoResume') : t('autoPause')
    return (
      <>
        <div className="auto-row-icons">
          <Button
            variant="ghost"
            aria-label={toggle}
            title={toggle}
            onClick={() => {
              // An ended schedule runs again with a new end date or none.
              if (ended) {
                setEditing(sched)
                return
              }
              runOnRow(sched.id, async () => {
                await (paused
                  ? automationApi.resume(
                      data.identity.session,
                      siteAccess(data.sites, sched.workspaceId),
                      sched.workspaceId,
                      sched.id,
                    )
                  : automationApi.pause(
                      data.identity.session,
                      siteAccess(data.sites, sched.workspaceId),
                      sched.workspaceId,
                      sched.id,
                    ))
                return null
              }).catch(() => undefined)
            }}
          >
            {paused ? <Icon name="play" /> : <PauseGlyph />}
          </Button>
          <Button
            variant="ghost"
            icon="refresh"
            aria-label={t('autoRunNow')}
            title={t('autoRunNow')}
            disabled={paused}
            onClick={() => {
              runOnRow(
                sched.id,
                async () => {
                  const run = await automationApi.runNow(
                    data.identity.session,
                    siteAccess(data.sites, sched.workspaceId),
                    sched.workspaceId,
                    sched.id,
                  )
                  return run.status === 'started' || run.status === 'completed'
                    ? null
                    : runReason(run.reason ?? run.status, t)
                },
                t('autoStartedNotice'),
              ).catch(() => undefined)
            }}
          />
          <Button
            variant="ghost"
            icon="edit"
            aria-label={t('autoEditSchedule')}
            title={t('autoEditSchedule')}
            onClick={() => setEditing(sched)}
          />
          <Button
            variant="ghost"
            icon="trash"
            aria-label={t('autoDelete')}
            title={t('autoDelete')}
            onClick={() => {
              if (!window.confirm(t('autoConfirmDelete'))) return
              runOnRow(sched.id, async () => {
                await automationApi.remove(
                  data.identity.session,
                  siteAccess(data.sites, sched.workspaceId),
                  sched.workspaceId,
                  sched.id,
                )
                setNotice(t('autoDeletedNotice'))
                return null
              }).catch(() => undefined)
            }}
          />
        </div>
        <RowNote note={rowNotes[sched.id]} />
      </>
    )
  }

  function detail(row: UnifiedScheduleRow) {
    const sched = row.automationSchedule
    const last = sched?.lastResult ?? null
    const rules = sched?.rules.filter((r) => r.enabled) ?? []
    const channels = [...new Set(rules.flatMap((r) => r.channels))]
    const next = nextSlots(cal?.days, row.id)
    return (
      <div className="auto-detail">
        <div>
          <span className="sub">{t('autoLastResult')}</span>
          <b>{row.lastRunAt ? displayDate(row.lastRunAt, locale) : '–'}</b>
          {last && (
            <span className="auto-inline-gap">
              <RunStatusBadge status={last.status} t={t} />
              {last.runNumber && (
                <small className="sub">{t('autoRunNumber', { number: last.runNumber })}</small>
              )}
              {typeof last.summary?.pagesChecked === 'number' && (
                <small className="sub">
                  {t('autoPagesChecked', { count: last.summary.pagesChecked })}
                </small>
              )}
              {last.reason && <small className="sub">{runReason(last.reason, t)}</small>}
            </span>
          )}
        </div>
        <div>
          <span className="sub">{t('autoSectionNotify')}</span>
          <b>{t('autoRulesCount', { count: rules.length })}</b>
          <small className="sub">
            {channels.length > 0
              ? channels
                  .map((c) => t(c === 'email' ? 'autoChannelEmail' : 'autoChannelInApp'))
                  .join(' · ')
              : t('autoNoRules')}
          </small>
        </div>
        <div>
          <span className="sub">{t('autoSectionScope')}</span>
          <b>{sched ? formatScope(sched.scope, locale) : row.scopeSummary}</b>
          <small className="sub">
            {row.toolKind === 'audit'
              ? t('autoIncludedTariff')
              : row.capPerMonthCents !== null
                ? t('autoMaxAmount', { amount: euroCents(row.capPerMonthCents, locale) })
                : t('autoNoCap')}
          </small>
        </div>
        <div>
          <span className="sub">{t('autoNextDates')}</span>
          <span className="auto-date-chips">
            {next.length > 0 ? next.map((at) => <span key={at}>{slotLines(at, locale)[0]}</span>) : '–'}
          </span>
        </div>
        <Button variant="ghost" icon="rows" onClick={() => openTool(row)}>
          {t('autoAllRuns')}
        </Button>
      </div>
    )
  }

  return (
    <div className="stack auto-planned">
      {notice && (
        <Notice
          tone="teal"
          icon="done"
          title={notice}
          action={<Button variant="ghost" icon="close" onClick={() => setNotice(null)} />}
        />
      )}

      <section className="panel auto-cal-panel">
        <header className="auto-cal-bar">
          <h2>
            <Icon name="clock" />
            {t('autoNextFourWeeks')}
          </h2>
          <Segments<DisplayMode>
            label={t('autoPlanned')}
            value={displayMode}
            options={[
              { value: 'calendar', label: t('autoViewCalendar') },
              { value: 'website', label: t('autoViewByWebsite') },
            ]}
            change={setDisplayMode}
          />
          <Select<string>
            label={t('autoFilterWebsite')}
            value={siteFilter}
            options={[
              { value: '', label: t('autoAllWebsites') },
              ...visibleSites.map((s) => ({ value: s.workspaceId, label: s.displayName ?? s.domain })),
            ]}
            change={(v) => {
              setSiteFilter(v as WorkspaceId | '')
              setSelectedIds(new Set())
            }}
          />
          <Select<AutomationToolKind | ''>
            label={t('autoFilterTool')}
            value={toolFilter}
            options={[
              { value: '', label: t('autoAllTools') },
              ...AutomationToolKind.options.map((k) => ({ value: k, label: toolLabel(k, t) })),
            ]}
            change={(v) => {
              setToolFilter(v)
              setSelectedIds(new Set())
            }}
          />
          <span className="auto-cal-summary">
            <Button
              variant="ghost"
              icon="left"
              aria-label={t('autoPrevWeeks')}
              title={t('autoPrevWeeks')}
              onClick={() => {
                setStartDate((s) => addDaysIso(s, -28))
                setSelectedDay(null)
              }}
            />
            <Button
              variant="ghost"
              icon="right"
              aria-label={t('autoNextWeeks')}
              title={t('autoNextWeeks')}
              onClick={() => {
                setStartDate((s) => addDaysIso(s, 28))
                setSelectedDay(null)
              }}
            />
            <span>
              {t('autoDatesSummary', { count: windowRuns, amount: euroCents(windowCents, locale) })}
            </span>
          </span>
        </header>
        {cal ? (
          displayMode === 'calendar' ? (
            <CalendarGrid
              cal={cal}
              today={today}
              selectedDay={selectedDay}
              setSelectedDay={setSelectedDay}
              monthCap={monthCap}
            />
          ) : (
            <WebsiteGrid
              cal={cal}
              today={today}
              selectedDay={selectedDay}
              setSelectedDay={setSelectedDay}
            />
          )
        ) : (
          <div className="auto-cal-loading" aria-busy="true" />
        )}
        <Legend tools={presentTools.length > 0 ? presentTools : ['audit', 'tracking']} t={t} />
      </section>

      <section className="panel auto-list-panel">
        <div className="db-tools">
          <Field label={t('autoSearchSchedules')} value={query} autoComplete="off" change={setQuery} />
          {selectedDay && (
            <Button
              variant="ghost"
              className="auto-day-filter"
              icon="close"
              title={t('autoClearDayFilter')}
              onClick={() => setSelectedDay(null)}
            >
              {dayParts(selectedDay, locale).short}
            </Button>
          )}
          <Select<StateFilter>
            label={t('autoColStatus')}
            value={stateFilter}
            options={[
              { value: '', label: t('autoAllStates') },
              { value: 'active', label: t('autoStateActive') },
              { value: 'paused', label: t('autoStatePaused') },
              { value: 'ended', label: t('autoStateEnded') },
            ]}
            change={setStateFilter}
          />
          <Button
            variant="ghost"
            icon="mail"
            aria-expanded={showNotifs}
            onClick={() => setShowNotifs((v) => !v)}
          >
            {unreadCount > 0
              ? t('autoNotificationsUnread', { count: unreadCount })
              : t('autoNotificationsBell')}
          </Button>
          <span className="db-total sub">
            {selectedDay
              ? t('autoDayTotal', {
                  count: selectedDayData?.runCount ?? 0,
                  amount: euroCents(selectedDayData?.totalCostCents ?? 0, locale),
                })
              : t('autoListTotal', {
                  count: tableSchedules.length,
                  amount: euroCents(listCents, locale),
                })}
          </span>
        </div>

        {showNotifs && (
          <div className="auto-notifs">
            {notifications.length === 0 ? (
              <p className="sub">{t('autoNoNotifications')}</p>
            ) : (
              <>
                {notifications.slice(0, 10).map((n) => (
                  <div key={n.id} className="auto-notif">
                    {n.readAt === null && <span className="auto-ctl-dot" />}
                    <b>{n.title}</b>
                    <span className="sub">{n.message}</span>
                    <small className="sub">
                      {n.domain ?? ''} · {displayDate(n.createdAt, locale)}
                    </small>
                  </div>
                ))}
                <RowNote note={notifError ? { failed: true, text: notifError } : null} />
                {unreadCount > 0 && (
                  <Button
                    variant="link"
                    onClick={() => {
                      markAllNotifsRead().catch(() => undefined)
                    }}
                  >
                    {t('autoMarkAllRead')}
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        {tableSchedules.length === 0 ? (
          <div className="auto-empty">
            <Notice icon="clock" title={t('autoNoSchedules')} description={t('autoNoSchedulesDesc')} />
          </div>
        ) : (
          <div className="auto-table-wrap is-flush">
            <Table caption={t('autoSchedules')}>
              <thead>
                <tr>
                  <th className="auto-col-select">
                    <Check
                      label={t('autoSelectAll')}
                      hiddenLabel
                      checked={allChecked}
                      disabled={selectableRows.length === 0}
                      change={() =>
                        setSelectedIds(allChecked ? new Set() : new Set(selectableRows.map((s) => s.id)))
                      }
                    />
                  </th>
                  <th>{t('autoColToolScope')}</th>
                  <th>{t('autoFilterWebsite')}</th>
                  <th>{t('autoColRhythm')}</th>
                  <th>{t('autoColNextRun')}</th>
                  <th className="auto-col-num">
                    {selectedDay ? t('autoColDayCost') : t('autoColWindowCost')}
                  </th>
                  <th className="auto-col-actions">
                    <span className="sr">{t('autoColActions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {tableSchedules.map((row) => {
                  const sched = row.automationSchedule
                  const open = expandedId === row.id
                  const active = row.state === 'active'
                  const [rhythm, rhythmSub] = rhythmLines(row, locale, t)
                  const [nextDay, nextTime] = slotLines(row.nextRunAt, locale)
                  return (
                    <Fragment key={row.id}>
                      <tr
                        className={
                          'auto-row' +
                          (selectedIds.has(row.id) ? ' is-checked' : '') +
                          (open ? ' is-open' : '')
                        }
                      >
                        <td>
                          {!row.isLegacy && sched ? (
                            <Check
                              label={row.name}
                              hiddenLabel
                              checked={selectedIds.has(row.id)}
                              change={() => toggleOne(row.id)}
                            />
                          ) : null}
                        </td>
                        <td>
                          <Button
                            variant="link"
                            className="db-job-name"
                            aria-expanded={open}
                            onClick={() => setExpandedId(open ? null : row.id)}
                          >
                            <ToolMark tool={row.toolKind} />
                            <span>
                              <b>{row.name}</b>
                              <small>
                                {toolLabel(row.toolKind, t)} ·{' '}
                                {sched ? formatScope(sched.scope, locale) : row.scopeSummary}
                              </small>
                            </span>
                          </Button>
                        </td>
                        <td>
                          <div className="auto-stack-sm">
                            <b>{row.domain}</b>
                            <small className="sub">
                              {data.sites.find((x) => x.workspaceId === row.workspaceId)?.organization ??
                                row.siteLabel ??
                                ''}
                            </small>
                          </div>
                        </td>
                        <td>
                          <div className="auto-stack-sm">
                            <span>{rhythm}</span>
                            <small className="sub">
                              {active
                                ? rhythmSub
                                : t(row.state === 'ended' ? 'autoStateEnded' : 'autoStatePaused')}
                            </small>
                          </div>
                        </td>
                        <td>
                          <div className="auto-stack-sm">
                            <span>{active ? nextDay : '–'}</span>
                            <small className="sub">{active ? nextTime : ''}</small>
                          </div>
                        </td>
                        <td className="auto-col-num">
                          <div className="auto-stack-sm">{costCell(row)}</div>
                        </td>
                        <td className="auto-col-actions">{rowActions(row)}</td>
                      </tr>
                      {open && (
                        <tr className="auto-detail-row">
                          <td />
                          <td colSpan={6}>{detail(row)}</td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </Table>
          </div>
        )}

        {selectedIds.size > 0 && (
          <div
            className="auto-bulk-bar"
            role="region"
            aria-label={t('autoSelectedCount', { count: selectedIds.size })}
          >
            <strong>{t('autoSelectedCount', { count: selectedIds.size })}</strong>
            <RowNote note={bulkNote} />
            <div className="actions">
              <Button
                variant="ghost"
                onClick={() => {
                  handleBulk('pause').catch(() => undefined)
                }}
              >
                <PauseGlyph /> {t('autoPause')}
              </Button>
              <Button
                variant="ghost"
                icon="play"
                onClick={() => {
                  handleBulk('resume').catch(() => undefined)
                }}
              >
                {t('autoResume')}
              </Button>
              <Button
                variant="ghost"
                icon="refresh"
                onClick={() => {
                  handleBulk('run_now').catch(() => undefined)
                }}
              >
                {t('autoRunNow')}
              </Button>
              <Button
                variant="ghost"
                icon="trash"
                onClick={() => {
                  handleBulk('delete').catch(() => undefined)
                }}
              >
                {t('autoDelete')}
              </Button>
              <Button variant="link" onClick={() => setSelectedIds(new Set())}>
                {t('autoClearSelection')}
              </Button>
            </div>
            <span className="db-total sub">
              {t('autoSelectedTotal', {
                count: selectedIds.size,
                total: tableSchedules.length,
                amount: euroCents(selectedCents, locale),
              })}
            </span>
          </div>
        )}
      </section>

      {editing && (
        <AutomationModal
          workspaceId={editing.workspaceId}
          domain={editing.domain}
          toolKind={editing.toolKind}
          existing={editing}
          close={() => setEditing(null)}
          saved={() => setNotice(t('autoSavedNotice'))}
        />
      )}
    </div>
  )
}
