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

const cents = (n: number): Cents => Math.max(0, Math.round(n)) as Cents

type YmdHm = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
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
  let guess = desiredUtc
  for (let i = 0; i < 3; i++) {
    const actual = zonedParts(guess, timeZone)
    const actualUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      0,
      0,
    )
    const diff = desiredUtc - actualUtc
    if (diff === 0) return guess
    guess += diff
  }
  const verify = zonedParts(guess, timeZone)
  const verifyIso = toIsoDate(verify.year, verify.month, verify.day)
  const targetIso = toIsoDate(ymd.year, ymd.month, ymd.day)
  if (verifyIso !== targetIso) {
    return (
      zonedWallClockToUtcMs(ymd, { hour: 0, minute: 0 }, timeZone) +
      (time.hour * 60 + time.minute) * 60_000
    )
  }
  return guess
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

export function computeNextRunAt(
  rhythm: ScheduleRhythm,
  afterMs: number,
  inclusive = false,
): number | null {
  const time = parseTimeOfDay(rhythm.timeOfDay)
  const start = parseIsoDate(rhythm.startDate)
  const end = rhythm.endDate ? parseIsoDate(rhythm.endDate) : null
  const threshold = inclusive ? afterMs - 1 : afterMs

  const withinEnd = (ymd: { year: number; month: number; day: number }) =>
    !end || toIsoDate(ymd.year, ymd.month, ymd.day) <= toIsoDate(end.year, end.month, end.day)

  if (rhythm.frequency === 'once') {
    const slot = zonedWallClockToUtcMs(start, time, rhythm.timezone)
    return slot > threshold ? slot : null
  }

  const refZoned = zonedParts(Math.max(afterMs, 0), rhythm.timezone)
  const refIso = toIsoDate(refZoned.year, refZoned.month, refZoned.day)
  const startIso = toIsoDate(start.year, start.month, start.day)
  const baseYmd =
    refIso > startIso
      ? addDaysYmd({ year: refZoned.year, month: refZoned.month, day: refZoned.day }, -1)
      : start

  if (rhythm.frequency === 'daily') {
    for (let offset = 0; offset < 400; offset++) {
      const candidateYmd = addDaysYmd(baseYmd, offset)
      if (toIsoDate(candidateYmd.year, candidateYmd.month, candidateYmd.day) < startIso) continue
      if (!withinEnd(candidateYmd)) return null
      const slot = zonedWallClockToUtcMs(candidateYmd, time, rhythm.timezone)
      if (slot > threshold) return slot
    }
    return null
  }

  if (rhythm.frequency === 'weekly') {
    const allowed = new Set<WeekdayNumber>(
      rhythm.weekdays && rhythm.weekdays.length > 0 ? rhythm.weekdays : [isoWeekday(start)],
    )
    for (let offset = 0; offset < 400; offset++) {
      const candidateYmd = addDaysYmd(baseYmd, offset)
      if (toIsoDate(candidateYmd.year, candidateYmd.month, candidateYmd.day) < startIso) continue
      if (!withinEnd(candidateYmd)) return null
      if (!allowed.has(isoWeekday(candidateYmd))) continue
      const slot = zonedWallClockToUtcMs(candidateYmd, time, rhythm.timezone)
      if (slot > threshold) return slot
    }
    return null
  }

  // monthly with clamping to month end (e.g. day 31 -> 28/29/30)
  const targetDay = rhythm.monthDay ?? start.day
  let year = Math.max(start.year, refZoned.year)
  let month =
    year === start.year && refZoned.year === start.year
      ? Math.max(start.month, refZoned.month)
      : refZoned.year > start.year
        ? refZoned.month
        : start.month
  // Back up one month safely in case timezone comparison landed on previous day
  if (month === 1) {
    year -= 1
    month = 12
  } else {
    month -= 1
  }
  if (year < start.year || (year === start.year && month < start.month)) {
    year = start.year
    month = start.month
  }

  for (let i = 0; i < 36; i++) {
    const clampedDay = Math.min(targetDay, daysInMonth(year, month))
    const candidateYmd = { year, month, day: clampedDay }
    if (toIsoDate(candidateYmd.year, candidateYmd.month, candidateYmd.day) >= startIso) {
      if (!withinEnd(candidateYmd)) return null
      const slot = zonedWallClockToUtcMs(candidateYmd, time, rhythm.timezone)
      if (slot > threshold) return slot
    }
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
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

export function occurrencesInRange(
  rhythm: ScheduleRhythm,
  fromMs: number,
  toMs: number,
  maxItems = 120,
): number[] {
  if (toMs < fromMs) return []
  const out: number[] = []
  let cursor = fromMs
  for (let i = 0; i < maxItems; i++) {
    const next = computeNextRunAt(rhythm, cursor, i === 0)
    if (next === null || next > toMs) break
    out.push(next)
    cursor = next + 1
  }
  return out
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
  const end = zonedWallClockToUtcMs(nextMonth, { hour: 0, minute: 0 }, timeZone) - 1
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
  if (scope.kind === 'audit') {
    const modeLabel =
      scope.mode === 'render'
        ? locale === 'de'
          ? 'Mit JS-Rendering'
          : 'With JS render'
        : scope.mode === 'sitemap'
          ? 'Sitemap'
          : scope.mode === 'list'
            ? locale === 'de'
              ? 'URL-Liste'
              : 'URL list'
            : 'HTML-Crawl'
    return `${scope.maxPages} ${locale === 'de' ? 'Seiten' : 'pages'} · ${modeLabel}`
  }
  if (scope.kind === 'tracking') {
    const target =
      scope.filter === 'all'
        ? locale === 'de'
          ? 'Alle getrackten Keywords'
          : 'All tracked keywords'
        : scope.filter === 'starred'
          ? locale === 'de'
            ? 'Markierte Keywords'
            : 'Starred keywords'
          : scope.filter === 'tag'
            ? `Tag: ${scope.tag ?? '–'}`
            : locale === 'de'
              ? `${scope.keywordIds?.length ?? 0} Keywords`
              : `${scope.keywordIds?.length ?? 0} keywords`
    return `${target} · Top ${scope.depth}`
  }
  return scope.label || scope.domain || scope.reportType || scope.kind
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

  // Four full weeks starting Monday on or before startDate
  const parsedStart = parseIsoDate(startDate)
  const startWd = isoWeekday(parsedStart)
  const gridStartYmd = addDaysYmd(parsedStart, -(startWd - 1))
  const dayYmds = Array.from({ length: 28 }, (_, i) => addDaysYmd(gridStartYmd, i))
  const fromIso = toIsoDate(dayYmds[0]!.year, dayYmds[0]!.month, dayYmds[0]!.day)
  const toIso = toIsoDate(dayYmds[27]!.year, dayYmds[27]!.month, dayYmds[27]!.day)

  const fromUtcMs =
    Date.UTC(dayYmds[0]!.year, dayYmds[0]!.month - 1, dayYmds[0]!.day, 0, 0, 0) - 86_400_000
  const toUtcMs =
    Date.UTC(dayYmds[27]!.year, dayYmds[27]!.month - 1, dayYmds[27]!.day, 23, 59, 59, 999) + 86_400_000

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

  // Recorded historical / active runs mapped first by scheduleId + slotAt
  const recordedKeys = new Set<string>()
  for (const run of runs) {
    const sched = scheduleById.get(run.scheduleId)
    if (!sched) continue
    const tz = sched.timezone || 'Europe/Berlin'
    const p = zonedParts(run.slotAt, tz)
    const iso = toIsoDate(p.year, p.month, p.day)
    const day = dayMap.get(iso)
    if (!day) continue
    recordedKeys.add(`${run.scheduleId}:${iso}`)
    const status: CalendarDayItem['status'] =
      run.status === 'completed'
        ? 'completed'
        : run.status === 'blocked_budget' || run.status === 'blocked_quota'
          ? 'blocked'
          : run.status === 'failed'
            ? 'failed'
            : 'planned'
    const runCents = run.costCents ?? (status === 'blocked' ? cents(0) : sched.estimatedRunCents)
    const item: CalendarDayItem = {
      scheduleId: sched.id,
      source: sched.source,
      workspaceId: sched.workspaceId,
      domain: sched.domain,
      siteLabel: sched.siteLabel,
      toolKind: sched.toolKind,
      name: sched.name,
      timeOfDay: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`,
      slotAt: run.slotAt,
      status,
      estimatedCostCents: cents(runCents),
    }
    day.items.push(item)
    day.totalCostCents = cents(day.totalCostCents + runCents)
    day.runCount += 1
    if (status === 'blocked') day.blockedCount += 1
  }

  // Future / synthetic occurrences from schedules
  const websiteRuns = new Map<string, number>()
  for (const sched of filteredSchedules) {
    if (sched.automationSchedule) {
      const rhythm = sched.automationSchedule.rhythm
      const slots = occurrencesInRange(rhythm, Math.max(fromUtcMs, nowMs - 86_400_000), toUtcMs, 100)
      for (const slotAt of slots) {
        const p = zonedParts(slotAt, rhythm.timezone)
        const iso = toIsoDate(p.year, p.month, p.day)
        const day = dayMap.get(iso)
        if (!day) continue
        if (recordedKeys.has(`${sched.id}:${iso}`)) continue
        recordedKeys.add(`${sched.id}:${iso}`)
        const isPaused = sched.state === 'paused'
        const itemCents = isPaused ? cents(0) : sched.estimatedRunCents
        day.items.push({
          scheduleId: sched.id,
          source: sched.source,
          workspaceId: sched.workspaceId,
          domain: sched.domain,
          siteLabel: sched.siteLabel,
          toolKind: sched.toolKind,
          name: sched.name,
          timeOfDay: rhythm.timeOfDay,
          slotAt,
          status: isPaused ? 'paused' : 'planned',
          estimatedCostCents: cents(itemCents),
        })
        if (!isPaused) {
          day.totalCostCents = cents(day.totalCostCents + itemCents)
          day.runCount += 1
          websiteRuns.set(sched.workspaceId, (websiteRuns.get(sched.workspaceId) ?? 0) + 1)
        }
      }
    } else if (sched.nextRunAt !== null) {
      const tz = sched.timezone || 'Europe/Berlin'
      const p = zonedParts(sched.nextRunAt, tz)
      const iso = toIsoDate(p.year, p.month, p.day)
      const day = dayMap.get(iso)
      if (day && !recordedKeys.has(`${sched.id}:${iso}`)) {
        recordedKeys.add(`${sched.id}:${iso}`)
        const isPaused = sched.state === 'paused'
        const itemCents = isPaused ? cents(0) : sched.estimatedRunCents
        day.items.push({
          scheduleId: sched.id,
          source: sched.source,
          workspaceId: sched.workspaceId,
          domain: sched.domain,
          siteLabel: sched.siteLabel,
          toolKind: sched.toolKind,
          name: sched.name,
          timeOfDay:
            sched.timeOfDay ?? `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`,
          slotAt: sched.nextRunAt,
          status: isPaused ? 'paused' : 'planned',
          estimatedCostCents: cents(itemCents),
        })
        if (!isPaused) {
          day.totalCostCents = cents(day.totalCostCents + itemCents)
          day.runCount += 1
          websiteRuns.set(sched.workspaceId, (websiteRuns.get(sched.workspaceId) ?? 0) + 1)
        }
      }
    }
  }

  for (const run of runs) {
    const sched = scheduleById.get(run.scheduleId)
    if (sched) {
      const tz = sched.timezone || 'Europe/Berlin'
      const p = zonedParts(run.slotAt, tz)
      const iso = toIsoDate(p.year, p.month, p.day)
      if (dayMap.has(iso)) {
        websiteRuns.set(sched.workspaceId, (websiteRuns.get(sched.workspaceId) ?? 0) + 1)
      }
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
    g.monthCostCents = cents(
      g.monthCostCents + s.monthSpentCents + (s.state === 'active' ? s.estimatedRunCents : 0),
    )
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
