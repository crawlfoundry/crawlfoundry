import type { ButtonHTMLAttributes } from 'react'

// The first letter of a website or brand in a colour that stays with its name.
export function Dot({ name, own = false }: { name: string; own?: boolean }) {
  const tint = 1 + ([...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 10)
  return (
    <span className={'tl-dot ' + (own ? 'self' : 'd' + tint)} aria-hidden="true">
      {name[0]?.toUpperCase()}
    </span>
  )
}

export type BarTone = 'ai' | 'backlinks' | 'rival'
export function Bar({ value, max, tone = 'ai' }: { value: number; max: number; tone?: BarTone }) {
  const width = max > 0 ? Math.max(1.5, (100 * value) / max) : 0
  return (
    <span className={'tl-bar ' + tone} aria-hidden="true">
      <i style={{ width: width + '%' }} />
    </span>
  )
}

// A long name in its short form. Screen readers say the full one, which is the tooltip too.
export function ShortName({ name, short = name }: { name: string; short?: string | undefined }) {
  if (short === name) return <bdi>{name}</bdi>
  return (
    <bdi title={name}>
      <span aria-hidden="true">{short}</span>
      <span className="sr">{name}</span>
    </bdi>
  )
}

// A cell, row or heading that selects something. It brings no look of its own.
export function Tap({
  on,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) {
  return (
    <button
      type="button"
      className={('tl-tap ' + className + (on ? ' on' : '')).trim()}
      aria-pressed={on}
      {...props}
    />
  )
}

export type ShareTone = 'good' | 'neutral' | 'bad'
// One bar split into named shares with its legend.
export function ShareSplit({
  parts,
}: {
  parts: { tone: ShareTone; label: string; value: number; share: string }[]
}) {
  const sum = parts.reduce((total, part) => total + part.value, 0)
  return (
    <>
      <div
        className="tl-split"
        role="img"
        aria-label={parts.map((part) => part.label + ' ' + part.share).join(', ')}
      >
        {parts.map((part) =>
          part.value ? (
            <i key={part.tone} className={part.tone} style={{ flexGrow: part.value }}>
              {part.value / sum >= 0.08 && part.share}
            </i>
          ) : null,
        )}
      </div>
      <div className="tl-legend">
        {parts.map((part) => (
          <span key={part.tone}>
            <i className={part.tone} />
            {part.label}
          </span>
        ))}
      </div>
    </>
  )
}

// Counts that pull to two sides of a name, such as criticism and praise.
export function TwoSides({
  left,
  right,
  rows,
  value,
  change,
}: {
  left: string
  right: string
  rows: { name: string; left: number; right: number }[]
  value: string
  change: (name: string) => void
}) {
  const top = Math.max(1, ...rows.flatMap((row) => [row.left, row.right]))
  const width = (count: number) => (count * 78) / top + '%'
  return (
    <>
      <div className="tl-sides-head" aria-hidden="true">
        <span>{left}</span>
        <span>{right}</span>
      </div>
      <ul className="tl-sides">
        {rows.map((row) => (
          <li key={row.name}>
            <Tap
              on={row.name === value}
              aria-label={`${row.name}: ${left} ${row.left}, ${right} ${row.right}`}
              onClick={() => change(row.name)}
            >
              <span className="less">
                <b>{row.left || ''}</b>
                <i style={{ width: width(row.left) }} />
              </span>
              <strong>{row.name}</strong>
              <span className="more">
                <i style={{ width: width(row.right) }} />
                <b>{row.right || ''}</b>
              </span>
            </Tap>
          </li>
        ))}
      </ul>
    </>
  )
}
