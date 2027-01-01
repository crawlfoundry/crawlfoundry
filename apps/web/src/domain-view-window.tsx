import { MetricMoney } from './order-money.tsx'
import { useMemo, useState, type ReactNode } from 'react'
import { Icon, Segments, Select, type Column } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { LostKeywords } from './domain-view-losses.tsx'
import { CutAddress } from './cut-address.tsx'
import { serpLabel } from './rankings-serp-types.ts'
import {
  bandLabels,
  bandOf,
  bands,
  chances,
  difficultyBounds,
  difficultyLabels,
  gapKeywords,
  intents,
  movements,
  pageList,
  paidKeywords,
  pageKey,
  pathOf,
  pushing,
  serpCounts,
  totalsRow,
  trafficAtRisk,
  volumeBounds,
  volumeLabels,
  zoneOf,
  type PageRow,
  type Ranked,
  type Zone,
} from '@crawlfoundry/contracts/domain-view'
import type { Shared } from './domain-view-model.ts'
import { WindowContext, useWindow, type Axis, type View } from './domain-view-open.ts'
import {
  intentStyle,
  keywordColumns,
  useChanceTask,
  useCompare,
  zoneStyle,
} from './domain-view-keywords.tsx'
import { pickColumn, Num, savedText } from './domain-view-parts.tsx'
import { CellBar } from './domain-view-charts.tsx'
import { ExportDomainKeywords, ShareButton, type KeywordShare } from './domain-view-export.tsx'
import { usePoolChange, useRivalColumns } from './domain-view-rivals.tsx'
import {
  AdoptionBar,
  AdoptionNote,
  KeywordWindow,
  MemoryProvider,
  OpenList,
  Outside,
  WindowList,
  useAdoption,
  useKeptChoice,
} from './keyword-window.tsx'

type Row = Ranked & { gain?: number; gap?: number | null; rival?: string }
type T = ReturnType<typeof usePage>['t']
type Part = { value: string; label: string; rows: Row[]; total?: number | undefined }

// Lists that had their own address before they opened in the window.
const saved: Partial<Record<NonNullable<Search['doList']>, View>> = {
  chances: { kind: 'keywords', axis: 'chance', value: 'all' },
  gap: { kind: 'keywords', axis: 'gap', value: 'all' },
  rivals: { kind: 'rivals' },
}

// Holds the one window of the domain overview, at most two levels: a list and
// one entry of it. Closing leads back to the untouched page.
export function DomainWindow({ shared, children }: { shared: Shared; children: ReactNode }) {
  const { t, search, go, path } = usePage()
  const state = useAdoption(shared.market)
  const [memory, setMemory] = useState(() => new Map<string, unknown>())
  const [views, setViews] = useState<View[]>(() => {
    const first = search.doList && saved[search.doList]
    return first ? [first] : []
  })
  const [sharing, share] = useState<KeywordShare>()
  const value = {
    state,
    open: (view: View) => {
      state.dismiss()
      setMemory(new Map())
      setViews([view])
    },
  }
  const close = () => {
    state.dismiss()
    setViews([])
    if (search.doList && saved[search.doList])
      go(
        path,
        { ...search, doList: undefined, doSort: undefined, page: undefined, filter: undefined },
        true,
      )
  }
  const view = views.at(-1)
  const below = views.length > 1 ? views[0] : undefined
  // A part of the same list keeps search, sort and selection.
  const key = view && ('axis' in view ? view.axis : 'url' in view ? view.url : view.kind)
  return (
    <WindowContext.Provider value={value}>
      {children}
      {sharing ? (
        // Takes the place of the window, which then returns as it was left.
        <ExportDomainKeywords
          {...sharing}
          shared={shared}
          term={(memory.get('search:' + sharing.id) as string | undefined) ?? ''}
          close={() => share(undefined)}
        />
      ) : view && key ? (
        <MemoryProvider value={memory}>
          <KeywordWindow
            title={titleOf(shared, view, t)}
            view={key}
            state={state}
            close={close}
            back={
              below && {
                title: t('kwBackTo', { title: titleOf(shared, below, t) }),
                go: () => setViews([below]),
              }
            }
          >
            {view.kind === 'keywords' && view.axis === 'change' && view.value === 'lost' ? (
              <LostKeywords shared={shared} />
            ) : view.kind === 'keywords' ? (
              <Keywords
                key={key}
                shared={shared}
                view={view}
                share={share}
                change={(next) => setViews([...views.slice(0, -1), next])}
                deeper={below ? undefined : (next) => setViews([view, next])}
              />
            ) : view.kind === 'page' ? (
              <PageKeywords key={key} shared={shared} url={view.url} share={share} />
            ) : view.kind === 'pages' ? (
              <Pages key={key} shared={shared} deeper={(next) => setViews([view, next])} />
            ) : (
              <Rivals key={key} shared={shared} deeper={(next) => setViews([view, next])} />
            )}
          </KeywordWindow>
        </MemoryProvider>
      ) : (
        <AdoptionNote state={state} floating />
      )}
    </WindowContext.Provider>
  )
}

