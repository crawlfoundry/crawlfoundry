import { useState, type ReactNode } from 'react'
import { Dialog } from './dialog.tsx'
import {
  active,
  ChoiceField,
  RangeField,
  tagText,
  TextField,
  type FilterField,
  type FilterPages,
  type FilterValue,
  type FilterValues,
  type TableFilterText,
} from './filter-fields.tsx'
import { PanesDialog, type PanePreview } from './filter-panes.tsx'
import { Button, type Tone } from './primitives.tsx'
export type { FilterField, FilterValue, FilterValues, TableFilterText } from './filter-fields.tsx'
export type { PanePreview } from './filter-panes.tsx'

export type QuickFilter = { id: string; label: string; count?: number | undefined; tone?: Tone }
export type SavedFilterView = { id: string; name: string }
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
  tags = true,
  wide = false,
  panes,
  pages,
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
  // False: the button names the active conditions, so the row and what follows never move.
  tags?: boolean
  // The dialog lays its conditions out in two columns.
  wide?: boolean
  // The dialog lists its conditions and shows one at a time, ranges with their
  // distribution. Counts and bars follow the unsaved choice.
  panes?: PanePreview
  pages: FilterPages
}) {
  const [open, setOpen] = useState<'filter' | 'views'>()
  const shown = fields.filter((f) => active(values[f.id]))
  const without = (id: string) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => key !== id))
  const named =
    !tags && shown.length > 0
      ? shown.map((field) => tagText(field, values[field.id]!, text)).join(', ')
      : undefined
  function apply(next: FilterValues) {
    setOpen(undefined)
    change(next)
  }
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
        {tags && inlineTags > 0 && shown.length > 0 && (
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
          {fields.length > 0 && (
            <Button
              icon="filter"
              aria-haspopup="dialog"
              title={named ?? (compact ? text.filter : undefined)}
              onClick={() => setOpen('filter')}
            >
              {compact ? <span className="table-filter-label">{text.filter}</span> : text.filter}
              {shown.length > 0 && <b className="table-count">{shown.length}</b>}
            </Button>
          )}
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
      {tags && inlineTags === 0 && shown.length > 0 && (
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
      {open === 'filter' &&
        (panes ? (
          <PanesDialog
            fields={fields}
            values={values}
            text={text}
            preview={panes}
            pages={pages}
            close={() => setOpen(undefined)}
            apply={apply}
          />
        ) : (
          <FilterDialog
            fields={fields}
            values={values}
            text={text}
            wide={wide}
            pages={pages}
            close={() => setOpen(undefined)}
            apply={apply}
          />
        ))}
      {open === 'views' && views && (
        <ViewsDialog views={views} text={text} pages={pages} close={() => setOpen(undefined)} />
      )}
    </div>
  )
}

function FilterDialog({
  fields,
  values,
  text,
  wide,
  pages,
  close,
  apply,
}: {
  fields: FilterField[]
  values: FilterValues
  text: TableFilterText
  wide: boolean
  pages: FilterPages
  close: () => void
  apply: (values: FilterValues) => void
}) {
  const [draft, setDraft] = useState<FilterValues>(values)
  return (
    <Dialog title={text.filter} close={close} closeLabel={text.close} dismissible>
      <form
        className={'table-filter-form' + (wide ? ' wide' : fields.length > 5 ? ' columns' : '')}
        onSubmit={(e) => {
          e.preventDefault()
          apply(Object.fromEntries(Object.entries(draft).filter(([, v]) => active(v))))
        }}
      >
        {pages({
          items: fields,
          most: fields.length,
          show: (shown) =>
            shown.map((field) => {
              const part = {
                value: draft[field.id],
                text,
                set: (value: FilterValue) => setDraft({ ...draft, [field.id]: value }),
              }
              if (field.kind === 'text') return <TextField key={field.id} field={field} {...part} />
              if (field.kind === 'range') return <RangeField key={field.id} field={field} {...part} />
              return <ChoiceField key={field.id} field={field} pages={pages} steady {...part} />
            }),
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
  pages,
  close,
}: {
  views: NonNullable<Parameters<typeof TableFilters>[0]['views']>
  text: TableFilterText
  pages: FilterPages
  close: () => void
}) {
  const [name, setName] = useState('')
  return (
    <Dialog title={text.views} close={close} closeLabel={text.close} dismissible settled={!name.trim()}>
      <div className="stack">
        {views.items.length ? (
          pages({
            items: views.items,
            most: 8,
            show: (shown) => (
              <ul className="table-views">
                {shown.map((view) => (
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
            ),
          })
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
