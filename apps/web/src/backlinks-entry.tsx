import { useEffect, useState, type ReactNode } from 'react'
import {
  mergedFilters,
  mergedSorts,
  type BacklinkCheck,
  type BacklinkMerged,
  type BacklinkPart,
  type BacklinkSource,
  type MergedRow,
} from '@crawlfoundry/contracts/backlinks'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Loading,
  PageHeader,
  Pager,
  Select,
  Share,
  Table,
  type Column,
} from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { Mark, Meter, OriginMarks } from './backlinks-charts.tsx'
import {
  Ghost,
  ReviewDialog,
  shortList,
  SituationSections,
  useFetch,
  type Fetch,
} from './backlinks-situation.tsx'
import { SearchImport } from './backlinks-import.tsx'
import {
  authorityTone,
  longDay,
  number,
  percent,
  scoreTone,
  useBacklinkChecks,
  useBacklinkMerged,
  useBacklinkPrices,
  useBacklinkTarget,
  useBacklinkView,
  useBacklinks,
} from './backlinks-state.ts'

// The entry of the backlink page (E1): choose a domain and the parts of a fetch,
// reopen earlier fetches and read the own website's sources merged into one list.
// A chosen domain opens the situation (backlinks-situation.tsx).

const dayMs = 86400000
const tiles = {
  profile: ['b2SrcProfile', 'b3TileProfile'],
  domains: ['b2SrcDomains', 'b3TileDomains'],
  links: ['b2SrcLinks', 'b3TileLinks'],
  anchors: ['b2SrcAnchors', 'b3TileAnchors'],
  rivals: ['b2SrcRivals', 'b3TileRivals'],
} as const
const sourceCount = Object.keys(tiles).length
const sumCents = (parts: { maximumCents: number }[]) => parts.reduce((n, p) => n + p.maximumCents, 0)
const filterNames = {
  all: 'b2All',
  multi: 'b3FilterMulti',
  single: 'b3FilterSingle',
  visits: 'b3FilterVisits',
  conflict: 'b3FilterConflict',
} as const
const metricNames = { visitors: 'b3Visitors', visits: 'b3Visits', views: 'b3Views' } as const

