import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  backlinkSorts,
  tableFilters,
  type BacklinkDomainRow,
  type BacklinkTable,
  type BacklinkTableName,
  type BacklinkTableQuery,
} from '@crawlfoundry/contracts/backlinks'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  Pager,
  Segments,
  SelectionBar,
  type Column,
} from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { taskLimit, useReferrerPrices, VerdictCell, type LinkActions } from './backlinks-actions.tsx'
import { Duo, useOpened } from './backlinks-duo.tsx'
import { ExportBacklinks } from './backlinks-export.tsx'
import { FullList } from './backlinks-full.tsx'
import type { ReferrerFetch } from './backlinks-fetch.tsx'
import { FetchLinks, Pane, paneRows } from './backlinks-pane.tsx'
import { PackEmpty, PackLine, Quiet, type Packs } from './backlinks-parts.tsx'
import {
  kindTints,
  kindLabels,
  linkId,
  listColumns,
  placeLabels,
  rowId,
  rowName,
  useColumns,
  type AnyRow,
} from './backlinks-rows.tsx'
import {
  foreignList,
  LinksSlot,
  SecondList,
  useRowSource,
  type SecondLinks,
} from './backlinks-second.tsx'
import {
  backlinkSearch,
  number,
  pageKey,
  useBacklinks,
  useLinkSearch,
  useSearchPages,
  type BacklinkTarget,
} from './backlinks-state.ts'
import {
  Bands,
  Bars,
  linkKinds,
  linkPlaces,
  linkSources,
  sourceTints,
  sourceLabels,
  Strip,
  useLook,
} from './backlinks-strip.tsx'
import { NoRows, standText, TargetTools, type TargetLinks } from './backlinks-target.tsx'
import { LoadProblem } from './evidence.tsx'
import { disavowText, fileCheck } from './export-backlinks.ts'
import { downloadText } from './delimited.ts'
import { useSiteQuery } from './feature-state.tsx'
import { useMarketExport } from './market-export.tsx'
import { pagerText } from './overview-pager.ts'
import { targetSearch } from './target-search.ts'

const tables = ['domains', 'links', 'anchors', 'pages'] as const satisfies BacklinkTableName[]
const tableLabels = {
  domains: 'b2DomainsShort',
  links: 'lnSingle',
  anchors: 'lnAnchors',
  pages: 'lnTargetPages',
} as const
const tableNames = {
  domains: 'b2Table_domains',
  links: 'b2Table_links',
  anchors: 'b2Table_anchors',
  pages: 'b2Table_pages',
} as const
const defaultSort = {
  domains: 'authority',
  links: 'authority',
  anchors: 'links',
  pages: 'links',
} as const
const narrowing = ['blBand', 'blKind', 'blPlace', 'blOrigin'] as const
const sizes = [10, 25, 50, 100] as const

export const openTable = (search: Search): BacklinkTableName => search.blTable ?? 'domains'

// The list a person chose, its filters, order and page, all from the address.
function useList(target: BacklinkTarget, table: BacklinkTableName, saved: string) {
  const { search, go } = usePage()
  const api = useBacklinks()
  const { domain, own, span, at, part } = target
  const filters = tableFilters(table, part)
  const filter = filters.includes(search.filter ?? '') ? (search.filter as string) : 'all'
  const sort = (backlinkSorts[table] as readonly string[]).includes(search.blSort ?? '')
    ? (search.blSort as string)
    : defaultSort[table]
  const descending = search.direction !== 'asc'
  const size = Number(search.blSize ?? 10) as (typeof sizes)[number]
  const page = Math.max(1, search.page ?? 1)
  const text = search.blText ?? ''
  const byLink = table === 'domains' || table === 'links'
  const band = byLink && search.blBand !== undefined ? Number(search.blBand) : undefined
  const base = {
    ...{ domain, span },
    ...(at && { at }),
    ...(part && { target: part }),
  }
  // The own website also knows domains from Search Console and its visitors.
  const others = own && !part && !at
  const request = {
    ...base,
    ...{ table, filter, sort, descending, text },
    ...(band !== undefined && { minAuthority: band, maxAuthority: band === 90 ? 100 : band + 9 }),
    ...(byLink && search.blKind && { kind: search.blKind }),
    ...(byLink && search.blPlace && { place: search.blPlace }),
    ...(table === 'domains' &&
      others && { others, ...(search.blOrigin && { origin: search.blOrigin }) }),
  } satisfies BacklinkTableQuery
  // A list fetched or deleted for the chosen part changes the rows.
  const query = useSiteQuery(
    ['backlinks-table', request, saved, { part: table, page, size }],
    (signal) => api.table({ ...request, page, size }, signal),
  )
  const change = (patch: Partial<Search>, replace = true) =>
    go(
      '/backlinks',
      backlinkSearch(search, {
        ...{ blView: 'links', blTable: table, filter: search.filter, blSort: search.blSort },
        ...{ direction: search.direction, blSize: search.blSize, blText: search.blText },
        ...Object.fromEntries(narrowing.map((key) => [key, search[key]])),
        ...{ page: undefined, blOpen: undefined, ...patch },
      }),
      replace,
    )
  return { base, request, query, filter, sort, descending, size, page, text, others, change }
}

