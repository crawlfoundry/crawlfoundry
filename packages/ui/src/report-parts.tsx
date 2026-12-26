import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { Icon } from './primitives.tsx'

// Customer report building blocks (docs/reports.md). Brand colors arrive as CSS variables,
// so the report styles stay in reports.css.
export type BrandVars = Partial<Record<'--rp-primary' | '--rp-accent' | '--rp-accent-text', string>>

export function BrandFrame({
  element = 'div',
  className,
  vars,
  label,
  lang,
  children,
}: {
  element?: 'div' | 'article'
  className: string
  vars?: BrandVars | undefined
  label?: string | undefined
  lang?: string | undefined
  children: ReactNode
}) {
  const Tag = element
  return (
    <Tag className={className} style={vars as CSSProperties | undefined} aria-label={label} lang={lang}>
      {children}
    </Tag>
  )
}

export function ColorField({
  label,
  value,
  change,
  children,
}: {
  label: string
  value: string
  change: (value: string) => void
  children?: ReactNode
}) {
  return (
    <label className="rs-color">
      <span>{label}</span>
      <input type="color" value={value} onChange={(e) => change(e.currentTarget.value)} />
      <code>{value}</code>
      {children}
    </label>
  )
}

export function ReadonlyField({ label, value }: { label: string; value: string }) {
  return (
    <input
      className="rs-link"
      readOnly
      value={value}
      aria-label={label}
      onFocus={(e) => e.currentTarget.select()}
    />
  )
}

// Chips with a remove button and one free text input, such as e-mail recipients.
export function ChipInput({
  items,
  removeLabel,
  remove,
  label,
  value,
  change,
  commit,
  open,
  listId,
  type = 'email',
  keepOne = false,
  children,
}: {
  items: string[]
  removeLabel: (item: string) => string
  remove: (item: string) => void
  label: string
  value: string
  change: (value: string) => void
  // Adds the typed value. Backspace in an empty input removes the last chip.
  commit: () => void
  open: boolean
  listId?: string
  type?: 'email' | 'text'
  // The last chip cannot be removed.
  keepOne?: boolean
  children?: ReactNode
}) {
  const fixed = keepOne && items.length < 2
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      e.preventDefault()
      commit()
    }
    const last = items.at(-1)
    if (e.key === 'Backspace' && !value && last !== undefined && !fixed) remove(last)
  }
  return (
    <div className="rs-recipients">
      {items.map((item) => (
        <span key={item} className="rs-chip">
          {item}
          {!fixed && (
            <button type="button" aria-label={removeLabel(item)} onClick={() => remove(item)}>
              <Icon name="close" />
            </button>
          )}
        </span>
      ))}
      {open && (
        <input
          type={type}
          maxLength={type === 'text' ? 120 : undefined}
          list={listId}
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(e) => change(e.currentTarget.value)}
          onBlur={commit}
          onKeyDown={key}
        />
      )}
      {children}
    </div>
  )
}

export function FillBar({ ratio }: { ratio: number }) {
  return (
    <span className="rp-bar-track" aria-hidden="true">
      <span style={{ width: Math.max(0, Math.min(1, ratio)) * 100 + '%' }} />
    </span>
  )
}
