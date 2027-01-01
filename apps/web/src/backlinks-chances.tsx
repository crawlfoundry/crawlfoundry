import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type {
  BacklinkDomainRow,
  BacklinkTableName,
  BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import type { LinkGapQuery } from '@crawlfoundry/contracts/competitor-insights'
import {
  Button,
  DataTable,
  Field,
  Icon,
  Loading,
  Segments,
  SelectionBar,
  TimeChart,
  type Column,
} from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { canRedirect, taskLimit, type LinkActions, type PageTask } from './backlinks-actions.tsx'
import { ExportChances, gapChecks, listChecks, useChanceCopy } from './backlinks-chance-export.tsx'
import { List, NoHit, pageOf, useChange } from './backlinks-chance-list.tsx'
import { Delta, scaleFloor } from './backlinks-charts.tsx'
import { BackToList } from './backlinks-duo.tsx'
import type { ReferrerFetch } from './backlinks-fetch.tsx'
import { Pane, paneRows } from './backlinks-pane.tsx'
import { PackEmpty, packOf, PackQuiet, packState, Quiet, type Packs } from './backlinks-parts.tsx'
import { type PanePage, HostName, pathOf, Spam, StateMark, Strength } from './backlinks-rows.tsx'
import type { SitePage } from './backlinks-search-gap-data.ts'
import { unlinkedPages } from './backlinks-summary.tsx'
import {
  authorityTone,
  backlinkSearch,
  longDay,
  monthName,
  number,
  pageKey,
  useBacklinks,
  useLinkSearch,
  type BacklinkTarget,
  type SearchPage,
} from './backlinks-state.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'

// The third tab: what the competitors have and this website does not, what it lost and which of
// its own pages waste links (docs/backlinks.md).

type GapAnswer = Awaited<ReturnType<ReturnType<typeof useBacklinks>['gaps']>>
type GapRow = GapAnswer['rows'][number]
type Shared = { target: BacklinkTarget; view: BacklinkView; packs: Packs; actions: LinkActions }
const colors = ['d2', 'd5', 'd3', 'd4']
const paint = (i: number) => 'ln-t-' + (colors[i % colors.length] ?? 'none')
// The competitors in one order, so each keeps its colour in the chart, the table and the lists.
type Named = { name: string; tint: string }
const namedRivals = ({ rivals }: BacklinkView, names: string[]): Named[] =>
  [...new Set([...rivals.flatMap((rival) => (rival.own ? [] : [rival.domain])), ...names])].map(
    (name, i) => ({ name, tint: paint(i) }),
  )

// ---------------------------------------------------------------- competitors

function Rivals({ view, packs, missing }: Shared & { missing: Map<string, number> }) {
  const { t, locale } = usePage()
  const { rivals } = view
  const others = rivals.filter((rival) => !rival.own)
  const own = rivals.find((rival) => rival.own)
  const days = [...new Set(rivals.flatMap(({ points }) => points.map(({ date }) => date)))].toSorted()
  const line = (rival: (typeof rivals)[number]) => {
    const values = new Map(rival.points.map((point) => [point.date, point.domains]))
    return {
      label: rival.domain,
      points: days.map((date) => ({ date, value: values.get(date) ?? null })),
    }
  }
  const last = (rival: (typeof rivals)[number]) => rival.points.filter(({ domains }) => domains !== null)
  const value = (count: number | null | undefined) => (count == null ? '–' : number(count, locale))
  const columns: Column<(typeof rivals)[number]>[] = [
    {
      ...{ id: 'site', title: t('lnSite'), mobile: true, sort: ({ domain }) => domain },
      display: (rival) => (
        <span className="ln-rival">
          <i className={rival.own ? 'ln-t-d1' : paint(others.indexOf(rival))} aria-hidden="true" />
          <b className="ln-clip" title={rival.domain}>
            <HostName name={rival.domain} />
          </b>
        </span>
      ),
    },
    {
      ...{ id: 'domains', title: t('b2DomainsShort'), mobile: true, numeric: true },
      sort: (rival) => last(rival).at(-1)?.domains ?? -1,
      display: (rival) => {
        const known = last(rival)
        const [before, now] = [known.at(-2)?.domains, known.at(-1)?.domains]
        return (
          <span className="ln-pair">
            {before != null && now != null && <Delta value={now - before} />}
            <b className="bl2-num">{value(now)}</b>
          </span>
        )
      },
    },
    {
      ...{ id: 'authority', title: t('b2Authority'), numeric: true },
      sort: (rival) => last(rival).at(-1)?.authority ?? -1,
      display: (rival) => {
        const strength = last(rival).at(-1)?.authority
        return strength == null ? (
          '–'
        ) : (
          <b className={'bl2-num ' + authorityTone(strength)}>{strength}</b>
        )
      },
    },
    {
      ...{ id: 'links', title: t('b2Backlinks'), numeric: true },
      sort: (rival) => last(rival).at(-1)?.links ?? -1,
      display: (rival) => value(last(rival).at(-1)?.links),
    },
    {
      ...{ id: 'missing', title: t('lnYouMiss'), mobile: true, numeric: true },
      sort: (rival) => (rival.own ? -1 : (missing.get(rival.domain) ?? -1)),
      display: (rival) => (
        <b className="bl2-num">{rival.own ? '–' : value(missing.get(rival.domain))}</b>
      ),
    },
  ]
  if (!others.some(({ points }) => points.length))
    return (
      <section className="panel ln-card" aria-label={t('b2Rivals')}>
        <header className="panel-title">
          <h2>{t('b2Rivals')}</h2>
        </header>
        <PackQuiet packs={packs} id="competition" />
      </section>
    )
  return (
    <div className="ln-cols rivals">
      <section className="panel ln-card" aria-label={t('lnRivalGrowth')}>
        <header className="panel-title">
          <h2>{t('lnRivalGrowth')}</h2>
        </header>
        <div className="ln-growth">
          {own && days.length > 1 && (
            <TimeChart
              title={t('lnRivalGrowth')}
              series={line(own)}
              others={others.map(line)}
              display={(count) => Math.round(count).toLocaleString(locale)}
              tick={(day) => monthName(day, locale)}
              source="backlinks"
              floor={scaleFloor(rivals.flatMap(({ points }) => points.map(({ domains }) => domains)))}
              height={Math.max(212, rivals.length * 54 - 40)}
              legend={false}
              rows={() => null}
            />
          )}
        </div>
      </section>
      <section className="panel ln-card" aria-label={t('lnYouAndRivals')}>
        <header className="panel-title">
          <h2>{t('lnYouAndRivals')}</h2>
        </header>
        <div className="ln-table ln-fill-table">
          <DataTable
            caption={t('lnYouAndRivals')}
            rows={rivals}
            columns={columns}
            identify={({ domain }) => domain}
            marked={(rival) => rival.own}
            empty={null}
          />
        </div>
      </section>
    </div>
  )
}

// ---------------------------------------------------------------- missing domains

const gapSorts = ['domain', 'authority', 'spam', 'links', 'rivals'] as const
const isGapSort = (value: string | undefined): value is (typeof gapSorts)[number] =>
  (gapSorts as readonly string[]).includes(value ?? '')

function Who({ row, rivals }: { row: GapRow; rivals: Named[] }) {
  const { t } = usePage()
  const label = t('lnLinksTo', { names: row.rivals.join(', ') })
  return (
    <span className="ln-who" title={label}>
      {rivals.map(({ name, tint }) => (
        <i key={name} className={tint + (row.rivals.includes(name) ? ' on' : '')} aria-hidden="true" />
      ))}
      <span className="sub">{t('lnOfRivals', { count: row.rivals.length, total: rivals.length })}</span>
    </span>
  )
}

function GapPane({
  row,
  rivals,
  actions,
  changed,
  close,
}: {
  row: GapRow
  rivals: Named[]
  actions: LinkActions
  changed: () => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const important = row.flag === 'important'
  return (
    <section className="ln-side" id="ln-side" aria-label={row.domain}>
      <header className="ln-side-head">
        <BackToList close={close} />
        <div className="ln-side-name">
          <h2>
            <span className="ln-clip" title={row.domain}>
              {row.domain}
            </span>
          </h2>
          <small className="sub ln-line">
            {row.spam !== null && (
              <span title={t('lnSpamHint')}>
                {t('lnSpam')} <Spam value={row.spam} />
              </span>
            )}
            <span>{t('lnLinkCount', { count: row.links })}</span>
            {row.first && <span>{t('lnSince', { date: longDay(row.first, locale) })}</span>}
          </small>
        </div>
        <div className="ln-side-acts">
          {actions.marks && (
            <>
              <Button
                variant="ghost"
                icon="star"
                className={'icon-only' + (important ? ' ln-star-on' : '')}
                title={t(important ? 'lnForget' : 'lnRemember')}
                aria-label={t(important ? 'lnForget' : 'lnRemember')}
                aria-pressed={important}
                onClick={() => actions.mark([row.domain], important ? null : 'important')}
              />
              <Button
                variant="ghost"
                icon="unwatch"
                className="icon-only"
                title={t('lnIgnore')}
                aria-label={t('lnIgnore')}
                onClick={() => {
                  actions.mark([row.domain], 'ignored')
                  close()
                }}
              />
            </>
          )}
          <a
            className="btn ghost icon-only"
            href={'https://' + row.domain}
            target="_blank"
            rel="noreferrer noopener"
            title={t('lnOpenSite')}
            aria-label={t('lnOpenSite')}
          >
            <Icon name="external" />
          </a>
          <Button
            variant="ghost"
            icon="close"
            className="icon-only ln-shut"
            title={t('close')}
            aria-label={t('close')}
            onClick={close}
          />
        </div>
      </header>
      <dl className="ln-facts ln-pad">
        <div>
          <dt>{t('b2Authority')}</dt>
          <dd>
            <Strength value={row.authority} />
          </dd>
        </div>
        <div>
          <dt>{t('b2Links')}</dt>
          <dd>{number(row.links, locale)}</dd>
        </div>
        <div>
          <dt>{t('b2FirstSeen')}</dt>
          <dd>{row.first ? longDay(row.first, locale) : '–'}</dd>
        </div>
      </dl>
      <h3 className="ln-more">{t('lnWhoIsLinked')}</h3>
      <ul className="ln-rows ln-linked">
        {rivals.map(({ name, tint }) => {
          const on = row.rivals.includes(name)
          return (
            <li key={name}>
              <i className={tint + (on ? ' on' : '')} />
              <span className="ln-row-text">
                <b>{name}</b>
              </span>
              <span className={on ? 'ln-good' : 'sub'}>{t(on ? 'lnLinked' : 'lnNotLinked')}</span>
            </li>
          )
        })}
      </ul>
      {actions.tasks && (
        <footer className="ln-side-foot">
          <span className="sub">{t('lnTaskHint')}</span>
          <Button
            icon="list"
            disabled={actions.tasking}
            onClick={() => actions.task([row.domain], 'gaps', changed)}
          >
            {t('lnTask')}
          </Button>
        </footer>
      )}
    </section>
  )
}

const gapFilters = {
  all: {},
  strong: { authority: { min: 60 } },
  two: { minRivals: 2 },
} as const satisfies Record<string, LinkGapQuery>

export function useGaps({ target, packs }: Pick<Shared, 'target' | 'packs'>) {
  const { search } = usePage()
  const api = useBacklinks()
  const there = packState(packOf(packs, 'competition')) !== 'withheld' && target.own && !target.at
  // How many domains each filter leaves and how many each competitor has alone.
  const sums = useSiteQuery(
    ['backlinks-gap-sums', target.domain, there],
    async (signal) => {
      const all = await api.gaps({ limit: 1 }, signal)
      const names = all.compared.map(({ domain }) => domain)
      const count = async (query: LinkGapQuery) => (await api.gaps({ limit: 1, ...query }, signal)).total
      const [strong, two, every, ...each] = await Promise.all([
        count(gapFilters.strong),
        count(gapFilters.two),
        count({ minRivals: Math.max(1, names.length) }),
        ...names.map((name) => count({ rivals: [name] })),
      ])
      return {
        ...{ names, all: all.total, strong, two, every },
        each: new Map(names.map((name, i) => [name, each[i] ?? 0])),
      }
    },
    there,
  )
  const names = sums.data?.names ?? []
  const { page, size } = pageOf(search)
  const filter = ['strong', 'two', 'every'].includes(search.filter ?? '') ? search.filter! : 'all'
  const sort = isGapSort(search.blSort) ? search.blSort : 'rivals'
  const shown: LinkGapQuery = {
    ...(filter === 'every'
      ? { minRivals: Math.max(1, names.length) }
      : gapFilters[filter as keyof typeof gapFilters]),
    ...(search.blText?.trim() && { search: search.blText.trim() }),
    ...{ sort, direction: search.direction === 'asc' ? 'asc' : 'desc' },
  }
  const query = { ...shown, limit: size, ...(page > 1 && { cursor: String((page - 1) * size) }) }
  const list = useSiteQuery(
    ['backlinks-gaps', target.domain, there, shown, { part: 'gaps', page, size }],
    (signal) => api.gaps(query, signal),
    there && names.length > 0 && search.blWin === undefined,
  )
  return { sums, names, list, filter, sort, there, shown }
}
type Gaps = ReturnType<typeof useGaps>

function GapList({
  gaps,
  view,
  packs,
  actions,
  chosen,
  choose,
}: Pick<Shared, 'view' | 'packs' | 'actions'> & {
  gaps: Gaps
  chosen: string[]
  choose: (ids: string[]) => void
}) {
  const { t, locale, search } = usePage()
  const change = useChange()
  const { sums, names, list, filter, sort } = gaps
  const state = packState(packOf(packs, 'competition'))
  const rivals = namedRivals(view, names).filter(({ name }) => names.includes(name))
  if (search.blAt) return <Quiet title={t('lnGapDomains')} text={t('lnGapsLatest')} />
  if (sums.isError) return <LoadProblem query={sums} />
  if (list.isError) return <LoadProblem query={list} />
  const titles = [t('b2Domain'), t('b2Authority'), t('lnLinked'), t('b2Links'), t('lnSpam')]
  if (gaps.there && !sums.data) return <Loading label={t('loading')} />
  if (!names.length)
    return <PackEmpty packs={packs} id="competition" label={t('lnGapDomains')} columns={titles} />
  const task = (row: GapRow) => (
    <Button
      variant="link"
      title={t('lnTaskHint')}
      disabled={actions.tasking}
      onClick={() => actions.task([row.domain], 'gaps')}
    >
      {t('lnTaskShort')}
    </Button>
  )
  const columns: Column<GapRow>[] = [
    {
      ...{ id: 'domain', title: t('b2Domain'), mobile: true, sort: () => 0 },
      display: (row) => (
        <>
          <HostName name={row.domain} />
          {row.flag === 'important' && <Icon name="star" />}
        </>
      ),
    },
    {
      ...{ id: 'authority', title: t('b2Authority'), mobile: true, numeric: true, sort: () => 0 },
      display: (row) => <Strength value={row.authority} />,
    },
    {
      ...{ id: 'rivals', title: t('lnLinked'), mobile: true, numeric: true, sort: () => 0 },
      display: (row) => <Who row={row} rivals={rivals} />,
    },
    {
      ...{ id: 'links', title: t('b2Links'), numeric: true, sort: () => 0 },
      display: (row) => number(row.links, locale),
    },
    {
      ...{ id: 'spam', title: t('lnSpam'), numeric: true, sort: () => 0 },
      display: (row) => <Spam value={row.spam} />,
    },
    {
      ...{ id: 'first', title: t('b2FirstSeen'), numeric: true },
      display: (row) => (row.first ? longDay(row.first, locale) : '–'),
    },
    ...(actions.tasks
      ? [{ ...{ id: 'task', title: t('lnTaskShort'), numeric: true }, display: task }]
      : []),
  ]
  const chips = [
    ['all', t('b2All'), sums.data?.all],
    ...(names.length > 2 ? [['every', t('lnByAll', { count: names.length }), sums.data?.every]] : []),
    ...(names.length > 1 ? [['two', t('lnByTwo'), sums.data?.two]] : []),
    ['strong', t('b2StrongDomains'), sums.data?.strong],
  ] as [string, string, number | undefined][]
  const nothing = sums.data?.all === 0
  return (
    <>
      <div className="ln-chips always table-quick" role="group" aria-label={t('lnFilter')}>
        {chips.map(([id, label, count]) => (
          <Button
            key={id}
            variant="ghost"
            className="table-chip"
            aria-pressed={filter === id}
            disabled={!count && filter !== id}
            onClick={() => change({ filter: id === 'all' ? undefined : id })}
          >
            {label} {count !== undefined && <b>{number(count, locale)}</b>}
          </Button>
        ))}
        {state === 'running' && <span className="sub">{t('lnComing')}</span>}
        {state === 'failed' && <span className="ln-bad">{t('lnRivalsFailed')}</span>}
      </div>
      <List<GapRow>
        caption={t('lnGapDomains')}
        rows={list.data?.rows}
        columns={columns}
        kept={['authority', 'rivals']}
        idOf={({ domain }) => domain}
        total={list.data?.total ?? 0}
        sort={{ column: sort, descending: search.direction !== 'asc' }}
        chosen={chosen}
        choose={choose}
        empty={
          nothing ? (
            <Quiet title={t('lnNoGaps')} text={t('lnNoGapsText')} />
          ) : (
            <NoHit clear={() => change({ filter: undefined, blText: undefined })} />
          )
        }
        side={(row) => (
          <GapPane
            key={row.domain}
            row={row}
            rivals={rivals}
            actions={actions}
            changed={() => {
              list.refetch().catch(() => undefined)
            }}
            close={() => change({ blOpen: undefined, page: search.page })}
          />
        )}
      />
    </>
  )
}

// ---------------------------------------------------------------- lost domains

const lostSorts = ['domain', 'authority', 'links'] as const
function useLost({ target, view }: Pick<Shared, 'target' | 'view'>) {
  const { search } = usePage()
  const api = useBacklinks()
  const { page, size } = pageOf(search)
  const sort = lostSorts.find((id) => id === search.blSort) ?? 'authority'
  const request = {
    ...{ domain: target.domain, span: target.span },
    ...(target.at && { at: target.at }),
    table: 'domains',
    filter: 'lost',
    sort,
    descending: search.direction !== 'asc',
    text: search.blText ?? '',
  } as const
  const active = search.blWin === 'lost'
  const query = useSiteQuery(
    ['backlinks-lost', request, { part: active, page: active ? page : 1, size: active ? size : 10 }],
    (signal) =>
      api.table(
        { ...request, page: active ? page : 1, size: (active ? size : 10) as 10 | 25 | 50 },
        signal,
      ),
    !!view.modules.referrers,
  )
  return { query, sort, request }
}

function LostList({
  lost: { query, sort },
  view,
  packs,
  actions,
  chosen,
  choose,
  pane,
}: Shared & {
  lost: ReturnType<typeof useLost>
  chosen: string[]
  choose: (ids: string[]) => void
  pane: (table: BacklinkTableName, row: BacklinkDomainRow | PanePage) => ReactNode
}) {
  const { t, locale, search } = usePage()
  const change = useChange()
  const titles = [t('b2Domain'), t('b2Authority'), t('b2Links'), t('b2FirstSeen')]
  if (!view.modules.referrers)
    return <PackEmpty packs={packs} id="links" label={t('lnWinBack')} columns={titles} />
  if (query.isError) return <LoadProblem query={query} />
  const data = query.data?.table === 'domains' ? query.data : undefined
  const columns: Column<BacklinkDomainRow>[] = [
    {
      ...{ id: 'domain', title: t('b2Domain'), mobile: true, sort: () => 0 },
      display: (row) => (
        <>
          <StateMark state={row.state} title={row.unclear ? t('lnUnclear') : undefined} />
          <HostName name={row.domain} />
        </>
      ),
    },
    {
      ...{ id: 'authority', title: t('b2Authority'), mobile: true, numeric: true, sort: () => 0 },
      display: (row) => <Strength value={row.authority} />,
    },
    {
      ...{ id: 'links', title: t('b2Links'), mobile: true, numeric: true, sort: () => 0 },
      display: (row) => (row.links === null ? '–' : number(row.links, locale)),
    },
    {
      ...{ id: 'first', title: t('b2FirstSeen'), numeric: true },
      display: (row) => (row.first ? longDay(row.first, locale) : '–'),
    },
    ...(actions.tasks
      ? [
          {
            ...{ id: 'task', title: t('lnTaskShort'), numeric: true },
            display: (row: BacklinkDomainRow) => (
              <Button
                variant="link"
                title={t('lnTaskHint')}
                disabled={actions.tasking}
                onClick={() => actions.task([row.domain], 'lost')}
              >
                {t('lnTaskShort')}
              </Button>
            ),
          },
        ]
      : []),
  ]
  return (
    <List<BacklinkDomainRow>
      caption={t('lnWinBack')}
      rows={data?.rows}
      columns={columns}
      kept={['authority', 'links']}
      idOf={({ domain }) => domain}
      total={data?.total ?? 0}
      sort={{ column: sort, descending: search.direction !== 'asc' }}
      chosen={chosen}
      choose={choose}
      empty={
        data && !data.counts.lost && !search.blText ? (
          <Quiet title={t('lnNoListedLoss')} />
        ) : (
          <NoHit clear={() => change({ blText: undefined })} />
        )
      }
      side={(row) => pane('domains', row)}
    />
  )
}

// ---------------------------------------------------------------- own pages

const siteSorts = {
  url: (row: SitePage) => pathOf(row.url),
  reason: (row: SitePage) => (row.broken ? 1 : 0),
  links: (row: SitePage) => row.links,
  clicks: (row: SitePage) => row.clicks,
  position: (row: SitePage) => row.position,
} as const

// Pages that answer with an error although others link to them, and pages with clicks at Google
// that nobody links to.
function useSitePages(
  { target, view }: Pick<Shared, 'target' | 'view'>,
  pages: Map<string, SearchPage> | 'loading' | undefined,
) {
  const api = useBacklinks()
  const listed = !!(view.modules.linkPages || view.modules.links)
  const request = {
    ...{ domain: target.domain, span: target.span },
    ...(target.at && { at: target.at }),
    table: 'pages',
    filter: 'broken',
    size: 100,
  } as const
  const broken = useSiteQuery(
    ['backlinks-broken', request],
    async (signal) => {
      const first = await api.table(request, signal)
      if (first.table !== 'pages') throw new RequestError('proxy')
      const rows = [...first.rows]
      for (let page = 2; rows.length < first.total; page++) {
        const next = await api.table({ ...request, page }, signal)
        if (
          next.table !== 'pages' ||
          next.date !== first.date ||
          next.total !== first.total ||
          !next.rows.length
        )
          throw new RequestError('conflict')
        rows.push(...next.rows)
      }
      return { ...first, rows }
    },
    listed,
  )
  const unlinked = useMemo(() => unlinkedPages(view, pages), [view, pages])
  const rows = useMemo(() => {
    const found = broken.data?.rows ?? []
    return [
      ...found.map((row): SitePage => {
        const seen = pages instanceof Map ? pages.get(pageKey(row.url) ?? '') : undefined
        return {
          ...{ url: row.url, broken: true, links: row.links, domains: row.domains, status: row.status },
          ...{ clicks: seen?.clicks ?? null, position: seen?.position ?? null },
        }
      }),
      ...unlinked.map(({ url, clicks, position }): SitePage => ({
        url,
        broken: false,
        links: view.partialTargets ? null : 0,
        domains: view.partialTargets ? null : 0,
        status: null,
        clicks,
        position,
      })),
    ]
  }, [broken.data, pages, view.partialTargets, unlinked])
  const loading = pages === 'loading' || (listed && broken.isPending)
  const total = loading || broken.isError ? undefined : (broken.data?.total ?? 0) + unlinked.length
  const { search, locale } = usePage()
  const column =
    search.blSort && Object.hasOwn(siteSorts, search.blSort)
      ? (search.blSort as keyof typeof siteSorts)
      : 'links'
  const descending = search.direction !== 'asc'
  const needle = (search.blText ?? '').trim().toLowerCase()
  const shown = useMemo(() => {
    if (search.blWin !== 'pages') return rows
    const value = siteSorts[column]
    return rows
      .filter(({ url }) => url.toLowerCase().includes(needle))
      .toSorted((a, b) => {
        const [x, y] = [value(a), value(b)]
        if (x === null || y === null) return Number(x === null) - Number(y === null)
        const order = typeof x === 'string' ? x.localeCompare(String(y), locale) : x - Number(y)
        return (descending ? -order : order) || (b.clicks ?? 0) - (a.clicks ?? 0)
      })
  }, [rows, needle, column, descending, locale, search.blWin])
  const searched = pages instanceof Map
  return { shown, column, descending, total, loading, listed, searched, query: broken }
}
type SitePages = ReturnType<typeof useSitePages>

const taskOf = (row: SitePage): PageTask => ({
  ...{ url: row.url, broken: row.broken, links: row.links },
  ...{ status: row.status, clicks: row.clicks, position: row.position },
})

function SiteList({
  site: { shown, column, descending, total, loading, listed, searched, query },
  packs,
  actions,
  chosen,
  choose,
  pane,
}: Shared & {
  site: SitePages
  chosen: string[]
  choose: (ids: string[]) => void
  pane: (table: BacklinkTableName, row: BacklinkDomainRow | PanePage) => ReactNode
}) {
  const { t, locale, search } = usePage()
  const change = useChange()
  const { page, size } = pageOf(search)
  const titles = [t('lnPage'), t('lnReason'), t('b2Links'), t('lnClicks'), t('lnPosition')]
  if (query.isError) return <LoadProblem query={query} />
  if (loading) return <Loading label={t('loading')} />
  if (!listed && !total)
    return <PackEmpty packs={packs} id="links" label={t('lnOwnPages')} columns={titles} />
  const figure = (value: number | null, digits = 0) =>
    value === null ? '–' : value.toLocaleString(locale, { maximumFractionDigits: digits })
  const columns: Column<SitePage>[] = [
    {
      ...{ id: 'url', title: t('lnPage'), mobile: true, sort: () => 0 },
      display: (row) => <bdi>{pathOf(row.url)}</bdi>,
    },
    {
      ...{ id: 'reason', title: t('lnReason'), sort: () => 0 },
      display: (row) => (
        <span className={row.broken ? 'ln-bad' : ''}>
          {t(
            row.broken ? 'lnReasonBroken' : row.links === null ? 'lnReasonUnknown' : 'lnReasonUnlinked',
          )}
        </span>
      ),
    },
    {
      ...{ id: 'links', title: t('b2Links'), mobile: true, numeric: true, sort: () => 0 },
      display: (row) => figure(row.links),
    },
    {
      ...{ id: 'clicks', title: t('lnClicks'), mobile: true, numeric: true, sort: () => 0 },
      display: (row) => figure(row.clicks),
    },
    {
      ...{ id: 'position', title: t('lnPosition'), numeric: true, sort: () => 0 },
      display: (row) => figure(row.position, 1),
    },
    ...(actions.tasks
      ? [
          {
            ...{ id: 'task', title: t('lnStep'), numeric: true },
            display: (row: SitePage) => (
              <Button
                variant="link"
                title={t('lnTaskHint')}
                disabled={actions.tasking}
                onClick={() => actions.pageTasks([taskOf(row)])}
              >
                {t(canRedirect(row.status) ? 'lnTaskRedirect' : row.broken ? 'lnCheckPage' : 'lnTask')}
              </Button>
            ),
          },
        ]
      : []),
  ]
  return (
    <List<SitePage>
      caption={t('lnOwnPages')}
      rows={shown.slice((page - 1) * size, page * size)}
      columns={columns}
      kept={['links', 'clicks']}
      idOf={({ url }) => url}
      total={shown.length}
      sort={{ column, descending }}
      chosen={chosen}
      choose={choose}
      empty={
        search.blText?.trim() ? (
          <NoHit clear={() => change({ blText: undefined })} />
        ) : (
          <Quiet title={t('lnPagesFine')} text={t(searched ? 'lnPagesFineText' : 'lnPagesNoSearch')} />
        )
      }
      side={(row) =>
        pane('pages', {
          ...{ url: row.url, links: row.links, domains: row.domains, nofollow: null },
          ...{ first: null, status: row.status },
        })
      }
    />
  )
}

// ---------------------------------------------------------------- the tab

export function ChancesTab({
  target,
  view,
  packs,
  actions,
  fetch,
  pages,
  exporting,
  exported,
}: Shared & {
  fetch: ReferrerFetch
  pages: Map<string, SearchPage> | 'loading' | undefined
  // The head offers the file, except for missing domains.
  exporting: boolean
  exported: () => void
}) {
  const { t, locale, search, go } = usePage()
  const change = useChange()
  const shared = { target, view, packs, actions }
  const kind = search.blWin ?? 'missing'
  const gaps = useGaps(shared)
  const lost = useLost(shared)
  const site = useSitePages(shared, pages)
  const { text, setText, invalid } = useLinkSearch(search.blText ?? '', change)
  const [chosen, choose] = useState<string[]>([])
  const { blOpen, ...listed } = search
  const scope = JSON.stringify(listed)
  useEffect(() => choose([]), [scope])
  const refresh = () => {
    for (const query of [gaps.list, gaps.sums, lost.query, site.query])
      query.refetch().catch(() => undefined)
  }
  const openRow = (table: BacklinkTableName, id: string) =>
    go('/backlinks', backlinkSearch(search, { blView: 'links', blTable: table, blOpen: id }))
  const pane = (table: BacklinkTableName, row: BacklinkDomainRow | PanePage) => (
    <Pane
      key={blOpen}
      table={table}
      row={row}
      target={target}
      rows={paneRows}
      clicks={'url' in row && pages instanceof Map ? pages.get(pageKey(row.url) ?? '') : undefined}
      stored={{ links: view.features?.links ?? 0, reported: view.totals?.links ?? null }}
      tools={{
        ...{ actions, fetch, canBuy: !!packs.fetch, refresh, openRow },
        close: () => change({ blOpen: undefined, page: search.page }),
      }}
    />
  )
  const list = { ...shared, chosen, choose, pane }
  const copying = useChanceCopy(
    kind === 'missing'
      ? gapChecks(gaps.names)
      : listChecks(kind === 'lost' ? lost.query.data : site.query.data),
  )
  const count = (value: number | undefined) => (value === undefined ? undefined : number(value, locale))
  const tasks = () => {
    const done = (keys: string[]) => choose((current) => current.filter((key) => !keys.includes(key)))
    if (kind === 'pages')
      return actions.pageTasks(site.shown.filter(({ url }) => chosen.includes(url)).map(taskOf), done)
    actions.task(chosen, kind === 'lost' ? 'lost' : 'gaps', done)
  }
  return (
    <>
      <Rivals {...shared} missing={gaps.sums.data?.each ?? new Map<string, number>()} />
      <section className="panel ln-panel" aria-label={t('lnTabChances')}>
        <div className="ln-list-head">
          <Segments
            label={t('lnChanceKind')}
            value={kind}
            options={[
              {
                ...{ value: 'missing', label: t('lnGapDomains') },
                count: count(gaps.names.length ? gaps.sums.data?.all : undefined),
              },
              {
                ...{ value: 'lost', label: t('lnWinBack') },
                count: count(lost.query.data?.counts.lost),
              },
              {
                ...{ value: 'pages', label: t('lnOwnPages') },
                count: count(site.total),
              },
            ]}
            change={(id) =>
              go(
                '/backlinks',
                backlinkSearch(search, {
                  ...{ blView: 'chances', blWin: id === 'missing' ? undefined : id },
                }),
                true,
              )
            }
          />
          <span className="ln-tools">
            <Field
              type="search"
              label={t('lnSearch')}
              placeholder={t('lnSearch')}
              value={text}
              change={setText}
              invalid={invalid}
            />
            {invalid && <span role="alert">{t('lnSearchLimit')}</span>}
          </span>
        </div>
        {actions.problem}
        {copying.problem}
        <ExportChances
          target={target}
          gaps={
            kind === 'missing' && gaps.names.length
              ? { query: gaps.shown, rivals: gaps.names }
              : undefined
          }
          lost={kind === 'lost' ? { query: lost.request, data: lost.query.data } : undefined}
          pages={
            kind === 'pages' && site.total !== undefined
              ? { rows: site.shown, data: site.query.data }
              : undefined
          }
          asked={exporting}
          done={exported}
        />
        {kind === 'missing' ? (
          <GapList {...{ gaps, view, packs, actions, chosen, choose }} />
        ) : kind === 'lost' ? (
          <LostList {...list} lost={lost} />
        ) : (
          <SiteList {...list} site={site} />
        )}
      </section>
      {chosen.length > 0 && (
        <SelectionBar
          label={t('b2Selection')}
          count={t('b2Selected', { count: number(chosen.length, locale) })}
          actions={[
            ...(actions.tasks
              ? [
                  {
                    ...{ id: 'task', icon: 'list' as const, priority: 1, disabled: actions.tasking },
                    ...{ label: t('lnTasks', { count: Math.min(taskLimit, chosen.length) }) },
                    ...{ short: t('lnTaskShort'), run: tasks },
                  },
                ]
              : []),
            ...(actions.marks && kind !== 'pages'
              ? [
                  {
                    ...{ id: 'star', icon: 'star' as const, priority: 2 },
                    ...{ label: t('lnRemember'), short: t('lnRememberShort') },
                    run: () => {
                      actions.mark(chosen, 'important')
                      choose([])
                    },
                  },
                  {
                    ...{ id: 'ignore', icon: 'unwatch' as const, priority: 3 },
                    ...{ label: t('lnIgnore'), short: t('lnIgnore') },
                    run: () => {
                      actions.mark(chosen, 'ignored')
                      choose([])
                    },
                  },
                ]
              : []),
            {
              ...{ id: 'copy', icon: 'copy' as const, priority: 4 },
              ...{ label: t('b2Copy'), short: t('b2Copy'), disabled: copying.pending },
              run: () => copying.copy(chosen),
            },
          ]}
          close={() => choose([])}
          closeLabel={t('close')}
          moreLabel={t('b2More')}
        />
      )}
    </>
  )
}
