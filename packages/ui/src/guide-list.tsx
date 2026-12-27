import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Icon } from './primitives.tsx'

// The parts of a page with a list in a guided setup (GuideDialog with `list`).
export function GuideTools({ children }: { children: ReactNode }) {
  return <div className="guide-tools">{children}</div>
}
// The table, or a sentence where nothing matches, and below it the pages.
export function GuideList({ children, pager }: { children: ReactNode; pager?: ReactNode }) {
  return (
    <div className="guide-list">
      {children}
      {pager}
    </div>
  )
}
// What a row stands for: a mark, a name and one more line.
export function GuidePick({ mark, name, note }: { mark?: ReactNode; name: string; note: ReactNode }) {
  return (
    <span className="guide-pick">
      {mark}
      <span>
        <strong title={name}>{name}</strong>
        <small>{note}</small>
      </span>
    </span>
  )
}
// Something the list has to say, with the button that settles it.
export function GuideNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <p className="guide-note" role="status">
      <Icon name="warning" />
      <span>{children}</span>
      {action}
    </p>
  )
}

// Settings in one line, such as a limit and the way to its details.
export function GuideLine({ children }: { children: ReactNode }) {
  return <div className="guide-line">{children}</div>
}
export function GuideAmounts({ children }: { children: ReactNode }) {
  return <div className="guide-amounts">{children}</div>
}
// A number inside a sentence: "at most [20] € a month".
export function GuideAmount({
  label,
  before,
  unit,
  after,
  invalid = false,
  ...input
}: Omit<ComponentPropsWithRef<'input'>, 'type'> & {
  // The whole sentence for assistive technology.
  label: string
  before: string
  unit?: string
  after?: string
  invalid?: boolean
}) {
  return (
    <label className="guide-amount">
      <span>{before}</span>
      <span className="own">
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          maxLength={10}
          aria-label={label}
          aria-invalid={invalid || undefined}
          {...input}
        />
        {unit && <span aria-hidden="true">{unit}</span>}
      </span>
      {after !== undefined && <span>{after}</span>}
    </label>
  )
}
