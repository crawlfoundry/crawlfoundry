import { useLayoutEffect, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  entityPageSize as pageSize,
  type EntityKind,
  type EntitySort,
  type EntityState,
  type ProfileEntity,
} from '@crawlfoundry/contracts/domain-profile'
import { blockNote, fetchBlock, ofSelection } from './fetch-block.ts'
import { useLocked, useProviderBlock } from './empty-state-owner.tsx'
import { isLinkModule, marketKey } from '@crawlfoundry/contracts/domain-profile'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Pager,
  SelectionBar,
  type Column,
  type SelectionAction,
} from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { formatDay } from './analytics-labels.ts'
import { pagerText } from './overview-pager.ts'
import {
  coarse,
  type Block,
  type CardStatus,
  type Saved,
  type Tone,
} from '@crawlfoundry/contracts/domain-view'
import { useProfileApi } from './domain-profile-api.ts'
import { LoadProblem } from './evidence.tsx'
import { useFailureLabel } from './failure-reasons.ts'
import type { Shared } from './domain-view-model.ts'
import { useCardTitle, useWhole } from './target-field.tsx'
import { CardTitle } from './supplied-title.tsx'
import { AimState } from './target-fetch.tsx'
import { emptyTarget } from '@crawlfoundry/contracts/domain-view-target'
import { Swatch, Ghost } from './domain-view-charts.tsx'

// Building parts of the domain overview: cards, numbers with their rating and
// change, the state card of a block without data, tables that fit their row
// and full lists with pages.

export type Span = 3 | 4 | 5 | 6 | 7 | 8 | 12
export function Row({ children }: { children: ReactNode }) {
  return <div className="dv-row">{children}</div>
}
export function Card({
  title,
  info,
  tools,
  switcher,
  span,
  children,
  foot,
  className = '',
}: {
  title: string
  info?: string | undefined
  tools?: ReactNode
  // A view switch on its own line below the title.
  switcher?: ReactNode
  span: Span
  children: ReactNode
  // A link at the bottom edge, such as "All 120".
  foot?: ReactNode
  className?: string
}) {
  return (
    <section className={'panel dv-card c' + span + ' ' + className}>
      <header className="dv-card-head">
        <h2>
          <CardTitle title={useCardTitle(title)} />
        </h2>
        {info && <Info text={info} />}
        {tools && <div className="dv-card-tools">{tools}</div>}
      </header>
      <div className="dv-card-body">
        {switcher && <div className="dv-switch">{switcher}</div>}
        {children}
        {foot && <div className="dv-card-foot">{foot}</div>}
      </div>
    </section>
  )
}
export function Info({ text }: { text: string }) {
  return (
    <span className="dv-info" title={text} aria-label={text} role="img">
      <Icon name="info" />
    </span>
  )
}

// A value in the colour of its rating. The rating itself is the title.
export function Num({
  text,
  tone = 'neutral',
  title,
  big = false,
}: {
  text: string
  tone?: Tone
  title?: string | undefined
  big?: boolean
}) {
  return (
    <b className={'dv-num ' + tone + (big ? ' big' : '')} title={title}>
      {text}
    </b>
  )
}
// Change beside a value: arrow and signed number, green when it rises.
export function Delta({
  value,
  text,
  invert = false,
}: {
  value: number | null | undefined
  text: string
  invert?: boolean
}) {
  if (value == null) return null
  const good = invert ? value < 0 : value > 0
  const tone = value === 0 ? 'flat' : good ? 'up' : 'down'
  return (
    <span className={'dv-delta ' + tone}>
      {value !== 0 && <span aria-hidden="true">{value > 0 ? '▲' : '▼'}</span>}
      {text}
    </span>
  )
}
export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <span className="dv-legend">
      {items.map((item) => (
        <span key={item.label}>
          <Swatch color={item.color} dashed={item.dashed} />
          {item.label}
        </span>
      ))}
    </span>
  )
}

// Monthly points in a period shorter than two months: said in the tooltip only.
export function useMonthNote(shared: Shared) {
  const { t } = usePage()
  return coarse(shared.span) ? t('dvMonthlyNote') : undefined
}

