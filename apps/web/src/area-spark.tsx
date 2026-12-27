// A small line over the last measurements. Gaps interrupt it.
export function Spark({
  values,
  label: name,
  read,
  floor,
  ceiling,
  reverse = false,
}: {
  values: readonly (number | null)[]
  label: string
  // Every value in words, for people who cannot see the line.
  read?: (value: number) => string
  floor?: number
  ceiling?: number
  // Positions: a smaller number stands higher.
  reverse?: boolean
}) {
  const known = values.flatMap((value) => value ?? [])
  if (known.length < 2) return null
  const steps = read && values.map((value) => (value === null ? '–' : read(value))).join(' → ')
  const label = steps ? name + ': ' + steps : name
  const low = floor ?? Math.min(...known)
  const high = ceiling ?? Math.max(...known)
  const x = (i: number) => 3 + (78 * i) / (values.length - 1)
  const y = (value: number) => {
    const share = high === low ? 0.5 : (value - low) / (high - low)
    return 4 + 22 * (reverse ? share : 1 - share)
  }
  let draw = false
  const path = values
    .map((value, i) => {
      if (value === null) {
        draw = false
        return ''
      }
      const to = (draw ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(value).toFixed(1)
      draw = true
      return to
    })
    .join('')
  const last = values.findLastIndex((value) => value !== null)
  return (
    <svg className="lr-spark" viewBox="0 0 84 30" role="img" aria-label={label}>
      <title>{label}</title>
      <path d={path} />
      <circle cx={x(last)} cy={y(values[last] ?? low)} r="2.6" />
    </svg>
  )
}
