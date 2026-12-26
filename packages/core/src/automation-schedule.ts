import type { Cents } from '@crawlfoundry/contracts/access'
import type {
  AutomationRunRecord,
  CalendarDay,
  CalendarDayItem,
  CalendarResponse,
  CalendarWeek,
  ScheduleRhythm,
  ScheduleScope,
  UnifiedScheduleRow,
  WeekdayNumber,
  WebsiteScheduleGroup,
} from '@crawlfoundry/contracts/automation'
import { Fault } from './fault.ts'

const cents = (n: number): Cents => Math.max(0, Math.round(n)) as Cents

type YmdHm = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

// Weekly on one day or monthly on a day every month has, so each run has the same distance to
// its predecessor.
export function checkEven({ frequency, weekdays, monthDay }: ScheduleRhythm) {
  const wrong = (field: string, issue: string, allowed?: string[]) =>
    new Fault('invalid_request', {
      fields: [{ path: `rhythm.${field}`, issue, ...(allowed && { allowed }) }],
    })
  if (frequency !== 'weekly' && frequency !== 'monthly')
    throw wrong('frequency', 'invalid_value', ['weekly', 'monthly'])
  if (frequency === 'weekly' && (weekdays?.length ?? 1) !== 1) throw wrong('weekdays', 'too_big')
  if (frequency === 'monthly' && (monthDay ?? 1) > 28) throw wrong('monthDay', 'too_big')
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getFormatter(timeZone: string) {
  let fmt = formatterCache.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    formatterCache.set(timeZone, fmt)
  }
  return fmt
}

export function zonedParts(ms: number, timeZone: string): YmdHm {
  const parts = getFormatter(timeZone).formatToParts(new Date(ms))
  const read = (type: Intl.DateTimeFormatPartTypes) => {
    const found = parts.find((p) => p.type === type)
    return found ? Number.parseInt(found.value, 10) : 0
  }
  const rawHour = read('hour')
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: read('minute'),
  }
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function parseIsoDate(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.split('-').map((n) => Number.parseInt(n, 10))
  return { year: y!, month: m!, day: d! }
}

export function toIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function addDaysYmd(
  ymd: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + days))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

export function isoWeekday(ymd: { year: number; month: number; day: number }): WeekdayNumber {
  const day = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)).getUTCDay()
  return day === 0 ? 7 : day
}

export function parseTimeOfDay(timeOfDay: string): { hour: number; minute: number } {
  const [h, m] = timeOfDay.split(':').map((n) => Number.parseInt(n, 10))
  return { hour: h!, minute: m! }
}

/**
 * Resolve a wall-clock local date + HH:MM in an IANA timezone to UTC Unix ms.
 * Handles DST spring-forward gaps (snaps to first valid instant after gap) and
 * fall-back ambiguous hours deterministically.
 */
export function zonedWallClockToUtcMs(
  ymd: { year: number; month: number; day: number },
  time: { hour: number; minute: number },
  timeZone: string,
): number {
  const desiredUtc = Date.UTC(ymd.year, ymd.month - 1, ymd.day, time.hour, time.minute, 0, 0)
  function difference(ms: number) {
    const { year, month, day, hour, minute } = zonedParts(ms, timeZone)
    return desiredUtc - Date.UTC(year, month - 1, day, hour, minute)
  }
  let guess = desiredUtc
  let previous = guess
  for (let i = 0; i < 3; i++) {
    const diff = difference(guess)
    if (diff === 0) return guess
    previous = guess
    guess += diff
  }
  // In a gap the guesses alternate across the transition. Find its first valid minute.
  let before = Math.min(previous, guess)
  let after = Math.max(previous, guess)
  while (after - before > 60_000) {
    const mid = before + Math.floor((after - before) / 120_000) * 60_000
    if (difference(mid) > 0) before = mid
    else after = mid
  }
  return after
}