// ---------------------------------------------------------------------------
// States of a card without data: running with its time limit, failed with the
// reason and a retry, missing with the price of a fetch.
export function useStateText() {
  const { t, locale } = usePage()
  const failure = useFailureLabel()
  return (status: CardStatus) => {
    if (status.state === 'running')
      return t('dvRunningSince', {
        time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(status.since ?? Date.now()),
      })
    if (status.state === 'failed') return t(failure(status.reason ?? 'unknown'))
    return ''
  }
}
// The one step that makes a refused selection available.
export function SelectionFix({
  reason,
  choose,
}: {
  reason: keyof typeof blockNote
  choose: () => void
}) {
  const { t, go, path, search } = usePage()
  const [label, apply] =
    reason === 'device'
      ? (['dvUseDesktop', () => go(path, { ...search, kwDevice: undefined })] as const)
      : reason === 'area'
        ? (['dvUseCountry', () => go(path, { ...search, kwLocation: undefined })] as const)
        : (['dvOtherDomain', choose] as const)
  return (
    <Button variant="primary" onClick={apply}>
      {t(label)}
    </Button>
  )
}

function BlockedCard({ shared, status }: { shared: Shared; status: CardStatus }) {
  const { t } = usePage()
  const group = status.due.some(isLinkModule) ? 'backlinks' : 'keywords'
  const offer = shared.statusList.find((s) => s.group === group)
  const reason = offer && fetchBlock({ ...offer, market: shared.market, groups: [group] })
  const provider = useProviderBlock(offer?.blocked)
  const lock = useLocked(reason === 'rights')
  if (!reason) return <span className="dv-state-text">{t('dvNoData')}</span>
  return ofSelection(reason) ? (
    <>
      <span className="dv-state-text">{t(blockNote[reason])}</span>
      <SelectionFix reason={reason} choose={shared.choose} />
    </>
  ) : (
    <>
      <span className="dv-state-text">{provider?.title ?? t('dvEsLocked')}</span>
      {provider?.action ?? provider?.ask ?? lock.ask}
    </>
  )
}
export function StateCard({
  shared,
  title,
  span,
  status,
  price,
  buy,
  what,
  emptyDate,
}: {
  shared: Shared
  title: string
  span: Span
  status: CardStatus
  price: number | undefined
  buy: () => void
  // What a fetch brings, such as the block name.
  what: string
  emptyDate?: string | undefined
}) {
  const { t, locale } = usePage()
  const text = useStateText()
  const can = shared.canBuy && price !== undefined
  return (
    <Card title={title} span={span} className={'dv-missing ' + status.state}>
      <Ghost heights={[38, 62, 48, 80, 56, 70, 44]} />
      <div className="dv-missing-foot">
        {status.state === 'running' ? (
          <span className="dv-state-text" title={t('dvRunningInfo')}>
            <Icon name="loading" />
            {text(status)}
          </span>
        ) : status.state === 'failed' ? (
          <span className="dv-state-text bad" title={text(status)}>
            <Icon name="warning" />
            {t('dvFailed')} <MarketLink issue={status} />
          </span>
        ) : emptyDate ? (
          <span className="dv-state-text">
            {t('dvEmpty')} · {t('dvStand', { date: formatDay(emptyDate, locale) })}
          </span>
        ) : !can && status.state === 'missing' ? (
          <BlockedCard shared={shared} status={status} />
        ) : (
          <span className="dv-state-text">{can ? t('dvMissing') + ' · ' + what : t('dvNoData')}</span>
        )}
        {status.state !== 'running' && can && (
          <Button
            variant="ghost"
            icon={status.state === 'failed' ? 'refresh' : 'download'}
            title={status.state === 'failed' ? text(status) : undefined}
            onClick={buy}
          >
            {t(status.state === 'failed' ? 'dvRetry' : 'dvFetch')} · {euro(price, locale)}
          </Button>
        )}
      </div>
    </Card>
  )
}
// How much of the saved list belongs to the folder or page: "23 of 500 loaded, 12,400 in total".
export function savedText(
  count: number,
  saved: Saved | undefined,
  t: ReturnType<typeof usePage>['t'],
  int: (value: number) => string,
) {
  if (!saved) return ''
  const values = { count: int(count), loaded: int(saved.loaded) }
  // Every row of a list fetched for the target belongs to it.
  if (saved.date && count === saved.loaded)
    return !saved.partial
      ? t('tgAll', values)
      : saved.total === undefined
        ? t('tgSome', values)
        : t('tgSomeOf', { ...values, total: int(saved.total) })
  if (!saved.partial) return t('tgOf', values)
  return saved.total === undefined
    ? t('tgOfSaved', values)
    : t('tgOfLoaded', { ...values, total: int(saved.total) })
}
export function SavedNote({
  shared,
  count,
  saved,
}: {
  shared: Shared
  count: number
  saved: Saved | undefined
}) {
  const { t, locale } = usePage()
  if (!saved) return null
  return (
    <span className="sub">
      {savedText(count, saved, t, shared.fmt.int)}
      {saved.date && ' · ' + t('dvStand', { date: formatDay(saved.date, locale) })}
    </span>
  )
}
// The card of a block without data: as tall as its neighbours, in its state.
export function Missing({
  shared,
  block,
  title,
  span,
}: {
  shared: Shared
  block: Block
  title: string
  span: Span
}) {
  const { t } = usePage()
  const status = shared.status(block)
  const whole = useWhole()
  const none = whole ? undefined : emptyTarget(shared.docs, block, shared.ranked)
  const aim = whole ? undefined : shared.aim(block)
  if (none || aim)
    return (
      <Card title={title} span={span} className="dv-missing">
        <Ghost heights={[38, 62, 48, 80, 56, 70, 44]} />
        <div className="dv-missing-foot">
          <span className="dv-state-text">
            {none ? t(none.label, { count: shared.fmt.int(none.count) }) : t('dvNoData')}
          </span>
          {aim && <AimState aim={aim} buy={shared.buyTarget} />}
        </div>
      </Card>
    )
  return (
    <StateCard
      shared={shared}
      title={title}
      span={span}
      status={status}
      price={shared.priceOf(status.due)}
      buy={() => shared.buy(status.due)}
      what={t(blockLabel[block])}
      emptyDate={block === 'pages' ? shared.docs.pages?.date : undefined}
    />
  )
}
export const blockLabel = {
  daily: 'dvBlockDaily',
  ads: 'mrPaid',
  losses: 'mrLostKeywords',
  figures: 'dvBlockFigures',
  rankings: 'dvBlockRankings',
  rivals: 'dvBlockRivals',
  pages: 'dvBlockPages',
  links: 'dvBlockLinks',
} as const satisfies Record<Block, Label>

