import { useState, type ReactNode } from 'react'
import { Button, Dialog, Icon, type Tone } from './index.tsx'

export type FilterField =
  | { id: string; label: string; kind: 'text'; negate?: boolean }
  | { id: string; label: string; kind: 'range'; min?: number; max?: number }
  | {
      id: string
      label: string
      kind: 'choice'
      // count: matches of the value under the other filters (facets), when known.
      options: { value: string; label: string; count?: number }[]
      multiple?: boolean
    }
export type FilterValue =
  | { kind: 'text'; op: 'contains' | 'excludes'; text: string }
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

function tagText(field: FilterField, value: FilterValue, text: TableFilterText) {
  if (value.kind === 'text')
    return `${field.label} ${value.op === 'excludes' ? text.excludes : text.contains} „${value.text}“`
  if (value.kind === 'range') {
    const { from, to } = value
    const range =
      from !== null && to !== null
        ? `${text.format(from)}–${text.format(to)}`
        : from !== null
          ? `≥ ${text.format(from)}`
          : `≤ ${text.format(to ?? 0)}`
    return `${field.label} ${range}`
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
      {shown.length > 0 && (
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
  close,
  apply,
}: {
  fields: FilterField[]
  values: FilterValues
  text: TableFilterText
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
        className="table-filter-form"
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
              <fieldset key={field.id} className="table-filter-field">
                <legend>{field.label}</legend>
                <span className="table-filter-inline">
                  {field.negate !== false ? (
                    <label className="select">
                      <span className="sr">{field.label}</span>
                      <select
                        value={current.op}
                        onChange={(e) =>
                          set(field.id, {
                            ...current,
                            op: e.currentTarget.value === 'excludes' ? 'excludes' : 'contains',
                          })
                        }
                      >
                        <option value="contains">{text.contains}</option>
                        <option value="excludes">{text.excludes}</option>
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
              <fieldset key={field.id} className="table-filter-field">
                <legend>{field.label}</legend>
                <span className="table-filter-inline">
                  {(['from', 'to'] as const).map((end) => (
                    <label key={end} className="field text">
                      <span className="sub">{text[end]}</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min={field.min}
                        max={field.max}
                        value={current[end] ?? ''}
                        onChange={(e) =>
                          set(field.id, { ...current, [end]: number(e.currentTarget.value) })
                        }
                      />
                    </label>
                  ))}
                </span>
              </fieldset>
            )
          }
          const chosen = value?.kind === 'choice' ? value.values : []
          return (
            <fieldset key={field.id} className="table-filter-field">
              <legend>{field.label}</legend>
              <span className="table-filter-choices">
                {field.options.map((option) => (
                  <label key={option.value} className="check-control table-choice">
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