const axisLabel = {
  band: 'dvPosition',
  intent: 'dvIntent',
  zone: 'dvZones',
  difficulty: 'dvDifficulty',
  volume: 'dvVolume',
  change: 'dvMoves',
  serp: 'dvSerpFeatures',
  risk: 'dvSerpFeatures',
  brand: 'dvBrand',
  chance: 'dvZones',
  authority: 'dvAuthorityGap',
  gap: 'dvRivals',
  paid: 'dvPaid',
} as const satisfies Record<Axis, Parameters<T>[0]>

const bucketOf = (value: number, bounds: readonly number[]) => {
  const i = bounds.findIndex((b) => value <= b)
  return i === -1 ? bounds.length - 1 : i
}
function partsOf(shared: Shared, axis: Axis, t: T): { all: Row[]; parts: Part[] } {
  const { ranked, docs } = shared
  const part = (value: string, label: string, rows: Row[], total?: number): Part => ({
    value,
    label,
    rows,
    total,
  })
  const zones = (list: readonly Zone[], rows: Row[]) =>
    list.map((z) =>
      part(
        z,
        t(zoneStyle[z].label),
        rows.filter((r) => zoneOf(r.position) === z),
      ),
    )
  const inBuckets = (
    pick: (r: Ranked) => number | null,
    bounds: readonly number[],
    labels: readonly string[],
  ) => {
    const all = ranked.filter((r) => pick(r) !== null)
    return {
      all,
      parts: labels.map((label, i) =>
        part(
          String(i),
          label,
          all.filter((r) => bucketOf(pick(r) ?? 0, bounds) === i),
        ),
      ),
    }
  }
  switch (axis) {
    case 'band': {
      const totals = bands(docs, ranked, 'keywords')
      return {
        all: ranked,
        parts: bandLabels.map((label, i) =>
          part(
            String(i),
            label,
            ranked.filter((r) => bandOf(r.position) === i),
            totals?.[i],
          ),
        ),
      }
    }
    case 'intent':
      return {
        all: ranked,
        parts: intents.map((i) =>
          part(
            i,
            t(intentStyle[i].label),
            ranked.filter((r) => r.intent === i),
          ),
        ),
      }
    case 'zone':
      return { all: ranked, parts: zones(['top', 'strike', 'page2', 'far'], ranked) }
    case 'difficulty':
      return inBuckets((r) => r.difficulty, difficultyBounds, difficultyLabels)
    case 'volume':
      return inBuckets((r) => r.volume, volumeBounds, volumeLabels)
    case 'change': {
      const label = { new: 'dvNew', up: 'dvUp', same: 'dvSame', down: 'dvDown' } as const
      const totals = movements(docs, ranked)
      return {
        all: ranked,
        parts: (['new', 'up', 'same', 'down'] as const).map((s) =>
          part(
            s,
            t(label[s]),
            ranked.filter((r) => r.change?.state === s),
            totals?.[s] ?? undefined,
          ),
        ),
      }
    }
    case 'serp':
      return {
        all: ranked,
        parts: serpCounts(ranked).map((c) =>
          part(
            c.type,
            serpLabel(c.type, t),
            ranked.filter((r) => r.serpTypes.includes(c.type)),
          ),
        ),
      }
    case 'risk': {
      const hit = ranked.filter((r) => r.position <= 10 && r.serpTypes.some((x) => pushing.includes(x)))
      return {
        all: hit,
        parts: trafficAtRisk(ranked).byType.map((x) =>
          part(
            x.type,
            serpLabel(x.type, t),
            hit.filter((r) => r.serpTypes.includes(x.type)),
          ),
        ),
      }
    }
    case 'brand':
      return {
        all: ranked,
        parts: [
          part(
            'brand',
            t('dvBrandKeywords'),
            ranked.filter((r) => r.branded),
          ),
          part(
            'other',
            t('dvOtherKeywords'),
            ranked.filter((r) => !r.branded),
          ),
        ],
      }
    case 'chance': {
      const all = chances(ranked)
      return { all, parts: zones(['strike', 'page2'], all) }
    }
    case 'authority':
      return { all: chances(ranked).filter((r) => r.gap !== null), parts: [] }
    case 'gap': {
      const rows = gapKeywords(docs, shared.gapRivals)
      return {
        all: rows.best,
        parts: [...rows.byRival].map(([rival, list]) => part(rival, rival, list)),
      }
    }
    case 'paid':
      return { all: paidKeywords(docs, shared.domain), parts: [] }
  }
}
// Of how many keywords the supplier knows the loaded rows are a part.
const known = (shared: Shared) =>
  Math.max(shared.ranked.length, totalsRow(shared.docs)?.organic?.keywords ?? 0)
