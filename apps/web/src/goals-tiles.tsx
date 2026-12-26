import { Button, Trend } from '@crawlfoundry/ui'
import type { GoalMeasure } from '@crawlfoundry/contracts/visitor-goals'
import { usePage } from './context.ts'
import type { GoalPart } from './goals.tsx'
import { measured, measureNames, money } from './goals-data.ts'
import type { Label } from './messages.ts'
import { change } from './overview-ai-data.ts'
import { Delta } from './overview-ai-parts.tsx'

// The change against the days one period earlier: percent, and points for the rate.
export function Moved({
  measure,
  value,
  before,
  currency = null,
}: {
  measure: GoalMeasure
  value: number | null
  before: number | null
  currency?: string | null
}) {
  const { t, locale } = usePage()
  const points = measure === 'rate'
  const delta =
    value === null || before === null
      ? null
      : points
        ? Math.round((value - before) * 10) / 10
        : before > 0
          ? change(value, before)
          : null
  if (delta === null)
    return (
      <span
        className="monitor-missing"
        title={t(before === 0 && value !== null ? 'msZeroBase' : 'msNoComparison')}
      >
        –
      </span>
    )
  return (
    <Delta
      value={delta}
      unit={points ? '' : locale === 'de' ? '\u00a0%' : '%'}
      title={t('msPrevious') + ' · ' + measured(measure, before, currency, locale)}
    />
  )
}

// Each figure chooses what the course below shows. Beside the goals stands what they are.
export function GoalTiles({
  report,
  measures,
  measure: selected,
  show,
  status,
  manage,
  choose,
}: GoalPart & {
  measures: GoalMeasure[]
  // The figures belong to an older choice.
  status: Label | undefined
  manage: boolean
  choose: () => void
}) {
  const { t, locale } = usePage()
  const { totals, currency, series } = report
  const { rate, revenue, purchases } = totals
  const note = (measure: GoalMeasure) => {
    if (measure === 'goals' && !measures.includes('rate') && rate.value !== null)
      return t('glPer', { value: measured('rate', rate.value, currency, locale) })
    if (measure === 'revenue' && currency && revenue.value && purchases.value)
      return t('glPerPurchase', {
        value: money(Math.round(revenue.value / purchases.value), currency, locale, true),
      })
    return undefined
  }
  const tile = (measure: GoalMeasure) => {
    const { value, before } = totals[measure]
    const values = series.map(({ now }) => now[measure] ?? 0)
    const rising = (values.at(-1) ?? 0) >= (values[0] ?? 0)
    const better = value !== null && before !== null ? value >= before : rising
    return (
      <Button
        key={measure}
        variant="row"
        aria-pressed={measure === selected}
        onClick={() => show({ glShow: measure === 'goals' ? undefined : measure })}
      >
        <span className="monitor-name">{t(measureNames[measure])}</span>
        <span className="monitor-value">
          <span className="figure">{measured(measure, value, currency, locale)}</span>
          <small>{note(measure)}</small>
        </span>
        <span className={'monitor-foot ' + (better ? 'up' : 'down')}>
          <Moved measure={measure} value={value} before={before} currency={currency} />
          <Trend label={t(measureNames[measure])} values={values} />
        </span>
      </Button>
    )
  }
  const [first, ...others] = measures
  return (
    <div
      className="measure-grid monitor-metrics gl-tiles"
      data-count={measures.length}
      data-viz="visitors"
      role="group"
      aria-label={t('goals')}
    >
      {first && tile(first)}
      <div className="gl-what">
        <p role="status">{t(status ?? 'glWhat')}</p>
        <Button variant="link" aria-haspopup="dialog" onClick={choose}>
          {t(manage ? 'glChoose' : 'glShown')}
        </Button>
      </div>
      {others.map(tile)}
    </div>
  )
}