// How many rows each of the four lists has, for the switch above them.
function useAmounts(base: Pick<BacklinkTableQuery, 'domain' | 'span'>, others: boolean, saved: string) {
  const api = useBacklinks()
  return useSiteQuery(['backlinks-amounts', base, others, saved], async (signal) => {
    const found = await Promise.all(
      tables.map((table) =>
        api.table(
          { ...base, table, size: 10, ...(table === 'domains' && others && { others }) },
          signal,
        ),
      ),
    )
    return new Map(found.map((data) => [data.table, data.counts.all ?? data.total]))
  })
}

// A row named in the address may stand on another page of its list.
function useOpenRow(
  { base, others }: Pick<ReturnType<typeof useList>, 'base' | 'others'>,
  table: BacklinkTableName,
  rows: AnyRow[] | undefined,
  id: string | undefined,
) {
  const api = useBacklinks()
  const here = id === undefined ? undefined : rows?.find((row) => rowId(row) === id)
  const query = useSiteQuery(
    ['backlinks-row', base, table, id],
    async (signal) => {
      const name = id ?? ''
      const [from = '', to = ''] = name.split(' ')
      const narrow =
        table === 'links'
          ? { to }
          : { text: (table === 'pages' ? (URL.parse(name)?.pathname ?? name) : name).slice(0, 200) }
      for (const filter of ['all', 'lost'] as const) {
        if (!tableFilters(table, base.target).includes(filter)) continue
        const found = await api.table(
          {
            ...{ ...base, table, filter, size: 100, ...narrow },
            ...(table === 'domains' && others && { others }),
          },
          signal,
        )
        const row = (found.rows as AnyRow[]).find(
          (item) => rowId(item) === (to ? from + ' ' + to : name),
        )
        if (row) return row
      }
      return null
    },
    id !== undefined && !!rows && !here,
  )
  return { row: here ?? query.data ?? undefined, missing: !here && query.data === null }
}

const enterColumn = (t: ReturnType<typeof usePage>['t']): Column<AnyRow> => ({
  id: 'go',
  title: '',
  mobile: true,
  header: <span className="sr">{t('lnDetails')}</span>,
  display: () => <Icon name="next" />,
})

// The boxes in front of the rows of one page. Rows that are about to make room for the next page
// cannot be chosen, the choice would be gone with them.
function useSelect(
  rows: AnyRow[],
  leaving: boolean,
  chosen: string[],
  setChosen: (keys: string[]) => void,
) {
  const { t } = usePage()
  // Several links can share an address whose path is not stored.
  const keyOf = (row: AnyRow) =>
    rowId(row) + ('from' in row && (row.fromCut || row.toCut) ? '>' + String(rows.indexOf(row)) : '')
  const all = rows.length > 0 && rows.every((row) => chosen.includes(keyOf(row)))
  const select: Column<AnyRow> = {
    ...{ id: 'select', title: t('b2SelectPage'), mobile: true },
    header: (
      <Check
        hiddenLabel
        label={t('b2SelectPage')}
        checked={all}
        disabled={leaving}
        change={(on) => setChosen(on ? rows.map(keyOf) : [])}
      />
    ),
    display: (row) => (
      <Check
        hiddenLabel
        label={t('b2SelectRow', { name: rowName(row, t) })}
        checked={chosen.includes(keyOf(row))}
        disabled={leaving}
        change={(on) => setChosen(on ? [...chosen, keyOf(row)] : chosen.filter((k) => k !== keyOf(row)))}
      />
    ),
  }
  return { keyOf, select }
}