// The state of a block with data at its card: a fetch while it is outdated, a
// note while it runs and a retry after a failure.
export function Renew({ shared, block }: { shared: Shared; block: Block }) {
  const { t, locale } = usePage()
  const text = useStateText()
  const status = shared.status(block)
  const price = shared.priceOf(status.due)
  const whole = useWhole()
  const aim = whole ? undefined : shared.aim(block)
  if (aim) return <AimState aim={aim} buy={shared.buyTarget} />
  if (shared.foreign && block !== 'links') return null
  if (status.state === 'running')
    return (
      <span className="dv-state-text dv-renew" title={t('dvRunningInfo')}>
        <Icon name="loading" />
        {t('dvRunningShort')}
      </span>
    )
  const optional = block === 'ads' || block === 'losses'
  if (optional && status.state === 'missing' && shared.canBuy && price !== undefined)
    return (
      <Button
        variant="ghost"
        icon="download"
        disabled={shared.busy}
        title={t(blockLabel[block])}
        onClick={() => shared.buy(status.due)}
      >
        {t('dvFetch')} · {euro(price, locale)}
      </Button>
    )
  if ((status.state !== 'stale' && status.state !== 'failed') || !shared.canBuy || price === undefined)
    return null
  const failed = status.state === 'failed'
  return (
    <>
      <Button
        variant="ghost"
        className={'dv-renew' + (failed ? ' bad' : '')}
        icon={failed ? 'warning' : 'refresh'}
        title={failed ? text(status) + ' · ' + t('dvRetry') : t('dvRenewHint')}
        onClick={() => shared.buy(status.due)}
      >
        {euro(price, locale)}
      </Button>
      <MarketLink issue={status} />
    </>
  )
}

