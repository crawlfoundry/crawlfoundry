import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

// How the content area draws a score. The band names the colour, a missing value stays hatched.
export type ScoreBand = 'good' | 'warn' | 'bad' | 'none'
const colors: Record<ScoreBand, string> = {
  good: 'var(--viz-good)',
  warn: 'var(--viz-warn)',
  bad: 'var(--viz-bad)',
  none: 'var(--viz-unknown)',
}
const vars = (values: Record<`--${string}`, string | number>) => values as CSSProperties

export type ScoreShare = {
  id: string
  name: string
  weight: number
  value: number | null
  band: ScoreBand
}
// Every part as a bar: as wide as its weight, as high as its points. With names below the wide ones.
export function ScorePrint({ parts, big = false }: { parts: ScoreShare[]; big?: boolean }) {
  return (
    <>
      <span className={'cx-print' + (big ? ' big' : '')} aria-hidden="true">
        {parts.map(({ id, weight, value, band }) => (
          <i
            key={id}
            className={value === null ? 'none' : undefined}
            style={vars({ '--w': weight, ...(value !== null && { '--v': value, '--c': colors[band] }) })}
          />
        ))}
      </span>
      {big && (
        <span className="names" aria-hidden="true">
          {parts.map(({ id, name, weight }) => (
            <span key={id} style={vars({ '--w': weight })}>
              {weight > 20 ? name : ''}
            </span>
          ))}
        </span>
      )}
    </>
  )
}

// Three quarters of a circle. `to`: what the chosen steps make possible.
export function ScoreRing({
  value,
  band,
  to,
  size,
  width,
  word,
  label,
}: {
  value: number | null
  band: ScoreBand
  to?: number | undefined
  size: number
  width: number
  word?: string | undefined
  label: string
}) {
  const radius = (size - width) / 2 - 1
  const [low, high] = [size / 2 - radius * Math.SQRT1_2, size / 2 + radius * Math.SQRT1_2]
  const length = 1.5 * Math.PI * radius
  const arc = (from: number, till: number, stroke: string, look?: string) => (
    <path
      className={look}
      d={`M ${low} ${high} A ${radius} ${radius} 0 1 1 ${high} ${high}`}
      fill="none"
      style={{ stroke }}
      strokeWidth={width}
      strokeDasharray={`${((till - from) / 100) * length} ${length * 2}`}
      strokeDashoffset={(-from / 100) * length}
    />
  )
  return (
    <div className="cx-ring" style={vars({ '--size': size + 'px' })} role="img" aria-label={label}>
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        {arc(0, 100, 'var(--viz-neutral-soft)')}
        {value !== null && to !== undefined && to > value && arc(value, to, colors.good, 'more')}
        {value !== null && arc(0, value, colors[band])}
      </svg>
      <div>
        <b className={'c-' + band}>{value ?? '–'}</b>
        {word && <small>{word}</small>}
      </div>
    </div>
  )
}

// The filled area is the score: each part as wide as its weight and as high as its points.
export function ScoreArea({
  label,
  parts,
  pressed,
  pick,
}: {
  label: string
  parts: (ScoreShare & { to: number | null; tip: string })[]
  pressed: string
  pick: (id: string) => void
}) {
  return (
    <div
      className="cx-area"
      style={vars({ '--cols': parts.map(({ weight }) => `minmax(0,${weight}fr)`).join(' ') })}
      role="group"
      aria-label={label}
    >
      <div className="axis" aria-hidden="true">
        {[25, 50, 75, 100].map((at) => (
          <span key={at} style={vars({ '--at': at })} data-n={at} />
        ))}
      </div>
      {parts.map(({ id, name, value, band, to, tip }) => (
        <button
          key={id}
          type="button"
          className="cx-part"
          aria-pressed={id === pressed}
          title={tip}
          style={vars({ '--v': value ?? 0, '--to': to ?? 0, '--c': colors[band] })}
          onClick={() => pick(id)}
        >
          <span className="col">
            <span className="track">
              <span className={value === null ? 'gapped' : 'fill'} />
              {value !== null && to !== null && to > value && <span className="more" />}
            </span>
            <span className="val">{value ?? '–'}</span>
          </span>
          <span className="nm">{name}</span>
        </button>
      ))}
    </div>
  )
}

// Each part before and now on one line.
export function ScoreSlope({
  parts,
}: {
  parts: { id: string; name: string; was: number | null; now: number | null; band: ScoreBand }[]
}) {
  return (
    <div className="cx-slope">
      {parts.map(({ id, name, was, now, band }) => {
        const known = was !== null && now !== null
        const [from, to] = known ? [Math.min(was, now), Math.max(was, now)] : [0, 0]
        return (
          <div key={id}>
            <span>{name}</span>
            <span className="rail" style={vars({ '--a': from, '--b': to })} aria-hidden="true">
              <u className={known && was > now ? 'down' : undefined} />
              {was !== null && <i className="old" style={vars({ '--x': was })} />}
              {now !== null && <i style={vars({ '--x': now, '--c': colors[band] })} />}
            </span>
            <span className="v">
              {was !== now && <span className="sub">{was ?? '–'} → </span>}
              <b className={'c-' + band}>{now ?? '–'}</b>
            </span>
          </div>
        )
      })}
    </div>
  )
}

// How many pages reach which band, as bars without words. The tip around it names them.
export function BandBars({ bands }: { bands: readonly { band: ScoreBand; count: number }[] }) {
  const most = Math.max(1, ...bands.map(({ count }) => count))
  return bands.map(({ band, count }) => (
    <i key={band} style={vars({ '--v': (100 * count) / most, '--c': colors[band] })} />
  ))
}

// One filter with its number and what it could bring. The line on top compares it with the others.
export function ReasonTile({
  tone,
  icon,
  name,
  value,
  gain,
  share,
  on,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'name'> & {
  tone: string
  icon: SymbolName
  name: string
  value: ReactNode
  gain: ReactNode
  // From 0 to 100. Without a share the line is left out.
  share: number
  on: boolean
}) {
  return (
    <button
      type="button"
      className={'cx-tone-' + tone}
      aria-pressed={on}
      style={vars({ '--x': share })}
      {...props}
    >
      <i hidden={!share} />
      <span className="nm">
        <Icon name={icon} />
        {name}
      </span>
      <span className="big">{value}</span>
      <span className="gain">{gain}</span>
    </button>
  )
}

// A line that is not there yet, inside a dimmed preview.
export function GhostLine({ width }: { width: number }) {
  return <span className="cx-bone" style={vars({ '--w': width + '%' })} />
}

// One step of a list to choose from, with the points it brings.
export function StepChoice({
  on,
  change,
  title,
  note,
  points,
  tip,
}: {
  on: boolean
  change: (on: boolean) => void
  title: string
  note: string
  points: string
  tip: string
}) {
  return (
    <li data-off={on ? undefined : true}>
      <label>
        <input type="checkbox" checked={on} onChange={(event) => change(event.currentTarget.checked)} />
        <span>
          <b>{title}</b>
          <small>{note}</small>
        </span>
        <span className="pts" title={tip}>
          {points}
        </span>
      </label>
    </li>
  )
}
