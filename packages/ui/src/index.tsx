import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Button, Icon, type SymbolName, type Tone } from './primitives.tsx'
export { Button, Icon, useReviewed, type SymbolName, type Tone } from './primitives.tsx'
export { DataTable, Table, type Column } from './data-table.tsx'
export { Dialog, DialogFrame } from './dialog.tsx'
export { StepDialog, StepForm, StepTrail, type DialogStep } from './step-dialog.tsx'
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
export { BareArea, BareInput } from './bare-field.tsx'
export { Switch } from './switch.tsx'
export { HintLayer } from './hint-layer.tsx'
export { SourcedValue, spokenTip, TipLines, type TipRow, type ValueTip } from './supplier-tooltip.tsx'
export { ActionMenu, type MenuAction } from './action-menu.tsx'
export { HeldText, ToolButton, type ToolAnswer } from './tool-button.tsx'
export { menuPopover } from './menu-popover.ts'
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
// The last icon of the whole area (its trash), right before the main button. `own`: it is the
// trash of the open page, so it also stands on a page below the area.
type AreaTool = { tool: ReactNode; own?: boolean }
const HeadTool = createContext<AreaTool>({ tool: null })
export function PageTool({ children, ...value }: AreaTool & { children: ReactNode }) {
  return <HeadTool.Provider value={value}>{children}</HeadTool.Provider>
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
// A failure of a button in the head that needs a decision. It stands below the row as the
// first thing of the content, never between the buttons.
const HeadNotes = createContext<HTMLElement | null | undefined>(undefined)
export function HeadNote({ children }: { children: ReactNode }) {
  const place = useContext(HeadNotes)
  // The same button outside of a head keeps its failure beside it.
  return place === undefined ? children : place && createPortal(children, place)
}
// The one page head of every area. The title goes into the path of the top bar (PageTrail), so
// nothing above the content moves it. Below stands one row: on the left what changes the view
// (tabs, else a filter, a state or the period), on the right the tools. Their order is the same
// everywhere: what the figures belong to (device, run, place), the period with its comparison,
// the icons, the trash and last the one main button, the only one with words. A page without
// any of these has no row. A status slot is drawn on the bottom line. Pages only fill the slots.
export function PageHeader<T extends string>({
  title,
  trail = [],
  tabs,
  filters,
  period,
  context,
  actions,
  main,
  status,
}: {
  title: ReactNode
  // The places between the area and this page, such as the list a report comes from.
  trail?: Crumb[]
  tabs?: HeaderTabs<T> | undefined
  // What changes the view of a page without tabs, or the state of its one object.
  filters?: ReactNode
  // A page with its own steps. Elsewhere the shell brings the period (PagePeriod).
  period?: ReactNode
  context?: ReactNode
  // Icons (ToolButton). What only some tabs have stands first (HeadRoom), so its free place
  // is never a gap.
  actions?: ReactNode
  main?: ReactNode
  status?: ReactNode
}) {
  const area = useContext(AreaTabs)
  const shown = tabs ?? (area?.tabs as HeaderTabs<T> | undefined)
  const shared = useContext(HeadPeriod)
  const { tool, own } = useContext(HeadTool)
  const words = useSharedWords()
  // A page below a tab of the area has a name of its own.
  const name = tabs || trail.length ? title : (area?.title ?? title)
  const named = useNamed(name, trail)
  const ref = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const [notes, setNotes] = useState<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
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
      setOpen(false)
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
  useEffect(() => {
    const bar = ref.current
    if (!open || !bar) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !bar.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      // What changed in the meantime counts from now on.
      requestAnimationFrame(() => fitHead(bar))
    }
  }, [open])
  const span = period || shared
  // Without tabs the row starts with whatever else changes the view, so it has no gap there.
  const lead = shown ? undefined : filters || span || context
  // The page of one object has its own way to delete it. A second trash beside it would be the
  // one of the whole area.
  const bin = shown || own || !trail.length ? tool : null
  return (
    <header className="page-head">
      {!named && <h1 tabIndex={-1}>{name}</h1>}
      <HeadNotes.Provider value={notes}>
        <div
          className="page-bar"
          ref={ref}
          data-fit="row"
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !open) return
            setOpen(false)
            ref.current?.querySelector<HTMLElement>('.page-more')?.focus()
          }}
        >
          <span className="page-measure" ref={measure} aria-hidden="true" />
          {shown && <MoreTabs {...shown} />}
          {lead && <div className="page-left">{lead}</div>}
          <div
            className="page-actions"
            data-open={open}
            onClick={(event) => {
              const target = event.target instanceof Element ? event.target : undefined
              // A tool that answers in its button stays in sight until it has.
              if (
                target?.closest('[data-over] .btn, .btn[data-over]') &&
                !target.closest('[data-answers]')
              )
                setOpen(false)
            }}
          >
            <span className="head-part" data-part="values">
              {lead !== context && context}
              {shown && filters}
              {lead !== span && span}
            </span>
            <span className="head-part" data-part="tools">
              {actions}
              {bin}
            </span>
            <Button
              className="page-more icon-only"
              icon="more"
              aria-label={words?.tools}
              title={words?.tools}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            />
            <span className="head-part" data-part="main">
              {main}
            </span>
          </div>
          {status && <div className="page-status">{status}</div>}
        </div>
      </HeadNotes.Provider>
      <div className="page-notes" ref={setNotes} />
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
  hiddenLabel = type === 'search',
  invalid = false,
}: {
  label: string
  // The words around the field already name it.
  hiddenLabel?: boolean
  invalid?: boolean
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
      <span className={hiddenLabel ? 'sr' : undefined}>{label}</span>
      {type === 'search' && <Icon name="search" />}
      <input
        type={type}
        data-entry={entry ? '' : undefined}
        aria-invalid={invalid || undefined}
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
  // With an icon the label may fold away in a tight toolbar (.segment-label). A short form stands
  // for a long label, which stays the name and the tooltip.
  options: {
    value: T
    label: string
    short?: string | undefined
    icon?: SymbolName
    count?: string | undefined
    // What the choice means, for a short label.
    title?: string | undefined
    // It keeps its place, though there is nothing to choose now.
    blocked?: boolean
  }[]
  change: (value: T) => void
}) {
  return (
    <div className="segment" role="group" aria-label={label}>
      {options.map((option) => (
        <Button
          key={option.value}
          variant="ghost"
          icon={option.icon}
          title={option.title ?? (option.icon ? option.label : undefined)}
          aria-pressed={option.value === value}
          active={option.value === value}
          disabled={option.blocked}
          onClick={() => change(option.value)}
        >
          {option.icon ? (
            <span className="segment-label">{option.label}</span>
          ) : option.short === undefined ? (
            option.label
          ) : (
            <ShortName name={option.label} short={option.short} />
          )}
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
export type { Compare, CompareOption } from './compare-menu.tsx'
export { FlowChart, flowLayout, type FlowLink, type FlowSource, type FlowTarget } from './flow-chart.tsx'
import { MoreTabs } from './more-tabs.tsx'
import { ShortName } from './tool-parts.tsx'
import { fitHead } from './head-fit.ts'
import { useNamed, type Crumb } from './trail.tsx'
import { useSharedWords } from './words.ts'
export { PageName, PageTrail, Titled, type Crumb } from './trail.tsx'
export { Pager, type PagerText } from './pager.tsx'
export { MailCount, MailSender, MailTable } from './mail-table.tsx'
export { LaneChart, type ChartLane, type LaneBlock } from './lane-chart.tsx'
export { CheckMenu, Popover } from './popover.tsx'
export { pageEnd, pageScroller, usePageFit } from './page-fit.ts'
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
export { BillTable, type BillColumn, type BillRow } from './bill-table.tsx'
export { BarValue, ShareList, ShareStack, type ShareRow } from './share-list.tsx'
export { RowButton } from './row-button.tsx'
export { Bars, ChartFrame, Meter, Part, Pinned, Placed, Share, ToneStack } from './tone-parts.tsx'
export {
  BrandFrame,
  ChipInput,
  ColorField,
  EntryLine,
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
export { Dot, Bar, ShortName, Tap, ShareSplit, TwoSides } from './tool-parts.tsx'
export { Spark, PlaceGrid, Course, StepBars } from './tool-charts.tsx'
export {
  CardEmpty,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostKanban,
  GhostList,
  GhostMap,
  GhostRing,
  GhostTable,
  type EmptyReference,
  type EmptyPart,
  type EmptyProgress,
  type EmptyStateKind,
} from './empty-state.tsx'
