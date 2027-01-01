import { YearBars } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { monthName, monthYear } from './search-trends-data.ts'

// The searches of the last twelve months in the order of the calendar, the strongest marked.
export function SearchesYear({ trend }: { trend: { month: string; volume: number }[] }) {
  const { t, locale } = usePage()
  const last = trend.slice(-12)
  const top = last.toSorted((a, b) => b.volume - a.volume)[0]
  if (!top?.volume) return null
  const name = (month: string) => monthYear(month.slice(0, 7), locale)
  const value = (month: { volume: number }) => month.volume.toLocaleString(locale)
  const peak = t('kfYearPeak', { month: name(top.month), value: value(top) })
  return (
    <div className="kf-year">
      <h3>
        {t('kfYear')}
        <span className="sub">{peak}</span>
      </h3>
      <YearBars
        label={peak}
        months={Array.from({ length: 12 }, (_, i) => {
          const number = String(i + 1).padStart(2, '0')
          const month = last.find((item) => item.month.slice(5, 7) === number)
          return {
            ...{
              key: number,
              name: monthName('2026-' + number, locale, 'narrow'),
              marked: month === top,
            },
            value: month ? Math.round((100 * month.volume) / top.volume) : 0,
            title: month ? name(month.month) + ': ' + value(month) : t('kfMonthMissing'),
          }
        })}
      />
    </div>
  )
}
