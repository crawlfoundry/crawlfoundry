import { Fragment } from 'react'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  AutomationToolKind,
  CalendarDay,
  CalendarResponse,
} from '@crawlfoundry/contracts/automation'
import { Button, Icon } from '@crawlfoundry/ui'
import { AutoMeter, euroCents, toolLabel } from './automation-helpers.tsx'
import { usePage } from './context.ts'
import type { Locale, Translate } from './messages.ts'

export function dayParts(iso: string, locale: Locale) {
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

export function Legend({ tools, t }: { tools: AutomationToolKind[]; t: Translate }) {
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

export function CalendarGrid({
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

export function WebsiteGrid({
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
