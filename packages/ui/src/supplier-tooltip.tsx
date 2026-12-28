import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

// One line of a tip: who measured the value, the value and when.
export type TipRow = {
  name: string
  value: string
  date?: string | undefined
  // A chart class such as `look-blue`, where a colour tells the lines apart.
  look?: string | undefined
}
export type ValueTip = { title: string; rows: TipRow[]; note?: string | undefined }

// The contents alone, for a chart that already places its own tip.
export function TipLines({ title, rows, note }: ValueTip) {
  return (
    <>
      <strong>{title}</strong>
      {rows.length > 0 && (
        <dl>
          {rows.map(({ name, value, date, look }) => (
            <div key={name}>
              <dt>
                {look && <i className={look} />}
                {name}
              </dt>
              <dd>{value}</dd>
              <dd className="sub">{date}</dd>
            </div>
          ))}
        </dl>
      )}
      {note && <span className="sub">{note}</span>}
    </>
  )
}
export const spokenTip = ({ title, rows, note }: ValueTip) =>
  [title, ...rows.map(({ name, value, date }) => [name, value, date].filter(Boolean).join(', ')), note]
    .filter(Boolean)
    .join('. ')

const gap = 8
// A value that names its source on hover, on focus and on tap. `mark` draws the dotted line and
// makes it reachable by keyboard. Without it the value looks as before and only the mouse, a tap
// and assistive technology find the source.
export function SourcedValue({
  tip,
  mark = false,
  quiet = false,
  tile,
  className = '',
  children,
}: {
  tip: ValueTip
  mark?: boolean
  // For the absence of a value.
  quiet?: boolean
  // The value is a button of its own, which keeps its click and takes the focus. A still one is
  // disabled, so the place around it takes the focus instead.
  tile?: 'button' | 'still'
  className?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const host = useRef<HTMLSpanElement>(null)
  const id = useId()
  // The value may lie in a row or a tile that reacts to a click itself.
  useEffect(() => {
    if (!open) return
    const leave = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !host.current?.contains(event.target as Node)
      )
        setOpen(false)
    }
    const close = () => setOpen(false)
    document.addEventListener('keydown', leave)
    document.addEventListener('pointerdown', leave)
    document.addEventListener('focusin', leave)
    addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('keydown', leave)
      document.removeEventListener('pointerdown', leave)
      document.removeEventListener('focusin', leave)
      removeEventListener('scroll', close, true)
    }
  }, [open])
  const touched = useRef(false)
  return (
    <span
      ref={host}
      className={['src-v', mark && 'marked', quiet && 'quiet', tile && 'src-tile', className]
        .filter(Boolean)
        .join(' ')}
      tabIndex={mark || tile === 'still' ? 0 : undefined}
      role={tile === 'still' ? 'group' : undefined}
      aria-label={tile === 'still' ? tip.title : undefined}
      aria-description={tile === 'button' ? undefined : spokenTip(tip)}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && document.activeElement !== host.current) setOpen(false)
      }}
      onPointerDown={(event) => {
        touched.current = event.pointerType !== 'mouse'
      }}
      onClick={(event) => {
        if (!touched.current) return
        touched.current = false
        if (!tile) {
          event.preventDefault()
          event.stopPropagation()
        }
        setOpen(!open)
      }}
      onFocus={(event) => {
        if (!touched.current && event.target.matches(':focus-visible')) setOpen(true)
      }}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && (
        <Tip id={id}>
          <TipLines {...tip} />
        </Tip>
      )}
    </span>
  )
}

// Above everything else, also above an open window, and always inside the visible page.
export function Tip({
  id,
  at,
  x,
  children,
}: {
  id?: string
  // What it belongs to, the place around it if left out. On something wide it stands at x.
  at?: Element
  x?: number
  children: ReactNode
}) {
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const card = box.current
    const place = (at ?? card?.parentElement)?.getBoundingClientRect()
    if (!card || !place) return
    if (!card.matches(':popover-open')) card.showPopover()
    const { width, height } = card.getBoundingClientRect()
    const middle = x !== undefined && place.width > width ? x : place.left + place.width / 2
    const left = Math.min(middle - width / 2, innerWidth - width - gap)
    card.style.left = Math.max(gap, left) + 'px'
    const above = place.top - height - gap
    card.style.top = (above >= gap ? above : place.bottom + gap) + 'px'
  }, [at, x, children])
  return (
    <span ref={box} id={id} role="tooltip" popover="manual" className="monitor-tooltip src-tip">
      {children}
    </span>
  )
}
