import { useId, useState, type ReactNode } from 'react'
import { Button, Icon } from './primitives.tsx'

// The conditions of a table filter: their shape, their words and their inputs.
export type TextOp = 'contains' | 'excludes' | 'starts' | 'exact'
export type FilterField =
  // ops: the offered comparisons in their order, "contains" and "excludes" by default.
  | { id: string; label: string; kind: 'text'; negate?: boolean; ops?: TextOp[] }
  // unit: shown behind both inputs and in the tag ("€"). step: input step.
  | {
      id: string
      label: string
      kind: 'range'
      only?: 'from' | 'to'
      min?: number
      max?: number
      unit?: string
      step?: number
      // Common ranges as chips. missing: the chip for rows without a value.
      presets?: { label: string; from: number | null; to: number | null }[]
      missing?: string
      // Lower edges of the bars and stops of the slider. gap: the smallest
      // difference between two values, so a bar ends right before the next one.
      steps?: readonly number[]
      gap?: number
      // What the figure leaves out, below the inputs.
      note?: string | undefined
    }
  | {
      id: string
      label: string
      kind: 'choice'
      // count: matches of the value under the other filters (facets), when known.
      // note: a second line that explains the option.
      options: { value: string; label: string; count?: number; look?: string; note?: string }[]
      multiple?: boolean
      // Placeholder of the search over a long list of options.
      find?: string
      // Toggle chips with their counts instead of a list of checkboxes.
      chips?: boolean
      // Exactly one option as a card. The one with an empty value stands for no condition.
      single?: boolean
      // What the choice covers, below the options.
      hint?: string
    }
export type FilterValue =
  | { kind: 'text'; op: TextOp; text: string }
  | { kind: 'range'; from: number | null; to: number | null; missing?: boolean }
  | { kind: 'choice'; values: string[] }
export type FilterValues = Record<string, FilterValue>
// The window never scrolls: the caller shows what does not fit on further pages.
// steady: always "most" of them, the conditions around the list give way instead.
export type FilterPages = <T>(part: {
  items: readonly T[]
  most: number
  of?: string
  steady?: boolean
  show: (shown: readonly T[]) => ReactNode
}) => ReactNode
export type TableFilterText = {
  label: string
  quick: string
  filter: string
  apply: string
  // Name of the apply button while the number of matches is known (preview).
  show?: (n: number) => string
  reset: string
  removeAll: string
  remove: (tag: string) => string
  matches: (n: number) => string
  contains: string
  excludes: string
  starts?: string
  exact?: string
  // Label of the button that stands for the tags that do not fit ("+2").
  more?: (n: number) => string
  from: string
  to: string
  // The dialog with one pane per condition.
  clear?: string
  missing?: (n: number) => string
  bar?: (range: string, n: number) => string
  views: string
  viewName: string
  saveView: string
  deleteView: (name: string) => string
  noViews: string
  close: string
  cancel: string
  format: (n: number) => string
}

export const active = (value: FilterValue | undefined) =>
  !!value &&
  (value.kind === 'text'
    ? value.text.trim() !== ''
    : value.kind === 'range'
      ? value.from !== null || value.to !== null || value.missing === true
      : value.values.length > 0)

export const opText = (op: TextOp, text: TableFilterText) =>
  op === 'excludes'
    ? text.excludes
    : op === 'starts'
      ? (text.starts ?? text.contains)
      : op === 'exact'
        ? (text.exact ?? text.contains)
        : text.contains
export function tagText(field: FilterField, value: FilterValue, text: TableFilterText) {
  if (value.kind === 'text') return `${field.label} ${opText(value.op, text)} „${value.text}“`
  if (value.kind === 'range') {
    if (value.missing) return (field.kind === 'range' && field.missing) || field.label
    return `${field.label} ${rangeText(field, value, text)}`
  }
  const labels =
    field.kind === 'choice'
      ? value.values.map((v) => field.options.find((o) => o.value === v)?.label ?? v)
      : value.values
  if (field.kind === 'choice' && field.single) return labels.join(', ')
  return `${field.label}: ${labels.join(', ')}`
}
export function rangeText(
  field: FilterField,
  { from, to }: { from: number | null; to: number | null },
  text: TableFilterText,
) {
  const range =
    from !== null && to !== null
      ? from === to
        ? text.format(from)
        : // A dash between signs would read as a third one.
          text.format(from) + (from < 0 || to < 0 ? ` ${text.to} ` : '–') + text.format(to)
      : from !== null
        ? `≥ ${text.format(from)}`
        : `≤ ${text.format(to ?? 0)}`
  const unit = field.kind === 'range' && field.unit ? ' ' + field.unit : ''
  return range + unit
}

type Part<K extends FilterField['kind']> = {
  field: Extract<FilterField, { kind: K }>
  value: FilterValue | undefined
  set: (value: FilterValue) => void
  text: TableFilterText
}
const textOps: readonly TextOp[] = ['contains', 'excludes', 'starts', 'exact']
const defaultOps: readonly TextOp[] = ['contains', 'excludes']

