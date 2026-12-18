import type { ReactNode } from 'react'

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

// A share from 0 to 100 as a short track, for scores such as difficulty.
export function Meter({ value, className = '' }: { value: number; className?: string }) {
  const share = Math.min(100, Math.max(0, value))
  return (
    <span className={'tone-meter ' + className} aria-hidden="true">
      <i style={{ width: share + '%' }} />
    </span>
  )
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
