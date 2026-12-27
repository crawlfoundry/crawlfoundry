import type { ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

// Plain drawings of a page at a provider, never a screenshot. The numbers are those of the
// instructions. Everything here is hidden from screen readers: the instructions say it in words.
export function Sketch({
  host,
  first,
  children,
}: {
  host: string
  first?: number
  children: ReactNode
}) {
  const address = (
    <>
      <Icon name="globe" />
      <span>{host}</span>
    </>
  )
  return (
    <div className={'guide-sketch' + (first ? '' : ' deep')} aria-hidden="true">
      <div className="sketch-top">
        {first ? (
          <Spot n={first} shape="pill">
            {address}
          </Spot>
        ) : (
          <span className="sketch-pill">{address}</span>
        )}
      </div>
      <div className="sketch-main">
        {children}
        <div className="sketch-rest">
          {[94, 71, 83, 46, 88, 62].map((width) => (
            <u key={width} style={{ width: `${width}%` }} />
          ))}
        </div>
      </div>
    </div>
  )
}
// The place an instruction is about.
function Spot({
  n,
  shape = 'group',
  wrong = false,
  children,
}: {
  n: number
  shape?: 'group' | 'pill' | 'push'
  wrong?: boolean
  children: ReactNode
}) {
  return (
    <span className={`sketch-spot ${shape}${wrong ? ' wrong' : ''}`} data-n={n}>
      <em>{n}</em>
      {children}
    </span>
  )
}
export function SketchHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="sketch-row">
      <strong>{title}</strong>
      {children}
    </div>
  )
}
export function SketchCard({ children }: { children: ReactNode }) {
  return <div className="sketch-card">{children}</div>
}
// The account to sign in with, as every list of accounts shows it.
export function SketchPerson({ n, letter }: { n?: number; letter: string }) {
  const person = (
    <span className="sketch-person">
      <b>{letter}</b>
      <u />
    </span>
  )
  return n ? <Spot n={n}>{person}</Spot> : <SketchCard>{person}</SketchCard>
}
export function SketchEnd({ children }: { children: ReactNode }) {
  return <div className="sketch-row end">{children}</div>
}
// A button that is to be pressed.
export function SketchPush({
  n,
  icon,
  children,
}: {
  n: number
  icon?: SymbolName
  children: ReactNode
}) {
  return (
    <Spot n={n} shape="push">
      {icon && <Icon name={icon} />}
      {children}
    </Spot>
  )
}
export function SketchGroup({ n, children }: { n: number; children: ReactNode }) {
  return <Spot n={n}>{children}</Spot>
}
export function SketchBox({
  label,
  value,
  copy = false,
}: {
  label?: string
  value: string
  copy?: boolean
}) {
  return (
    <span className="sketch-line">
      {label && <small>{label}</small>}
      <span className="sketch-box">
        <span>{value || '\u00a0'}</span>
        {copy && <Icon name="copy" />}
      </span>
    </span>
  )
}
// Boxes to tick, on request in named columns. The missing one stands out.
export function SketchTicks({
  n,
  label,
  items,
  columns,
  missing,
  single = false,
}: {
  n: number
  label?: string
  missing?: string | undefined
  single?: boolean
} & (
  | { items: readonly string[]; columns?: undefined }
  | { items?: undefined; columns: readonly { label: string; items: readonly string[] }[] }
)) {
  const tick = (item: string) => (
    <span key={item} className={'sketch-tick' + (item === missing ? ' missing' : '')}>
      <i>{item !== missing && <Icon name="check" />}</i>
      <span>{item}</span>
    </span>
  )
  const all = items ?? columns.flatMap((column) => column.items)
  return (
    <Spot n={n} wrong={!!missing && all.includes(missing)}>
      {label && <small>{label}</small>}
      <span className={'sketch-ticks' + (single ? ' single' : '')}>
        {items?.map(tick) ??
          columns?.map((column) => (
            <span key={column.label} className="sketch-column">
              <small>{column.label}</small>
              {column.items.map(tick)}
            </span>
          ))}
      </span>
    </Spot>
  )
}
export function SketchOptions({
  n,
  label,
  chosen,
  others,
}: {
  n: number
  label: string
  chosen: string
  others: readonly string[]
}) {
  return (
    <Spot n={n}>
      <small>{label}</small>
      <span className="sketch-options">
        {[chosen, ...others].map((item) => (
          <span key={item} className={item === chosen ? 'on' : undefined}>
            <i />
            {item}
          </span>
        ))}
      </span>
    </Spot>
  )
}
// What we created appears where it stands at the provider.
export function SketchMade({ made, name, kind }: { made: boolean; name: string; kind: string }) {
  return (
    <div className={'sketch-made' + (made ? ' ok' : '')}>
      <strong>{name}</strong>
      <span>{kind}</span>
    </div>
  )
}

// The connection itself: this app, the wire and the provider.
export function LinkPicture({ icon, state }: { icon: SymbolName; state: 'open' | 'ok' | 'late' }) {
  return (
    <div className={'guide-link ' + state} aria-hidden="true">
      <span>
        <span className="brand-mark" />
      </span>
      <span className="guide-wire">
        <i />
        <b>
          <Icon name={state === 'ok' ? 'check' : state === 'late' ? 'clock' : 'plug'} />
        </b>
        <i />
      </span>
      <span>
        <Icon name={icon} />
      </span>
    </div>
  )
}
