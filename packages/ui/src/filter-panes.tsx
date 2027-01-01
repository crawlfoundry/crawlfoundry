import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Dialog } from './dialog.tsx'
import {
  active,
  ChoiceField,
  opText,
  RangeField,
  rangeText,
  TextField,
  type FilterField,
  type FilterPages,
  type FilterValue,
  type FilterValues,
  type TableFilterText,
} from './filter-fields.tsx'
import { Button, Icon } from './primitives.tsx'

export type PanePreview = {
  // Matches of the unsaved choice.
  total: number | undefined
  // The distribution of the open range under the other conditions, one count per step.
  spread: { id: string; counts: readonly number[]; missing: number } | undefined
  // Every change of the choice with the open condition, undefined when the dialog closes.
  watch: (choice: { values: FilterValues; id: string } | undefined) => void
}

// What a condition is set to, in the list beside the panes.
function summary(field: FilterField, value: FilterValue | undefined, text: TableFilterText) {
  if (!value || !active(value)) return ''
  if (value.kind === 'text') return `${opText(value.op, text)} ${value.text}`
  if (value.kind === 'range') {
    if (field.kind !== 'range') return ''
    if (value.missing) return field.missing ?? ''
    return (
      field.presets?.find((p) => p.from === value.from && p.to === value.to)?.label ??
      rangeText(field, value, text)
    )
  }
  const [first = '', ...more] = value.values.map(
    (v) => (field.kind === 'choice' && field.options.find((o) => o.value === v)?.label) || v,
  )
  return first + (more.length ? ` +${more.length}` : '')
}

