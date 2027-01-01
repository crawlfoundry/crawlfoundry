import { useRef, useState } from 'react'
import { Button, Check, Dialog, Field, Icon, Layers, Segments } from '@crawlfoundry/ui'
import type { LibraryColumn, SavedView } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { columnTemplates, defaultColumns } from './keyword-library-state.ts'
import { columnTitle } from './keyword-library-table.tsx'
import type { Translate } from './messages.ts'
import { Paged } from './paged.tsx'
import { useNarrow } from './window-frame.tsx'

// Columns and views in one dialog: views on the left, every offered column by group and
// the order of the shown ones behind each other on the right. A phone shows one of the
// three at a time. Only columns with a data source are offered.
const groups: { title: Parameters<Translate>[0]; columns: LibraryColumn[] }[] = [
  {
    title: 'klGroupBasics',
    columns: ['tags', 'intent', 'status', 'source', 'created', 'measured', 'updated'],
  },
  { title: 'klGroupDemand', columns: ['volume', 'change', 'trend', 'aiRequests'] },
  { title: 'klGroupRanking', columns: ['position', 'movement', 'url'] },
  { title: 'klGroupChances', columns: ['difficulty', 'competition', 'quality', 'potential', 'cpc'] },
  {
    title: 'klGroupPlanning',
    columns: ['lists', 'topic', 'priority', 'targetPage', 'market', 'tracked'],
  },
]
type Template = keyof typeof columnTemplates
type Part = 'views' | 'columns' | 'order'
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
  const frame = useRef<HTMLFormElement>(null)
  const narrow = useNarrow(frame, 640)
  const [part, show] = useState<Part>('columns')
  const at = !narrow && part === 'views' ? 'columns' : part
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
  const found = groups
    .map((g) => ({
      ...g,
      shown: g.columns.filter((c) => !needle || name(c).toLowerCase().includes(needle)),
    }))
    .filter((g) => g.shown.length)
  const total = groups.reduce((sum, g) => sum + g.columns.length, 1)
  const label = choice.kind === 'saved' ? choice.view.name : t(choice.id)
  const choices = [
    ...(Object.keys(columnTemplates) as Template[]).map((id): ViewChoice => ({ kind: 'template', id })),
    ...views.map((view): ViewChoice => ({ kind: 'saved', view })),
  ]
  const same = (a: ViewChoice, b: ViewChoice) =>
    a.kind === 'saved'
      ? b.kind === 'saved' && a.view.id === b.view.id
      : b.kind !== 'saved' && a.id === b.id
  const visible = (item: ViewChoice) =>
    item.kind === 'template'
      ? [...columnTemplates[item.id]]
      : item.view.state.visible?.length
        ? item.view.state.visible
        : defaultColumns
  const viewList = (
    <div className="kc-side">
      <h3 className="kc-head">{t('klViews')}</h3>
      <Paged items={choices} most={9} at={choices.findIndex((item) => same(item, choice))}>
        {(shown) => (
          <ul className="kc-views">
            {shown.map((item) => (
              <li key={item.kind === 'saved' ? item.view.id : item.id}>
                <Button
                  variant="ghost"
                  aria-pressed={same(item, choice)}
                  onClick={() => {
                    choose(item)
                    setDraft(visible(item))
                  }}
                >
                  <Icon name={item.kind === 'saved' ? 'bookmark' : 'rows'} />
                  <span title={item.kind === 'saved' ? item.view.name : undefined}>
                    {item.kind === 'saved' ? item.view.name : t(item.id)}
                  </span>
                  <span className="kr-count">{visible(item).length + 1}</span>
                </Button>
                {item.kind === 'saved' && site.canStart && (
                  <Button
                    variant="ghost"
                    icon="trash"
                    className="icon-only"
                    aria-label={t('klViewDelete', { name: item.view.name })}
                    onClick={() => {
                      if (same(item, choice)) choose({ kind: 'template', id: 'klStandard' })
                      remove(item.view)
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Paged>
      {canEdit && <Check label={t('klKeepFilters')} checked={filters} change={keepFilters} />}
    </div>
  )
  const columnList = (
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
      <Paged items={found} most={groups.length} of={needle}>
        {(shown) => (
          <div className="kc-groups">
            {shown.map((g) => (
              <fieldset key={g.title}>
                <legend>
                  {t(g.title)} <span className="kr-count">{g.columns.length}</span>
                </legend>
                {g.shown.map((c) => (
                  <Check key={c} label={name(c)} checked={draft.includes(c)} change={() => toggle(c)} />
                ))}
              </fieldset>
            ))}
          </div>
        )}
      </Paged>
    </div>
  )
  const orderList = (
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
  )
  return (
    <Dialog title={t('klColumnsTitle')} closeLabel={t('close')} close={close} dismissible>
      <form
        ref={frame}
        className="kc"
        onSubmit={(e) => {
          e.preventDefault()
          if (naming !== undefined) {
            if (naming.trim()) save(naming.trim(), draft, filters)
          } else if (choice.kind === 'saved') save(choice.view, draft, filters)
          else apply(draft)
        }}
      >
        {!narrow && viewList}
        <div className="kc-work">
          <Segments
            label={t('klVisibleIn', { view: label, count: draft.length + 1, total })}
            value={at}
            change={show}
            options={[
              ...(narrow ? [{ value: 'views' as const, label: t('klViews') }] : []),
              { value: 'columns', label: t('klColumns'), count: draft.length + 1 + '/' + total },
              { value: 'order', label: t('klOrder') },
            ]}
          />
          <Layers
            at={at}
            of={[
              ...(narrow ? [{ key: 'views', node: viewList }] : []),
              { key: 'columns', node: columnList },
              { key: 'order', node: orderList },
            ]}
          />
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