// Exclusive end of a schedule in UTC milliseconds: the start of the day after its end date
// in the schedule's time zone. Mirrors jobs.automation_ends_at.
export function scheduleEndsAt(rhythm: Pick<ScheduleRhythm, 'endDate' | 'timezone'>): number | null {
  if (!rhythm.endDate) return null
  return zonedWallClockToUtcMs(
    addDaysYmd(parseIsoDate(rhythm.endDate), 1),
    { hour: 0, minute: 0 },
    rhythm.timezone,
  )
}

// Look back one local day or month to cover a change of UTC offset. Daily
// and weekly plans differ only in the set of weekdays that may run.
function* candidateDays(
  rhythm: ScheduleRhythm,
  start: ReturnType<typeof parseIsoDate>,
  afterMs: number,
) {
  if (rhythm.frequency === 'once') {
    yield start
    return
  }
  const ref = zonedParts(Math.max(afterMs, 0), rhythm.timezone)
  if (rhythm.frequency === 'monthly') {
    const targetDay = rhythm.monthDay ?? start.day
    const base = Math.max(start.year * 12 + start.month - 1, ref.year * 12 + ref.month - 2)
    for (let i = 0; i < 36; i++) {
      const year = Math.floor((base + i) / 12)
      const month = ((base + i) % 12) + 1
      yield { year, month, day: Math.min(targetDay, daysInMonth(year, month)) }
    }
    return
  }
  const allowed =
    rhythm.frequency === 'weekly'
      ? new Set(rhythm.weekdays?.length ? rhythm.weekdays : [isoWeekday(start)])
      : null
  const base = toIsoDate(ref.year, ref.month, ref.day) > rhythm.startDate ? addDaysYmd(ref, -1) : start
  for (let offset = 0; offset < 400; offset++) {
    const date = addDaysYmd(base, offset)
    if (!allowed || allowed.has(isoWeekday(date))) yield date
  }
}

export function computeNextRunAt(
  rhythm: ScheduleRhythm,
  afterMs: number,
  inclusive = false,
): number | null {
  const time = parseTimeOfDay(rhythm.timeOfDay)
  const start = parseIsoDate(rhythm.startDate)
  const threshold = inclusive ? afterMs - 1 : afterMs
  for (const date of candidateDays(rhythm, start, afterMs)) {
    const iso = toIsoDate(date.year, date.month, date.day)
    if (iso < rhythm.startDate) continue
    if (rhythm.endDate && iso > rhythm.endDate) return null
    const slot = zonedWallClockToUtcMs(date, time, rhythm.timezone)
    if (slot > threshold) return slot
  }
  return null
}

export function upcomingRuns(
  rhythm: ScheduleRhythm,
  afterMs: number,
  limit = 6,
  untilMs?: number,
): number[] {
  const out: number[] = []
  let cursor = afterMs
  for (let i = 0; i < limit; i++) {
    const next = computeNextRunAt(rhythm, cursor, i === 0)
    if (next === null) break
    if (untilMs !== undefined && next > untilMs) break
    out.push(next)
    cursor = next + 1
  }
  return out
}

// Like the SQL month counters, include the start and exclude the next boundary.
export function occurrencesInRange(
  rhythm: ScheduleRhythm,
  fromMs: number,
  toMs: number,
  maxItems = 120,
): number[] {
  return toMs <= fromMs ? [] : upcomingRuns(rhythm, fromMs, maxItems, toMs - 1)
}

export function dayIn(timeZone: string, ms: number) {
  const { year, month, day } = zonedParts(ms, timeZone)
  return toIsoDate(year, month, day)
}

export function monthWindowMs(nowMs: number, timeZone = 'Europe/Berlin') {
  const p = zonedParts(nowMs, timeZone)
  const start = zonedWallClockToUtcMs(
    { year: p.year, month: p.month, day: 1 },
    { hour: 0, minute: 0 },
    timeZone,
  )
  const nextMonth =
    p.month === 12
      ? { year: p.year + 1, month: 1, day: 1 }
      : { year: p.year, month: p.month + 1, day: 1 }
  const end = zonedWallClockToUtcMs(nextMonth, { hour: 0, minute: 0 }, timeZone)
  return { year: p.year, month: p.month, startMs: start, endMs: end }
}