// A filter dialog in two parts: every condition with its value on the left, the
// open one on the right.
export function PanesDialog({
  fields,
  values,
  text,
  preview,
  pages,
  close,
  apply,
}: {
  fields: FilterField[]
  values: FilterValues
  text: TableFilterText
  preview: PanePreview
  pages: FilterPages
  close: () => void
  apply: (values: FilterValues) => void
}) {
  const [draft, setDraft] = useState<FilterValues>(values)
  const [at, setAt] = useState(() => (fields.find((f) => active(values[f.id])) ?? fields[0])?.id ?? '')
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const { watch, total, spread } = preview
  const key = JSON.stringify(Object.fromEntries(Object.entries(draft).filter(([, v]) => active(v))))
  const overflow = fields.find((f) => {
    const v = draft[f.id]
    if (f.kind !== 'range' || f.max === undefined || v?.kind !== 'range') return false
    return (v.from !== null && v.from > f.max) || (v.to !== null && v.to > f.max)
  })?.id
  useEffect(() => {
    watch(overflow ? undefined : { values: JSON.parse(key) as FilterValues, id: at })
  }, [watch, key, at, overflow])
  useEffect(() => () => watch(undefined), [watch])
  const field = fields.find((f) => f.id === at)
  if (!field) return null
  const value = draft[field.id]
  const part = { value, text, set: (next: FilterValue) => setDraft({ ...draft, [field.id]: next }) }
  function move(event: KeyboardEvent) {
    const now = fields.findIndex((f) => f.id === at)
    const next = {
      ArrowDown: now + 1,
      ArrowRight: now + 1,
      ArrowUp: now - 1,
      ArrowLeft: now - 1,
      Home: 0,
      End: fields.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const target = (next + fields.length) % fields.length
    setAt(fields[target]!.id)
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus()
  }
  return (
    <Dialog title={text.filter} close={close} closeLabel={text.close} dismissible>
      <form
        className="filter-panes"
        onSubmit={(e) => {
          e.preventDefault()
          if (overflow) return setAt(overflow)
          apply(JSON.parse(key) as FilterValues)
        }}
      >
        {/* On phones the list has no room beside the pane. */}
        <label className="select filter-pick">
          <span className="sr">{text.filter}</span>
          <select value={at} onChange={(e) => setAt(e.currentTarget.value)}>
            {fields.map((f) => (
              <option key={f.id} value={f.id}>
                {[f.label, summary(f, draft[f.id], text)].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
          <Icon name="expand" />
        </label>
        <div
          ref={list}
          className="filter-list"
          role="tablist"
          aria-orientation="vertical"
          aria-label={text.filter}
          onKeyDown={move}
        >
          {fields.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              id={id + f.id}
              aria-selected={f.id === at}
              aria-controls={id}
              tabIndex={f.id === at ? 0 : -1}
              onClick={() => setAt(f.id)}
            >
              <span>{f.label}</span>
              <b>{summary(f, draft[f.id], text)}</b>
            </button>
          ))}
        </div>
        <div
          key={field.id}
          className="filter-pane"
          role="tabpanel"
          id={id}
          aria-labelledby={id + field.id}
        >
          <div className="filter-pane-head">
            <h3>{field.label}</h3>
            {active(value) && (
              <Button
                variant="link"
                onClick={() =>
                  setDraft(Object.fromEntries(Object.entries(draft).filter(([k]) => k !== field.id)))
                }
              >
                {text.clear}
              </Button>
            )}
          </div>
          {field.kind === 'range' && field.steps && (
            <Distribution
              field={field}
              steps={field.steps}
              spread={spread?.id === field.id ? spread : undefined}
              {...part}
            />
          )}
          {field.kind === 'range' && <RangeField field={field} {...part} />}
          {field.kind === 'choice' && <ChoiceField field={field} pages={pages} {...part} />}
          {field.kind === 'text' && <TextField field={field} {...part} />}
        </div>
        <div className="actions end">
          <Button onClick={() => setDraft({})}>{text.reset}</Button>
          <Button variant="primary" type="submit">
            {total !== undefined && text.show ? text.show(total) : text.apply}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

// Bars per step with a handle for each bound. The handles stop at the edges of
// the bars, exact values go into the inputs below.
function Distribution({
  field,
  steps,
  spread,
  value,
  set,
  text,
}: {
  field: Extract<FilterField, { kind: 'range' }>
  steps: readonly number[]
  spread: PanePreview['spread']
  value: FilterValue | undefined
  set: (value: FilterValue) => void
  text: TableFilterText
}) {
  const size = steps.length
  const gap = field.gap ?? 1
  const { from, to, missing } =
    value?.kind === 'range' ? value : { from: null, to: null, missing: false }
  // The bar a bound falls into, for typed values too.
  const low =
    from === null
      ? 0
      : Math.max(
          0,
          steps.findLastIndex((s) => s <= from),
        )
  const above = to === null ? -1 : steps.findIndex((s, i) => i > 0 && s - gap >= to)
  const high = Math.max(low + 1, above === -1 ? size : above)
  const top = Math.max(1, ...(spread?.counts ?? []))
  const unit = field.unit ? ' ' + field.unit : ''
  const end = field.max === undefined ? text.format(steps.at(-1)!) + '+' : text.format(field.max)
  const name = (i: number) =>
    rangeText(field, { from: steps[i]!, to: i + 1 < size ? steps[i + 1]! - gap : null }, text)
  const pick = (a: number, b: number) =>
    set({ kind: 'range', from: a <= 0 ? null : steps[a]!, to: b >= size ? null : steps[b]! - gap })
  return (
    <div className={'filter-spread' + (missing ? ' off' : '')}>
      <div className={'filter-bars' + (spread ? '' : ' wait')} aria-hidden="true">
        {steps.map((_, i) => {
          const n = spread?.counts[i] ?? 0
          return (
            <span
              key={i}
              className={!missing && i >= low && i < high ? 'in' : undefined}
              title={spread && text.bar?.(name(i), n)}
              onClick={() => pick(i, i + 1)}
            >
              {/* The root keeps small counts visible beside large ones. */}
              <i style={{ height: n ? `${Math.max(4, Math.sqrt(n / top) * 100)}%` : '2px' }} />
            </span>
          )
        })}
      </div>
      <div className="filter-slider">
        <i
          style={{
            insetInlineStart: `${(low / size) * 100}%`,
            insetInlineEnd: `${100 - (high / size) * 100}%`,
          }}
        />
        <input
          type="range"
          min={0}
          max={size}
          value={low}
          aria-label={`${field.label} ${text.from}`}
          aria-valuetext={text.format(from ?? steps[0]!) + unit}
          onChange={(e) => pick(Math.min(Number(e.currentTarget.value), high - 1), high)}
        />
        <input
          type="range"
          min={0}
          max={size}
          value={high}
          aria-label={`${field.label} ${text.to}`}
          aria-valuetext={(to === null ? end : text.format(to)) + unit}
          onChange={(e) => pick(low, Math.max(Number(e.currentTarget.value), low + 1))}
        />
      </div>
      <div className="filter-ends">
        <span>{text.format(steps[0]!) + unit}</span>
        {!!spread?.missing && !field.missing && <span>{text.missing?.(spread.missing)}</span>}
        <span>{end + unit}</span>
      </div>
    </div>
  )
}