// The switch between the four lists, the part of the website, the search and, on a phone, the filters.
function ListHead({
  table,
  target,
  links,
  second,
  data,
  text,
  setText,
  invalid,
  amounts,
  foreign,
  active,
  clear,
  filter,
}: {
  table: BacklinkTableName
  target: BacklinkTarget
  links: TargetLinks
  second: SecondLinks | undefined
  data: BacklinkTable | undefined
  text: string
  setText: (text: string) => void
  invalid: boolean
  amounts: Map<BacklinkTableName, number> | undefined
  // The list of the other supplier stands below, with filters of its own.
  foreign: boolean
  active: number
  clear: () => void
  filter: () => void
}) {
  const { t, locale, search, go } = usePage()
  const amount = (name: BacklinkTableName) => {
    const count = amounts?.get(name)
    return count === undefined ? '' : number(count, locale)
  }
  return (
    <div className="ln-list-head">
      <Segments
        label={t('lnLists')}
        value={table}
        options={tables.map((value) => ({ value, label: t(tableLabels[value]), count: amount(value) }))}
        change={(name) =>
          go(
            '/backlinks',
            backlinkSearch(search, { blView: 'links', blTable: name, blSize: search.blSize }),
            true,
          )
        }
      />
      <span className="ln-tools">
        {active > 0 && !foreign && (
          <Button className="ln-active" title={t('lnClear')} onClick={clear}>
            {t('lnFilters', { count: active })}
            <Icon name="close" />
          </Button>
        )}
        {data && <TargetTools data={data} target={target} links={links} />}
        <LinksSlot second={second} table={table} />
        <Field
          type="search"
          label={t('lnSearch')}
          placeholder={t('lnSearch')}
          value={text}
          change={setText}
          invalid={invalid}
        />
        {invalid && <span role="alert">{t('lnSearchLimit')}</span>}
        {!foreign && (table === 'domains' || table === 'links') && (
          <Button
            icon="filter"
            className="icon-only ln-phone"
            title={t('lnFilter')}
            aria-label={t('lnFilter')}
            onClick={filter}
          />
        )}
      </span>
    </div>
  )
}

function Chips({
  look,
  filter,
  change,
}: {
  look: ReturnType<typeof useLook>
  filter: string
  change: (patch: Partial<Search>) => void
}) {
  const { t, locale } = usePage()
  return (
    <div className="ln-chips table-quick" role="group" aria-label={t('lnLookFirst')}>
      {look.map(({ id, label, count }) => (
        <Button
          key={id}
          variant="ghost"
          className="table-chip"
          aria-pressed={filter === id}
          disabled={!count && filter !== id}
          onClick={() => change({ filter: filter === id ? undefined : id })}
        >
          {label} <b>{number(count, locale)}</b>
        </Button>
      ))}
    </div>
  )
}

// How much of the list is stored, when it is less than the supplier counts.
function ListNote({
  table,
  data,
  part,
}: {
  table: BacklinkTableName
  data: BacklinkTable
  part: BacklinkTarget['part']
}) {
  const { t, locale } = usePage()
  const { excerpt, reported } = data
  const all = data.counts.all ?? 0
  const text = excerpt
    ? t('lnReadOf', {
        shown: number(data.loaded ?? all, locale),
        total: number(reported ?? excerpt.rows, locale),
      })
    : part
      ? standText(data, part, t, locale)
      : table === 'links' && (reported ?? 0) > all
        ? t('lnStrongestOf', { total: number(reported ?? 0, locale) })
        : undefined
  return text ? <span className="sub ln-stand">{text}</span> : null
}

