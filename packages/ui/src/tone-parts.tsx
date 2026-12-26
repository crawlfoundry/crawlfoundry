import type { ReactNode, Ref } from 'react'

// Parts of a whole as one bar. Each part carries a tone class (for example
// `look-teal`) that sets --look; its title shows the value on hover.
export function ToneStack({
  label,
  parts,
  className = '',
}: {
  label: string
  parts: { key: string; tone: string; value: number; title?: string }[]
  className?: string
}) {
  if (!parts.some((part) => part.value > 0)) return null
  return (
    <span className={'tone-stack ' + className} role="img" aria-label={label}>
      {parts.map((part) =>
        part.value > 0 ? (
          <i key={part.key} className={part.tone} style={{ flexGrow: part.value }} title={part.title} />
        ) : null,
      )}
    </span>
  )
}

// One part of a flex bar, as wide as its share of the parts beside it. The
// parent bar sets the colors through the class.
export function Part({ value, className }: { value: number; className: string }) {
  return <span className={className} style={{ flexGrow: value }} />
}

// A floating card at pixel coordinates inside its positioned host, hidden until
// its place is measured. Screen readers get the same content elsewhere.
export function Pinned({
  at,
  ref,
  className,
  children,
}: {
  at: { left: number; top: number } | null
  ref?: Ref<HTMLDivElement>
  className: string
  children: ReactNode
}) {
  return (
    <div
      ref={ref}
      className={className}
      aria-hidden="true"
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
    >
      {children}
    </div>
  )
}

// A block at least as tall as a chart that measures its own width.
export function ChartFrame({
  minHeight,
  ref,
  className,
  children,
}: {
  minHeight: number
  ref?: Ref<HTMLDivElement>
  className: string
  children: ReactNode
}) {
  return (
    <div ref={ref} className={className} style={{ minHeight }}>
      {children}
    </div>
  )
}

// A share from 0 to 100 as a short track, for scores such as difficulty.
export function Meter({ value, className = '' }: { value: number; className?: string }) {
  const share = Math.min(100, Math.max(0, value))
  return (
    <span className={'tone-meter ' + className} aria-hidden="true">
      <i style={{ width: share + '%' }} />
    </span>
  )
}

// A part sized by a share: a width or height in percent, or a flex weight.
export function Share({
  value,
  size = 'width',
  className,
}: {
  value: number
  size?: 'width' | 'height' | 'grow'
  className?: string | undefined
}) {
  const style =
    size === 'grow'
      ? { flexGrow: Math.max(0, value) }
      : { [size]: Math.min(100, Math.max(0, value)) + '%' }
  return <span className={className} style={style} aria-hidden="true" />
}

// Content placed at a share of its positioned parent, such as a chart tip.
export function Placed({
  x,
  y,
  className = '',
  role,
  children,
}: {
  x: number
  y: number
  className?: string
  role?: 'status' | 'tooltip'
  children: ReactNode
}) {
  return (
    <div className={className} role={role} style={{ left: x * 100 + '%', top: y * 100 + '%' }}>
      {children}
    </div>
  )
}

// Vertical bars with a label below each. The highlighted bars show their value
// on top; every bar names its value on hover and to screen readers.
export function Bars({
  label,
  items,
  className = '',
  legend,
}: {
  label: string
  items: {
    key: string
    label: string
    value: number
    // A second bar on the same scale.
    second?: number | undefined
    // Replaces the title in the tip, never for screen readers.
    tip?: ReactNode
    shown: string
    title: string
    tone?: 'on' | 'own' | undefined
  }[]
  className?: string
  // Names both bars below the chart.
  legend?: [string, string] | undefined
}) {
  const top = Math.max(1, ...items.flatMap((item) => [item.value, item.second ?? 0]))
  const bars = (
    <div className={'tone-bars ' + className} role="list" aria-label={label}>
      {items.map((item) => (
        <div
          key={item.key}
          role="listitem"
          className={'tone-bar' + (item.tone ? ' ' + item.tone : '')}
          aria-label={item.title}
          tabIndex={0}
        >
          <span className="tone-bar-value" aria-hidden="true">
            {item.shown}
          </span>
          <span className="tone-bar-tip" aria-hidden="true">
            {item.tip ?? item.title}
          </span>
          <span className="tone-bar-track">
            <i style={{ height: Math.max(2, (item.value / top) * 100) + '%' }} />
            {item.second !== undefined && (
              <i className="second" style={{ height: Math.max(2, (item.second / top) * 100) + '%' }} />
            )}
          </span>
          <span className="tone-bar-label">{item.label}</span>
        </div>
      ))}
    </div>
  )
  if (!legend) return bars
  return (
    <div className="tone-bars-two">
      {bars}
      <p className="tone-bars-legend">
        <span>{legend[0]}</span>
        <span className="second">{legend[1]}</span>
      </p>
    </div>
  )
}
