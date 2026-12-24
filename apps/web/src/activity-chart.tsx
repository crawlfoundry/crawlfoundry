import { useRef, useState, type KeyboardEvent } from 'react'
import type { ActivityGroup, ActivityOverview } from '@crawlfoundry/contracts/activity'
import { Button, Placed, Share } from '@crawlfoundry/ui'
import type { OrganizationPage } from './organization-context.ts'
import { dayJobs, dayText, nearDay, outcomeParts } from './organization-activity.ts'
import { Outcomes } from './activity-timeline.tsx'

type Day = ActivityOverview['days'][number]
const groups = ['changes', 'tasks', 'jobs'] as const satisfies ActivityGroup[]
export const groupLabel = {
  changes: 'actvChanges',
  tasks: 'actvTasks',
  jobs: 'jobs',
} as const satisfies Record<ActivityGroup, string>

// One bar per day, a click shows only that day. Every bar is a button with its
// numbers as its name, so the chart reads the same without seeing it.
export function ActivityChart({
  days,
  group,
  selected,
  select,
  t,
  locale,
}: Pick<OrganizationPage, 't' | 'locale'> & {
  days: Day[]
  group: ActivityGroup | undefined
  selected: string | undefined
  select: (day: string | undefined) => void
}) {
  const [hover, setHover] = useState<string>()
  const [focus, setFocus] = useState<string>()
  const bars = useRef<HTMLDivElement>(null)
  const shown = groups.filter((g) => !group || g === group)
  const size = (day: Day, g: ActivityGroup) => (g === 'jobs' ? dayJobs(day) : day[g])
  const total = (day: Day) => shown.reduce((sum, g) => sum + size(day, g), 0)
  const n = days.length
  const last = days[n - 1]!.date
  const top = Math.max(...days.map(total))
  const step = top <= 4 ? 1 : top <= 8 ? 2 : top <= 15 ? 3 : Math.ceil(top / 5)
  const ceiling = Math.max(4, Math.ceil(top / step) * step)
  const lines = Array.from({ length: Math.floor(ceiling / step) + 1 }, (_, i) => i * step)
  const at = days.findIndex((day) => day.date === hover)
  const active = days[at]
  const problems = active && shown.includes('jobs') ? outcomeParts(t, active.states, 'problems') : []
  const tabbed = days.some((day) => day.date === focus) ? focus : last
  // Marks on the axis count back from today.
  const every = n <= 14 ? 2 : n <= 30 ? 5 : 10
  const move = (event: KeyboardEvent) => {
    if (event.key === 'Escape') setHover(undefined)
    const from = days.findIndex((day) => day.date === tabbed)
    const target = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: n - 1 }[event.key]
    if (target === undefined) return
    event.preventDefault()
    bars.current?.querySelectorAll('button')[Math.min(n - 1, Math.max(0, target))]?.focus()
  }
  return (
    <div className="day-chart" onPointerLeave={() => setHover(undefined)}>
      <div className="day-chart-area">
        {lines.map((value) => (
          <Placed key={value} x={0} y={1 - value / ceiling} className="day-chart-line">
            <span aria-hidden="true">{value.toLocaleString(locale)}</span>
          </Placed>
        ))}
        <div
          className="day-chart-bars"
          role="group"
          aria-label={t('actvChart')}
          ref={bars}
          onKeyDown={move}
        >
          {days.map((day) => {
            const { date } = day
            const empty = total(day) === 0
            const state = date === selected ? ' selected' : selected ? ' faded' : ''
            return (
              <Button
                key={date}
                variant="ghost"
                tabIndex={date === tabbed ? 0 : -1}
                className={(date === hover ? 'pointed' : '') + state}
                aria-pressed={date === selected}
                aria-disabled={empty}
                aria-label={
                  dayText(date, locale, { weekday: 'long', day: 'numeric', month: 'long' }) +
                  ': ' +
                  shown.map((g) => t(groupLabel[g]) + ' ' + size(day, g)).join(', ')
                }
                onPointerEnter={() => setHover(date)}
                onFocus={() => {
                  setFocus(date)
                  setHover(date)
                }}
                onBlur={() => setHover(undefined)}
                onClick={() => {
                  if (!empty) select(date === selected ? undefined : date)
                }}
              >
                {shown.toReversed().map((g) => {
                  const value = size(day, g)
                  return (
                    value > 0 && (
                      <Share
                        key={g}
                        size="height"
                        value={(value / ceiling) * 100}
                        className={'fill ' + g}
                      />
                    )
                  )
                })}
              </Button>
            )
          })}
        </div>
        {active && (
          <Placed
            x={(at + 0.5) / n}
            y={0}
            role="tooltip"
            className={'day-chart-tip' + (at > n / 2 ? ' before' : '')}
          >
            <strong>
              {[
                nearDay(t, active.date, last),
                dayText(active.date, locale, { weekday: 'short', day: 'numeric', month: 'long' }),
              ]
                .filter(Boolean)
                .join(', ')}
            </strong>
            {total(active) === 0 ? (
              <span>{t('actvNothing')}</span>
            ) : (
              shown.map((g) => (
                <span key={g}>
                  <i className={'dot ' + g} />
                  {t(groupLabel[g])}
                  <b>{size(active, g).toLocaleString(locale)}</b>
                </span>
              ))
            )}
            {problems.length > 0 && (
              <span className="day-chart-problems">
                <span>
                  <Outcomes parts={problems} />
                </span>
              </span>
            )}
          </Placed>
        )}
      </div>
      <div className="day-chart-axis" aria-hidden="true">
        {days.map(({ date }, i) => {
          const back = n - 1 - i
          if (back % every) return null
          return (
            <Placed
              key={date}
              x={back ? (i + 0.5) / n : 1}
              y={0}
              className={back ? (back % (every * 2) ? 'second' : '') : 'last'}
            >
              {back ? dayText(date, locale, { day: 'numeric', month: 'short' }) : t('actvToday')}
            </Placed>
          )
        })}
      </div>
    </div>
  )
}
