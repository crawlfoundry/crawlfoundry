import { useState, type ReactNode } from 'react'
import { Dialog } from './dialog.tsx'
import { Button, Icon, type Tone } from './primitives.tsx'

export type TextOp = 'contains' | 'excludes' | 'starts' | 'exact'
export type FilterField =
  // ops: the offered comparisons in their order, "contains" and "excludes" by default.
  | { id: string; label: string; kind: 'text'; negate?: boolean; ops?: TextOp[] }
  // unit: shown behind both inputs and in the tag ("€"). step: input step.
  | {
      id: string
      label: string
      kind: 'range'
      min?: number
      max?: number
      unit?: string
      step?: number
    }
  | {
      id: string
      label: string
      kind: 'choice'
      // count: matches of the value under the other filters (facets), when known.
      options: { value: string; label: string; count?: number }[]
      multiple?: boolean
      // Toggle chips with their counts instead of a list of checkboxes.
      chips?: boolean
    }
export type FilterValue =
  | { kind: 'text'; op: TextOp; text: string }
  | { kind: 'range'; from: number | null; to: number | null }
  | { kind: 'choice'; values: string[] }
export type FilterValues = Record<string, FilterValue>
export type QuickFilter = { id: string; label: string; count?: number | undefined; tone?: Tone }
export type SavedFilterView = { id: string; name: string }
export type TableFilterText = {
  label: string
  quick: string
  filter: string
  apply: string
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
  views: string
  viewName: string
  saveView: string
  deleteView: (name: string) => string
  noViews: string
  close: string
  cancel: string
  format: (n: number) => string
}

const active = (value: FilterValue | undefined) =>
  !!value &&
  (value.kind === 'text'
    ? value.text.trim() !== ''
    : value.kind === 'range'
      ? value.from !== null || value.to !== null
      : value.values.length > 0)

const opText = (op: TextOp, text: TableFilterText) =>
  op === 'excludes'
    ? text.excludes
    : op === 'starts'
      ? (text.starts ?? text.contains)
      : op === 'exact'
        ? (text.exact ?? text.contains)
        : text.contains
function tagText(field: FilterField, value: FilterValue, text: TableFilterText) {
  if (value.kind === 'text') return `${field.label} ${opText(value.op, text)} „${value.text}“`
  if (value.kind === 'range') {
    const { from, to } = value
    const range =
      from !== null && to !== null
        ? `${text.format(from)}–${text.format(to)}`
        : from !== null
          ? `≥ ${text.format(from)}`
          : `≤ ${text.format(to ?? 0)}`
    const unit = field.kind === 'range' && field.unit ? ' ' + field.unit : ''
    return `${field.label} ${range}${unit}`
  }
  const labels =
    field.kind === 'choice'
      ? value.values.map((v) => field.options.find((o) => o.value === v)?.label ?? v)
      : value.values
  return `${field.label}: ${labels.join(', ')}`
}

