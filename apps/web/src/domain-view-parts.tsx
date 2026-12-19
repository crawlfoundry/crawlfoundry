import { useLayoutEffect, useState, type ReactNode } from 'react'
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
import type { Market } from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { AddKeywords } from './keyword-dialogs.tsx'
import { regionParams } from './keyword-region.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import {
  coarse,
  listPage,
  pageSize,
  type Block,
  type CardStatus,
  type Tone,
} from './domain-view-data.ts'
import type { Shared } from './domain-view-model.ts'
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
        <h2>{title}</h2>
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
  return (status: CardStatus) => {
    if (status.state === 'running')
      return t('dvRunningSince', {
        time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(status.since ?? Date.now()),
      })
    if (status.state === 'failed')
      return t(status.reason === 'order' ? 'dvFailedOrder' : 'dvFailedTimeout')
    return ''
  }
}
export function StateCard({
  shared,
  title,
  span,
  status,
  price,
  buy,
  what,
}: {
  shared: Shared
  title: string
  span: Span
  status: CardStatus
  price: number | undefined
  buy: () => void
  // What a fetch brings, such as the block name.
  what: string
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
            {t('dvFailed')}
          </span>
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
  return (
    <StateCard
      shared={shared}
      title={title}
      span={span}
      status={status}
      price={shared.priceOf(status.due)}
      buy={() => shared.buy(status.due)}
      what={t(blockLabel[block])}
    />
  )
}
export const blockLabel = {
  daily: 'dvBlockDaily',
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
  if (status.state === 'running')
    return (
      <span className="dv-state-text dv-renew" title={t('dvRunningInfo')}>
        <Icon name="loading" />
        {t('dvRunningShort')}
      </span>
    )
  if ((status.state !== 'stale' && status.state !== 'failed') || !shared.canBuy || price === undefined)
    return null
  const failed = status.state === 'failed'
  return (
    <Button
      variant="ghost"
      className={'dv-renew' + (failed ? ' bad' : '')}
      icon={failed ? 'warning' : 'refresh'}
      title={failed ? text(status) + ' · ' + t('dvRetry') : t('dvRenewHint')}
      onClick={() => shared.buy(status.due)}
    >
      {euro(price, locale)}
    </Button>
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
      if (getComputedStyle(node).contain === 'none') return setRows(max)
      const head = node.querySelector('thead')?.getBoundingClientRect().height ?? 0
      const row = node.querySelector('tbody tr')?.getBoundingClientRect().height || 42
      setRows(Math.max(3, Math.min(max, Math.floor((node.clientHeight - head) / row))))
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

// A full list: 20 rows a page, sort in the head, text filter, everything kept
// in the address. Inline in a tab or, for lists without a tab, in a dialog.
export function FullList<T>({
  list,
  title,
  rows,
  columns,
  sorts,
  text,
  fallback,
  identify,
  dialog = false,
  tools,
  filter = true,
  after,
}: {
  list: ListId
  title: string
  rows: readonly T[]
  // Columns of one page, such as a selection column for its rows.
  columns: Column<T>[] | ((rows: T[]) => Column<T>[])
  sorts: Record<string, (row: T) => number | string>
  text: (row: T) => string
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
  const page = listPage(rows, query, sorts, text, fallback)
  const table = (
    <div className="dv-table">
      <DataTable
        caption={title}
        rows={page.rows}
        columns={typeof columns === 'function' ? columns(page.rows) : columns}
        identify={identify}
        serverSort={{
          column: page.column,
          descending: page.descending,
          change: (column, descending) =>
            set({ doSort: (descending ? '-' : '') + column, page: undefined }),
        }}
        empty={<p className="sub dv-quiet">{t('dvEmpty')}</p>}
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
  if (search.doList !== list) return null
  return (
    <Dialog
      title={title + ' · ' + page.total.toLocaleString(locale)}
      closeLabel={t('close')}
      dismissible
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

// Keyword actions: into the rankings list, into the keyword database, compare.
export function useKeywordActions(chosen: Chosen, market: Market) {
  const { t, site, openSite, search } = usePage()
  const [dialog, setDialog] = useState<'track' | 'save'>()
  const allowed = !!site.modules?.includes('keywords') && site.canStart
  const actions: SelectionAction[] = [
    {
      id: 'track',
      label: t('dvToRankings'),
      short: t('dvToRankingsShort'),
      icon: 'trend',
      priority: 1,
      disabled: !allowed,
      run: () => setDialog('track'),
    },
    {
      id: 'save',
      label: t('dvToLibrary'),
      short: t('dvToLibraryShort'),
      icon: 'bookmark',
      priority: 2,
      disabled: !allowed,
      run: () => setDialog('save'),
    },
    {
      id: 'compare',
      label: t('dvCompareKeywords'),
      short: t('dvCompare'),
      icon: 'compare',
      priority: 3,
      run: () =>
        openSite(site, '/domains', {
          cpView: 'keywords',
          kwText: chosen.chosen[0],
          ...regionParams(market),
          zeit: search.zeit,
        }),
    },
  ]
  const modal = dialog && (
    <AddKeywords
      initial={[...chosen.chosen]}
      origin="domains"
      preset={market}
      tracked={dialog === 'track'}
      close={() => setDialog(undefined)}
      done={(website, _result, submitted) => {
        setDialog(undefined)
        chosen.clear()
        openSite(website, submitted.tracked ? '/rankings' : '/datenbank', {
          ...regionParams(submitted),
          ...(submitted.tracked && { ansicht: 'keywords' }),
          kwLocation: submitted.location ?? undefined,
          zeit: search.zeit ?? '30',
        })
      }}
    />
  )
  return { actions, modal }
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
