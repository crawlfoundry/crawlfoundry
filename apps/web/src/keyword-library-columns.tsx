import { useState } from 'react'
import { Button, Check, Dialog, Field, Icon } from '@crawlfoundry/ui'
import type { LibraryColumn, SavedView } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { columnTemplates, defaultColumns } from './keyword-library-state.ts'
import { columnTitle } from './keyword-library-table.tsx'
import type { Translate } from './messages.ts'

// Columns and views in one dialog: views on the left with the shown columns in
// their order, every offered column by group on the right. Only columns with
// a data source are offered.
const groups: { title: Parameters<Translate>[0]; columns: LibraryColumn[] }[] = [
  {
    title: 'klGroupBasics',
    columns: ['tags', 'intent', 'status', 'source', 'created', 'measured', 'updated'],
  },
  { title: 'klGroupDemand', columns: ['volume', 'change', 'trend'] },
  { title: 'klGroupRanking', columns: ['position', 'movement', 'url'] },
  { title: 'klGroupChances', columns: ['difficulty', 'competition', 'quality', 'potential', 'cpc'] },
  {
    title: 'klGroupPlanning',
    columns: ['lists', 'topic', 'priority', 'targetPage', 'market', 'tracked'],
  },
]
type Template = keyof typeof columnTemplates
export type ViewChoice = { kind: 'template'; id: Template } | { kind: 'saved'; view: SavedView }