// The filter row of a long table: quick filters, a "Filter" button with one
// condition per column in a dialog, removable tags of the active conditions with
// the number of matches and saved views. The caller owns the values (address)
// and applies them on the server.
export function TableFilters({
  lead,
  end,
  quick,
  quickValue,
  quickChange,
  fields,
  values,
  change,
  total,
  views,
  text,
  compact = false,
  inlineTags = 0,
  wide = false,
}: {
  lead?: ReactNode
  end?: ReactNode
  quick: QuickFilter[]
  quickValue: string
  quickChange: (id: string) => void
  fields: FilterField[]
  values: FilterValues
  change: (values: FilterValues) => void
  total?: number | undefined
  views?: {
    items: SavedFilterView[]
    apply: (id: string) => void
    save: (name: string) => void
    remove: (id: string) => void
  }
  text: TableFilterText
  // One tight row: saved views as an icon, labels fold away when space runs out.
  compact?: boolean
  // This many active conditions stand as removable tags inside the one tool
  // row, the rest behind a "+n" button that opens the dialog. No second row.
  inlineTags?: number
  // The dialog lays its conditions out in two columns.
  wide?: boolean
}) {
  const [open, setOpen] = useState<'filter' | 'views'>()
  const shown = fields.filter((f) => active(values[f.id]))
  const without = (id: string) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => key !== id))
  return (
    <div className={'table-filters' + (compact ? ' compact' : '')}>
      <div className="table-filter-row" role="group" aria-label={text.label}>
        {lead}
        <span className="table-quick" role="group" aria-label={text.quick}>
          {quick.map((q) => (
            <Button
              key={q.id}
              variant="ghost"
              className={'table-chip' + (q.tone ? ' ' + q.tone : '')}
              aria-pressed={q.id === quickValue}
              onClick={() => quickChange(q.id)}
            >
              {q.tone && <i className="table-chip-dot" aria-hidden="true" />}
              {q.label}
              {q.count !== undefined && <b>{text.format(q.count)}</b>}
            </Button>
          ))}
        </span>
        {inlineTags > 0 && shown.length > 0 && (
          <span className="table-tags inline" role="group" aria-label={text.filter}>
            {shown.slice(0, inlineTags).map((field) => {
              const label = tagText(field, values[field.id]!, text)
              return (
                <span className="table-tag" key={field.id} title={label}>
                  <bdi>{label}</bdi>
                  <Button
                    variant="ghost"
                    icon="close"
                    aria-label={text.remove(label)}
                    title={text.remove(label)}
                    onClick={() => change(without(field.id))}
                  />
                </span>
              )
            })}
            {shown.length > inlineTags && (
              <Button
                variant="ghost"
                className="table-tag-more"
                aria-haspopup="dialog"
                aria-label={text.more?.(shown.length - inlineTags)}
                title={text.more?.(shown.length - inlineTags)}
                onClick={() => setOpen('filter')}
              >
                +{shown.length - inlineTags}
              </Button>
            )}
          </span>
        )}
        <span className="table-filter-end">
          <Button
            icon="filter"
            aria-haspopup="dialog"
            title={compact ? text.filter : undefined}
            onClick={() => setOpen('filter')}
          >
            {compact ? <span className="table-filter-label">{text.filter}</span> : text.filter}
            {shown.length > 0 && <b className="table-count">{shown.length}</b>}
          </Button>
          {views && (
            <Button
              icon="bookmark"
              aria-haspopup="dialog"
              className={compact ? 'icon-only' : undefined}
              aria-label={compact ? text.views : undefined}
              title={compact ? text.views : undefined}
              onClick={() => setOpen('views')}
            >
              {!compact && text.views}
            </Button>
          )}
          {end}
        </span>
      </div>
      {inlineTags === 0 && shown.length > 0 && (
        <div className="table-tags" role="group" aria-label={text.filter}>
          {shown.map((field) => {
            const label = tagText(field, values[field.id]!, text)
            return (
              <span className="table-tag" key={field.id}>
                <bdi>{label}</bdi>
                <Button
                  variant="ghost"
                  icon="close"
                  aria-label={text.remove(label)}
                  title={text.remove(label)}
                  onClick={() => change(without(field.id))}
                />
              </span>
            )
          })}
          {total !== undefined && <span className="table-matches">{text.matches(total)}</span>}
          <Button variant="link" onClick={() => change({})}>
            {text.removeAll}
          </Button>
        </div>
      )}
      {open === 'filter' && (
        <FilterDialog
          fields={fields}
          values={values}
          text={text}
          wide={wide}
          close={() => setOpen(undefined)}
          apply={(next) => {
            setOpen(undefined)
            change(next)
          }}
        />
      )}
      {open === 'views' && views && (
        <ViewsDialog views={views} text={text} close={() => setOpen(undefined)} />
      )}
    </div>
  )
}