function ListBody({
  table,
  data,
  rows,
  list,
  part,
  columns,
  select,
  keyOf,
  open,
  pick,
  clear,
  nothing,
}: {
  table: BacklinkTableName
  data: BacklinkTable | undefined
  rows: AnyRow[]
  list: ReturnType<typeof useList>
  part: BacklinkTarget['part']
  columns: Column<AnyRow>[]
  select: Column<AnyRow>
  keyOf: (row: AnyRow) => string
  // A row stands open beside it, so only the main columns fit.
  open: boolean
  pick: (id: string) => void
  clear: () => void
  // In place of the rows when nothing is saved.
  nothing: ReactNode
}) {
  const { t, locale, search } = usePage()
  const { blOpen } = search
  const { sort, descending, size, change } = list
  if (!data) return <Loading label={t('loading')} />
  return (
    <>
      <div className="ln-table">
        <DataTable<AnyRow>
          caption={t(tableNames[table])}
          rows={rows}
          columns={
            open ? [select, ...listColumns(table, columns)] : [select, ...columns, enterColumn(t)]
          }
          identify={keyOf}
          marked={(row) => rowId(row) === blOpen}
          pick={(row) => pick(rowId(row))}
          empty={
            nothing || (
              <Quiet
                title={t('lnNoHit')}
                text={t('lnNoHitText')}
                action={<Button onClick={clear}>{t('lnClear')}</Button>}
              />
            )
          }
          serverSort={{
            column: sort,
            descending,
            change: (column, desc) =>
              change({ blSort: column, direction: desc ? undefined : 'asc', blOpen }),
          }}
        />
      </div>
      {rows.length > 0 && (
        <div className="ln-list-foot">
          {!open && <ListNote table={table} data={data} part={part} />}
          <Pager
            page={data.page}
            pageSize={size}
            total={data.total}
            sizes={[...sizes]}
            change={(next) =>
              change({
                blOpen,
                page: next.page > 1 ? next.page : undefined,
                blSize: next.pageSize === 10 ? undefined : (String(next.pageSize) as '25'),
              })
            }
            text={pagerText(t, locale)}
          />
        </div>
      )}
    </>
  )
}

// The filters that narrow the list right now.
const activeFilters = (
  search: Search,
  table: BacklinkTableName,
  { filter, others }: Pick<ReturnType<typeof useList>, 'filter' | 'others'>,
) => [
  ...(filter === 'all' ? [] : ['filter' as const]),
  ...(table === 'domains' || table === 'links'
    ? narrowing.filter((key) => search[key] !== undefined && (key !== 'blOrigin' || others))
    : []),
]
// How many single links are saved, and how many the supplier knows.
const storedOf = (amounts: ReturnType<typeof useAmounts>['data'], data: BacklinkTable | undefined) => ({
  links: amounts?.get('links') ?? 0,
  reported: data?.overview?.links ?? null,
})

function canExtend(
  target: BacklinkTarget,
  data: BacklinkTable | undefined,
  placeholder: boolean,
): data is BacklinkTable {
  return (
    target.own &&
    !target.part &&
    !target.at &&
    !placeholder &&
    data?.domain === target.domain &&
    data.partial === true
  )
}

// Clicks belong to today's list of the own site.
const hasClicks = (target: BacklinkTarget, table: BacklinkTableName) =>
  table === 'pages' && target.own && !target.at

export const listModules = {
  domains: 'referrers',
  links: 'links',
  anchors: 'anchors',
  pages: 'linkPages',
} as const