const onPage = (shared: Shared, url: string) =>
  shared.ranked.filter((r) => r.url !== null && pageKey(r.url) === pageKey(url))
const pageName = (shared: Shared, url: string, t: T) =>
  shared.multipleHosts ? pageKey(url) : pathOf(url) === '/' ? t('dvHome') : pathOf(url)

function titleOf(shared: Shared, view: View, t: T) {
  if (view.kind === 'keywords' && view.axis === 'change' && view.value === 'lost')
    return t('mrLostKeywords')
  const [name, count] = nameOf(shared, view, t)
  return name + ' · ' + shared.fmt.int(count)
}
function nameOf(shared: Shared, view: View, t: T): [string, number] {
  if (view.kind === 'pages') return [t('dvAllPages'), pageList(shared.docs, shared.ranked).length]
  if (view.kind === 'rivals')
    return [t('dvRivals'), shared.rivals.filter((r) => shared.poolOf(r.domain) !== 'hidden').length]
  if (view.kind === 'page') return [pageName(shared, view.url, t), onPage(shared, view.url).length]
  const { all, parts } = partsOf(shared, view.axis, t)
  const part = parts.find((p) => p.value === view.value)
  const title = {
    chance: 'dvChances',
    authority: 'dvAuthorityGap',
    gap: 'dvKeywordGap',
    paid: 'dvPaid',
    risk: 'dvRiskKeywords',
  } as const
  const whole = view.axis in title ? t(title[view.axis as keyof typeof title]) : t('dvAllKeywords')
  if (!part) return [whole, all.length]
  const label =
    view.axis === 'band' || view.axis === 'difficulty' || view.axis === 'volume'
      ? t(view.axis === 'difficulty' ? 'dvKd' : axisLabel[view.axis]) + ' ' + part.label
      : view.axis === 'gap'
        ? whole + ' · ' + part.label
        : part.label
  return [label, part.rows.length]
}

