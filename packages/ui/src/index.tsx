import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, useId } from 'react'
import { Button, Icon, type SymbolName, type Tone } from './primitives.tsx'
export { Button, Icon, type SymbolName, type Tone } from './primitives.tsx'
export { DataTable, Table, type Column } from './data-table.tsx'
export { Dialog } from './dialog.tsx'
export { StepDialog, StepTrail, type DialogStep } from './step-dialog.tsx'
export {
  GuideCopy,
  GuideDialog,
  GuideEntry,
  GuideFacts,
  GuideField,
  GuideFields,
  GuideMake,
  GuideOpen,
  GuideQuiet,
  GuideRecap,
  GuideResult,
  GuideTodo,
  type GuideButton,
  type GuideFact,
  type GuideRow,
  type GuideState,
  type GuideTone,
  type GuideTrailStep,
} from './guide-dialog.tsx'
export {
  GuideAmount,
  GuideAmounts,
  GuideLine,
  GuideList,
  GuideNote,
  GuidePick,
  GuideTools,
} from './guide-list.tsx'
export {
  LinkPicture,
  Sketch,
  SketchBox,
  SketchCard,
  SketchPerson,
  SketchEnd,
  SketchGroup,
  SketchHead,
  SketchMade,
  SketchOptions,
  SketchPush,
  SketchTicks,
} from './guide-sketch.tsx'
export { SharedWordsProvider, type SharedWords } from './words.ts'
export { Layers } from './layers.tsx'
export { Switch } from './switch.tsx'
export { HintLayer } from './hint-layer.tsx'
export { SourcedValue, spokenTip, TipLines, type TipRow, type ValueTip } from './supplier-tooltip.tsx'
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
}
// An area with its own sections (the organization) hands its name and its tabs to
// the head of whichever page it shows, so the title is the same on every tab.
const AreaTabs = createContext<{ title: string; tabs: HeaderTabs<string> } | undefined>(undefined)
export function PageTabs<T extends string>({
  title,
  tabs,
  children,
}: {
  title: string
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
  return <AreaTabs.Provider value={value && { title, tabs: value }}>{children}</AreaTabs.Provider>
}
// The shell decides which pages carry a period. Their head shows it right before
// the actions, so the choice sits in the same place everywhere.
const HeadPeriod = createContext<ReactNode>(null)
export function PagePeriod({ period, children }: { period: ReactNode; children: ReactNode }) {
  return <HeadPeriod.Provider value={period}>{children}</HeadPeriod.Provider>
}
// A small tool of the whole area, right before its own actions.
const HeadTool = createContext<ReactNode>(null)
export function PageTool({ tool, children }: { tool: ReactNode; children: ReactNode }) {
  return <HeadTool.Provider value={tool}>{children}</HeadTool.Provider>
}
// A control only some tabs of an area need. The others keep its place free, so title,
// tabs and the remaining buttons stand still from tab to tab.
export function HeadRoom({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <span className="head-room" data-on={on} inert={!on} aria-hidden={on ? undefined : true}>
      {children}
    </span>
  )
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
  const shown = tabs ?? (area?.tabs as HeaderTabs<T> | undefined)
  const period = useContext(HeadPeriod)
  const tool = useContext(HeadTool)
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
        <h1 tabIndex={-1}>{tabs ? title : (area?.title ?? title)}</h1>
        {shown && <MoreTabs {...shown} />}
        {(context || period || tool || actions) && (
          <div className="page-actions">
            {context}
            {period}
            {tool}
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
  const { label, items, selected, change, href } = tabs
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
  inputMode,
  optional = false,
  disabled = false,
  entry = false,
}: {
  label: string
  // Looks like a search but takes something new, such as the name of a list.
  entry?: boolean
  placeholder?: string
  autoComplete?: string
  // The keyboard of a phone for a number in a text field.
  inputMode?: 'decimal' | 'numeric'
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
        data-entry={entry ? '' : undefined}
        disabled={disabled}
        name={name}
        autoComplete={autoComplete}
        inputMode={inputMode}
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

export function Check({
  label,
  checked,
  change,
  hiddenLabel = false,
  disabled = false,
  mixed = false,
  note,
}: {
  label: string
  checked: boolean
  // Some of what this box stands for is chosen, not all of it.
  mixed?: boolean
  change: (value: boolean) => void
  hiddenLabel?: boolean
  disabled?: boolean
  note?: string
}) {
  return (
    <label className="check-control">
      <input
        ref={(box) => {
          if (box) box.indeterminate = mixed && !checked
        }}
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
  hiddenLabel = false,
}: {
  label: string
  note?: string | undefined
  name: string
  checked: boolean
  change: () => void
  hiddenLabel?: boolean
}) {
  return (
    <label className="check-control">
      <input type="radio" name={name} checked={checked} onChange={change} />
      {hiddenLabel ? (
        <span className="sr">{label}</span>
      ) : note ? (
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
  disabled,
  change,
}: {
  name: string
  title: string
  description: ReactNode
  icon?: SymbolName
  checked: boolean
  disabled?: boolean
  change: () => void
}) {
  return (
    <label className="choice-card">
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={change} />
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
  hiddenLabel = false,
  describedBy,
  invalid = false,
}: {
  label: string
  // For a field that stands where its text did.
  hiddenLabel?: boolean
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
      {hiddenLabel ? <span className="sr">{label}</span> : label}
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
  options: { value: T; label: string; icon?: SymbolName; count?: string | undefined }[]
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
          {option.count !== undefined && <b className="segment-count">{option.count}</b>}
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

export {
  TimeChart,
  type ChartEvents,
  type ChartSection,
  type ChartSource,
  type SeriesPoint,
} from './monitor-report.tsx'
export { SuggestField, type Suggestion } from './suggest-field.tsx'
export { PeriodPicker, type PeriodOption } from './period-picker.tsx'
export { FlowChart, flowLayout, type FlowLink, type FlowSource, type FlowTarget } from './flow-chart.tsx'
import { MoreTabs } from './more-tabs.tsx'
import { fitHead } from './head-fit.ts'
export { Pager, type PagerText } from './pager.tsx'
export { LaneChart, type ChartLane, type LaneBlock } from './lane-chart.tsx'
export { CheckMenu, Popover } from './popover.tsx'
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
export { YearBars, YearHead, YearHeat, YearPlan, type YearBar } from './season-parts.tsx'
export { ListField } from './list-field.tsx'
export { TargetCloud, type CloudPoint } from './target-cloud.tsx'
export { Steady } from './steady.tsx'
export {
  BandBars,
  GhostLine,
  ReasonTile,
  ScoreArea,
  ScorePrint,
  ScoreRing,
  ScoreSlope,
  StepChoice,
  type ScoreBand,
} from './content-parts.tsx'
export { RatingCourse, Stars, WordBars, type RatingPoint, type WordBar } from './rating-parts.tsx'
export { Dot, Bar, Tap, ShareSplit, TwoSides } from './tool-parts.tsx'
export { Spark, PlaceGrid, Course, StepBars } from './tool-charts.tsx'
export {
  CardEmpty,
  EmptyState,
  GhostChart,
  GhostGrid,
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