export function LinksTab({
  target,
  refreshAll,
  links,
  second,
  actions,
  fetch,
  packs,
  withheld,
  exporting,
  exported,
}: {
  target: BacklinkTarget
  refreshAll: () => void
  // The lists fetched for the chosen part of the domain.
  links: TargetLinks
  second: SecondLinks | undefined
  actions: LinkActions
  fetch: ReferrerFetch
  packs: Packs
  withheld: (table: BacklinkTableName) => boolean
  exporting: boolean
  exported: () => void
}) {
  const { t, search, go } = usePage()
  const { part } = target
  const canBuy = !!packs.fetch
  const table = openTable(search)
  const saved = links.documents.map((d) => d.id).join()
  const list = useList(target, table, saved)
  const { query, request, base, filter, size, change } = list
  const amounts = useAmounts(base, list.others, saved)
  const { text, setText, invalid } = useLinkSearch(list.text, change)
  const [chosen, setChosen] = useState<string[]>([])
  const [filtering, setFiltering] = useState(false)
  const [picking, setPicking] = useState(false)
  const { blOpen } = search
  const scope = JSON.stringify(request) + list.page + size
  useEffect(() => setChosen([]), [scope])
  const foreign = foreignList(second, table)
  const data = query.data?.table === table ? query.data : undefined
  const rows = useMemo(() => (data?.rows ?? []) as AnyRow[], [data])
  const sourceOf = useRowSource(second, table, data?.date)
  const found = useOpenRow(list, table, data && rows, foreign ? undefined : blOpen)
  const { pick, close, box } = useOpened(blOpen)
  const open = found.row
  useEffect(() => {
    if (found.missing) close()
  }, [found.missing])
  const pages = useSearchPages(target.span, hasClicks(target, table))
  const clicks = (url: string) => (pages instanceof Map ? pages.get(pageKey(url) ?? '') : undefined)
  const refresh = () => {
    query.refetch().catch(() => undefined)
    amounts.refetch().catch(() => undefined)
  }
  const unsaved =
    data?.table === 'domains'
      ? data.rows.flatMap((row) => (row.saved === null && !onlyOwn(row) ? [row.domain] : []))
      : []
  const costs = useReferrerPrices(target, unsaved, canBuy, refresh)
  const columns = useColumns({
    ...{ table, rows, part: !!part },
    tools: {
      ...{ open: blOpen, pick: (row) => pick(rowId(row)), sourceOf, clicks },
      missing: (row) =>
        costs.canBuy && costs.of(row.domain)?.maximumCents ? (
          <FetchLinks {...{ domain: row.domain, costs, fetch, label: 'lnGetLinks', variant: 'link' }} />
        ) : (
          t(costs.of(row.domain)?.running ? 'lnGetting' : 'lnNotFetched')
        ),
      verdict: (row) => (
        <VerdictCell
          verdict={actions.verdicts.get(linkId(row))}
          pending={actions.checking}
          check={
            actions.may && row.state !== 'lost' && !row.fromCut ? () => actions.verify([row]) : undefined
          }
        />
      ),
    },
  })
  const { keyOf, select } = useSelect(rows, query.isPlaceholderData, chosen, setChosen)
  const picked = rows.filter((row) => chosen.includes(keyOf(row)))
  const active = activeFilters(search, table, list)
  const clear = () =>
    change({
      ...{ filter: undefined, blText: undefined },
      ...Object.fromEntries(narrowing.map((key) => [key, undefined])),
    })
  const look = useLook(table, data)
  const openRow = (name: BacklinkTableName, id: string) =>
    go(
      '/backlinks',
      name === table
        ? { ...search, blOpen: id }
        : backlinkSearch(search, { blView: 'links', blTable: name, blOpen: id }),
      name === table,
    )
  const head = (
    <ListHead
      {...{ table, target, links, second, data, text, setText, invalid }}
      amounts={amounts.data}
      foreign={!!foreign}
      active={active.length}
      clear={clear}
      filter={() => setFiltering(true)}
    />
  )
  if (foreign)
    return (
      <section className="panel ln-panel" aria-label={t(tableNames[table])}>
        <SecondList
          key={table}
          {...foreign}
          text={invalid ? list.text : text}
          toolbar={head}
          exporting={exporting}
          exported={exported}
        />
      </section>
    )
  const pristine = data && !data.counts.all && !data.total && !active.length && !list.text
  // No list was fetched, and the own sources know nothing either.
  const instead = pristine && !data.date && !part && (
    <PackEmpty
      packs={packs}
      id="links"
      kept={withheld(table)}
      label={t(tableNames[table])}
      columns={columns.map(({ title }) => title)}
    />
  )
  return (
    <>
      {!instead && !query.isError && (
        <Strip table={table} data={data} filter={filter} change={(patch) => change(patch)} />
      )}
      {!instead && data && !part && !target.at && (
        <PackLine packs={packs} id="links" own={!data.date && data.total > 0 ? data.total : undefined} />
      )}
      <section className="panel ln-panel" aria-label={t(tableNames[table])}>
        {head}
        {canBuy && canExtend(target, data, query.isPlaceholderData) && (
          <FullList
            key={data.workspaceId + table}
            data={data}
            module={listModules[table]}
            refresh={refreshAll}
          />
        )}
        {!instead && <Chips look={look} filter={filter} change={change} />}
        {actions.problem}
        {query.isError ? (
          <LoadProblem query={query} />
        ) : (
          instead || (
            <Duo
              open={open && blOpen}
              long={rows.length > paneRows}
              box={box}
              close={close}
              list={
                <ListBody
                  {...{ table, data, rows, list, part, columns, select, keyOf, pick, clear }}
                  open={!!open}
                  nothing={
                    pristine && (
                      <NoRows
                        data={data}
                        part={part}
                        withheld={withheld(table)}
                        columns={columns.map(({ title }) => title)}
                        whole={() => change({ ...targetSearch(undefined), filter: undefined })}
                        aim={links.aimOf(table)}
                        buy={links.buy}
                      />
                    )
                  }
                />
              }
              side={
                open && (
                  <Pane
                    key={table + rowId(open)}
                    table={table}
                    row={open}
                    target={target}
                    rows={rows.length}
                    clicks={'url' in open ? clicks(open.url) : undefined}
                    stored={storedOf(amounts.data, data)}
                    tools={{ actions, fetch, canBuy, refresh, close, openRow }}
                  />
                )
              }
            />
          )
        )}
      </section>
      <Picked
        rows={picked}
        data={data}
        target={target}
        actions={actions}
        clear={(done) => setChosen((keys) => (done ? keys.filter((key) => !done.includes(key)) : []))}
        save={() => setPicking(true)}
      />
      {(exporting || picking) && data && (
        <ExportBacklinks
          target={target}
          query={request}
          data={data}
          picked={picked}
          fromSelection={picking}
          filtered={active.length > 0 || !!list.text}
          close={() => {
            setPicking(false)
            exported()
          }}
        />
      )}
      {filtering && data && (
        <FilterWindow
          data={data}
          filter={filter}
          change={(patch) => change(patch)}
          close={() => setFiltering(false)}
        />
      )}
    </>
  )
}