// Columns of the window: the keyword with its mark, its page opens a level deeper.
function useColumns(shared: Shared, axis: Axis | 'page', deeper?: (view: View) => void) {
  const { t } = usePage()
  const { state } = useWindow()
  const gain = axis === 'chance' || axis === 'authority'
  const foreign = axis === 'gap'
  const page = ({ url, host }: Row) =>
    url === null ? (
      <CutAddress host={host} />
    ) : deeper && !foreign ? (
      <span className="kw-page">
        <OpenList
          title={t('kwPageKeywords', { page: pageName(shared, url, t) })}
          open={() => deeper({ kind: 'page', url })}
        >
          {pageName(shared, url, t)}
        </OpenList>
        <Outside url={url} />
      </span>
    ) : (
      <span className="kw-page">
        <span className="kw-cut">{pageName(shared, url, t)}</span>
        <Outside url={url} />
      </span>
    )
  const drop = [
    'trend',
    'cpc',
    // A competitor's page stands beside its domain.
    ...(axis === 'page' || foreign ? ['url'] : []),
    ...(axis === 'chance' ? ['gap'] : []),
  ]
  const list = (keywordColumns(shared, t, { gain, full: true }) as Column<Row>[])
    .filter((c) => !drop.includes(c.id))
    .map((c): Column<Row> => {
      if (c.id === 'phrase')
        return {
          ...c,
          display: (r) => (
            <span className="kw-phrase">
              <span className="kw-phrase-line">
                {c.display(r)}
                {state.saved.get(r.phrase) && (
                  <span
                    className="kw-saved"
                    role="img"
                    title={t('kwInDatabase')}
                    aria-label={t('kwInDatabase')}
                  >
                    <Icon name="bookmark" />
                  </span>
                )}
              </span>
              {axis !== 'page' && <span className="kw-under">{page(r)}</span>}
            </span>
          ),
        }
      if (c.id === 'position' && foreign) return { ...c, title: t('kwTheirPosition') }
      if (c.id === 'url') return { ...c, display: page }
      return c
    })
  if (foreign)
    list.splice(1, 0, {
      id: 'rival',
      title: t('kwRival'),
      sort: (r) => r.rival ?? '',
      display: (r) => (
        <span className="kw-rival" title={r.url ?? r.host}>
          <bdi>{r.rival}</bdi>
          {r.url && <Outside url={r.url} />}
        </span>
      ),
    })
  return list
}
function KeywordRows({
  shared,
  id,
  caption,
  rows,
  loaded,
  held,
  columns,
  fallback,
  lead,
  kind = 'ranked',
  part,
  every = rows,
  share,
}: {
  shared: Shared
  id: string
  caption: string
  rows: Row[]
  // Loaded rows and how many there are, when only a part is loaded.
  loaded?: readonly [number, number] | undefined
  // With a folder or page: how much of the saved list it holds.
  held?: string | undefined
  columns: Column<Row>[]
  fallback: string
  lead?: ReactNode
  kind?: KeywordShare['kind']
  // Names the shown part in the export.
  part?: string | undefined
  every?: Row[]
  share: (share: KeywordShare) => void
}) {
  const { t } = usePage()
  const { state } = useWindow()
  const compare = useCompare(shared)
  const chosen = useKeptChoice(id)
  const chance = useChanceTask(
    shared,
    id === 'chance' && chosen.chosen.length === 1
      ? every.find((r) => r.phrase === chosen.chosen[0])
      : undefined,
  )
  const partial = loaded && loaded[0] < loaded[1]
  const text = (r: Row) => r.phrase + ' ' + (r.url === null ? r.host : pageKey(r.url))
  const output = () =>
    share({ id, kind, part, rows, every, known: loaded?.[1], picked: chosen.chosen, text })
  return (
    <WindowList
      id={id}
      caption={caption}
      rows={rows}
      columns={(keys) =>
        state.allowed
          ? [
              pickColumn<Row>(
                t,
                chosen,
                keys,
                (r) => r.phrase,
                (r) => r.phrase,
              ),
              ...columns,
            ]
          : columns
      }
      identify={(r) => r.phrase}
      text={text}
      fallback={fallback}
      chosen={chosen}
      chooseAll={(count) => t(partial ? 'kwAllLoaded' : 'dvAllCount', { count })}
      lead={lead}
      side={
        rows.length > 0 && (
          <span className="ex-side">
            {(held || partial) && (
              <span className="kw-loaded">
                {held ??
                  t('kwLoaded', {
                    count: shared.fmt.int(loaded?.[0]),
                    total: shared.fmt.int(loaded?.[1]),
                  })}
              </span>
            )}
            {chance.note}
            <ShareButton share={output} />
          </span>
        )
      }
      empty={partial ? t('kwNoneLoaded') : t('dvEmpty')}
      shownRows={(shown) => state.check(shown.map((r) => r.phrase))}
      bar={(all) => (
        <AdoptionBar
          state={state}
          phrases={chosen.chosen}
          chosen={chosen}
          extra={all}
          task={chance.task}
          compare={compare}
          share={output}
        />
      )}
    />
  )
}