function FilterDialog({
  fields,
  values,
  text,
  wide,
  close,
  apply,
}: {
  fields: FilterField[]
  values: FilterValues
  text: TableFilterText
  wide: boolean
  close: () => void
  apply: (values: FilterValues) => void
}) {
  const [draft, setDraft] = useState<FilterValues>(values)
  const set = (id: string, value: FilterValue) => setDraft({ ...draft, [id]: value })
  const number = (raw: string) => {
    const n = Number(raw.replace(',', '.'))
    return raw.trim() === '' || !Number.isFinite(n) ? null : n
  }
  return (
    <Dialog title={text.filter} close={close} closeLabel={text.close} dismissible>
      <form
        className={'table-filter-form' + (wide ? ' wide' : '')}
        onSubmit={(e) => {
          e.preventDefault()
          apply(Object.fromEntries(Object.entries(draft).filter(([, v]) => active(v))))
        }}
      >
        {fields.map((field) => {
          const value = draft[field.id]
          if (field.kind === 'text') {
            const current =
              value?.kind === 'text'
                ? value
                : { kind: 'text' as const, op: 'contains' as const, text: '' }
            return (
              <fieldset key={field.id} className="table-filter-field text">
                <legend>{field.label}</legend>
                <span className="table-filter-inline">
                  {field.negate !== false ? (
                    <label className="select">
                      <span className="sr">{field.label}</span>
                      <select
                        value={current.op}
                        onChange={(e) => {
                          const op = textOps.find((o) => o === e.currentTarget.value)
                          set(field.id, { ...current, op: op ?? 'contains' })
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
                      onChange={(e) => set(field.id, { ...current, text: e.currentTarget.value })}
                    />
                  </label>
                </span>
              </fieldset>
            )
          }
          if (field.kind === 'range') {
            const current =
              value?.kind === 'range' ? value : { kind: 'range' as const, from: null, to: null }
            return (
              <fieldset key={field.id} className="table-filter-field range">
                <legend>{field.label}</legend>
                <span className="table-filter-inline">
                  {(['from', 'to'] as const).map((end) => (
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
                          set(field.id, { ...current, [end]: number(e.currentTarget.value) })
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
              </fieldset>
            )
          }
          const chosen = value?.kind === 'choice' ? value.values : []
          return (
            <fieldset key={field.id} className="table-filter-field choice">
              <legend>{field.label}</legend>
              <span className={'table-filter-choices' + (field.chips ? ' chips' : '')}>
                {field.options.map((option) => (
                  <label
                    key={option.value}
                    className={field.chips ? 'table-choice-chip' : 'check-control table-choice'}
                  >
                    <input
                      type="checkbox"
                      checked={chosen.includes(option.value)}
                      onChange={(e) => {
                        const on = e.currentTarget.checked
                        set(field.id, {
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
            </fieldset>
          )
        })}
        <div className="actions end">
          <Button onClick={() => setDraft({})}>{text.reset}</Button>
          <Button variant="primary" type="submit">
            {text.apply}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

const textOps: readonly TextOp[] = ['contains', 'excludes', 'starts', 'exact']
const defaultOps: readonly TextOp[] = ['contains', 'excludes']

function ViewsDialog({
  views,
  text,
  close,
}: {
  views: NonNullable<Parameters<typeof TableFilters>[0]['views']>
  text: TableFilterText
  close: () => void
}) {
  const [name, setName] = useState('')
  return (
    <Dialog title={text.views} close={close} closeLabel={text.close} dismissible>
      <div className="stack">
        {views.items.length ? (
          <ul className="table-views">
            {views.items.map((view) => (
              <li key={view.id}>
                <Button
                  variant="link"
                  onClick={() => {
                    views.apply(view.id)
                    close()
                  }}
                >
                  <bdi>{view.name}</bdi>
                </Button>
                <Button
                  variant="ghost"
                  icon="trash"
                  className="icon-only"
                  aria-label={text.deleteView(view.name)}
                  title={text.deleteView(view.name)}
                  onClick={() => views.remove(view.id)}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="sub">{text.noViews}</p>
        )}
        <form
          className="table-filter-inline"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            views.save(name.trim())
            setName('')
          }}
        >
          <label className="field text">
            <span className="sr">{text.viewName}</span>
            <input
              type="text"
              value={name}
              maxLength={60}
              placeholder={text.viewName}
              onChange={(e) => setName(e.currentTarget.value)}
            />
          </label>
          <Button type="submit" icon="bookmark" disabled={!name.trim()}>
            {text.saveView}
          </Button>
        </form>
      </div>
    </Dialog>
  )
}
