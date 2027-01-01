import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Field,
  Icon,
  Notice,
  Panel,
  Select,
  Tabs,
  type Column,
} from '@crawlfoundry/ui'
import {
  normalize,
  type Comparison,
  type ComparisonRow,
  type Market,
} from '@crawlfoundry/contracts/keywords'
import { usePage, displayDate } from './context.ts'
import { exportRows } from './delimited.ts'
import { useMarketExport } from './market-export.tsx'
import { keywordChecks } from './market-export-data.ts'
import { useCommand } from './feature-state.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { intentLabels } from './domain-overview-table.tsx'
import { KeywordList, LandingPages } from './domains-detail.tsx'
import {
  comparable,
  distribution,
  gapRivals,
  inScope,
  leadChange,
  movements,
  opportunities,
  rankBand,
  rankingRivals,
  score,
  searchIntent,
  standing,
  topTenGaps,
  type IntentFilter,
  type Scope,
} from './domains-data.ts'

type Pair = { data: Comparison; rival: number }
type View = 'dmRankings' | 'dmIdeas' | 'dmHistory' | 'dmDistribution' | 'dmTopGaps'

function Changes({ rows, rival }: { rows: ComparisonRow[]; rival: number }) {
  const { t } = usePage()
  const labels = ['dmEntered', 'dmImproved', 'dmStable', 'dmFell', 'dmDropped'] as const
  const entries = [0, rival].map((domain) => ({ domain, ...movements(rows, domain) }))
  return (
    <div className="dm-changes" role="group" aria-label={t('dmPositions')}>
      {entries.map((entry) => (
        <div key={entry.domain} className="feature-row">
          <strong>{t(entry.domain ? 'dmOther' : 'dmOwn')}</strong>
          {labels.map((label) => (
            <span key={label}>
              {t(label)} <b>{entry[label]}</b>
            </span>
          ))}
        </div>
      ))}
    </div>
  )
}

type Band = { domain: number; id: ReturnType<typeof rankBand> }
const ranges = { top3: '1–3', top10: '4–10', top20: '11–20', top50: '21–50', top100: '51–100' }
function RankBands({ data, rival, select }: Pair & { select: (band: Band) => void }) {
  const { t } = usePage()
  const own = distribution(data.rows, 0)
  const other = distribution(data.rows, rival)
  const rows = ['top3', 'top10', 'top20', 'top50', 'top100', 'missing'] as const
  const labels = { ...ranges, missing: t('kwMiss') }
  const depths = { top3: 3, top10: 10, top20: 20, top50: 50, top100: 100, missing: 0 }
  const depth = Math.max(...data.rows.map(({ latest }) => latest.depth))
  return (
    <DataTable
      caption={t('dmDistribution')}
      rows={[...rows]}
      identify={(id) => id}
      columns={[
        { id: 'band', title: t('kwPosition'), mobile: true, display: (id) => labels[id] },
        ...[own, other].map((counts, index) => ({
          id: 'band' + index,
          title: t(index === 0 ? 'dmOwn' : 'dmOther'),
          mobile: true,
          numeric: true,
          display: (id: (typeof rows)[number]) =>
            !counts[id] && depth < depths[id] ? (
              '–'
            ) : (
              <div className="dm-band">
                <meter min={0} max={data.rows.length} value={counts[id]} aria-hidden="true" />
                {counts[id] ? (
                  <Button
                    variant="link"
                    aria-label={t('dmBandFor', {
                      domain: data.domains[index ? rival : 0] ?? '',
                      band: labels[id],
                      count: counts[id],
                    })}
                    onClick={() => select({ domain: index ? rival : 0, id })}
                  >
                    {counts[id]}
                  </Button>
                ) : (
                  0
                )}
              </div>
            ),
        })),
      ]}
      empty={null}
    />
  )
}

const scopes: Scope[] = [
  'kwTrackAll',
  'dmShared',
  'dmOnlyRival',
  'dmBehind',
  'dmAhead',
  'dmOnlyUs',
  'dmNeither',
]
const highlights = [
  ['dmShared', 'link', 'blue'],
  ['dmAhead', 'trend', 'teal'],
  ['dmBehind', 'target', 'amber'],
  ['dmOnlyRival', 'search', 'purple'],
] as const