// ---------------------------------------------------------------------------
// A table in a card shows as many rows as fit beside its neighbour in the row.
// Its box adds no height of its own, the neighbour sets it. On narrow screens
// the cards stack and the table shows `max` rows.
export function useFit(max: number) {
  const [node, ref] = useState<HTMLDivElement | null>(null)
  const [rows, setRows] = useState(max)
  useLayoutEffect(() => {
    if (!node) return
    const measure = () => {
      node.style.removeProperty('--dv-fit-row')
      if (getComputedStyle(node).contain === 'none') return setRows(max)
      const head = node.querySelector('thead')?.getBoundingClientRect().height ?? 0
      const row = node.querySelector('tbody tr')?.getBoundingClientRect().height || 42
      const room = node.clientHeight - head
      const count = Math.max(3, Math.min(max, Math.floor(room / row)))
      setRows(count)
      // The rows share the rest of the room, so no empty line stays below them.
      if (node.querySelectorAll('tbody tr').length >= count)
        node.style.setProperty('--dv-fit-row', Math.min(row * 1.5, room / count) + 'px')
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(node)
    return () => watch.disconnect()
  }, [node, max])
  return { ref, rows }
}
export function Fit({ fit, children }: { fit: ReturnType<typeof useFit>; children: ReactNode }) {
  return (
    <div className="dv-fit" ref={fit.ref}>
      {children}
    </div>
  )
}
// "All 120 ›" below a card: the matching tab or the full list.
export function AllLink({ count, open }: { count: number; open: () => void }) {
  const { t, locale } = usePage()
  return (
    <Button variant="link" className="dv-all" onClick={open}>
      {t('dvAllCount', { count: count.toLocaleString(locale) })}
      <Icon name="next" />
    </Button>
  )
}
export type ListId = NonNullable<Search['doList']>
// Opens a full list: in its tab when the tab holds it, else as a dialog.
export function useOpenList() {
  const { go, path, search } = usePage()
  return (list: ListId, tab?: Search['doTab']) =>
    go(path, {
      ...search,
      ...(tab !== undefined && { doTab: tab }),
      doList: list,
      page: undefined,
      doSort: undefined,
      doShow: undefined,
      filter: undefined,
    })
}

// The address of a full list: its page, sort column and text filter. They
// belong to the list named in the address only.
export function useListQuery(list: ListId) {
  const { search, go, path } = usePage()
  const mine = search.doList === list
  const query = {
    page: mine ? search.page : undefined,
    sort: mine ? search.doSort : undefined,
    filter: mine ? search.filter : undefined,
    show: mine ? search.doShow : undefined,
  }
  const set = (next: Partial<Search>, replace = false) =>
    go(
      path,
      {
        ...search,
        doList: list,
        ...(mine ? {} : { page: undefined, doSort: undefined, filter: undefined, doShow: undefined }),
        ...next,
      },
      replace,
    )
  return { query, set }
}

// A list the profile pages itself: the kind, how a stored row reads and the
// profile sort of each sortable column.
export type ServerList<T> = {
  kind: EntityKind
  // The compared domain of a gap list.
  scope?: string | undefined
  read: (entity: ProfileEntity) => T | null
  sorts: Partial<Record<string, EntitySort>>
  state?: EntityState | undefined
}

// A full list: 20 rows a page, sort in the head, text search, everything kept in
// the address. The profile pages, sorts and searches stored lists. Derived
// lists, such as chances computed from the rankings, are paged here. Inline in a
// tab or, for lists without a tab, in a dialog.
export function FullList<T>({
  shared,
  list,
  title,
  rows = [],
  server,
  columns,
  sorts = {},
  text = () => '',
  fallback,
  identify,
  dialog = false,
  tools,
  filter = true,
  after,
}: {
  shared: Shared
  list: ListId
  title: string
  // Rows of a derived list.
  rows?: readonly T[]
  server?: ServerList<T> | undefined
  // Columns of one page, such as a selection column for its rows.
  columns: Column<T>[] | ((rows: T[]) => Column<T>[])
  sorts?: Record<string, (row: T) => number | string>
  text?: (row: T) => string
  // Sort column when the address names none, minus for descending.
  fallback: string
  identify: (row: T) => string
  dialog?: boolean
  tools?: ReactNode
  filter?: boolean
  // Below the table, such as a selection bar.
  after?: ReactNode
}) {
  const { t, locale, search, go, path } = usePage()
  const { query, set } = useListQuery(list)
  const [draft, setDraft] = useState(query.filter ?? '')
  const open = !dialog || search.doList === list
  const stored = shared.foreign && server && !isLinkKind(server.kind) ? undefined : server
  const remote = useServerPage(shared, stored, query, fallback, open)
  const local = stored ? undefined : localPage(rows, query, sorts, text, fallback)
  const page = remote ?? local ?? { rows: [], total: 0, page: 1, column: '', descending: true }
  // Columns the profile cannot sort by keep their head without a sort.
  const sortable = (c: Column<T>): Column<T> => {
    if (!stored || stored.sorts[c.id]) return c
    const rest = { ...c }
    delete rest.sort
    return rest
  }
  const shown = (typeof columns === 'function' ? columns(page.rows) : columns).map(sortable)
  const table = (
    <div className="dv-table" aria-busy={remote?.loading || undefined}>
      <DataTable
        caption={title}
        rows={page.rows}
        columns={shown}
        identify={identify}
        serverSort={{
          column: page.column,
          descending: page.descending,
          change: (column, descending) =>
            set({ doSort: (descending ? '-' : '') + column, page: undefined }),
        }}
        empty={<p className="sub dv-quiet">{remote?.loading ? t('loading') : t('dvEmpty')}</p>}
      />
    </div>
  )
  const body = (
    <div className="dv-list">
      {(filter || tools) && (
        <div className="dv-list-tools">
          {filter && (
            <Field
              label={t('dvFilterText')}
              value={draft}
              maxLength={64}
              change={(value) => {
                setDraft(value)
                set({ filter: value.trim() || undefined, page: undefined }, true)
              }}
            />
          )}
          {tools}
        </div>
      )}
      {remote?.problem}
      {table}
      {after}
      {page.total > pageSize && (
        <Pager
          page={page.page}
          pageSize={pageSize}
          total={page.total}
          sizes={[pageSize]}
          change={(next) => set({ page: next.page > 1 ? next.page : undefined })}
          text={pagerText(t, locale)}
        />
      )}
    </div>
  )
  if (!dialog) return body
  if (!open) return null
  return (
    <Dialog
      title={title + ' · ' + page.total.toLocaleString(locale)}
      closeLabel={t('close')}
      dismissible
      settled
      close={() =>
        go(path, {
          ...search,
          doList: undefined,
          page: undefined,
          doSort: undefined,
          filter: undefined,
          doShow: undefined,
        })
      }
    >
      <div className="dv-list-dialog">{body}</div>
    </Dialog>
  )
}

// One page of a stored list from the profile. The last page stays in view while
// the next one loads, so nothing jumps.
function useServerPage<T>(
  shared: Shared,
  server: ServerList<T> | undefined,
  query: { page?: number | undefined; sort?: string | undefined; filter?: string | undefined },
  fallback: string,
  enabled: boolean,
) {
  const { site, generation } = usePage()
  const api = useProfileApi()
  const wanted = query.sort?.replace(/^-/, '')
  const valid = !!wanted && !!server?.sorts[wanted]
  const column = valid ? wanted : fallback.replace(/^-/, '')
  const descending = valid ? query.sort!.startsWith('-') : fallback.startsWith('-')
  const sort = server?.sorts[column]
  const link = server ? isLinkKind(server.kind) : false
  const request = server && {
    domain: shared.domain,
    kind: server.kind,
    ...(!link && { market: marketKey(shared.market) }),
    ...(server.scope && { scope: server.scope }),
    page: Math.max(1, query.page ?? 1),
    pageSize,
    ...(sort && { sort, direction: descending ? ('desc' as const) : ('asc' as const) }),
    ...(query.filter && { search: query.filter }),
    ...(server.state && { state: server.state }),
  }
  const answer = useQuery({
    queryKey: ['dv-list', generation, site.workspaceId, site.accessRevision, request],
    enabled: !!request && enabled,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => api.entities(request!, signal),
  })
  if (!server) return undefined
  const rows = (answer.data?.rows ?? []).flatMap((e) => server.read(e) ?? [])
  return {
    rows,
    total: answer.data?.total ?? 0,
    page: answer.data?.page ?? 1,
    column,
    descending,
    loading: answer.isFetching,
    problem: answer.isError ? <LoadProblem query={answer} /> : null,
  }
}
const isLinkKind = (kind: EntityKind) =>
  kind === 'anchor' ||
  kind === 'referrer' ||
  kind === 'linkPage' ||
  kind === 'linkGap' ||
  kind === 'link'

// A page of a derived list, sorted by one column and filtered by text.
function localPage<T>(
  rows: readonly T[],
  query: { page?: number | undefined; sort?: string | undefined; filter?: string | undefined },
  sorts: Record<string, (row: T) => number | string>,
  text: (row: T) => string,
  fallback: string,
) {
  const wanted = query.sort?.replace(/^-/, '')
  const column = wanted && sorts[wanted] ? wanted : fallback.replace(/^-/, '')
  const descending = wanted && sorts[wanted] ? query.sort!.startsWith('-') : fallback.startsWith('-')
  const needle = query.filter?.trim().toLowerCase()
  const kept = needle ? rows.filter((r) => text(r).toLowerCase().includes(needle)) : [...rows]
  const pick = sorts[column]
  if (pick)
    kept.sort((a, b) => {
      const x = pick(a)
      const y = pick(b)
      const order =
        typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
      return descending ? -order : order
    })
  const pages = Math.max(1, Math.ceil(kept.length / pageSize))
  const page = Math.min(pages, Math.max(1, query.page ?? 1))
  return {
    rows: kept.slice((page - 1) * pageSize, page * pageSize),
    total: kept.length,
    page,
    column,
    descending,
  }
}

// ---------------------------------------------------------------------------
// Selection of table rows with the floating action bar.
export function useChosen() {
  const [chosen, setChosen] = useState<string[]>([])
  return {
    chosen,
    has: (key: string) => chosen.includes(key),
    toggle: (key: string, on: boolean) =>
      setChosen((list) => (on ? [...new Set([...list, key])] : list.filter((k) => k !== key))),
    all: (keys: string[], on: boolean) =>
      setChosen((list) =>
        on ? [...new Set([...list, ...keys])] : list.filter((k) => !keys.includes(k)),
      ),
    replace: (keys: string[]) => setChosen(keys),
    clear: () => setChosen([]),
  }
}
export type Chosen = ReturnType<typeof useChosen>

export function usePickColumn<T>(
  chosen: Chosen,
  keys: string[],
  key: (row: T) => string,
  label: (row: T) => string,
): Column<T> {
  const { t } = usePage()
  return pickColumn(t, chosen, keys, key, label)
}
export function pickColumn<T>(
  t: ReturnType<typeof usePage>['t'],
  chosen: Chosen,
  keys: string[],
  key: (row: T) => string,
  label: (row: T) => string,
): Column<T> {
  const all = keys.length > 0 && keys.every((k) => chosen.has(k))
  return {
    id: 'pick',
    title: t('dvChoose'),
    mobile: true,
    header: (
      <Check hiddenLabel label={t('dvChooseAll')} checked={all} change={(on) => chosen.all(keys, on)} />
    ),
    display: (row) => (
      <Check
        hiddenLabel
        label={label(row)}
        checked={chosen.has(key(row))}
        change={(on) => chosen.toggle(key(row), on)}
      />
    ),
  }
}

export function Bar({ chosen, actions }: { chosen: Chosen; actions: SelectionAction[] }) {
  const { t } = usePage()
  if (!chosen.chosen.length) return null
  return (
    <SelectionBar
      label={t('dvSelection')}
      count={t('dvChosen', { count: chosen.chosen.length })}
      actions={actions}
      close={chosen.clear}
      closeLabel={t('close')}
      moreLabel={t('dvMore')}
    />
  )
}

export function Table<T>({
  caption,
  rows,
  columns,
  identify,
}: {
  caption: string
  rows: T[]
  columns: Column<T>[]
  identify: (row: T) => string
}) {
  const { t } = usePage()
  return (
    <div className="dv-table">
      <DataTable
        caption={caption}
        rows={rows}
        columns={columns}
        identify={identify}
        empty={<p className="sub">{t('dvEmpty')}</p>}
      />
    </div>
  )
}
