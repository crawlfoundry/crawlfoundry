import { Placed } from '@crawlfoundry/ui'
import { plainEuro } from './admin-amount.tsx'
import type { Sum } from './admin-figures-data.ts'
import { useSessionPage } from './context.ts'
import { axis, dayText } from './funds-data.ts'
import { euro } from './order-money.tsx'

type Day = Sum & { at: number }
const height = 100
const dayName = (at: number) => new Date(at).toISOString().slice(0, 10)

// One value per day. Selling shows two lines with the margin between them, an own server
// only what it spent.
export function DayPlot({ days, label, bars = false }: { days: Day[]; label: string; bars?: boolean }) {
  const { t, locale } = useSessionPage()
  const peak = Math.max(...days.map((day) => Math.max(bars ? 0 : day.revenueCents, day.supplierCents)))
  const { top, marks } = axis(peak, 'cents')
  const width = days.length * 10
  const x = (index: number) => index * 10 + 5
  const y = (cents: number) => height - (Math.max(0, cents) / top) * height
  const line = (key: 'revenueCents' | 'supplierCents') =>
    days.map((day, index) => `${x(index)} ${y(day[key]).toFixed(2)}`)
  const sales = line('revenueCents')
  const purchases = line('supplierCents')
  const tip = (day: Day) => {
    const values = {
      day: dayText(dayName(day.at), locale, 'long'),
      sales: euro(day.revenueCents, locale),
      cost: euro(day.supplierCents, locale),
      margin: euro(day.marginCents, locale),
    }
    return t(bars ? 'obDaySpent' : 'obDayTip', values)
  }
  return (
    <div className="ob-plot">
      <div className="ob-plot-y" aria-hidden="true">
        {marks.map((value) => (
          <span key={value}>{plainEuro(value, locale)}</span>
        ))}
      </div>
      <div className="ob-plot-in">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
          {marks.map((value) => (
            <line
              key={value}
              className={value ? undefined : 'zero'}
              x1="0"
              x2={width}
              y1={y(value)}
              y2={y(value)}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {bars ? (
            days.map((day, index) => (
              <rect
                key={day.at}
                x={x(index) - 3.4}
                width="6.8"
                y={y(day.supplierCents)}
                height={height - y(day.supplierCents)}
              />
            ))
          ) : (
            <>
              <path className="margin" d={`M${[...sales, ...purchases.toReversed()].join('L')}Z`} />
              <path className="cost" d={'M' + purchases.join('L')} vectorEffect="non-scaling-stroke" />
              <path className="sales" d={'M' + sales.join('L')} vectorEffect="non-scaling-stroke" />
            </>
          )}
        </svg>
        <ul className="ob-plot-days" aria-label={label}>
          {days.map((day) => (
            <li key={day.at} tabIndex={0} title={tip(day)} aria-label={tip(day)} />
          ))}
        </ul>
      </div>
      <div className="ob-plot-x" aria-hidden="true">
        {days.map(
          (day, index) =>
            index % 7 === 0 && (
              <Placed key={day.at} x={(index + 0.5) / days.length} y={0}>
                {dayText(dayName(day.at), locale)}
              </Placed>
            ),
        )}
      </div>
    </div>
  )
}
