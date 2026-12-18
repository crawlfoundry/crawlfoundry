import { Button, Icon, Loading, Segments, Select, Table } from '@crawlfoundry/ui'
import type { Relation } from '@crawlfoundry/contracts/rankings'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { manyAddress, readMany, sizeAddress, tableQuery } from './rankings-data.ts'
import { useCompetitorHeatmap } from './rankings-depth.ts'
import { PosChip } from './rankings-heatmap.tsx'
import { KeywordSearch, RankPager } from './rankings-table.tsx'
import { DomainName, type Shared } from './competitors.tsx'
import { Mark, Meter } from './competitors-chart.tsx'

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

// The topics of the tracked keywords against every domain: top 10 share per cell,
// the search volume the pool wins and the own website misses. A row filters the table.
export function TopicView({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const { data, sides } = shared
  const chosen = readMany(search.rkTopic)
  const maxGap = Math.max(1, ...data.topics.map((x) => x.gapVolume))
  const n = (v: number) => v.toLocaleString(locale)
  return (
    <>
      <section className="panel ca-table-card ca-topics">
        <header className="panel-title ca-toolbar">
          <h2>{t('caTopicMatrix')}</h2>
          <span className="ca-note">{t('caTop10')}</span>
        </header>
        {!data.topics.length ? (
          <p className="sub ca-pad">{t('caNoRows')}</p>
        ) : (
          <div className="ca-scroll">
            <Table caption={t('caTopicMatrix')}>
              <thead>
                <tr>
                  <th scope="col">{t('caTopic')}</th>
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
                {data.topics.map((topic) => {
                  const active = chosen.length === 1 && chosen[0] === topic.topic
                  const name = topic.topic ?? t('caNoTopic')
                  const best = Math.max(...topic.top10)
                  return (
                    <tr key={topic.topic ?? '~'} className={active ? 'ca-active' : undefined}>
                      <th scope="row">
                        <Button
                          variant="link"
                          aria-pressed={active}
                          title={t('caTopicFilter', { topic: name })}
                          onClick={() =>
                            go(
                              path,
                              {
                                ...search,
                                rkTopic: active ? undefined : manyAddress([topic.topic]),
                                page: undefined,
                              },
                              true,
                            )
                          }
                        >
                          {name}
                        </Button>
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
                            <span className={side.tone + ' s' + Math.round(share * 5)}>{n(value)}</span>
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
      <KeywordView shared={shared} />
    </>
  )
}

export function KeywordView({ shared }: { shared: Shared }) {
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
        <h2>{t('caKeywordTable')}</h2>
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
        <LoadProblem
          error={matrix.error}
          retry={() => {
            matrix.refetch().catch(() => undefined)
          }}
        />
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
                  <td className="number">{row.volume === null ? '–' : n(row.volume)}</td>
                  <td className="ca-pos own">
                    <PosChip cell={row.own} title={t('caPositionOf', { domain: sides[0]!.host })} />
                  </td>
                  {row.cells.map((cell, i) => (
                    <td key={rows.hosts[i]} className="ca-pos">
                      <PosChip cell={cell} title={t('caPositionOf', { domain: rows.hosts[i]! })} />
                    </td>
                  ))}
                  <td className="number">
                    {row.gap === null ? (
                      '–'
                    ) : (
                      <span className={row.gap > 0 ? 'ca-down' : row.gap < 0 ? 'ca-up' : ''}>
                        {row.gap > 0 ? '−' + row.gap : row.gap < 0 ? '+' + -row.gap : '0'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {rows && rows.total > 0 && (
        <RankPager
          page={query.page}
          pageSize={query.pageSize}
          total={rows.total}
          change={(next) =>
            go(
              path,
              { ...search, page: next.page > 1 ? next.page : undefined, rkSize: sizeAddress(next) },
              true,
            )
          }
        />
      )}
    </section>
  )
}
