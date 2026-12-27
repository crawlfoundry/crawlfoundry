import { usePage } from './context.ts'

// A small course as a line with area, colored by its direction. With names per point every point
// says its value in a tip.
export function Spark({
  values,
  label,
  names,
}: {
  values: number[]
  label: string
  names?: string[] | undefined
}) {
  if (values.length < 2) return <span className="kt-nil">–</span>
  const min = Math.min(...values)
  const max = Math.max(...values)
  const pts = values.map(
    (v, i) =>
      [(56 * i) / (values.length - 1), max === min ? 9 : 16 - (14 * (v - min)) / (max - min)] as const,
  )
  const line = pts.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ')
  const first = values[0] ?? 0
  const last = values.at(-1) ?? 0
  const tone = last > first * 1.05 ? 'up' : last < first * 0.95 ? 'down' : 'flat'
  return (
    <svg className={'kt-spark ' + tone} viewBox="-1 -1 58 19" role="img" aria-label={label}>
      <title>{label}</title>
      <polygon points={'0,17 ' + line + ' 56,17'} />
      <polyline points={line} />
      {names &&
        pts.map(([x, y], i) => (
          <g key={i} className="kt-spark-point">
            <rect x={x - 28 / values.length} y={-1} width={56 / values.length} height={19} />
            <circle cx={x} cy={y} r={2.2} />
            <title>{names[i]}</title>
          </g>
        ))}
    </svg>
  )
}

// The last twelve months of demand. Every point names its month, its value and who measured it.
export function MonthSpark({
  trend,
  label,
  from,
}: {
  trend: { month: string; volume: number }[]
  // What the course says as a whole, left out for the ends of the course.
  label?: string
  from?: string | undefined
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const month = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  const points = trend.slice(-12)
  const volumes = points.map((p) => p.volume)
  const [first, last] = [points[0], points.at(-1)]
  const ends =
    first && last
      ? t('klTrendLabel', {
          from: month(first.month),
          to: month(last.month),
          volume: n(last.volume),
          min: n(Math.min(...volumes)),
          max: n(Math.max(...volumes)),
        })
      : ''
  return (
    <Spark
      values={volumes}
      names={points.map((p) => month(p.month) + ' · ' + n(p.volume) + (from ? '\n' + from : ''))}
      label={label ?? ends}
    />
  )
}