export function ColumnsDialog({
  columns,
  views,
  active,
  canEdit,
  close,
  apply,
  save,
  remove,
}: {
  columns: LibraryColumn[]
  views: SavedView[]
  active: string | undefined
  canEdit: boolean
  close: () => void
  apply: (columns: LibraryColumn[]) => void
  // Saves the columns into a view: an existing one or a new name. With
  // `filters`, the current filters and sorting are kept in the view as well.
  save: (target: SavedView | string, columns: LibraryColumn[], filters: boolean) => void
  // Deletes a view for everyone.
  remove: (view: SavedView) => void
}) {
  const { t, site } = usePage()
  const [draft, setDraft] = useState(columns)
  const [choice, choose] = useState<ViewChoice>(() => {
    const view = views.find((v) => v.name === active)
    return view ? { kind: 'saved', view } : { kind: 'template', id: 'klStandard' }
  })
  const [query, setQuery] = useState('')
  const [naming, setNaming] = useState<string>()
  const [filters, keepFilters] = useState(true)
  const [dragged, drag] = useState<number>()
  const name = (c: LibraryColumn) => t(columnTitle[c])
  const toggle = (c: LibraryColumn) =>
    setDraft(draft.includes(c) ? draft.filter((x) => x !== c) : [...draft, c])
  function move(from: number, to: number) {
    if (to < 0 || to >= draft.length) return
    const next = [...draft]
    const [item] = next.splice(from, 1)
    if (item) next.splice(to, 0, item)
    setDraft(next)
  }
  const needle = query.trim().toLowerCase()
  const total = groups.reduce((sum, g) => sum + g.columns.length, 1)
  const label = choice.kind === 'saved' ? choice.view.name : t(choice.id)
  return (
    <Dialog title={t('klColumnsTitle')} closeLabel={t('close')} close={close} dismissible>
      <form
        className="kc"
        onSubmit={(e) => {
          e.preventDefault()
          if (naming !== undefined) {
            if (naming.trim()) save(naming.trim(), draft, filters)
          } else if (choice.kind === 'saved') save(choice.view, draft, filters)
          else apply(draft)
        }}
      >
        <aside className="kc-side">
          <h3 className="kc-head">{t('klViews')}</h3>
          <ul className="kc-views">
            {(Object.keys(columnTemplates) as Template[]).map((id) => (
              <li key={id}>
                <Button
                  variant="ghost"
                  aria-pressed={choice.kind === 'template' && choice.id === id}
                  onClick={() => {
                    choose({ kind: 'template', id })
                    setDraft([...columnTemplates[id]])
                  }}
                >
                  <Icon name="rows" />
                  <span>{t(id)}</span>
                  <span className="kr-count">{columnTemplates[id].length + 1}</span>
                </Button>
              </li>
            ))}
            {views.map((view) => (
              <li key={view.id}>
                <Button
                  variant="ghost"
                  aria-pressed={choice.kind === 'saved' && choice.view.id === view.id}
                  onClick={() => {
                    choose({ kind: 'saved', view })
                    setDraft(view.state.visible?.length ? view.state.visible : defaultColumns)
                  }}
                >
                  <Icon name="bookmark" />
                  <span>{view.name}</span>
                  <span className="kr-count">
                    {(view.state.visible?.length ?? defaultColumns.length) + 1}
                  </span>
                </Button>
                {site.canStart && (
                  <Button
                    variant="ghost"
                    icon="trash"
                    className="icon-only"
                    aria-label={t('klViewDelete', { name: view.name })}
                    onClick={() => {
                      if (choice.kind === 'saved' && choice.view.id === view.id)
                        choose({ kind: 'template', id: 'klStandard' })
                      remove(view)
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
          <h3 className="kc-head">
            {t('klVisibleIn', { view: label, count: draft.length + 1, total })}
          </h3>
          <ol className="kc-order" aria-label={t('klColumnsShown')}>
            <li className="fixed">{t('keyword')}</li>
            {draft.map((c, i) => (
              <li
                key={c}
                draggable
                className={dragged === i ? 'dragging' : undefined}
                onDragStart={() => drag(i)}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (dragged !== undefined && dragged !== i) {
                    move(dragged, i)
                    drag(i)
                  }
                }}
                onDragEnd={() => drag(undefined)}
              >
                <Button
                  variant="ghost"
                  className="kc-grip"
                  aria-label={t('klColumnMove', { column: name(c) })}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault()
                      move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
                    }
                  }}
                >
                  ⋮⋮
                </Button>
                <span>{name(c)}</span>
                <Button
                  variant="ghost"
                  icon="close"
                  className="icon-only"
                  aria-label={t('klColumnHide', { column: name(c) })}
                  onClick={() => toggle(c)}
                />
              </li>
            ))}
          </ol>
          {canEdit && <Check label={t('klKeepFilters')} checked={filters} change={keepFilters} />}
        </aside>
        <div className="kc-main">
          <div className="kc-search">
            <Field
              type="search"
              label={t('klColumnSearch', { count: total })}
              value={query}
              change={setQuery}
            />
            <Button variant="ghost" icon="refresh" onClick={() => setDraft(defaultColumns)}>
              {t('klStandard')}
            </Button>
          </div>
          <div className="kc-groups">
            {groups.map((g) => {
              const shown = g.columns.filter((c) => !needle || name(c).toLowerCase().includes(needle))
              if (!shown.length) return null
              return (
                <fieldset key={g.title}>
                  <legend>
                    {t(g.title)} <span className="kr-count">{g.columns.length}</span>
                  </legend>
                  {shown.map((c) => (
                    <Check
                      key={c}
                      label={name(c)}
                      checked={draft.includes(c)}
                      change={() => toggle(c)}
                    />
                  ))}
                </fieldset>
              )
            })}
          </div>
        </div>
        <div className="kc-foot actions end">
          {naming !== undefined && (
            <Field
              type="text"
              label={t('klViewName')}
              value={naming}
              maxLength={60}
              change={setNaming}
            />
          )}
          <Button onClick={close}>{t('cancel')}</Button>
          {canEdit && naming === undefined && (
            <Button icon="copy" onClick={() => setNaming('')}>
              {t('klSaveAsNew')}
            </Button>
          )}
          <Button
            variant="primary"
            icon="done"
            type="submit"
            disabled={!draft.length || naming?.trim() === ''}
          >
            {naming !== undefined
              ? t('klSaveView')
              : choice.kind === 'saved' && canEdit
                ? t('klSaveNamedView', { name: choice.view.name })
                : t('klApply')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
