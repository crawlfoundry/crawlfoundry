import {
  createContext,
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  useId,
} from 'react'
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import { Button, Icon, type SymbolName, type Tone } from './primitives.tsx'
export { Button, Icon, type SymbolName, type Tone } from './primitives.tsx'
export { Dialog } from './dialog.tsx'
export { ActionMenu, type MenuAction } from './action-menu.tsx'
export { MoveChart, PickBar, PickList, PickTiles, RoundBar, type Pick } from './index-parts.tsx'

export function Brand({ home, href }: { home?: () => void; href?: string }) {
  const contents = (
    <>
      <span className="brand-mark" aria-hidden="true" />
      Crawl Foundry
    </>
  )
  return home ? (
    <Button variant="ghost" className="brand" href={href} onClick={home}>
      {contents}
    </Button>
  ) : (
    <div className="brand">{contents}</div>
  )
}
export function SiteMark({ domain }: { domain: string }) {
  return (
    <span aria-hidden="true" className="site-mark neutral">
      {domain[0]?.toUpperCase()}
    </span>
  )
}
export function Badge({
  children,
  tone = 'neutral',
  icon,
}: {
  children: ReactNode
  tone?: Tone
  icon?: SymbolName
}) {
  return (
    <span className={'badge ' + tone}>
      {icon ? <Icon name={icon} /> : <span className="dot" />}
      {children}
    </span>
  )
}
type TabItem<T extends string> = { id: T; label: string; icon?: SymbolName; count?: string }
export type HeaderTabs<T extends string> = {
  label: string
  items: TabItem<T>[]
  selected: T
  change: (id: T) => void
  // Tabs that lead to their own address render as real links.
  href?: ((id: T) => string) | undefined
  // Name of the button that holds the tabs without room. With it the title always
  // stays and the head keeps one geometry on every tab.
  more?: string | undefined
}
// An area with its own sections (the organization) hands its tabs to the head
// of whichever page it shows.
const AreaTabs = createContext<HeaderTabs<string> | undefined>(undefined)
export function PageTabs<T extends string>({
  tabs,
  children,
}: {
  tabs: HeaderTabs<T> | undefined
  children: ReactNode
}) {
  // The shared head only ever reports one of the area's own ids back.
  const own = (id: string) => tabs?.items.find((item) => item.id === id)?.id
  const link = tabs?.href
  const value: HeaderTabs<string> | undefined = tabs && {
    ...tabs,
    change: (id) => {
      const known = own(id)
      if (known !== undefined) tabs.change(known)
    },
    href:
      link &&
      ((id) => {
        const known = own(id)
        return known === undefined ? '' : link(known)
      }),
  }
  return <AreaTabs.Provider value={value}>{children}</AreaTabs.Provider>
}
// The shell decides which pages carry a period. Their head shows it right before
// the actions, so the choice sits in the same place everywhere.
const HeadPeriod = createContext<ReactNode>(null)
export function PagePeriod({ period, children }: { period: ReactNode; children: ReactNode }) {
  return <HeadPeriod.Provider value={period}>{children}</HeadPeriod.Provider>
}
const fits = ['full', 'compact', 'tight', 'wrap'] as const
// Picks the first layout in which nothing in the head is cut or scrolls:
// one row, then one row without the visible title, then the same with the short
// forms a page offers for its notes and links, then tabs in a second row.
function fitHead(bar: HTMLElement) {
  const tabs = bar.querySelector(':scope > .tabs')
  // Folding tabs take what the row leaves them. Only a row without room for the
  // fold button itself moves them below, the title stays in both.
  const folding = tabs?.hasAttribute('data-more')
  for (const fit of fits) {
    const titled = fit === 'full' || fit === 'wrap'
    if (!titled && (!tabs || folding)) continue
    bar.dataset.fit = fit
    // The title is only visually hidden in the compact fits.
    const parts = [bar, ...bar.children].filter(
      (part) => (titled || part.tagName !== 'H1') && !(folding && part === tabs),
    )
    const over =
      parts.some((part) => part.scrollWidth > part.clientWidth + 1) ||
      (folding && tabs && tabs.clientWidth < 96)
    if (!over) return
  }
}
// The one page head of every area: a 48 px row with title, optional tabs,
// a context slot (run or period choice), actions with the primary one last and
// a status slot drawn on the row's bottom line. Pages only fill the slots.
export function PageHeader<T extends string>({
  title,
  lead,
  tabs,
  context,
  actions,
  status,
}: {
  title: ReactNode
  lead?: ReactNode
  tabs?: HeaderTabs<T> | undefined
  context?: ReactNode
  actions?: ReactNode
  status?: ReactNode
}) {
  const area = useContext(AreaTabs)
  const shown = tabs ?? (area as HeaderTabs<T> | undefined)
  const period = useContext(HeadPeriod)
  const ref = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const bar = ref.current
    const ruler = measure.current
    if (!bar || !ruler) return
    let width = -1
    const refit = () => fitHead(bar)
    refit()
    // The ruler follows only the width of the row. A new fit changes the row's
    // height, which must not wake the observer again in the same frame.
    const size = new ResizeObserver(() => {
      if (bar.clientWidth === width) return
      width = bar.clientWidth
      refit()
    })
    const content = new MutationObserver(refit)
    size.observe(ruler)
    content.observe(bar, { childList: true, subtree: true, characterData: true })
    // Text in the replacement font has another width. Its exchange changes no element.
    document.fonts.addEventListener('loadingdone', refit)
    return () => {
      size.disconnect()
      content.disconnect()
      document.fonts.removeEventListener('loadingdone', refit)
    }
  }, [])
  return (
    <header className="page-head">
      <div className="page-bar" ref={ref} data-fit="full">
        <span className="page-measure" ref={measure} aria-hidden="true" />
        {lead && <div className="page-lead">{lead}</div>}
        <h1 tabIndex={-1}>{title}</h1>
        {shown && <Tabs {...shown} />}
        {(context || period || actions) && (
          <div className="page-actions">
            {context}
            {period}
            {actions}
          </div>
        )}
        {status && <div className="page-status">{status}</div>}
      </div>
    </header>
  )
}
// The one tool row below a page head: views as segments first, then search
// and filters, extra actions at the end.
export function PageTools({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  return (
    <div className="toolbar page-tools">
      {children}
      {end && <div className="page-tools-end">{end}</div>}
    </div>
  )
}
export function Tabs<T extends string>(tabs: HeaderTabs<T>) {
  const { label, items, selected, change, href, more } = tabs
  if (more) return <MoreTabs {...tabs} more={more} />
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((row) => (
        <Button
          variant="ghost"
          key={row.id}
          active={row.id === selected}
          icon={row.icon}
          aria-current={row.id === selected ? 'page' : undefined}
          href={href?.(row.id)}
          onClick={() => change(row.id)}
        >
          {row.label}
          {row.count !== undefined && <small aria-hidden="true">{row.count}</small>}
        </Button>
      ))}
    </nav>
  )
}
export function Panel({
  title,
  tools,
  children,
  className = '',
}: {
  title?: ReactNode
  tools?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={'panel ' + className}>
      {(title || tools) && (
        <header className="panel-title">
          {title && <h2>{title}</h2>}
          {tools}
        </header>
      )}
      {children}
    </section>
  )
}
export function Metric({
  title,
  icon,
  tone = 'neutral',
  value,
  note,
}: {
  title: string
  icon: SymbolName
  tone?: Tone
  value: ReactNode
  note?: ReactNode
}) {
  return (
    <div className="metric panel">
      <div className="metric-label">
        <span className={'tile ' + tone}>
          <Icon name={icon} />
        </span>
        {title}
      </div>
      <div className="figure">{value ?? '–'}</div>
      {note && <span className="sub">{note}</span>}
    </div>
  )
}
export function Notice({
  title,
  description,
  action,
  icon = 'error',
  tone = 'neutral',
  alert = false,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
  icon?: SymbolName
  tone?: Tone
  alert?: boolean
}) {
  return (
    <div className="notice" role={alert ? 'alert' : 'status'}>
      <span className={'tile ' + tone}>
        <Icon name={icon} />
      </span>
      <div>
        <strong>{title}</strong>
        {description && <div className="sub">{description}</div>}
      </div>
      {action}
    </div>
  )
}
// One calm state block for empty lists, passed checks and failures: icon,
// title, one short sentence and at most one action, centred in the area.
export function State({
  kind = 'empty',
  title,
  description,
  action,
  icon,
}: {
  kind?: 'empty' | 'success' | 'error'
  title: string
  description?: ReactNode
  action?: ReactNode
  icon?: SymbolName
}) {
  const tone: Tone = kind === 'success' ? 'teal' : kind === 'error' ? 'amber' : 'neutral'
  const symbol: SymbolName =
    icon ?? (kind === 'success' ? 'done' : kind === 'error' ? 'warning' : 'search')
  return (
    <div className={'state ' + kind} role={kind === 'error' ? 'alert' : 'status'}>
      <span className={'tile ' + tone}>
        <Icon name={symbol} />
      </span>
      <strong>{title}</strong>
      {description && <p className="sub">{description}</p>}
      {action && <div className="state-action">{action}</div>}
    </div>
  )
}
export function Loading({ label }: { label: string }) {
  return (
    <div className="loading" role="status">
      <Icon name="loading" />
      {label}
    </div>
  )
}
// A native choice. A custom face replaces the visible value and the arrow, the
// select then lies over it and keeps the label as its name.
export function Select<T extends string>({
  disabled = false,
  label,
  value,
  options,
  change,
  face,
  className = 'select',
}: {
  label: string
  value: T
  // look: a class with the colour of the value, shown as a dot in the list.
  options: { value: T; label: string; look?: string }[]
  change: (value: T) => void
  disabled?: boolean
  face?: ReactNode
  className?: string
}) {
  return (
    <label className={className}>
      {face ?? <span className="sr">{label}</span>}
      <select
        aria-label={face ? label : undefined}
        disabled={disabled}
        value={value}
        onChange={(e) => {
          const selected = options.find((o) => o.value === e.currentTarget.value)
          if (selected) change(selected.value)
        }}
      >
        {options.map((item) => (
          <option key={item.value} value={item.value} className={item.look}>
            {item.label}
          </option>
        ))}
      </select>
      {!face && <Icon name="expand" />}
    </label>
  )
}
export function LockedField({
  label,
  value,
  secret = false,
}: {
  label: string
  value: string
  secret?: boolean
}) {
  return (
    <label className="field">
      {label}
      <input
        type={secret ? 'password' : 'text'}
        readOnly
        disabled={!secret}
        autoComplete="off"
        value={value}
        onFocus={(e) => e.currentTarget.select()}
      />
    </label>
  )
}
export function FileField({
  label,
  accept,
  folder = false,
  disabled = false,
  change,
}: {
  label: string
  accept: string
  folder?: boolean
  disabled?: boolean
  change: (files: File[]) => void
}) {
  return (
    <label className="file-trigger">
      <Icon name="document" />
      {label}
      <input
        className="sr"
        type="file"
        accept={accept}
        disabled={disabled}
        multiple={folder}
        ref={(node) => {
          node?.toggleAttribute('webkitdirectory', folder)
        }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          change(files)
        }}
      />
    </label>
  )
}
export function Field({
  label,
  value,
  change,
  type = 'search',
  placeholder,
  name,
  autoComplete,
  maxLength,
  minLength,
  optional = false,
  disabled = false,
}: {
  label: string
  placeholder?: string
  autoComplete?: string
  optional?: boolean
  maxLength?: number
  minLength?: number
  disabled?: boolean
} & (
  | {
      value: string
      change: (value: string) => void
      type?: 'search' | 'email' | 'password' | 'text' | 'date' | 'month' | 'datetime-local'
      name?: string
    }
  | { type: 'password'; name: string; value?: never; change?: never }
)) {
  return (
    <label className={'field ' + type}>
      <span className={type === 'search' ? 'sr' : undefined}>{label}</span>
      {type === 'search' && <Icon name="search" />}
      <input
        type={type}
        disabled={disabled}
        name={name}
        autoComplete={autoComplete}
        value={value}
        minLength={minLength}
        onChange={change && ((e) => change(e.currentTarget.value))}
        placeholder={placeholder ?? (type === 'search' ? label : undefined)}
        required={!optional && type !== 'search'}
        maxLength={maxLength ?? (type === 'password' ? 128 : 254)}
      />
    </label>
  )
}