export function isoWeekNumber(isoDate: string): { week: number; year: number } {
  const { year, month, day } = parseIsoDate(isoDate)
  const date = new Date(Date.UTC(year, month - 1, day))
  const dayNum = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum)
  const isoYear = date.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return { week, year: isoYear }
}

export function formatRhythmSummary(rhythm: ScheduleRhythm, locale: 'de' | 'en' = 'de'): string {
  const weekdaysDe = ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
  const weekdaysEn = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const names = locale === 'de' ? weekdaysDe : weekdaysEn
  const time = rhythm.timeOfDay
  if (rhythm.frequency === 'once') {
    return locale === 'de'
      ? `Einmalig · ${rhythm.startDate} ${time}`
      : `Once · ${rhythm.startDate} ${time}`
  }
  if (rhythm.frequency === 'daily') {
    return locale === 'de' ? `Täglich · ${time}` : `Daily · ${time}`
  }
  if (rhythm.frequency === 'weekly') {
    const days = [...(rhythm.weekdays ?? [1])].sort((a, b) => a - b)
    if (days.length === 5 && days.join(',') === '1,2,3,4,5') {
      return locale === 'de' ? `Mo–Fr · ${time}` : `Mon–Fri · ${time}`
    }
    if (days.length === 7) {
      return locale === 'de' ? `Täglich · ${time}` : `Daily · ${time}`
    }
    const label = days.map((d) => names[d]).join(', ')
    return `${label} · ${time}`
  }
  const day = rhythm.monthDay ?? parseIsoDate(rhythm.startDate).day
  return locale === 'de' ? `Monatlich am ${day}. · ${time}` : `Monthly day ${day} · ${time}`
}

export function formatScopeSummary(scope: ScheduleScope, locale: 'de' | 'en' = 'de'): string {
  const de = locale === 'de'
  if (scope.kind === 'audit') {
    const modes = {
      standard: 'HTML-Crawl',
      sample: 'HTML-Crawl',
      render: de ? 'Mit JS-Rendering' : 'With JS render',
      sitemap: 'Sitemap',
      list: de ? 'URL-Liste' : 'URL list',
    }
    return `${scope.maxPages} ${de ? 'Seiten' : 'pages'} · ${modes[scope.mode]}`
  }
  if (scope.kind === 'tracking') {
    const targets = {
      all: de ? 'Alle getrackten Keywords' : 'All tracked keywords',
      starred: de ? 'Markierte Keywords' : 'Starred keywords',
      tag: `Tag: ${scope.tag ?? '–'}`,
      selected: `${scope.keywordIds?.length ?? 0} ${de ? 'Keywords' : 'keywords'}`,
    }
    return `${targets[scope.filter]} · Top ${scope.depth}`
  }
  if (scope.kind === 'metrics') {
    const age = de ? `älter als ${scope.olderThanDays} Tage` : `older than ${scope.olderThanDays} days`
    return `${de ? 'Gekaufte Kennzahlen' : 'Bought figures'}, ${age}${scope.market ? ` · ${scope.market}` : ''}`
  }
  if (scope.kind === 'visibility') {
    const questions =
      scope.prompts === 'tracked'
        ? de
          ? 'Alle beobachteten Fragen'
          : 'All tracked questions'
        : `${scope.promptIds?.length ?? 0} ${de ? 'Fragen' : 'questions'}`
    const providers = `${scope.providers.length} ${de ? 'Anbieter' : scope.providers.length === 1 ? 'provider' : 'providers'}`
    return `${questions} · ${providers}`
  }
  if (scope.kind === 'index') return de ? 'Geprüfte Seiten' : 'Checked pages'
  if (scope.kind === 'watch') return de ? 'Vorhandene Messwerte' : 'Stored measurements'
  return scope.label || scope.domain || scope.reportType || scope.kind
}