type GapScope = 'dmMultiple' | 'dmNear' | 'dmMissing'
type Filters = {
  view: View
  scope: Scope | GapScope
  intent: IntentFilter
  band: Band | undefined
  text: string
  minimum: string
  changed: number | undefined
}
const initial: Filters = {
  view: 'dmRankings',
  scope: 'kwTrackAll',
  intent: 'all',
  band: undefined,
  text: '',
  minimum: '',
  changed: undefined,
}

// Keep the view and a confirmed list update across a data refresh, never across different comparisons.
export function useResultFilters(key: string) {
  const [saved, set] = useState({ key, ...initial })
  const current = saved.key === key ? saved : initial
  const update = (patch: Partial<Filters>) => set({ ...current, key, changed: undefined, ...patch })
  return { ...current, update }
}

export function DomainResults({
  data,
  rival,
  market,
  filters,
}: Pair & { market: Market; filters: ReturnType<typeof useResultFilters> }) {
  const { t, site, client, locale, openSite, search } = usePage()
  const { view, scope, band, text, minimum, intent, changed, update } = filters
  const [keyword, inspect] = useState<ComparisonRow['id']>()
  const detail = data.rows.find((row) => row.id === keyword)
  const [list, setList] = useState(false)
  const { run, problem, pending, retryable } = useCommand()
  const matchesIntent = (row: ComparisonRow) => intent === 'all' || searchIntent(row) === intent
  const summary = score(data.rows.filter(matchesIntent), rival)
  const history = view === 'dmHistory'
  const ideas = opportunities(data.rows, rival)
  const gaps = topTenGaps(data.rows)
  const allRivals = view === 'dmTopGaps'
  const entries = history
    ? data.rows.filter(comparable)
    : view === 'dmIdeas'
      ? ideas
      : allRivals
        ? gaps
        : data.rows
  const options: Filters['scope'][] = allRivals
    ? data.domains.length > 2
      ? ['kwTrackAll', 'dmMultiple', 'dmNear', 'dmMissing']
      : ['kwTrackAll', 'dmNear', 'dmMissing']
    : view === 'dmIdeas'
      ? ['kwTrackAll', 'dmBehind', 'dmOnlyRival']
      : data.domains.length > 2
        ? [
            ...scopes,
            'dmAllShared',
            'dmOwnExclusive',
            'dmRivalExclusive',
            ...(!history ? ['dmAnyRival' as const] : []),
          ]
        : scopes
  const filter = normalize(text)
  const candidates = entries.filter((row) => {
    if (
      band &&
      (row.latest.observed?.[band.domain] === false ||
        rankBand(row.latest.ranks[band.domain]) !== band.id)
    )
      return false
    if (!normalize(row.phrase).includes(filter)) return false
    if (minimum && (row.volume == null || row.volume < Number(minimum))) return false
    if (scope === 'dmMultiple') return gapRivals(row).length >= 2
    if (scope === 'dmNear') return (row.latest.ranks[0] ?? 101) <= 20
    if (scope === 'dmMissing') return row.latest.observed?.[0] !== false && row.latest.ranks[0] == null
    return inScope(row, scope, rival)
  })
  const rows = candidates.filter(matchesIntent)
  const output = useMarketExport([rival, view, scope, band, text, minimum, intent])
  const intentLabel = (value: IntentFilter) =>
    t(value === 'all' ? 'doAllIntents' : value === 'unknown' ? 'doUnknownIntent' : intentLabels[value])
  const intentCounts = new Map<IntentFilter, number>([['all', candidates.length]])
  for (const row of candidates) {
    const key = searchIntent(row)
    intentCounts.set(key, (intentCounts.get(key) ?? 0) + 1)
  }
  if (!intentCounts.has(intent)) intentCounts.set(intent, 0)
  const showRivals = allRivals || scope === 'dmAnyRival'
  const leaders = allRivals ? gapRivals : rankingRivals
  const phrase: Column<ComparisonRow> = {
    id: 'phrase',
    title: t('keyword'),
    sort: (r) => normalize(r.phrase),
    mobile: true,
    display: (row) => (
      <div className="item-name">
        <Button
          variant="link"
          onClick={() =>
            openSite(site, '/keyword', {
              term: row.id,
              origin: search.origin === 'tracking' ? 'tracking' : 'database',
              zeit: search.zeit,
              rnDepth: search.rnDepth,
            })
          }
        >
          {row.phrase}
        </Button>
        {!showRivals && <div className="sub">{t(standing(row.latest, rival))}</div>}
        <div className="sub">{intentLabel(searchIntent(row))}</div>
        <Button
          variant="link"
          className="dm-pages-button"
          icon="eye"
          aria-haspopup="dialog"
          aria-label={t('dmPagesFor', { keyword: row.phrase })}
          onClick={() => inspect(row.id)}
        >
          {t('dmPages')}
        </Button>
      </div>
    ),
  }
  const position = (index: number): Column<ComparisonRow> => ({
    id: 'rank' + index,
    title: t(index === 0 ? 'dmOwn' : 'dmOther'),
    mobile: true,
    numeric: true,
    sort: ({ latest }) => latest.ranks[index] ?? 101,
    display: ({ latest }) =>
      latest.observed?.[index] === false
        ? t('srpUnknown')
        : (latest.ranks[index] ?? <span title={t('kwNoHit', { n: latest.depth })}>–</span>),
  })
  const gapColumn: Column<ComparisonRow> = {
    id: 'leaders',
    title: t(allRivals ? 'dmTopRivals' : 'dmRankingRivals'),
    mobile: true,
    sort: (row) => leaders(row).length,
    display: (row) =>
      leaders(row).map(({ index, rank }) => {
        const url = row.latest.urls?.[index]
        const name = <bdi>{data.domains[index]}</bdi>
        return (
          <div className="dm-rival" key={index}>
            <b>{rank}</b>
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer" title={url}>
                {name}
              </a>
            ) : (
              name
            )}
          </div>
        )
      }),
  }
  function pair(snapshot: ComparisonRow['prior']) {
    return (
      snapshot && (
        <>
          <strong>
            {[0, rival]
              .map((i) =>
                snapshot.observed?.[i] === false ? t('dmUncertain') : (snapshot.ranks[i] ?? '–'),
              )
              .join(' / ')}
          </strong>
          <div className="sub">{displayDate(snapshot.observedAt, locale)}</div>
        </>
      )
    )
  }
  const measurement: Column<ComparisonRow> = {
    id: 'reading',
    title: t('kwWhen'),
    sort: (r) => r.latest.observedAt,
    display: ({ latest }) => (
      <>
        {displayDate(latest.observedAt, locale)}
        <div className="sub">
          {t(readingLabel(latest.source))} · {t('kwDepth')} {latest.depth}
        </div>
      </>
    ),
  }
  const columns: Column<ComparisonRow>[] = history
    ? [
        phrase,
        {
          id: 'prior',
          title: t('dmEarlier'),
          mobile: true,
          sort: (row) => row.prior?.observedAt ?? 0,
          display: (row) => pair(row.prior),
        },
        {
          id: 'latest',
          title: t('dmLatest'),
          mobile: true,
          sort: (row) => row.latest.observedAt,
          display: (row) => {
            const change = leadChange(row, rival)
            return (
              <>
                {pair(row.latest)}
                {change && <Badge tone={change === 'dmWon' ? 'teal' : 'amber'}>{t(change)}</Badge>}
              </>
            )
          },
        },
        {
          id: 'depth',
          title: t('kwDepth'),
          numeric: true,
          sort: (row) => row.latest.depth,
          display: ({ latest }) => (
            <>
              {latest.depth}
              <div className="sub">{t(readingLabel(latest.source))}</div>
            </>
          ),
        },
      ]
    : [
        phrase,
        position(0),
        showRivals ? gapColumn : position(rival),
        {
          id: 'volume',
          title: t('kwVolume'),
          numeric: true,
          sort: (row) => row.volume ?? -1,
          display: (row) => row.volume?.toLocaleString(locale) ?? '–',
        },
        measurement,
        {
          id: 'track',
          title: t('kwTracking'),
          display: ({ id, version, tracked }) =>
            tracked ? (
              <Badge tone="teal">{t('kwTracked')}</Badge>
            ) : site.canStart ? (
              <Button
                icon="plus"
                variant="link"
                disabled={pending || retryable}
                onClick={() =>
                  run(() =>
                    client.modifyKeywords({
                      targets: [{ id, version }],
                      change: { type: 'track', enabled: true },
                    }),
                  )
                }
              >
                {t('kwStartTracking')}
              </Button>
            ) : (
              t('dmUntracked')
            ),
        },
      ]
  function download() {
    const other = data.domains[rival]
    if (!other) return
    exportRows('domains', [
      [
        t('keyword'),
        t('kwMarket'),
        t('kwLanguage'),
        t('kwDevice'),
        t('kwPlace'),
        t('kwVolume'),
        t('kwIntent'),
        t('dmStatsDate'),
        showRivals ? t(allRivals ? 'dmTopRivals' : 'dmRankingRivals') : t('dmResult') + ' · ' + other,
        t('dmSource'),
        t('kwDepth'),
        t('kwWhen'),
        ...data.domains,
        ...data.domains.map((name) => t('kwAbs') + ' · ' + name),
        ...data.domains.map((name) => 'URL · ' + name),
        t('dmEarlier'),
        ...data.domains.map((name) => t('dmEarlier') + ' · ' + name),
      ],
      ...rows.map((row) => {
        const { latest } = row
        const prior = comparable(row)
        return [
          row.phrase,
          market.market,
          market.language,
          market.device,
          market.location,
          row.volume,
          intentLabel(searchIntent(row)),
          row.stats ? new Date(row.stats.observedAt).toISOString() : null,
          showRivals
            ? leaders(row)
                .map(({ index }) => data.domains[index])
                .join(', ')
            : t(standing(latest, rival)),
          t(readingLabel(latest.source)),
          latest.depth,
          new Date(latest.observedAt).toISOString(),
          ...latest.ranks.map((rank, i) => (latest.observed?.[i] === false ? t('dmUncertain') : rank)),
          ...data.domains.map((_, i) => latest.absolute?.[i] ?? null),
          ...data.domains.map((_, i) => latest.urls?.[i] ?? null),
          prior ? new Date(prior.observedAt).toISOString() : null,
          ...data.domains.map((_, i) =>
            prior?.observed?.[i] === false ? t('dmUncertain') : (prior?.ranks[i] ?? null),
          ),
        ]
      }),
    ])
  }
  function renderResults() {
    return view === 'dmDistribution' ? (
      <RankBands data={data} rival={rival} select={(band) => update({ ...initial, band })} />
    ) : (
      <DataTable
        key={view}
        caption={t(view)}
        rows={rows}
        columns={columns}
        identify={(r) => r.id}
        empty={
          !entries.length ? (
            <Notice
              icon={history ? 'history' : 'search'}
              title={t(history ? 'dmNoHistory' : allRivals ? 'dmNoGaps' : 'dmNoIdeas')}
            />
          ) : (
            <Notice
              icon="filter"
              title={t('kwNoResults')}
              action={<Button onClick={() => update({ ...initial, view })}>{t('kwReset')}</Button>}
            />
          )
        }
      />
    )
  }

  return (
    <Panel className="table-panel feature-data dm-results">
      <div className="measure-grid dm-highlights" role="group" aria-label={t('kwFilter')}>
        {highlights.map(([field, icon, tone]) => {
          const pressed = scope === field && view === 'dmRankings'
          return (
            <Button
              key={field}
              variant="row"
              aria-pressed={pressed}
              onClick={() => update({ ...initial, intent, scope: pressed ? 'kwTrackAll' : field })}
            >
              <span className={'tile ' + tone}>
                <Icon name={icon} />
              </span>
              <span>
                <span className="sub">{t(field)}</span>
                <strong className="figure">{summary[field]}</strong>
              </span>
            </Button>
          )
        })}
      </div>
      <div className="feature-pad stack compact">
        <Tabs<View>
          label={t('dmResult')}
          selected={view}
          change={(value) => {
            const reset =
              value !== view &&
              (value === 'dmIdeas' ||
                view === 'dmIdeas' ||
                value === 'dmTopGaps' ||
                allRivals ||
                value === 'dmDistribution' ||
                scope === 'dmAnyRival')
            update(
              reset
                ? { ...initial, view: value }
                : { view: value, band: value === view ? band : undefined },
            )
          }}
          items={[
            { id: 'dmRankings', label: t('dmRankings') },
            { id: 'dmIdeas', label: t('dmIdeas'), count: String(ideas.length) },
            { id: 'dmTopGaps', label: t('dmTopGaps'), count: String(gaps.length) },
            { id: 'dmDistribution', label: t('dmDistribution') },
            {
              id: 'dmHistory',
              label: t('dmHistory'),
              count: String(data.rows.filter(comparable).length),
            },
          ]}
        />
        <div className="sub">
          {t(
            view === 'dmIdeas'
              ? 'dmIdeasHelp'
              : allRivals
                ? 'dmTopGapsHelp'
                : view === 'dmDistribution'
                  ? 'dmBandHelp'
                  : 'dmHow',
          )}
        </div>
        {history && <div className="sub">{t('dmPaired')}</div>}
        {band && (
          <div className="feature-row">
            <Button icon="close" onClick={() => update({ band: undefined })}>
              {t(band.domain ? 'dmOther' : 'dmOwn')} ·{' '}
              {band.id === 'missing' ? t('kwMiss') : ranges[band.id]}
            </Button>
          </div>
        )}
        {view !== 'dmDistribution' && entries.length > 0 && (
          <div className="feature-toolbar">
            <Field
              label={t('kwSearchSaved')}
              value={text}
              change={(text) => update({ text })}
              maxLength={180}
            />
            <Select<Filters['scope']>
              label={t('kwFilter')}
              value={scope}
              change={(scope) => update({ scope })}
              options={options.map((value) => ({ value, label: t(value) }))}
            />
            <Select<IntentFilter>
              label={t('kwIntent')}
              value={intent}
              change={(intent) => update({ intent })}
              options={[...intentCounts].map(([value, count]) => ({
                value,
                label: intentLabel(value) + ' · ' + count.toLocaleString(locale),
              }))}
            />
            <Select
              label={t('dmMinimum')}
              value={minimum}
              change={(minimum) => update({ minimum })}
              options={['', '10', '100', '500', '1000', '5000', '10000'].map((value) => ({
                value,
                label: value ? t('dmAtLeast', { count: Number(value) }) : t('dmAny'),
              }))}
            />
            {site.canStart && (
              <Button
                icon="bookmark"
                disabled={!rows.length || pending || retryable}
                onClick={() => setList(true)}
              >
                {t('kwAddList')}
              </Button>
            )}
            <Button
              icon="download"
              disabled={!rows.length || output.pending}
              onClick={() =>
                output.run({ checks: keywordChecks(rows.map((row) => row.id)), write: download })
              }
            >
              {t('dmDownload')}
            </Button>
          </div>
        )}
        {history && rows.length > 0 && <Changes rows={rows} rival={rival} />}
        {changed !== undefined && (
          <div role="status" className="sub">
            {t('dmAdded', { count: changed })}
          </div>
        )}
        {problem}
        {output.problem}
      </div>
      {renderResults()}
      {detail && (
        <LandingPages
          data={data}
          row={detail}
          market={market}
          rival={showRivals ? (leaders(detail)[0]?.index ?? rival) : rival}
          close={() => inspect(undefined)}
        />
      )}
      {list && site.canStart && (
        <KeywordList
          rows={rows}
          close={(count) => {
            setList(false)
            update({ changed: count })
          }}
        />
      )}
    </Panel>
  )
}