export type Column<T> = {
  id: string
  title: string
  display: (row: T) => ReactNode
  sort?: (row: T) => number | string
  header?: ReactNode
  sortLabel?: string
  mobile?: boolean
  numeric?: boolean
}
export function DataTable<T>({
  caption,
  rows,
  columns,
  identify,
  empty,
  detail,
  serverSort,
  marked,
}: {
  detail?: (row: T) => ReactNode
  // A row that needs attention now, such as a running job.
  marked?: (row: T) => boolean
  serverSort?: {
    column: string
    descending: boolean
    change: (column: string, descending: boolean) => void
  }
  caption: string
  rows: T[]
  columns: Column<T>[]
  identify: (item: T) => string
  empty: ReactNode
}) {
  const [sorting, setSorting] = useState<SortingState>([])
  const definitions = useMemo<ColumnDef<T>[]>(
    () =>
      columns.map((col) => ({
        id: col.id,
        header: col.title,
        accessorFn: col.sort ?? (() => ''),
        enableSorting: Boolean(col.sort),
      })),
    [columns],
  )
  const table = useReactTable({
    data: rows,
    columns: definitions,
    getRowId: identify,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    manualSorting: Boolean(serverSort),
    // A second click on the same column flips the direction, never clears it.
    enableSortingRemoval: false,
    state: { sorting: serverSort ? [{ id: serverSort.column, desc: serverSort.descending }] : sorting },
    onSortingChange: serverSort
      ? (update) => {
          const next =
            typeof update === 'function'
              ? update([{ id: serverSort.column, desc: serverSort.descending }])
              : update
          const first = next[0]
          if (first) serverSort.change(first.id, first.desc)
        }
      : setSorting,
  })
  function styles(index: number) {
    const column = columns[index]
    // col-<id> lets an area drop its less important columns where room is short.
    return [
      column ? 'col-' + column.id : '',
      column?.mobile ? '' : 'wide-cell',
      column?.numeric ? 'number' : '',
    ].join(' ')
  }
  if (!rows.length) return <>{empty}</>
  return (
    <Table caption={caption}>
      <thead>
        {table.getHeaderGroups().map((group) => (
          <tr key={group.id}>
            {group.headers.map((header, i) => {
              const sorted = header.column.getIsSorted()
              const label =
                columns[i]?.header ?? flexRender(header.column.columnDef.header, header.getContext())
              return (
                <th
                  scope="col"
                  className={styles(i)}
                  key={header.id}
                  aria-sort={
                    sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined
                  }
                >
                  {header.column.getCanSort() ? (
                    <Button
                      variant="ghost"
                      title={columns[i]?.sortLabel}
                      aria-label={columns[i]?.sortLabel}
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {label}
                      <Icon name={sorted === 'asc' ? 'up' : sorted === 'desc' ? 'down' : 'sort'} />
                    </Button>
                  ) : (
                    label
                  )}
                </th>
              )
            })}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((row) => {
          const extra = detail?.(row.original)
          return (
            <Fragment key={row.id}>
              <tr className={marked?.(row.original) ? 'row-marked' : undefined}>
                {row.getVisibleCells().map((cell, i) => (
                  <td key={cell.id} className={styles(i)}>
                    {columns[i]?.display(row.original)}
                  </td>
                ))}
              </tr>
              {extra != null && extra !== false && (
                <tr className="row-detail">
                  <td colSpan={columns.length}>{extra}</td>
                </tr>
              )}
            </Fragment>
          )
        })}
      </tbody>
    </Table>
  )
}

export function Table({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <table>
      <caption className="sr">{caption}</caption>
      {children}
    </table>
  )
}

export function Check({
  label,
  checked,
  change,
  hiddenLabel = false,
  disabled = false,
  note,
}: {
  label: string
  checked: boolean
  change: (value: boolean) => void
  hiddenLabel?: boolean
  disabled?: boolean
  note?: string
}) {
  return (
    <label className="check-control">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => change(event.currentTarget.checked)}
      />
      <span className={hiddenLabel ? 'sr' : undefined}>{label}</span>
      {note && <span className="sub">{note}</span>}
    </label>
  )
}
// One choice of a named group. The surrounding fieldset names the group.
export function Radio({
  label,
  note,
  name,
  checked,
  change,
}: {
  label: string
  note?: string | undefined
  name: string
  checked: boolean
  change: () => void
}) {
  return (
    <label className="check-control">
      <input type="radio" name={name} checked={checked} onChange={change} />
      {note ? (
        <span>
          {label}
          <span className="sub">{note}</span>
        </span>
      ) : (
        <span>{label}</span>
      )}
    </label>
  )
}
// One choice of a named group as rows of one list: title, a second line and a fact
// on the right that moves below the title on a phone.
export function ChoiceRows({
  legend,
  options,
  value,
  change,
  disabled = false,
  children,
}: {
  legend: string
  options: { value: string; title: string; note?: string | undefined; fact?: string | undefined }[]
  value: string
  change: (value: string) => void
  disabled?: boolean
  // Below the list, for example a button that shows the rest.
  children?: ReactNode
}) {
  const name = useId()
  return (
    <fieldset className="choice-rows" disabled={disabled}>
      <legend>{legend}</legend>
      <div>
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={name}
              checked={option.value === value}
              onChange={() => change(option.value)}
            />
            <span>
              <strong>{option.title}</strong>
              {option.note && <span className="sub">{option.note}</span>}
            </span>
            {option.fact && <span className="sub">{option.fact}</span>}
          </label>
        ))}
      </div>
      {children}
    </fieldset>
  )
}
// One choice of a named group as a card: icon, title and one sentence.
export function ChoiceCard({
  name,
  title,
  description,
  icon,
  checked,
  change,
}: {
  name: string
  title: string
  description: string
  icon?: SymbolName
  checked: boolean
  change: () => void
}) {
  return (
    <label className="choice-card">
      <input type="radio" name={name} checked={checked} onChange={change} />
      <span className="choice-card-text">
        <strong>
          {icon && <Icon name={icon} />}
          {title}
        </strong>
        <span className="sub">{description}</span>
      </span>
    </label>
  )
}
export function TextArea({
  label,
  value,
  change,
  placeholder,
  rows = 5,
  maxLength = 65536,
  required = false,
  disabled = false,
  describedBy,
  invalid = false,
}: {
  label: string
  value: string
  change: (value: string) => void
  placeholder?: string
  rows?: number
  maxLength?: number
  required?: boolean
  disabled?: boolean
  // The id of a hint or count below the field.
  describedBy?: string
  invalid?: boolean
}) {
  return (
    <label className="field">
      {label}
      <textarea
        value={value}
        rows={rows}
        maxLength={maxLength}
        disabled={disabled}
        placeholder={placeholder}
        required={required}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onChange={(event) => change(event.currentTarget.value)}
      />
    </label>
  )
}
export function Segments<T extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string
  value: T
  // With an icon the label may fold away in a tight toolbar (.segment-label).
  options: { value: T; label: string; icon?: SymbolName }[]
  change: (value: T) => void
}) {
  return (
    <div className="segment" role="group" aria-label={label}>
      {options.map((option) => (
        <Button
          key={option.value}
          variant="ghost"
          icon={option.icon}
          title={option.icon ? option.label : undefined}
          aria-pressed={option.value === value}
          active={option.value === value}
          onClick={() => change(option.value)}
        >
          {option.icon ? <span className="segment-label">{option.label}</span> : option.label}
        </Button>
      ))}
    </div>
  )
}
export function Values({
  items,
}: {
  items: { label: string; value: ReactNode; icon: SymbolName; tone?: Tone; note?: string }[]
}) {
  return (
    <div className="feature-values">
      {items.map((v) => (
        <div key={v.label}>
          <span className={'tile ' + (v.tone ?? 'neutral')}>
            <Icon name={v.icon} />
          </span>
          <div>
            <div className="sub">{v.label}</div>
            <strong>{v.value}</strong>
            {v.note && <div className="sub">{v.note}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}
export function Trend({
  label,
  values,
  reverse = false,
}: {
  label: string
  values: number[]
  reverse?: boolean
}) {
  if (values.length < 2) return <>–</>
  const min = Math.min(...values),
    max = Math.max(...values)
  const points = values.map((v, i) => {
    const y = min === max ? 15 : 3 + (24 * (v - min)) / (max - min)
    return [2 + (86 * i) / (values.length - 1), reverse ? y : 30 - y].join(',')
  })
  return (
    <svg className="chart-line" viewBox="0 0 90 30" role="img" aria-label={label}>
      <title>{label}</title>
      <polyline
        points={points.join(' ')}
        stroke="currentColor"
        fill="none"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}

export { TimeChart, type ChartEvents, type ChartSource, type SeriesPoint } from './monitor-report.tsx'
export { SuggestField, type Suggestion } from './suggest-field.tsx'
export { PeriodPicker, type PeriodOption } from './period-picker.tsx'
import { MoreTabs } from './more-tabs.tsx'
export { Pager, type PagerText } from './pager.tsx'
export { usePageFit } from './page-fit.ts'
export { UrlLink, urlPath } from './url-link.tsx'
export {
  TableFilters,
  type FilterField,
  type FilterValue,
  type FilterValues,
  type PanePreview,
  type QuickFilter,
  type SavedFilterView,
  type TableFilterText,
} from './table-filters.tsx'
export { StackChart, type StackColumn } from './stack-chart.tsx'
export { SelectionBar, type SelectionAction } from './selection-bar.tsx'
export { BarValue, ShareList, ShareStack, type ShareRow } from './share-list.tsx'
export { Bars, ChartFrame, Meter, Part, Pinned, Placed, Share, ToneStack } from './tone-parts.tsx'
export {
  BrandFrame,
  ChipInput,
  ColorField,
  FillBar,
  ReadonlyField,
  type BrandVars,
} from './report-parts.tsx'
export { CheckTile } from './check-tile.tsx'
export { Dot, Bar, Tap, ShareSplit, TwoSides } from './tool-parts.tsx'
export { Spark, PlaceGrid, Course, StepBars } from './tool-charts.tsx'
export {
  CardEmpty,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKanban,
  GhostKpis,
  GhostList,
  GhostMap,
  GhostRing,
  GhostTable,
  type EmptyReference,
  type EmptyPart,
  type EmptyProgress,
  type EmptyStateKind,
} from './empty-state.tsx'
