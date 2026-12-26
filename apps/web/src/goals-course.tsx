import { Button, Panel, Segments, Select, TimeChart } from '@crawlfoundry/ui'
import { shiftDay, windowDays } from '@crawlfoundry/contracts/monitoring'
import { formatDay, range } from './analytics-labels.ts'
import { usePage } from './context.ts'
import type { GoalPart } from './goals.tsx'
import { chosenPart, measured, measureNames } from './goals-data.ts'
import { groupName } from './visitor-breakdown.tsx'

// How the chosen figure moved, against the period before. A part of it limits the whole page.
export function GoalCourse({ report, measure, channel, show }: GoalPart) {
  const { t, locale, search } = usePage()
  const { series, interval, period, currency } = report
  const size = windowDays(period)
  const weekly = interval === 'week'
  const metric = t(measureNames[measure])
  const title = t(weekly ? 'glWeekly' : 'msTrend', { metric })
  const day = (date: string) => formatDay(date, locale)
  const scale = measure === 'revenue' ? 100 : 1
  const point = (date: string, value: number | null) => ({
    date,
    value: value === null ? null : value / scale,
  })
  const lowest = Math.min(0, ...series.map(({ now }) => (now[measure] ?? 0) / scale))
  const previous = series.flatMap(({ from, before }) =>
    before ? [point(shiftDay(from, -size), before[measure])] : [],
  )
  const part = chosenPart(series, search.glFrom, search.glTo)
  const whole = part.from === 0 && part.to === series.length - 1
  const [first, last] = [series[part.from]?.from, series[part.to]?.to]
  return (
    <Panel
      className="monitor-plot gl-course"
      title={title}
      tools={
        <div className="feature-row gl-tools">
          <Select
            label={t('glChannel')}
            value={channel ?? ''}
            options={[
              { value: '', label: t('glAllChannels') },
              ...report.channels.flatMap(({ name }) =>
                name === null ? [] : [{ value: name, label: groupName('channel', name, locale, t) }],
              ),
            ]}
            change={(next) => show({ glChannel: next || undefined })}
          />
          {(size === 30 || size === 90) && (
            <Segments
              label={t('glInterval')}
              value={interval}
              options={[
                { value: 'day', label: t('glDays') },
                { value: 'week', label: t('glWeeks') },
              ]}
              change={(next) => show({ glUnit: next })}
            />
          )}
        </div>
      }
    >
      <TimeChart
        title={title}
        source="visitors"
        series={{
          label: range(t, locale, period),
          points: series.map(({ from, now }) => point(from, now[measure])),
        }}
        previous={
          previous.length === series.length
            ? {
                label: range(t, locale, {
                  from: shiftDay(period.from, -size),
                  to: shiftDay(period.to, -size),
                }),
                points: previous,
              }
            : undefined
        }
        fractional={measure === 'rate'}
        floor={lowest}
        display={(value) => measured(measure, value * scale, currency, locale)}
        tick={(date) => formatDay(date, locale, false)}
        date={(date) => {
          const step = series.find(({ from }) => from === date)
          // A week at the edge of the period can be shorter.
          return weekly && step ? range(t, locale, step) : day(date)
        }}
        section={{
          ...part,
          labels: { from: t('glFrom'), to: t('glTo') },
          change: (from, to) => {
            const [start, end] = [series[from]?.from, series[to]?.to]
            const all = from === 0 && to === series.length - 1
            show({ glFrom: all ? undefined : start, glTo: all ? undefined : end })
          },
        }}
      />
      <div className="gl-part">
        <span role="status">
          {whole || !first || !last ? t('glHint') : t('glPart', { from: day(first), to: day(last) })}
        </span>
        <Button disabled={whole} onClick={() => show({ glFrom: undefined, glTo: undefined })}>
          {t('glWhole')}
        </Button>
      </div>
    </Panel>
  )
}
