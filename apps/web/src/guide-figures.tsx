import type { Connection } from '@crawlfoundry/contracts/sources'
import type { SymbolName } from '@crawlfoundry/ui'
import { LinkPicture } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

const width = 300
const height = 66
// The first numbers of a new connection, as they just came from the provider.
function figureOf({ provider, snapshot }: Connection) {
  if (!snapshot) return undefined
  const [value, days] =
    snapshot.kind === 'search'
      ? [snapshot.current.values.clicks, snapshot.current.days.map((day) => day.clicks)]
      : [
          snapshot.current.values.visitors ?? snapshot.current.values.visits,
          snapshot.current.days.map((day) => day.visitors ?? day.visits ?? 0),
        ]
  if (value === null) return undefined
  return { provider, kind: snapshot.kind, value, days, period: snapshot.current.period }
}
function course(days: readonly number[]) {
  const top = Math.max(1, ...days)
  const last = Math.max(1, days.length - 1)
  return days
    .map(
      (value, index) =>
        ((index / last) * width).toFixed(1) +
        ',' +
        (height - 4 - (value / top) * (height - 10)).toFixed(1),
    )
    .join(' ')
}
export function Figures({ sources, icon }: { sources: readonly Connection[]; icon: SymbolName }) {
  const { t, locale } = usePage()
  const figures = sources.flatMap((source) => figureOf(source) ?? [])
  if (!figures.length) return <LinkPicture icon={icon} state="ok" />
  const count = new Intl.NumberFormat(locale)
  return (
    <div className="guide-figures" aria-hidden="true">
      {figures.map(({ provider, kind, value, days, period }) => {
        const points = course(days)
        const length = Math.round((Date.parse(period.to) - Date.parse(period.from)) / 86_400_000) + 1
        return (
          <div key={provider} data-kind={kind}>
            <span>{t(kind === 'search' ? 'gsClicks' : 'gsVisitors')}</span>
            <strong>{count.format(value)}</strong>
            <small>{t('gsLastDays', { count: length })}</small>
            <svg viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none">
              <polygon points={'0,' + height + ' ' + points + ' ' + width + ',' + height} />
              <polyline points={points} vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
        )
      })}
    </div>
  )
}