// Native schedules expose their recurrence. A legacy row can promise only its next date.
export function plannedSlots(
  rhythm: ScheduleRhythm | null,
  nextRunAt: number | null,
  fromMs: number,
  endMs: number,
) {
  if (rhythm) return occurrencesInRange(rhythm, fromMs, endMs, 35).length
  return nextRunAt !== null && nextRunAt >= fromMs && nextRunAt < endMs ? 1 : 0
}

export function remainingMonthCost(row: UnifiedScheduleRow, nowMs: number, endMs: number) {
  if (row.state !== 'active') return 0
  return (
    row.estimatedRunCents *
    plannedSlots(row.automationSchedule?.rhythm ?? null, row.nextRunAt, nowMs, endMs)
  )
}

export function calendarRange(startDate: string) {
  // Four full weeks starting Monday on or before startDate
  const parsedStart = parseIsoDate(startDate)
  const startWd = isoWeekday(parsedStart)
  const gridStartYmd = addDaysYmd(parsedStart, -(startWd - 1))
  const dayYmds = Array.from({ length: 28 }, (_, i) => addDaysYmd(gridStartYmd, i))
  const fromIso = toIsoDate(dayYmds[0]!.year, dayYmds[0]!.month, dayYmds[0]!.day)
  const toIso = toIsoDate(dayYmds[27]!.year, dayYmds[27]!.month, dayYmds[27]!.day)

  const fromUtcMs =
    Date.UTC(dayYmds[0]!.year, dayYmds[0]!.month - 1, dayYmds[0]!.day, 0, 0, 0) - 86_400_000
  const toUtcMs = Date.UTC(dayYmds[27]!.year, dayYmds[27]!.month - 1, dayYmds[27]!.day + 1) + 86_400_000

  return { dayYmds, fromIso, toIso, fromUtcMs, toUtcMs }
}

const calendarStatus: Record<AutomationRunRecord['status'], CalendarDayItem['status']> = {
  completed: 'completed',
  failed: 'failed',
  blocked_budget: 'blocked',
  blocked_quota: 'blocked',
  claimed: 'planned',
  started: 'planned',
  skipped: 'planned',
}