// Known from Search Console or the visitors alone, so there is nothing to fetch.
const onlyOwn = ({ origins }: BacklinkDomainRow) => !!origins && !origins.includes('links')

// ---------------------------------------------------------------- chosen rows

function Picked({
  rows,
  data,
  target,
  actions,
  clear,
  save,
}: {
  rows: AnyRow[]
  data: BacklinkTable | undefined
  target: BacklinkTarget
  actions: LinkActions
  clear: (done?: string[]) => void
  save: () => void
}) {
  const { t, locale } = usePage()
  const copy = useMarketExport([data?.date, data?.fetched, rows])
  const [disavow, showDisavow] = useState(false)
  if (!rows.length || !data) return copy.problem ?? null
  const domains = rows.flatMap((row) => ('domain' in row ? [row] : []))
  const links = rows.flatMap((row) =>
    'from' in row && row.state !== 'lost' && !row.fromCut ? [row] : [],
  )
  const lost = domains.filter((row) => row.state === 'lost').map(({ domain }) => domain)
  const taskLabel = t('lnTasks', { count: Math.min(taskLimit, lost.length) })
  const checkable = domains.filter((row) => row.state !== 'lost' && row.saved)
  const names = domains.map(({ domain }) => domain)
  const text = target.own ? disavowText(rows) : null
  // Addresses alone, one per line. They need the same check as a file.
  const copyAddresses = () => {
    const text = rows
      // An address without its path would lead to another page.
      .filter((row) => !('from' in row && row.fromCut))
      .map((row) =>
        'from' in row ? row.from : 'domain' in row ? row.domain : 'url' in row ? row.url : row.anchor,
      )
      .join('\n')
    copy.run({
      checks: fileCheck(data, target.part),
      write: () => {
        navigator.clipboard.writeText(text).catch(() => undefined)
      },
    })
  }
  const amount = checkable.length + links.length
  return (
    <>
      {copy.problem}
      {disavow && text && (
        <Dialog title={t('lnDisavow')} close={() => showDisavow(false)} closeLabel={t('close')}>
          <p>{t('lnDisavowHint')}</p>
          <pre>{text}</pre>
          <Button
            icon="download"
            disabled={copy.pending}
            onClick={() => {
              showDisavow(false)
              copy.run({
                checks: fileCheck(data, target.part),
                write: () => downloadText('disavow.txt', text),
              })
            }}
          >
            {t('lnDisavow')}
          </Button>
        </Dialog>
      )}
      <SelectionBar
        label={t('b2Selection')}
        count={t('b2Selected', { count: number(rows.length, locale) })}
        actions={[
          ...(text
            ? [
                {
                  id: 'disavow',
                  label: t('lnDisavow'),
                  short: t('lnDisavow'),
                  icon: 'download' as const,
                  priority: 7,
                  disabled: copy.pending,
                  run: () => showDisavow(true),
                },
              ]
            : []),
          ...(actions.may && amount
            ? [
                {
                  ...{ id: 'check', label: t('lnCheckSelected'), short: t('lnCheckShort') },
                  ...{ icon: 'checked' as const, priority: 1, disabled: actions.checking },
                  run: () =>
                    links.length
                      ? actions.verify(links)
                      : actions.verifyDomains(checkable.map(({ domain }) => domain)),
                },
              ]
            : []),
          ...(actions.tasks && lost.length
            ? [
                {
                  ...{
                    id: 'task',
                    label: taskLabel,
                    short: lost.length > taskLimit ? taskLabel : t('lnTaskShort'),
                  },
                  ...{ icon: 'list' as const, priority: 2, disabled: actions.tasking },
                  run: () => actions.task(lost, 'lost', clear),
                },
              ]
            : []),
          ...(actions.marks && names.length
            ? [
                {
                  ...{ id: 'star', label: t('lnRemember'), short: t('lnRememberShort') },
                  ...{ icon: 'star' as const, priority: 3 },
                  run: () => {
                    actions.mark(names, 'important')
                    clear()
                  },
                },
                {
                  ...{ id: 'ignore', label: t('lnIgnore'), short: t('lnIgnore') },
                  ...{ icon: 'unwatch' as const, priority: 5 },
                  run: () => {
                    actions.mark(names, 'ignored')
                    clear()
                  },
                },
              ]
            : []),
          {
            ...{ id: 'copy', label: t('b2Copy'), short: t('b2Copy'), icon: 'copy' as const },
            ...{ priority: 6, disabled: copy.pending, run: copyAddresses },
          },
          {
            ...{ id: 'export', label: t('klExportSelected'), short: t('klExport') },
            ...{ icon: 'download' as const, priority: 4, run: save },
          },
        ]}
        close={() => clear()}
        closeLabel={t('close')}
        moreLabel={t('b2More')}
      />
    </>
  )
}