export function TextField({ field, value, set, text }: Part<'text'>) {
  const current =
    value?.kind === 'text' ? value : { kind: 'text' as const, op: 'contains' as const, text: '' }
  return (
    <fieldset className="table-filter-field text">
      <legend>{field.label}</legend>
      <span className="table-filter-inline">
        {field.negate !== false ? (
          <label className="select">
            <span className="sr">{field.label}</span>
            <select
              value={current.op}
              onChange={(e) => {
                const op = textOps.find((o) => o === e.currentTarget.value)
                set({ ...current, op: op ?? 'contains' })
              }}
            >
              {(field.ops ?? defaultOps).map((op) => (
                <option key={op} value={op}>
                  {opText(op, text)}
                </option>
              ))}
            </select>
            <Icon name="expand" />
          </label>
        ) : (
          <span className="sub">{text.contains}</span>
        )}
        <label className="field text">
          <span className="sr">{field.label}</span>
          <input
            type="text"
            value={current.text}
            maxLength={180}
            onChange={(e) => set({ ...current, text: e.currentTarget.value })}
          />
        </label>
      </span>
    </fieldset>
  )
}

function readNumber(raw: string) {
  const n = Number(raw.replace(',', '.'))
  return raw.trim() === '' || !Number.isFinite(n) ? null : n
}
export function RangeField({ field, value, set, text }: Part<'range'>) {
  const none = { kind: 'range' as const, from: null, to: null, missing: false }
  const current = value?.kind === 'range' ? value : none
  const ends = field.only ? [field.only] : (['from', 'to'] as const)
  return (
    <fieldset className="table-filter-field range">
      <legend>{field.label}</legend>
      {(field.presets || field.missing) && (
        <span className="table-filter-presets">
          {field.presets?.map(({ label, from, to }) => {
            const on = current.from === from && current.to === to
            return (
              <Button
                key={label}
                variant="ghost"
                className="table-preset"
                aria-pressed={on}
                onClick={() => set(on ? none : { kind: 'range', from, to })}
              >
                {label}
              </Button>
            )
          })}
          {field.missing && (
            <Button
              variant="ghost"
              className="table-preset"
              aria-pressed={current.missing === true}
              onClick={() => set(current.missing ? none : { ...none, missing: true })}
            >
              {field.missing}
            </Button>
          )}
        </span>
      )}
      <span className="table-filter-inline">
        {ends.map((end) => (
          <label key={end} className={'field text' + (field.unit ? ' unit' : '')}>
            <span className="sub">{text[end]}</span>
            <input
              type="number"
              inputMode="decimal"
              min={field.min}
              max={field.max}
              step={field.step}
              value={current[end] ?? ''}
              onChange={(e) =>
                set({
                  kind: 'range',
                  from: current.from,
                  to: current.to,
                  [end]: readNumber(e.currentTarget.value),
                })
              }
            />
            {field.unit && (
              <span className="table-filter-unit" aria-hidden="true">
                {field.unit}
              </span>
            )}
          </label>
        ))}
      </span>
      {field.note && <p className="hint">{field.note}</p>}
    </fieldset>
  )
}

function SingleField({ field, value, set }: Omit<Part<'choice'>, 'text'>) {
  const name = useId()
  const chosen = (value?.kind === 'choice' && value.values[0]) || ''
  return (
    <fieldset className="table-filter-field choice">
      <legend>{field.label}</legend>
      <span className="table-filter-cards">
        {field.options.map((option) => (
          <label key={option.value} className="table-choice-card">
            <input
              type="radio"
              name={name}
              checked={chosen === option.value}
              onChange={() => set({ kind: 'choice', values: option.value === '' ? [] : [option.value] })}
            />
            <span>
              <strong>{option.label}</strong>
              {option.note && <small>{option.note}</small>}
            </span>
          </label>
        ))}
      </span>
      {field.hint && <p className="hint">{field.hint}</p>}
    </fieldset>
  )
}

type Many = Part<'choice'> & { pages: FilterPages; steady?: boolean }
export function ChoiceField(part: Many) {
  return part.field.single ? <SingleField {...part} /> : <ManyField {...part} />
}
function ManyField({ field, value, set, text, pages, steady = false }: Many) {
  const [find, setFind] = useState('')
  const chosen = value?.kind === 'choice' ? value.values : []
  const wanted = find.trim().toLowerCase()
  const options = field.options.filter(
    (o) => chosen.includes(o.value) || o.label.toLowerCase().includes(wanted),
  )
  return (
    <fieldset className="table-filter-field choice">
      <legend>{field.label}</legend>
      {field.find && (
        <label className="field text table-filter-find">
          <span className="sr">{field.find}</span>
          <input
            type="text"
            value={find}
            placeholder={field.find}
            onChange={(e) => setFind(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
          />
        </label>
      )}
      {pages({
        items: options,
        most: field.chips ? 12 : steady ? 6 : 8,
        of: wanted,
        steady,
        show: (shown) => (
          <span className={'table-filter-choices' + (field.chips ? ' chips' : '')}>
            {shown.map((option) => (
              <label
                key={option.value}
                className={
                  (field.chips ? 'table-choice-chip' : 'check-control table-choice') +
                  (option.look ? ' ' + option.look : '')
                }
              >
                <input
                  type="checkbox"
                  checked={chosen.includes(option.value)}
                  onChange={(e) => {
                    const on = e.currentTarget.checked
                    set({
                      kind: 'choice',
                      values: on
                        ? field.multiple === false
                          ? [option.value]
                          : [...chosen, option.value]
                        : chosen.filter((v) => v !== option.value),
                    })
                  }}
                />
                <span>{option.label}</span>
                {option.count !== undefined && (
                  <b className="table-choice-count">{text.format(option.count)}</b>
                )}
              </label>
            ))}
          </span>
        ),
      })}
    </fieldset>
  )
}