export function buildCalendarData(params: {
  schedules: UnifiedScheduleRow[]
  runs: AutomationRunRecord[]
  startDate: string
  nowMs: number
  siteFilter?: string
  toolFilter?: string
}): CalendarResponse {
  const { schedules, runs, startDate, nowMs, siteFilter, toolFilter } = params
  const filteredSchedules = schedules.filter((s) => {
    if (siteFilter && s.workspaceId !== siteFilter) return false
    if (toolFilter && s.toolKind !== toolFilter) return false
    return true
  })
  const scheduleById = new Map(filteredSchedules.map((s) => [s.id, s]))

  const { dayYmds, fromIso, toIso, fromUtcMs, toUtcMs } = calendarRange(startDate)

  const dayMap = new Map<string, CalendarDay>()
  for (const ymd of dayYmds) {
    const iso = toIsoDate(ymd.year, ymd.month, ymd.day)
    dayMap.set(iso, {
      date: iso,
      timestamp: Date.UTC(ymd.year, ymd.month - 1, ymd.day),
      weekday: isoWeekday(ymd),
      totalCostCents: cents(0),
      runCount: 0,
      blockedCount: 0,
      items: [],
    })
  }

  // A manual run and the next planned charge can fall on the same local day.
  // Only an actual receipt for the very same slot replaces its estimate.
  const recordedSlots = new Set<string>()
  const websiteRuns = new Map<string, number>()
  function addSlot(
    sched: UnifiedScheduleRow,
    slotAt: number,
    timezone: string | null,
    status: CalendarDayItem['status'],
    cost: Cents,
    timeOfDay?: string | null,
  ) {
    const key = `${sched.id}:${slotAt}`
    if (recordedSlots.has(key)) return
    const p = zonedParts(slotAt, timezone || 'Europe/Berlin')
    const day = dayMap.get(toIsoDate(p.year, p.month, p.day))
    if (!day) return
    recordedSlots.add(key)
    day.items.push({
      scheduleId: sched.id,
      source: sched.source,
      workspaceId: sched.workspaceId,
      domain: sched.domain,
      siteLabel: sched.siteLabel,
      toolKind: sched.toolKind,
      name: sched.name,
      timeOfDay: timeOfDay ?? `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`,
      slotAt,
      status,
      estimatedCostCents: cost,
    })
    if (status === 'paused') return
    day.totalCostCents = cents(day.totalCostCents + cost)
    day.runCount++
    if (status === 'blocked') day.blockedCount++
    websiteRuns.set(sched.workspaceId, (websiteRuns.get(sched.workspaceId) ?? 0) + 1)
  }

  for (const run of runs) {
    const sched = scheduleById.get(run.scheduleId)
    if (!sched) continue
    const status = calendarStatus[run.status]
    const cost = run.costCents ?? (status === 'blocked' ? cents(0) : sched.estimatedRunCents)
    addSlot(sched, run.slotAt, sched.timezone, status, cost)
  }
  for (const sched of filteredSchedules) {
    const status = sched.state === 'paused' ? 'paused' : 'planned'
    const cost = status === 'paused' ? cents(0) : sched.estimatedRunCents
    if (sched.automationSchedule) {
      const rhythm = sched.automationSchedule.rhythm
      const slots = occurrencesInRange(rhythm, Math.max(fromUtcMs, nowMs - 86_400_000), toUtcMs, 100)
      for (const slotAt of slots) addSlot(sched, slotAt, rhythm.timezone, status, cost, rhythm.timeOfDay)
    } else if (sched.nextRunAt !== null) {
      addSlot(sched, sched.nextRunAt, sched.timezone, status, cost, sched.timeOfDay)
    }
  }

  const days = dayYmds.map((ymd) => {
    const day = dayMap.get(toIsoDate(ymd.year, ymd.month, ymd.day))!
    day.items.sort((a, b) => a.timeOfDay.localeCompare(b.timeOfDay) || a.name.localeCompare(b.name))
    return day
  })

  const weeks: CalendarWeek[] = []
  for (let w = 0; w < 4; w++) {
    const slice = days.slice(w * 7, w * 7 + 7)
    const first = slice[0]!
    const last = slice[6]!
    const kw = isoWeekNumber(first.date)
    weeks.push({
      isoWeek: kw.week,
      year: kw.year,
      startDate: first.date,
      endDate: last.date,
      totalCostCents: cents(slice.reduce((acc, d) => acc + d.totalCostCents, 0)),
      runCount: slice.reduce((acc, d) => acc + d.runCount, 0),
    })
  }

  const { endMs } = monthWindowMs(nowMs)
  const groupMap = new Map<string, WebsiteScheduleGroup>()
  for (const s of filteredSchedules) {
    let g = groupMap.get(s.workspaceId)
    if (!g) {
      g = {
        workspaceId: s.workspaceId,
        domain: s.domain,
        siteLabel: s.siteLabel,
        scheduleCount: 0,
        activeCount: 0,
        monthCostCents: cents(0),
        runsInWindow: websiteRuns.get(s.workspaceId) ?? 0,
        schedules: [],
      }
      groupMap.set(s.workspaceId, g)
    }
    g.scheduleCount += 1
    if (s.state === 'active') g.activeCount += 1
    g.monthCostCents = cents(g.monthCostCents + s.monthSpentCents + remainingMonthCost(s, nowMs, endMs))
    g.schedules.push(s)
  }

  const activeCount = filteredSchedules.filter((s) => s.state === 'active').length
  const pausedCount = filteredSchedules.filter((s) => s.state === 'paused').length
  const totalMonthCostCents = cents(weeks.reduce((acc, w) => acc + w.totalCostCents, 0))
  const totalRunsInWindow = weeks.reduce((acc, w) => acc + w.runCount, 0)

  return {
    fromDate: fromIso,
    toDate: toIso,
    days,
    weeks,
    byWebsite: [...groupMap.values()].sort((a, b) => a.domain.localeCompare(b.domain)),
    schedules: filteredSchedules,
    summary: {
      activeCount,
      pausedCount,
      totalMonthCostCents,
      totalRunsInWindow,
    },
  }
}
