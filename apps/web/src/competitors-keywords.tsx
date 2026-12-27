import { Button, Icon, Loading, Segments, Select, Table } from '@crawlfoundry/ui'
import type { Relation } from '@crawlfoundry/contracts/rankings'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { manyAddress, readMany, tableQuery } from './rankings-data.ts'
import { useCompetitorHeatmap } from './rankings-depth.ts'
import { PosChip } from './rankings-heatmap.tsx'
import { KeywordSearch, RankPager } from './rankings-table.tsx'
import { DomainName, type Shared } from './competitors-parts.tsx'
import { Mark, Meter } from './competitors-chart.tsx'
import { OriginFigure } from './supplier-value.tsx'

// Lücke, Überschneidung, schwächer and stärker of the own website against the pool.
const relations = {
  gap: 'onlyThem',
  shared: 'shared',
  weaker: 'behind',
  stronger: 'ahead',
} as const satisfies Record<NonNullable<Search['cpRel']>, Relation | 'shared'>
const relationLabels = {
  gap: 'caRelGap',
  shared: 'caRelShared',
  weaker: 'caRelWeaker',
  stronger: 'caRelStronger',
} as const

type Source = NonNullable<Search['cpGroup']>
const sourceLabels = { topic: 'caGroupTopic', list: 'caGroupList', term: 'caGroupTerm' } as const
// The filter of the keyword comparison for one group: topic, rankings list or term.
const filterKeys = { topic: 'rkTopic', list: 'rkTag', term: 'kwText' } as const
function groupsOf(data: Shared['data'], source: Source) {
  return source === 'topic' ? data.topics : source === 'list' ? data.lists : data.terms
}
// Topics when the keywords have some, otherwise the rankings lists, otherwise the shared terms.
export function defaultSource(data: Shared['data']): Source {
  const named = (groups: Shared['data']['topics']) => groups.some((g) => g.topic !== null)
  return named(data.topics) ? 'topic' : named(data.lists) ? 'list' : 'term'
}
function chosenOf(search: Search, source: Source) {
  if (source === 'term') return search.kwText?.trim() || undefined
  const values = readMany(source === 'topic' ? search.rkTopic : search.rkTag)
  return values.length === 1 ? (values[0] ?? undefined) : undefined
}