function Keywords({
  shared,
  view,
  share,
  change,
  deeper,
}: {
  shared: Shared
  view: View & { kind: 'keywords' }
  share: (share: KeywordShare) => void
  change: (view: View) => void
  deeper?: ((view: View) => void) | undefined
}) {
  const { t } = usePage()
  const { axis, value } = view
  const { all, parts } = useMemo(() => partsOf(shared, axis, t), [shared, axis, t])
  const part = parts.find((p) => p.value === value)
  const rows = part?.rows ?? all
  const [name] = nameOf(shared, view, t)
  const columns = useColumns(shared, axis, deeper)
  const own = !['gap', 'paid', 'risk'].includes(axis)
  const options = [
    { value: 'all', label: t('dvShowAll') + ' · ' + shared.fmt.int(all.length) },
    ...parts.map((p) => ({ value: p.value, label: p.label + ' · ' + shared.fmt.int(p.rows.length) })),
  ]
  const pick = (next: string) => change({ ...view, value: next })
  const fallback = { chance: '-gain', authority: '-gap', gap: '-volume', paid: '-volume' } as const
  return (
    <KeywordRows
      shared={shared}
      id={axis}
      share={share}
      every={all}
      kind={axis === 'gap' || axis === 'paid' ? axis : 'ranked'}
      // A competitor or the plain list needs no longer name.
      part={axis === 'gap' || axis === 'paid' || name === t('dvAllKeywords') ? part?.label : name}
      caption={titleOf(shared, view, t)}
      rows={rows}
      loaded={
        shared.target && own
          ? undefined
          : part?.total !== undefined
            ? [rows.length, part.total]
            : own
              ? [shared.ranked.length, known(shared)]
              : undefined
      }
      held={
        shared.target && own
          ? savedText(rows.length, shared.docs.target?.rankings, t, shared.fmt.int)
          : undefined
      }
      columns={columns}
      fallback={axis in fallback ? fallback[axis as keyof typeof fallback] : '-traffic'}
      lead={
        parts.length > 0 &&
        // More parts than fit in one line become a menu.
        (parts.length > 5 || axis === 'gap' ? (
          <Select
            label={t(axisLabel[axis])}
            value={part?.value ?? 'all'}
            change={pick}
            options={options}
          />
        ) : (
          <Segments
            label={t(axisLabel[axis])}
            value={part?.value ?? 'all'}
            change={pick}
            options={options}
          />
        ))
      }
    />
  )
}