function domainOf(value: string) {
  const parsed = WebsiteDomain.safeParse(
    value
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//u, '')
      .replace(/[/?#].*$/u, '')
      .replace(/^www\./u, ''),
  )
  return parsed.success ? parsed.data : undefined
}

// ---------------------------------------------------------------- query row

function QueryCard({
  input,
  setInput,
  domain,
  rivals,
  fetch,
  pricesReady,
  check,
}: {
  input: string
  setInput: (value: string) => void
  domain: string | undefined
  rivals: string[]
  fetch: Fetch
  pricesReady: boolean
  check: () => void
}) {
  const { t, locale, site } = usePage()
  const own = domain === site.domain
  const busy = fetch.pending || fetch.waiting
  // The competitors part names the domains it fetches: the most visible of the pool.
  const tileHint = (
    id: BacklinkSource,
    hint: (typeof tiles)[BacklinkSource][1],
    parts: BacklinkPart[],
  ) => {
    if (id !== 'rivals') return t(hint)
    if (!own) return t('b3TileRivalsOwn')
    const names = [...new Set(parts.map((p) => p.domain))]
    return names.length
      ? t('b3TileRivals', { count: names.length, names: shortList(names, t) })
      : t('b3TileRivalsEmpty')
  }
  return (
    <section className="panel bl3-query" aria-label={t('b3QueryLabel')}>
      <form
        className="bl3-query-row"
        onSubmit={(e) => {
          e.preventDefault()
          check()
        }}
      >
        <div className="bl3-domain">
          <Icon name="globe" />
          <Field
            type="text"
            label={t('b2DomainInput')}
            value={input}
            maxLength={253}
            autoComplete="off"
            placeholder="example.com"
            change={setInput}
          />
          {own && <span className="bl3-own">{t('b3OwnSite')}</span>}
        </div>
        <Select
          label={t('b3Pool')}
          className="select bl3-pool"
          value={rivals.includes(domain ?? '') ? (domain as string) : ''}
          disabled={!rivals.length}
          options={[
            { value: '', label: rivals.length ? t('b3Pool') : t('b3PoolEmpty') },
            ...rivals.map((r) => ({ value: r, label: r })),
          ]}
          change={(value) => setInput(value || site.domain)}
        />
        <Button
          type="submit"
          variant="primary"
          icon={busy ? 'loading' : 'search'}
          disabled={!domain || busy || !pricesReady}
        >
          {fetch.parts.length && fetch.canBuy
            ? t('b3CheckPrice', { price: euro(fetch.total, locale) })
            : t('b3Open')}
        </Button>
      </form>
      <div className="bl3-tiles" role="group" aria-label={t('b3Parts')}>
        <div className={'bl3-tile own' + (own ? ' on' : ' off')}>
          <span className="bl3-tile-head">
            <Check label={t('b3TileOwn')} hiddenLabel checked={own} disabled change={() => undefined} />
            <b className="bl3-price free">{euro(0, locale)}</b>
          </span>
          <strong>{t('b3TileOwn')}</strong>
          <span className="sub">{t(own ? 'b3TileOwnHint' : 'b3TileOwnOff')}</span>
        </div>
        {(Object.keys(tiles) as BacklinkSource[]).map((id) => {
          const source = fetch.sources.find((s) => s.id === id)
          const [name, hint] = tiles[id]
          const on = !!source && !fetch.off.includes(id)
          return (
            <div key={id} className={'bl3-tile' + (on ? ' on' : '') + (source ? '' : ' off')}>
              <span className="bl3-tile-head">
                <Check
                  label={t(name)}
                  hiddenLabel
                  checked={on}
                  disabled={!source || busy}
                  change={(value) => fetch.toggle(id, value)}
                />
                <b className="bl3-price">
                  {source ? euro(sumCents(fetch.partsOf(source)), locale) : '–'}
                </b>
              </span>
              <strong>{t(name)}</strong>
              <span className="sub">{tileHint(id, hint, source?.parts ?? [])}</span>
              {id === 'rivals' && source && source.detail.length > 0 && (
                <Select
                  label={t('b3RivalDepth')}
                  className="select bl3-depth"
                  value={fetch.daily ? 'daily' : 'monthly'}
                  disabled={busy}
                  options={[
                    {
                      value: 'monthly',
                      label: t('b3RivalMonthly', { price: euro(source.maximumCents, locale) }),
                    },
                    {
                      value: 'daily',
                      label: t('b3RivalDaily', {
                        price: euro(sumCents([...source.parts, ...source.detail]), locale),
                      }),
                    },
                  ]}
                  change={(value) => {
                    fetch.setDaily(value === 'daily')
                    fetch.toggle('rivals', true)
                  }}
                />
              )}
            </div>
          )
        })}
      </div>
      {!fetch.review && fetch.origin === 'page' && fetch.problem}
    </section>
  )
}

// ---------------------------------------------------------------- earlier fetches

function CheckRow({
  check,
  index,
  open,
  remove,
}: {
  check: BacklinkCheck
  index: number
  open: () => void
  remove: (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const names = {
    profile: 'b2SrcProfile',
    domains: 'b2SrcDomains',
    links: 'b2SrcLinks',
    anchors: 'b2SrcAnchors',
    rivals: 'b2SrcRivals',
  } as const
  return (
    <tr>
      <td>
        <Button variant="link" className="bl3-check" onClick={open}>
          <span className="bl3-avatar" aria-hidden="true">
            {check.domain[0]?.toUpperCase()}
          </span>
          <span className="bl3-two">
            <bdi>{check.domain}</bdi>
            <span className="sub">
              #{index} · {longDay(check.date, locale)} · {t(check.own ? 'b3OwnSite' : 'b3Foreign')}
            </span>
          </span>
        </Button>
      </td>
      <td className="num">
        <span
          className="bl3-parts"
          title={check.sources.map((s) => t(names[s])).join(' · ')}
          aria-label={check.sources.map((s) => t(names[s])).join(', ')}
        >
          {check.sources.length}/{sourceCount}
        </span>
      </td>
      <td className="num">{check.domains === null ? '–' : number(check.domains, locale)}</td>
      <td className="num">
        {check.score === null ? (
          <span className="bl2-nil">–</span>
        ) : (
          <b className={'bl2-num ' + scoreTone(check.score)}>{check.score}</b>
        )}
      </td>
      <td className="num">{check.costCents === null ? '–' : euro(check.costCents, locale)}</td>
      <td className="bl3-row-end">
        {remove && (
          <Button
            variant="ghost"
            icon="close"
            aria-label={t('b3RemoveCheck', { domain: check.domain, date: longDay(check.date, locale) })}
            onClick={remove}
          />
        )}
      </td>
    </tr>
  )
}

const checkPage = 8
function ChecksCard({
  checks,
  open,
  removed,
}: {
  checks: NonNullable<ReturnType<typeof useBacklinkChecks>['data']>
  open: (check: BacklinkCheck) => void
  removed: () => void
}) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const command = useCommand('backlinks-remove')
  const [page, setPage] = useState(1)
  const [doomed, setDoomed] = useState<BacklinkCheck>()
  const list = checks.checks
  const cost = list.reduce((n, c) => n + (c.costCents ?? 0), 0)
  const shown = list.slice((page - 1) * checkPage, page * checkPage)
  return (
    <section className="panel bl2-card bl3-checks">
      <header className="panel-title">
        <h2>{t('b3Checks')}</h2>
        <span className="sub bl2-note">
          {t('b3ChecksNote', { count: list.length })}
          {checks.canManage && ' · ' + euro(cost, locale)}
        </span>
      </header>
      <div className="bl3-table">
        <Table caption={t('b3Checks')}>
          <thead>
            <tr>
              <th>{t('b2Domain')}</th>
              <th className="num">{t('b3Parts')}</th>
              <th className="num">{t('b2DomainsShort')}</th>
              <th className="num">{t('b2Strength')}</th>
              <th className="num">{t('b3Cost')}</th>
              <th>
                <span className="sr">{t('b3Remove')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((check, i) => (
              <CheckRow
                key={check.domain + check.date}
                check={check}
                index={list.length - ((page - 1) * checkPage + i)}
                open={() => open(check)}
                remove={checks.canManage ? () => setDoomed(check) : undefined}
              />
            ))}
          </tbody>
        </Table>
      </div>
      {list.length > checkPage && (
        <footer className="bl2-foot">
          <Pager
            page={page}
            pageSize={checkPage}
            total={list.length}
            sizes={[checkPage]}
            change={(next) => setPage(next.page)}
            text={pagerText(t, locale)}
          />
        </footer>
      )}
      {doomed && (
        <Dialog title={t('b3RemoveTitle')} close={() => setDoomed(undefined)} closeLabel={t('close')}>
          <div className="bl3-confirm">
            <p>{t('b3RemoveText', { domain: doomed.domain, date: longDay(doomed.date, locale) })}</p>
            <div className="bl2-detail-actions">
              <Button onClick={() => setDoomed(undefined)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                icon="trash"
                disabled={command.pending}
                onClick={() =>
                  command.run(
                    () => api.removeCheck({ domain: doomed.domain, date: doomed.date }),
                    () => {
                      setDoomed(undefined)
                      removed()
                    },
                  )
                }
              >
                {t('b3RemoveConfirm')}
              </Button>
            </div>
            {command.problem}
          </div>
        </Dialog>
      )}
    </section>
  )
}

// have: newest day of each part other areas already brought in for the website.
function FirstCheck({
  fetch,
  have,
}: {
  fetch: Fetch
  have?: Partial<Record<string, string>> | undefined
}) {
  const { t, locale } = usePage()
  const days = Object.values(have ?? {})
    .flatMap((d) => (d ? [d] : []))
    .toSorted()
  const newest = days.at(-1)
  const cards = [
    ['b3Course', 'line', 'b2SrcProfile'],
    ['b2Strength', 'gauge', 'b2SrcProfile'],
    ['b2Map', 'dots', 'b2SrcDomains'],
    ['b2Authority', 'bars', 'b2SrcDomains'],
    ['b2Origin', 'list', 'b2SrcDomains'],
    ['b2Features', 'stack', 'b2SrcLinks'],
    ['b2Anchors', 'stack', 'b2SrcAnchors'],
    ['b2TargetPages', 'list', 'b2SrcAnchors'],
    ['b2Rivals', 'line', 'b2SrcRivals'],
  ] as const
  return (
    <section className="panel bl2-card bl3-first">
      <header className="panel-title">
        <h2>{t('b3NoCheck')}</h2>
        <span className="sub bl2-note">{t('b3NoCheckNote')}</span>
      </header>
      <div className="bl2-body">
        <ul className="bl2-preview">
          {cards.map(([title, kind, source]) => (
            <li key={title}>
              <strong>{t(title)}</strong>
              <Ghost kind={kind} />
              <span className="sub">{t(source)}</span>
            </li>
          ))}
        </ul>
      </div>
      <footer className="bl2-foot bl2-empty-action">
        <Icon name="wallet" />
        <span>{t('b2EmptyPrice', { price: euro(fetch.total, locale) })}</span>
        {newest && (
          <span className="sub">
            {t('b2HaveParts', { count: days.length, date: longDay(newest, locale) })}
          </span>
        )}
      </footer>
    </section>
  )
}

// ---------------------------------------------------------------- own sources

const shareKeys = ['all', 'two', 'links', 'search', 'visits'] as const
const shareNames = {
  all: 'b3InAll',
  two: 'b3InTwo',
  links: 'b3OnlyLinks',
  search: 'b3OnlySearch',
  visits: 'b3OnlyVisits',
} as const

function SourceRow({
  letter,
  kind,
  name,
  detail,
  value,
  max,
  action,
}: {
  letter: string
  kind: 'links' | 'search' | 'visits'
  name: string
  detail: ReactNode
  value: number | null
  max: number
  action: ReactNode
}) {
  const { locale } = usePage()
  return (
    <li className={'bl3-source ' + kind}>
      <span className={'bl3-origin big on ' + kind} aria-hidden="true">
        {letter}
      </span>
      <span className="bl3-two">
        <strong>{name}</strong>
        <span className="sub">{detail}</span>
      </span>
      <span className={'bl3-bar ' + kind} aria-hidden="true">
        <Share value={max > 0 ? ((value ?? 0) / max) * 100 : 0} />
      </span>
      <b className="bl2-num">{value === null ? '–' : number(value, locale)}</b>
      {action}
    </li>
  )
}

function SourcesCard({
  merged,
  ownFetch,
  importFile,
}: {
  merged: BacklinkMerged | undefined
  ownFetch: Fetch
  importFile: () => void
}) {
  const { t, locale, site, go } = usePage()
  if (!merged)
    return (
      <section className="panel bl2-card bl3-sources">
        <Loading label={t('loading')} />
      </section>
    )
  const { sources, overlap } = merged
  const max = Math.max(sources.links.domains, sources.search.domains, sources.visits.domains)
  const stale = sources.search.date && Date.now() - Date.parse(sources.search.date) > 30 * dayMs
  const empty = overlap.merged === 0
  const busy = ownFetch.pending || ownFetch.waiting
  return (
    <section className="panel bl2-card bl3-sources">
      <header className="panel-title">
        <h2>{t('b3OwnSources')}</h2>
        <span className="sub bl2-note">{t('b3OnlyOwn', { domain: site.domain })}</span>
      </header>
      <div className="bl2-body">
        <ul className="bl3-source-list">
          <SourceRow
            letter="L"
            kind="links"
            name={t('b3SrcLinks')}
            detail={
              sources.links.date
                ? t('b3LinksStand', { date: longDay(sources.links.date, locale) })
                : t('b3LinksNone')
            }
            value={sources.links.date ? sources.links.domains : null}
            max={max}
            action={
              <Button
                icon={busy ? 'loading' : 'refresh'}
                disabled={!ownFetch.canBuy || !ownFetch.parts.length || busy}
                onClick={() => ownFetch.start()}
              >
                {t(sources.links.date ? 'b3Refresh' : 'b3Check', {
                  price: euro(ownFetch.total, locale),
                })}
              </Button>
            }
          />
          <SourceRow
            letter="S"
            kind="search"
            name={t('b3SrcSearch')}
            detail={
              sources.search.date ? (
                <>
                  {t('b3SearchStand', { date: longDay(sources.search.date, locale) })}
                  {stale && <span className="bl3-stale"> · {t('b3Stale')}</span>}
                </>
              ) : (
                t(sources.search.connected ? 'b3SearchConnected' : 'b3SearchNone')
              )
            }
            value={sources.search.date ? sources.search.domains : null}
            max={max}
            action={
              <Button icon="document" onClick={importFile}>
                {t('b3ImportFile')}
              </Button>
            }
          />
          <SourceRow
            letter="B"
            kind="visits"
            name={t('b3SrcVisits')}
            detail={
              sources.visits.connected && sources.visits.from && sources.visits.to
                ? t('b3VisitsStand', {
                    count: number(sources.visits.visits, locale),
                    metric: t(metricNames[sources.visits.metric ?? 'visits']),
                    from: longDay(sources.visits.from, locale),
                    to: longDay(sources.visits.to, locale),
                  })
                : t('b3VisitsNone')
            }
            value={sources.visits.connected ? sources.visits.domains : null}
            max={max}
            action={
              <Button
                icon={sources.visits.connected ? 'external' : 'link'}
                onClick={() => go('/uebersicht', { tab: 'besucher' })}
              >
                {t(sources.visits.connected ? 'b3OpenVisits' : 'b3ConnectVisits')}
              </Button>
            }
          />
        </ul>
        <div className="bl3-total">
          <span className="bl3-big">
            <b className="bl2-num">{number(overlap.merged, locale)}</b>
            <span className="sub">{t('b3Merged')}</span>
          </span>
          <span className="sub bl3-total-note">
            {empty ? (
              t('b3MergedEmpty')
            ) : (
              <>
                <strong>
                  {t('b3Entries', {
                    entries: number(overlap.entries, locale),
                    duplicates: number(overlap.entries - overlap.merged, locale),
                  })}
                </strong>
                <br />
                {t('b3Active', {
                  active: number(overlap.active, locale),
                  conflict: number(overlap.conflict, locale),
                })}
              </>
            )}
          </span>
        </div>
        <div className="bl3-stack" role="img" aria-label={t('b3Split')}>
          {empty ? (
            <span className="bl3-seg none" />
          ) : (
            shareKeys.map((key) =>
              overlap[key] ? (
                <Share key={key} size="grow" value={overlap[key]} className={'bl3-seg ' + key} />
              ) : null,
            )
          )}
        </div>
        <ul className="bl2-share-list bl3-split">
          {shareKeys.map((key) => (
            <li key={key}>
              <span className="bl3-split-row">
                <span className={'bl2-swatch bl3-seg ' + key} aria-hidden="true" />
                <span>{t(shareNames[key])}</span>
                <b className="bl2-num">{empty ? '–' : number(overlap[key], locale)}</b>
                <span className="sub bl2-num">
                  {empty ? '' : percent(overlap[key], overlap.merged, locale)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- merged list

function MergedState({ state }: { state: MergedRow['state'] }) {
  const { t } = usePage()
  const mark = state === 'conflict' ? 'spam' : state
  return (
    <span className={'bl2-state ' + (state === 'conflict' ? 'warn' : state)}>
      <Mark kind={mark} />
      {t(
        state === 'new'
          ? 'b2New'
          : state === 'lost'
            ? 'b2Lost'
            : state === 'conflict'
              ? 'b3Conflict'
              : 'b2Active',
      )}
    </span>
  )
}

function Seen({ day, from }: { day: string | null; from: MergedRow['firstFrom'] }) {
  const { locale } = usePage()
  if (!day) return <span className="bl2-nil">–</span>
  return (
    <span className="bl3-seen">
      <span>{longDay(day, locale)}</span>
      {from && <OriginMarks origins={[from]} only />}
    </span>
  )
}

function MergedList({
  merged,
  refetch,
}: {
  merged: ReturnType<typeof useBacklinkMerged>
  refetch: () => void
}) {
  const { t, locale, search, go } = usePage()
  const api = useBacklinks()
  const data = merged.data
  const filter = (mergedFilters as readonly string[]).includes(search.filter ?? '')
    ? (search.filter as (typeof mergedFilters)[number])
    : 'all'
  const sort = (mergedSorts as readonly string[]).includes(search.blSort ?? '')
    ? (search.blSort as (typeof mergedSorts)[number])
    : 'links'
  const descending = search.direction !== 'asc'
  const size = Number(search.blSize ?? 25) as 10 | 25 | 50 | 100
  const [text, setText] = useState(search.blText ?? '')
  const [exporting, setExporting] = useState(false)
  useEffect(() => setText(search.blText ?? ''), [search.blText])
  const change = (patch: Partial<Search>) =>
    go(
      '/backlinks',
      {
        filter: filter === 'all' ? undefined : filter,
        blSort: sort === 'links' ? undefined : sort,
        direction: descending ? undefined : 'asc',
        blSize: search.blSize,
        blText: search.blText,
        page: undefined,
        ...patch,
      },
      true,
    )
  useEffect(() => {
    if (text === (search.blText ?? '')) return
    const timer = window.setTimeout(() => change({ blText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  if (merged.isError) return <LoadProblem error={merged.error} retry={refetch} />
  if (!data) return <Loading label={t('loading')} />
  const visits = data.sources.visits.connected
  const metric = t(metricNames[data.sources.visits.metric ?? 'visits'])
  const col = (
    id: string,
    title: string,
    display: (row: MergedRow) => ReactNode,
    numeric = false,
  ): Column<MergedRow> => ({
    id,
    title,
    display,
    numeric,
    ...((mergedSorts as readonly string[]).includes(id) && {
      sort: () => 0,
      sortLabel: t('b2SortBy', { column: title }),
    }),
  })
  const columns: Column<MergedRow>[] = [
    col('domain', t('b3Referring'), (row) => (
      <span className="bl3-check">
        <span className="bl3-avatar" aria-hidden="true">
          {row.domain[0]?.toUpperCase()}
        </span>
        <bdi>{row.domain}</bdi>
      </span>
    )),
    col('sources', t('b3Sources'), (row) => <OriginMarks origins={row.origins} />),
    col('authority', t('b2Authority'), (row) =>
      row.authority === null ? (
        <span className="bl2-nil">{t('b3NotMeasured')}</span>
      ) : (
        <span className="bl2-authority-line">
          <b className={'bl2-num ' + authorityTone(row.authority)}>{row.authority}</b>
          <Meter value={row.authority} tone={authorityTone(row.authority)} />
        </span>
      ),
    ),
    col(
      'links',
      t('b2Links'),
      (row) =>
        row.links === null ? (
          '–'
        ) : (
          <span className="bl3-seen end">
            <b className="bl2-num">{number(row.links, locale)}</b>
            {row.linksFrom === 'search' && <OriginMarks origins={['search']} only />}
          </span>
        ),
      true,
    ),
    ...(visits
      ? [col('visits', metric, (row) => (row.visits === null ? '–' : number(row.visits, locale)), true)]
      : []),
    col('first', t('b2FirstSeen'), (row) => <Seen day={row.first} from={row.firstFrom} />),
    col('last', t('b3LastSeen'), (row) => <Seen day={row.last} from={row.lastFrom} />),
    { id: 'state', title: t('b2State'), display: (row) => <MergedState state={row.state} /> },
  ]
  async function download() {
    if (!data) return
    setExporting(true)
    try {
      const rows: MergedRow[] = []
      const pages = Math.min(50, Math.ceil(data.total / 100))
      for (let page = 1; page <= pages; page++)
        rows.push(
          ...(await api.merged({ filter, sort, descending, text: search.blText ?? '', page, size: 100 }))
            .rows,
        )
      const head = ['domain', 'sources', 'authority', 'links', 'visits', 'first', 'last', 'state']
      const cell = (value: unknown) =>
        '"' +
        (typeof value === 'string' || typeof value === 'number' ? String(value) : '').replaceAll(
          '"',
          '""',
        ) +
        '"'
      const lines = rows.map((r) =>
        [r.domain, r.origins.join(' '), r.authority, r.links, r.visits, r.first, r.last, r.state]
          .map(cell)
          .join(';'),
      )
      const blob = new Blob(['\ufeff' + [head.join(';'), ...lines].join('\n')], {
        type: 'text/csv;charset=utf-8',
      })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `backlinks-${data.domain}-merged.csv`
      link.click()
      URL.revokeObjectURL(link.href)
    } finally {
      setExporting(false)
    }
  }
  return (
    <section className="panel bl2-table bl3-merged" aria-label={t('b3MergedList')}>
      <div className="table-filters compact bl2-tools">
        <div className="table-filter-row" role="group" aria-label={t('b2Filters')}>
          <span className="bl2-search">
            <Field
              type="search"
              label={t('b3FindMerged', { count: number(data.overlap.merged, locale) })}
              value={text}
              change={setText}
            />
          </span>
          <span className="table-quick" role="group" aria-label={t('b2Filters')}>
            {mergedFilters.map((id) => (
              <Button
                key={id}
                variant="ghost"
                className="table-chip"
                aria-pressed={id === filter}
                disabled={id === 'visits' && !visits}
                onClick={() => change({ filter: id === 'all' ? undefined : id })}
              >
                {id === 'conflict' && <Mark kind="spam" />}
                {t(filterNames[id])}
                <b>{number(data.counts[id] ?? 0, locale)}</b>
              </Button>
            ))}
          </span>
          <span className="table-filter-end">
            <Button
              icon={exporting ? 'loading' : 'download'}
              disabled={!data.total || exporting}
              onClick={() => {
                download().catch(() => setExporting(false))
              }}
            >
              {t('b2CsvShort')}
            </Button>
          </span>
        </div>
      </div>
      <DataTable<MergedRow>
        caption={t('b3MergedList')}
        rows={data.rows}
        columns={columns}
        identify={(row) => row.domain}
        empty={<p className="sub bl2-empty-list">{t('b2NoRows')}</p>}
        serverSort={{
          column: sort,
          descending,
          change: (column, desc) =>
            change({
              blSort: column === 'links' ? undefined : column,
              direction: desc ? undefined : 'asc',
            }),
        }}
      />
      <Pager
        page={data.page}
        pageSize={size}
        total={data.total}
        sizes={[10, 25, 50, 100]}
        change={(next) =>
          change({
            page: next.page > 1 ? next.page : undefined,
            blSize: next.pageSize === 25 ? undefined : (String(next.pageSize) as Search['blSize']),
          })
        }
        text={pagerText(t, locale)}
      />
    </section>
  )
}

// ---------------------------------------------------------------- page

export function BacklinkEntry() {
  const { t, site, search, go } = usePage()
  const checks = useBacklinkChecks()
  const [input, setInput] = useState(site.domain)
  const parsed = domainOf(input)
  const [domain, setDomain] = useState(site.domain)
  // The price follows the typed domain once it is valid and the typing rests.
  useEffect(() => {
    if (!parsed || parsed === domain) return
    const timer = window.setTimeout(() => setDomain(parsed), 400)
    return () => window.clearTimeout(timer)
  }, [parsed, domain])
  const own = domain === site.domain
  const prices = useBacklinkPrices(domain, true)
  const ownPrices = useBacklinkPrices(site.domain, true)
  // The own website's situation stays on this page below the merged list.
  const base = useBacklinkTarget()
  const ownTarget = { ...base, domain: site.domain, own: true, at: undefined }
  const ownView = useBacklinkView(ownTarget)
  const sections = () =>
    document.getElementById('bl-situation')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const situation = (target: string, at?: string) =>
    target === site.domain && !at
      ? sections()
      : go('/backlinks', { blDomain: target, ...(at && { blAt: at }) })
  const other = useFetch(
    { domain },
    prices.data,
    () => undefined,
    () => situation(domain),
  )
  // While an own fetch runs the trend, the earlier fetches and the merged list follow it.
  const refreshOwn = () => {
    ownView.refetch().catch(() => undefined)
    refetch()
  }
  const ownFetch = useFetch({ domain: site.domain }, ownPrices.data, refreshOwn, undefined, ownView.data)
  const filter = (mergedFilters as readonly string[]).includes(search.filter ?? '')
    ? (search.filter as (typeof mergedFilters)[number])
    : 'all'
  const sort = (mergedSorts as readonly string[]).includes(search.blSort ?? '')
    ? (search.blSort as (typeof mergedSorts)[number])
    : 'links'
  const merged = useBacklinkMerged({
    filter,
    sort,
    descending: search.direction !== 'asc',
    text: search.blText ?? '',
    page: search.page ?? 1,
    size: Number(search.blSize ?? 25) as 10 | 25 | 50 | 100,
  })
  const [importing, setImporting] = useState(false)
  const refetch = () => {
    merged.refetch().catch(() => undefined)
    checks.refetch().catch(() => undefined)
  }
  const fetch = own ? ownFetch : other
  const check = () => {
    const target = parsed ?? domain
    if (target !== domain) return setDomain(target)
    if (fetch.parts.length && fetch.canBuy) fetch.start()
    else situation(target)
  }
  const header = (
    <PageHeader
      title={t('blTitle')}
      actions={
        <Button icon="document" onClick={() => setImporting(true)}>
          {t('b3ImportHead')}
          <span className="bl3-free"> · {t('b3Free')}</span>
        </Button>
      }
    />
  )
  if (checks.isError)
    return (
      <div className="stack bl2 bl3">
        {header}
        <LoadProblem
          error={checks.error}
          retry={() => {
            checks.refetch().catch(() => undefined)
          }}
        />
      </div>
    )
  const list = checks.data
  const rivals = list?.rivals ?? []
  const hasList = !!merged.data && merged.data.overlap.merged > 0
  const pricesReady = !!(own ? ownPrices.data : prices.data) && domain === (parsed ?? domain)
  // The own website opens its full view only after a fetch from this page.
  const ownOpened = !!ownView.data && ownView.data.opened !== null
  return (
    <div className="stack bl2 bl3">
      {header}
      <QueryCard
        input={input}
        setInput={setInput}
        domain={parsed}
        rivals={rivals}
        fetch={fetch}
        pricesReady={pricesReady}
        check={check}
      />
      {!list ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="bl2-row n2 bl3-pair">
          {list.checks.length && (ownOpened || !own) ? (
            <ChecksCard
              checks={list}
              open={(c) => situation(c.domain, c.latest ? undefined : c.date)}
              removed={refetch}
            />
          ) : (
            <FirstCheck fetch={fetch} have={own ? ownView.data?.modules : undefined} />
          )}
          <SourcesCard merged={merged.data} ownFetch={ownFetch} importFile={() => setImporting(true)} />
        </div>
      )}
      {ownView.data && ownOpened && Object.keys(ownView.data.modules).length > 0 && (
        <div id="bl-situation" className="stack bl3-situation">
          <SituationSections
            target={ownTarget}
            data={ownView.data}
            fetch={ownFetch}
            prices={ownPrices.data}
          />
        </div>
      )}
      {/* The full list follows the situation: when its rows arrive during a check,
          nothing above moves. */}
      {hasList && <MergedList merged={merged} refetch={refetch} />}
      <ReviewDialog fetch={other} />
      <ReviewDialog fetch={ownFetch} />
      {importing && (
        <SearchImport
          close={() => setImporting(false)}
          done={() => {
            setImporting(false)
            refetch()
          }}
        />
      )}
    </div>
  )
}