// ---------------------------------------------------------------- filters on a phone

const parts = {
  authority: 'b2Authority',
  kind: 'lnKind',
  place: 'lnPlace',
  source: 'lnKnownFrom',
} as const
function FilterWindow({
  data,
  filter,
  change,
  close,
}: {
  data: BacklinkTable
  filter: string
  change: (patch: Partial<Search>) => void
  close: () => void
}) {
  const { t, search } = usePage()
  const [part, setPart] = useState<keyof typeof parts>('authority')
  const { groups } = data
  if (!groups) return null
  const { origins } = groups
  return (
    <Dialog title={t('lnFilter')} close={close} closeLabel={t('close')} dismissible settled>
      <div className="stack compact ln-filter">
        <Segments
          label={t('lnFilter')}
          value={part}
          options={(Object.keys(parts) as (keyof typeof parts)[])
            .filter((id) => id !== 'source' || origins)
            .map((value) => ({ value, label: t(parts[value]) }))}
          change={setPart}
        />
        {part === 'authority' ? (
          <Bands
            bands={groups.bands}
            chosen={search.blBand}
            strong={filter === 'strong'}
            pick={(band) => change({ blBand: band as Search['blBand'] })}
          />
        ) : part === 'kind' ? (
          <Bars
            bars={linkKinds.map((id) => ({
              ...{ id, label: t(kindLabels[id]), count: groups.kinds[id] ?? 0, tint: kindTints[id] },
            }))}
            chosen={search.blKind}
            pick={(id) => change({ blKind: id as Search['blKind'] })}
          />
        ) : part === 'place' ? (
          <Bars
            bars={linkPlaces.map((id) => ({
              ...{ id, label: t(placeLabels[id]), count: groups.places[id] ?? 0 },
              tint: 'd1',
            }))}
            chosen={search.blPlace}
            pick={(id) => change({ blPlace: id as Search['blPlace'] })}
          />
        ) : (
          <Bars
            bars={linkSources.map((id) => ({
              ...{ id, label: t(sourceLabels[id]), count: origins?.[id] ?? 0, tint: sourceTints[id] },
            }))}
            chosen={search.blOrigin}
            pick={(id) => change({ blOrigin: id as Search['blOrigin'] })}
          />
        )}
        <div className="actions end">
          <Button variant="primary" onClick={close}>
            {t('lnShowRows', { count: data.total })}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
