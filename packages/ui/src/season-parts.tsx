import type { CSSProperties } from 'react'

// Twelve calendar months side by side, darker the more happens in them. value is the share of
// the strongest month, 0 to 100. The label says the same to screen readers.
export function YearHeat({
  label,
  months,
}: {
  label: string
  months: { key: string; value: number; title: string }[]
}) {
  return (
    <span className="year-heat" role="img" aria-label={label}>
      {months.map(({ key, value, title }) => (
        <i key={key} title={title} style={{ '--v': value } as CSSProperties} />
      ))}
    </span>
  )
}

export type YearBar = {
  key: string
  // Column of its first month, 1 to 12, and how many months it lasts.
  start: number
  length: number
  tone: 'prepare' | 'season' | 'steady'
  text: string
  title: string
}
// Stretches of the next twelve months on one line. today is the share of the first month that
// has passed.
export function YearPlan({ label, bars, today }: { label: string; bars: YearBar[]; today: number }) {
  return (
    <span className="year-plan" role="img" aria-label={label}>
      {bars.map(({ key, start, length, tone, text, title }) => (
        <i key={key} className={tone} title={title} style={{ gridColumn: `${start} / span ${length}` }}>
          <span>{text}</span>
        </i>
      ))}
      <s style={{ left: (100 * today) / 12 + '%' }} />
    </span>
  )
}

// The names above either of them. The marked one is the current month.
export function YearHead({ months }: { months: { key: string; label: string; now: boolean }[] }) {
  return (
    <span className="year-head">
      {months.map(({ key, label, now }) => (
        <span key={key} className={now ? 'now' : undefined}>
          {label}
        </span>
      ))}
    </span>
  )
}

// The usual course of a year as twelve columns. The marked ones are above the usual level.
export function YearBars({
  label,
  months,
}: {
  label: string
  months: { key: string; name: string; value: number; title: string; marked: boolean }[]
}) {
  return (
    <div className="year-bars" role="img" aria-label={label}>
      {months.map(({ key, name, value, title, marked }) => (
        <span key={key} className={marked ? 'marked' : undefined} title={title}>
          <i style={{ height: Math.max(2, value) + '%' }} />
          <small>{name}</small>
        </span>
      ))}
    </div>
  )
}