function PageKeywords({
  shared,
  url,
  share,
}: {
  shared: Shared
  url: string
  share: (share: KeywordShare) => void
}) {
  const { t } = usePage()
  const rows = onPage(shared, url)
  const total = pageList(shared.docs, shared.ranked).find(
    (p) => pageKey(p.url) === pageKey(url),
  )?.keywords
  return (
    <KeywordRows
      shared={shared}
      id={'page:' + url}
      share={share}
      part={pageName(shared, url, t)}
      caption={pageName(shared, url, t)}
      rows={rows}
      loaded={[rows.length, total ?? rows.length]}
      columns={useColumns(shared, 'page')}
      fallback="-traffic"
      lead={
        <span className="kw-page kw-address">
          <bdi className="kw-cut">{url.replace(/^https?:\/\//, '')}</bdi>
          <Outside url={url} />
        </span>
      }
    />
  )
}

function Pages({ shared, deeper }: { shared: Shared; deeper: (view: View) => void }) {
  const { t } = usePage()
  const { state } = useWindow()
  const chosen = useKeptChoice('pages')
  const rows = useMemo(() => pageList(shared.docs, shared.ranked), [shared.docs, shared.ranked])
  const max = Math.max(1, ...rows.map((p) => p.traffic ?? 0))
  const { fmt } = shared
  const paths = new Set(chosen.chosen)
  const phrases = [
    ...new Set(
      shared.ranked.filter((r) => r.url !== null && paths.has(pageKey(r.url))).map((r) => r.phrase),
    ),
  ]
  const columns: Column<PageRow>[] = [
    {
      id: 'page',
      title: t('dvPage'),
      mobile: true,
      sort: (p) => pageKey(p.url),
      display: (p) => (
        <span className="kw-page">
          <OpenList
            cover
            title={t('kwPageKeywords', { page: pageName(shared, p.url, t) })}
            open={() => deeper({ kind: 'page', url: p.url })}
          >
            {pageName(shared, p.url, t)}
          </OpenList>
          <Outside url={p.url} />
        </span>
      ),
    },
    {
      id: 'keywords',
      title: t('dvKeywords'),
      numeric: true,
      mobile: true,
      sort: (p) => p.keywords ?? -1,
      display: (p) => fmt.int(p.keywords),
    },
    {
      id: 'top',
      title: t('dvShowTop10'),
      numeric: true,
      sort: (p) => p.top10 ?? -1,
      display: (p) => fmt.int(p.top10),
    },
    {
      id: 'traffic',
      title: t('dvTraffic'),
      numeric: true,
      sort: (p) => p.traffic ?? -1,
      display: (p) => <CellBar share={(p.traffic ?? 0) / max} text={fmt.big(p.traffic)} />,
    },
    {
      id: 'value',
      title: t('dvValue'),
      numeric: true,
      sort: (p) => p.valueUsd ?? -1,
      display: (p) => <MetricMoney value={p.valueUsd} rate={fmt.eurPerUsd} />,
    },
    {
      id: 'links',
      title: t('dvRefDomains'),
      numeric: true,
      sort: (p) => p.links ?? -1,
      display: (p) => fmt.int(p.links),
    },
  ]
  return (
    <WindowList
      id="pages"
      caption={t('dvAllPages')}
      rows={rows}
      columns={(keys) =>
        state.allowed
          ? [
              pickColumn<PageRow>(
                t,
                chosen,
                keys,
                (p) => pageKey(p.url),
                (p) => pageKey(p.url),
              ),
              ...columns,
            ]
          : columns
      }
      identify={(p) => pageKey(p.url)}
      text={(p) => pageName(shared, p.url, t)}
      fallback="-traffic"
      chosen={chosen}
      chooseAll={(count) => t('dvAllCount', { count })}
      empty={t('dvEmpty')}
      bar={(all) => (
        <AdoptionBar
          state={state}
          phrases={phrases}
          // A page counts with its loaded keywords.
          count={t('kwKeywordCount', { count: phrases.length })}
          chosen={chosen}
          extra={all}
        />
      )}
    />
  )
}

function Rivals({ shared, deeper }: { shared: Shared; deeper: (view: View) => void }) {
  const { t } = usePage()
  const { change, pending, problem } = usePoolChange(shared)
  const rows = shared.rivals.filter((r) => shared.poolOf(r.domain) !== 'hidden')
  const { byRival } = gapKeywords(shared.docs, shared.gapRivals)
  const { full } = useRivalColumns(shared, change, pending)
  const missing: Column<(typeof rows)[number]> = {
    id: 'missing',
    title: t('kwOnlyTheirs'),
    numeric: true,
    mobile: true,
    sort: (r) => byRival.get(r.domain)?.length ?? -1,
    display: (r) => {
      const count = byRival.get(r.domain)?.length
      return count ? (
        <OpenList
          title={t('kwMissingOpen', { domain: r.domain })}
          open={() => deeper({ kind: 'keywords', axis: 'gap', value: r.domain })}
        >
          <Num text={shared.fmt.int(count)} />
        </OpenList>
      ) : (
        <span title={t('kwMissingUnknown')}>–</span>
      )
    },
  }
  return (
    <>
      {problem}
      <WindowList
        id="rivals"
        caption={t('dvRivals')}
        rows={rows}
        columns={() => [...full.slice(0, 2), missing, ...full.slice(2)]}
        identify={(r) => r.domain}
        text={(r) => r.domain}
        fallback="-shared"
        empty={t('dvEmpty')}
      />
    </>
  )
}