// The tracked keywords in groups against every domain: top 10 share per cell,
// the search volume the pool wins and the own website misses. A group filters
// the keyword comparison below, which only appears for a chosen group.
export function TopicView({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const { data, sides } = shared
  const source = search.cpGroup ?? defaultSource(data)
  const groups = groupsOf(data, source)
  const chosen = chosenOf(search, source)
  const maxGap = Math.max(1, ...groups.map((x) => x.gapVolume))
  const n = (v: number) => v.toLocaleString(locale)
  const clear = { rkTopic: undefined, rkTag: undefined, kwText: undefined, page: undefined }
  const pick = (name: string | null) => {
    const active = name !== null && chosen === name
    const value = active || name === null ? undefined : name
    go(
      path,
      {
        ...search,
        ...clear,
        [filterKeys[source]]:
          value === undefined ? undefined : source === 'term' ? value : manyAddress([value]),
      },
      true,
    )
  }
  const restName = {
    topic: t('caNoTopic'),
    list: t('caNoList'),
    term: t('caNoTerm'),
  }[source]
  return (
    <>
      <section className="panel ca-table-card ca-topics">
        <header className="panel-title ca-toolbar">
          <h2>{t('caTopicMatrix')}</h2>
          <Segments
            label={t('caGroupBy')}
            value={source}
            options={(['topic', 'list', 'term'] as const).map((value) => ({
              value,
              label: t(sourceLabels[value]),
            }))}
            change={(next) => go(path, { ...search, ...clear, cpGroup: next }, true)}
          />
          <span className="ca-grow" />
          <span className="ca-note">
            {t(source === 'term' && data.sample > 5000 ? 'caTermLimit' : 'caTopicNote')}
          </span>
        </header>
        {!groups.length ? (
          <p className="sub ca-pad">{t('caNoRows')}</p>
        ) : (
          <div className="ca-scroll">
            <Table caption={t('caTopicMatrix')}>
              <thead>
                <tr>
                  <th scope="col">{t(sourceLabels[source])}</th>
                  <th scope="col" className="number">
                    {t('caKeywordsCol')}
                  </th>
                  {sides.map((side) => (
                    <th
                      key={side.host}
                      scope="col"
                      className={'ca-matrix-col' + (side.own ? ' own' : '')}
                      title={side.host}
                    >
                      <Mark side={side} />
                      <bdi className="ca-truncate">{side.own ? t('caYou') : side.host}</bdi>
                    </th>
                  ))}
                  <th scope="col">{t('caGapVolume')}</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((topic) => {
                  const active = topic.topic !== null && chosen === topic.topic
                  const name = topic.topic ?? restName
                  const best = Math.max(...topic.top10)
                  return (
                    <tr key={topic.topic ?? '~'} className={active ? 'ca-active' : undefined}>
                      <th scope="row">
                        {topic.topic === null ? (
                          <span className="sub">{name}</span>
                        ) : (
                          <Button
                            variant="link"
                            aria-pressed={active}
                            title={t('caTopicFilter', { topic: name })}
                            onClick={() => pick(topic.topic)}
                          >
                            {name}
                          </Button>
                        )}
                      </th>
                      <td className="number">{n(topic.keywords)}</td>
                      {topic.top10.map((value, i) => {
                        const side = sides[i]!
                        const share = topic.keywords ? value / topic.keywords : 0
                        return (
                          <td
                            key={side.host}
                            className={
                              'ca-heat' +
                              (side.own ? ' own' : '') +
                              (value && value === best ? ' best' : '')
                            }
                            title={t('caTopicCell', { count: n(value), total: n(topic.keywords) })}
                          >
                            <span className={side.tone + ' s' + Math.round(share * 5)}>
                              {Math.round(share * 100)} %
                            </span>
                          </td>
                        )
                      })}
                      <td>
                        <span className="ca-value">
                          <span className="ca-num">{topic.gapVolume ? n(topic.gapVolume) : '–'}</span>
                          <Meter parts={[{ share: topic.gapVolume / maxGap, className: 'bad' }]} />
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </Table>
          </div>
        )}
      </section>
      {chosen !== undefined ? (
        <KeywordView shared={shared} title={t('caKeywordsOf', { topic: chosen })} />
      ) : (
        <p className="sub ca-pad ca-topic-hint">{t('caTopicPick')}</p>
      )}
    </>
  )
}

export function KeywordView({ shared, title }: { shared: Shared; title?: string }) {
  const { t, locale, search, go, path } = usePage()
  const { r, sides, data } = shared
  const rel = search.cpRel ?? 'gap'
  const byVolume = search.rkSort === 'volume'
  const query = {
    ...tableQuery(r, search),
    pageSize: search.rkSize ?? 25,
    ...(byVolume ? { sort: 'volume' as const, desc: true } : {}),
  }
  const relation = relations[rel]
  const matrix = useCompetitorHeatmap(
    r,
    query,
    relation,
    byVolume ? undefined : rel === 'stronger' ? 'ahead' : 'behind',
  )
  const rows = matrix.data
  const n = (v: number) => v.toLocaleString(locale)
  const topics = readMany(search.rkTopic)
  const topicOptions = [
    { value: '', label: t('caAll') },
    ...data.topics.map((x) => ({ value: x.topic ?? '~', label: x.topic ?? t('caNoTopic') })),
  ]
  const order = (volume: boolean) =>
    go(
      path,
      { ...search, rkSort: volume ? 'volume' : undefined, direction: undefined, page: undefined },
      true,
    )
  const sideOf = (host: string) => sides.find((s) => s.host === host)
  const counts = rows?.relations
  const count = (key: keyof typeof relations) =>
    !counts
      ? undefined
      : key === 'gap'
        ? counts.onlyThem
        : key === 'shared'
          ? counts.ahead + counts.behind
          : key === 'weaker'
            ? counts.behind
            : counts.ahead
  return (
    <section className="panel ca-table-card ca-keywords">
      <header className="panel-title ca-toolbar">
        <h2>{title ?? t('caKeywordTable')}</h2>
        <Segments
          label={t('caRelation')}
          value={rel}
          options={(Object.keys(relations) as (keyof typeof relations)[]).map((key) => {
            const c = count(key)
            return { value: key, label: t(relationLabels[key]) + (c === undefined ? '' : ' ' + n(c)) }
          })}
          change={(next) =>
            go(path, { ...search, cpRel: next === 'gap' ? undefined : next, page: undefined }, true)
          }
        />
        <span className="ca-grow" />
        <Select
          label={t('caTopic')}
          value={topics.length === 1 ? (topics[0] ?? '~') : ''}
          options={topicOptions}
          change={(value) =>
            go(
              path,
              {
                ...search,
                rkTopic: value ? manyAddress([value === '~' ? null : value]) : undefined,
                page: undefined,
              },
              true,
            )
          }
        />
        <KeywordSearch />
      </header>
      {matrix.isError ? (
        <LoadProblem query={matrix} />
      ) : !rows ? (
        <Loading label={t('loading')} />
      ) : !rows.rows.length ? (
        <p className="sub ca-pad">{t('caNoRows')}</p>
      ) : (
        <div className="ca-scroll">
          <Table caption={t('caKeywordTable')}>
            <thead>
              <tr>
                <th scope="col">{t('caKeyword')}</th>
                <th scope="col" className="number" aria-sort={byVolume ? 'descending' : 'none'}>
                  <Button variant="ghost" onClick={() => order(true)}>
                    {t('caVolume')}
                    <Icon name={byVolume ? 'down' : 'sort'} />
                  </Button>
                </th>
                <th scope="col" className="ca-pos own">
                  <DomainName side={sides[0]!} />
                </th>
                {rows.hosts.map((host) => {
                  const side = sideOf(host)
                  return (
                    <th key={host} scope="col" className="ca-pos" title={host}>
                      {side ? <DomainName side={side} /> : <bdi className="ca-truncate">{host}</bdi>}
                    </th>
                  )
                })}
                <th scope="col" className="number" aria-sort={byVolume ? 'none' : 'descending'}>
                  <Button variant="ghost" onClick={() => order(false)}>
                    {t('caDiff')}
                    <Icon name={!byVolume ? 'down' : 'sort'} />
                  </Button>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">
                    <bdi>{row.phrase}</bdi>
                  </th>
                  <td className="number">
                    {row.volume === null ? (
                      '–'
                    ) : (
                      <OriginFigure field="volume" source={row.volumeSource}>
                        {n(row.volume)}
                      </OriginFigure>
                    )}
                  </td>
                  <td className="ca-pos own">
                    <Pos cell={row.own} host={sides[0]!.host} />
                  </td>
                  {row.cells.map((cell, i) => (
                    <td key={rows.hosts[i]} className="ca-pos">
                      <Pos cell={cell} host={rows.hosts[i]!} />
                    </td>
                  ))}
                  <td className="number">
                    <Diff own={row.own} cells={row.cells} volume={row.volume} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {rows && rows.total > 0 && (
        <RankPager page={query.page} pageSize={query.pageSize} total={rows.total} replace />
      )}
    </section>
  )
}

type HeatCell = Parameters<typeof PosChip>[0]['cell']
const positionOf = (cell: HeatCell) => cell?.position ?? null
// A cell without a hit reads the same everywhere: a dash with the checked depth.
function Pos({ cell, host }: { cell: HeatCell; host: string }) {
  const { t } = usePage()
  if (cell && cell.position === null)
    return (
      <span className="rk-nil" title={t('caNotInTop', { depth: cell.depth, domain: host })}>
        –
      </span>
    )
  return <PosChip cell={cell} title={t('caPositionOf', { domain: host })} />
}
// The difference only between two real positions: own against the best of the
// pool. Without an own position the pool keyword is a gap with its volume.
function Diff({ own, cells, volume }: { own: HeatCell; cells: HeatCell[]; volume: number | null }) {
  const { t, locale } = usePage()
  const best = Math.min(...cells.map(positionOf).filter((p): p is number => p !== null))
  const mine = positionOf(own)
  if (!Number.isFinite(best)) return <>–</>
  if (mine === null)
    return (
      <span className="ca-down" title={t('caGapTitle')}>
        {t('caGapShort')}
        {volume ? ' · ' + volume.toLocaleString(locale) : ''}
      </span>
    )
  const gap = mine - best
  return (
    <span className={gap > 0 ? 'ca-down' : gap < 0 ? 'ca-up' : ''}>
      {gap > 0 ? '−' + gap : gap < 0 ? '+' + -gap : '0'}
    </span>
  )
}
