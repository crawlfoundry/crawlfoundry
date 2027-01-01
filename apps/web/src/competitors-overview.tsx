import { MetricMoney } from './order-money.tsx'
import { useState } from 'react'
import { Check, SelectionBar, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { authorityOf, linkRow, rivalRows, sideOf, type Line, type Side } from './competitors-data.ts'
import { Delta, Meter, Sparkline, ValueBar } from './competitors-chart.tsx'
import { KeywordGapCard, RankingsHint } from './competitors-gap.tsx'
import { History } from './competitors-history.tsx'
import { studySearch } from './competitor-study-data.ts'
import {
  type Shared,
  usePriceText,
  useSpan,
  latestOf,
  dayList,
  seriesOf,
  changeOf,
  Moves,
  Authority,
  DomainName,
  DomainButton,
  FetchButton,
  Card,
} from './competitors-parts.tsx'
import {
  Distribution,
  MovesCard,
  Features,
  PaidCard,
  LinkCard,
  AiCard,
  LinkGapCard,
} from './competitors-market.tsx'

export function Overview({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const { data, sides, figures, fmt, markets } = shared
  const [picked, pick] = useState<string[]>([])
  const span = useSpan()
  const marketDate = [...markets.values()]
    .map((m) => m.date)
    .sort()
    .at(-1)
  const days = dayList(shared.timeline)
  const sums = (s: Side) => {
    const row = markets.get(s.host)
    return {
      traffic: row?.organic?.traffic == null ? undefined : row.organic.traffic * shared.months,
      value:
        row?.organic?.trafficValueUsd == null ? undefined : row.organic.trafficValueUsd * shared.months,
      keywords: row?.organic?.keywords,
    }
  }
  const max = {
    traffic: Math.max(0, ...sides.map((s) => sums(s).traffic ?? 0)),
    value: Math.max(0, ...sides.map((s) => sums(s).value ?? 0)),
    keywords: Math.max(0, ...sides.map((s) => sums(s).keywords ?? 0)),
    domains: Math.max(0, ...sides.map((s) => linkRow(figures.get(s.host))?.domains ?? 0)),
  }
  const anyMarket = markets.size > 0
  const anyLinks = sides.some((s) => !!linkRow(figures.get(s.host)))
  const duel = (hosts: string[]) => {
    const own = sides[0]!.host
    const [a, b] = hosts.length === 1 ? [own, hosts[0]!] : [hosts[0]!, hosts[1]!]
    const ordered = b === own ? [b, a] : [a, b]
    go(path, { ...search, cpView: 'duel', cpA: ordered[0], cpB: ordered[1], page: undefined })
  }
  const duelLabel =
    picked.length === 1 ? t('caDuelYou') : picked.length > 2 ? t('caDuelTooMany') : t('caDuel')
  const studied = picked.length === 1 && picked[0] !== sides[0]!.host ? picked[0] : undefined
  const pickedLines = [...shared.marketLines, ...shared.linkLines].filter((l) =>
    picked.includes(l.domain),
  )
  const pickedPrice = usePriceText(shared, pickedLines)
  return (
    <>
      <section className="panel ca-table-card">
        <header className="panel-title ca-toolbar">
          <h2>{t('caCompare')}</h2>
          <span className="ca-note">{t(shared.measured ? 'caCompareNote' : 'caOwnNone')}</span>
        </header>
        <div className="ca-scroll">
          <div className="ca-compare">
            <Table caption={t('caCompare')}>
              <colgroup>
                <col className="ca-col-check" />
                <col className="ca-col-domain" />
                <col className="ca-col-vis" />
                <col className="ca-col-small" />
                <col className="ca-col-moves" />
                <col className="ca-col-small" />
                {Array.from({ length: 5 }, (_, i) => (
                  <col key={i} className="ca-col-num" />
                ))}
              </colgroup>
              <thead>
                <tr className="ca-groups">
                  <th colSpan={2} />
                  <th colSpan={4} scope="colgroup" className="ca-group own">
                    {t('caOwnGroup')} ·{' '}
                    {data.day ? t('caAsOf', { date: formatDay(data.day, locale) }) : t('caOwnEmpty')}
                  </th>
                  <th colSpan={5} scope="colgroup" className="ca-group market">
                    {marketDate
                      ? t('caMarketGroup', {
                          date: t('caAsOf', { date: formatDay(marketDate, locale) }),
                        })
                      : t('caMarketGroupNone')}
                  </th>
                </tr>
                <tr>
                  <th scope="col" className="ca-check">
                    <span className="ca-hidden">{t('caSelection')}</span>
                  </th>
                  <th scope="col">{t('caDomain')}</th>
                  <Head label={t('caVisibility')} note={t('caTodayChange', { span })} />
                  <Head label={t('caTop10')} note={t('caNow')} number />
                  <Head label={t('caNewLost')} note={t('caIn', { span })} />
                  <Head label={t('caAvg')} note={t('caNow')} number />
                  <Head
                    label={t('caTraffic')}
                    note={t('caSumIn', { span })}
                    title={t('caSumHint')}
                    number
                    first
                  />
                  <Head
                    label={t('caValue')}
                    note={t('caSumIn', { span })}
                    title={t('caSumHint')}
                    number
                  />
                  <Head label={t('caKeywordsCol')} note={t('caNow')} number />
                  <Head label={t('caDomainsShort')} note={t('caNow')} number />
                  <Head label={t('caAuthority')} note={t('caScale')} number />
                </tr>
              </thead>
              <tbody>
                {sides.map((side, i) => {
                  const host = data.hosts[i]!
                  const latest = latestOf(shared.timeline, side)
                  const visibility = seriesOf(shared.timeline, side, days, 'visibility')
                  const { change } = changeOf(visibility)
                  const sum = sums(side)
                  const links = linkRow(figures.get(side.host))
                  const authority = authorityOf(links?.rank)
                  const row = markets.get(side.host)
                  return (
                    <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
                      <td className="ca-check">
                        {!side.own && (
                          <Check
                            hiddenLabel
                            label={t('caSelect', { domain: side.host })}
                            checked={picked.includes(side.host)}
                            change={(on) =>
                              pick((list) =>
                                on ? [...list, side.host] : list.filter((h) => h !== side.host),
                              )
                            }
                          />
                        )}
                      </td>
                      <th scope="row">
                        <DomainButton shared={shared} side={side} />
                      </th>
                      {!shared.measured ? (
                        // Without an own measurement one cell over every row points to rankings.
                        i === 0 && (
                          <td colSpan={4} rowSpan={sides.length} className="ca-own-cell">
                            <RankingsHint compact />
                          </td>
                        )
                      ) : (
                        <>
                          <td>
                            <span className="ca-vis">
                              <b>{latest ? fmt.pct(latest.visibility) : '–'}</b>
                              <Sparkline
                                values={visibility}
                                side={side}
                                label={t('caSparkline', { domain: side.host })}
                              />
                              <Delta
                                value={change}
                                text={change == null ? '–' : fmt.signed(change, 1)}
                              />
                            </span>
                          </td>
                          <td className="number">
                            <b className="ca-num">{fmt.int(host.top10)}</b>
                          </td>
                          <td>
                            {data.compared > 0 ? (
                              <Moves entered={host.entered} left={host.left} fmt={fmt} />
                            ) : (
                              <span className="ca-muted" title={t('caMovesWait')}>
                                –
                              </span>
                            )}
                          </td>
                          <td className="number">
                            <b className="ca-num">{fmt.dec(latest?.averagePosition)}</b>
                          </td>
                        </>
                      )}
                      {!anyMarket ? (
                        // Without market data one cell over every row offers it with its price.
                        i === 0 && (
                          <td
                            colSpan={3}
                            rowSpan={sides.length}
                            className="ca-first-market ca-market-cell"
                          >
                            <MarketOffer
                              shared={shared}
                              lines={shared.marketLines}
                              text={t('caMarketOffer')}
                            />
                          </td>
                        )
                      ) : row ? (
                        <>
                          <td className="ca-first-market">
                            <ValueBar
                              value={sum.traffic}
                              max={max.traffic}
                              side={side}
                              text={fmt.big(sum.traffic)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={sum.value}
                              max={max.value}
                              side={side}
                              text={<MetricMoney value={sum.value} rate={fmt.eurPerUsd} />}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={sum.keywords}
                              max={max.keywords}
                              side={side}
                              text={fmt.big(sum.keywords)}
                            />
                          </td>
                        </>
                      ) : (
                        <td colSpan={3} className="ca-first-market ca-fetch-cell">
                          <FetchButton
                            shared={shared}
                            lines={shared.marketLines.filter((l) => l.domain === side.host)}
                            domain={side.host}
                          />
                        </td>
                      )}
                      {!anyLinks ? (
                        i === 0 && (
                          <td colSpan={2} rowSpan={sides.length} className="ca-market-cell">
                            <MarketOffer
                              shared={shared}
                              lines={shared.linkLines}
                              text={t('caLinkOffer')}
                            />
                          </td>
                        )
                      ) : links ? (
                        <>
                          <td>
                            <ValueBar
                              value={links.domains}
                              max={max.domains}
                              side={side}
                              text={fmt.big(links.domains)}
                            />
                          </td>
                          <td className="number">
                            <Authority value={authority} />
                          </td>
                        </>
                      ) : (
                        <td colSpan={2} className="ca-fetch-cell">
                          <FetchButton
                            shared={shared}
                            lines={shared.linkLines.filter((l) => l.domain === side.host)}
                            domain={side.host}
                            small
                          />
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </Table>
          </div>
        </div>
        {picked.length > 0 && (
          <SelectionBar
            label={t('caSelection')}
            count={t('caSelected', { count: picked.length })}
            actions={[
              {
                id: 'duel',
                label: duelLabel,
                short: picked.length === 1 ? t('caDuelYou') : t('caDuel'),
                icon: 'compare',
                priority: 0,
                disabled: picked.length > 2,
                run: () => duel(picked),
              },
              ...(studied
                ? [
                    {
                      id: 'study',
                      label: t('cyOpen'),
                      short: t('cyTab'),
                      icon: 'chart' as const,
                      priority: 1,
                      run: () => go(path, studySearch(search, studied)),
                    },
                  ]
                : []),
              ...(shared.prices?.canBuy && pickedLines.length && pickedPrice
                ? [
                    {
                      id: 'fetch',
                      label: t('caFetchAll'),
                      short: t('caFetch'),
                      icon: 'download' as const,
                      price: pickedPrice,
                      priority: 1,
                      busy: shared.busy,
                      disabled: shared.busy,
                      run: () => shared.buy(pickedLines),
                    },
                  ]
                : []),
            ]}
            close={() => pick([])}
            closeLabel={t('close')}
            moreLabel={t('more')}
          />
        )}
      </section>
      <History shared={shared} />
      <OverviewCards shared={shared} span={span} />
    </>
  )
}

// One compact offer instead of empty columns: what the data brings and its price.
function MarketOffer({ shared, lines, text }: { shared: Shared; lines: Line[]; text: string }) {
  const { t } = usePage()
  return (
    <span className="ca-offer">
      <span>{text}</span>
      {lines.length > 0 ? (
        <FetchButton shared={shared} lines={lines} domain={t('caCompare')} label={t('caFetch')} />
      ) : (
        <span className="sub">{shared.busy ? t('caRunning') : t('caNoMarket')}</span>
      )}
    </span>
  )
}

// Six equal cards with data. A card without data gives its place to the next one
// that has some. What is still missing stands in one line with its price.
function OverviewCards({ shared, span }: { shared: Shared; span: string }) {
  const { t } = usePage()
  const { data, markets } = shared
  const own = shared.sides[0]!.host
  const has = {
    distribution: shared.measured || shared.sides.some((s) => markets.get(s.host)?.organic != null),
    moves:
      (shared.measured && data.compared > 0) ||
      [...markets.values()].some((m) => m.organic?.new !== undefined || m.organic?.lost !== undefined),
    features: data.hosts.some((h) => h.ai !== null),
    paid: markets.size > 0,
    links: shared.sides.some((s) => !!linkRow(shared.figures.get(s.host))),
    overlap: rivalRows(shared.figures.get(own)).length > 0,
    ai: data.answers.models.length > 0,
    keywordGap: !!shared.gapProblem || shared.keywordGaps.size > 0,
  }
  type Key = keyof typeof has
  const order: Key[][] = [
    ['distribution'],
    ['moves'],
    shared.gapProblem ? ['keywordGap'] : ['features', 'overlap', 'keywordGap'],
    ['paid'],
    ['links'],
    ['ai', 'overlap', 'keywordGap'],
  ]
  const used = new Set<Key>()
  const cards: Key[] = []
  for (const choices of order) {
    const key = choices.find((k) => has[k] && !used.has(k))
    if (!key) continue
    used.add(key)
    cards.push(key)
  }
  const names = {
    distribution: t('caDistribution'),
    moves: t('caMoves'),
    paid: t('caPaid'),
    links: t('caLinks'),
    overlap: t('caOverlap'),
  }
  const lacking = (['distribution', 'moves', 'paid', 'overlap', 'links'] as const).filter((k) => !has[k])
  const gapDomain = shared.gapDomain
  const gapLines: Line[] = gapDomain
    ? shared.sides
        .slice(1)
        .filter((s) => !shared.gaps.has(s.host))
        .map((s) => ({ domain: gapDomain, module: 'linkGap', rival: s.host }))
    : []
  const card = (key: Key) => {
    switch (key) {
      case 'distribution':
        return <Distribution key={key} shared={shared} />
      case 'moves':
        return <MovesCard key={key} shared={shared} span={span} />
      case 'features':
        return <Features key={key} shared={shared} />
      case 'paid':
        return <PaidCard key={key} shared={shared} span={span} />
      case 'links':
        return <LinkCard key={key} shared={shared} />
      case 'overlap':
        return <OverlapCard key={key} shared={shared} />
      case 'ai':
        return <AiCard key={key} shared={shared} span={span} />
      case 'keywordGap':
        return shared.gapProblem ? (
          <Card key={key} title={t('caKeywordGap')}>
            {shared.gapProblem}
          </Card>
        ) : (
          <KeywordGapCard key={key} shared={shared} />
        )
    }
  }
  const noGap = !shared.linkProblem && shared.gaps.size === 0
  return (
    <>
      {cards.length > 0 && <div className="ca-cards">{cards.map(card)}</div>}
      {shared.linkProblem ? (
        <Card className="ca-wide" title={t('caLinkGap')}>
          {shared.linkProblem}
        </Card>
      ) : (
        !noGap && <LinkGapCard shared={shared} />
      )}
      {(lacking.length > 0 || (noGap && gapLines.length > 0)) && (
        <section className="panel ca-missing" aria-label={t('caMissingTitle')}>
          <span className="ca-missing-text">
            <b>{t('caMissingTitle')}</b>{' '}
            {[...lacking.map((k) => names[k]), ...(noGap ? [t('caLinkGap')] : [])].join(' · ')}
          </span>
          <span className="ca-grow" />
          {shared.marketLines.length > 0 && lacking.some((k) => k !== 'links') && (
            <FetchButton
              shared={shared}
              lines={shared.marketLines}
              domain={t('caMarket')}
              label={t('caFetchAll')}
            />
          )}
          {shared.linkLines.length > 0 && !has.links && (
            <FetchButton
              shared={shared}
              lines={shared.linkLines}
              domain={t('caLinks')}
              label={t('caLinkFetch')}
            />
          )}
          {noGap && gapLines.length > 0 && (
            <FetchButton
              shared={shared}
              lines={gapLines}
              domain={t('caLinkGap')}
              label={t('caLinkGapFetch')}
            />
          )}
        </section>
      )}
    </>
  )
}

// Shared keywords with the own website, from the organic competitors of the market.
function OverlapCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const own = shared.sides[0]!
  const doc = shared.figures.get(own.host)?.rivals
  const rows = rivalRows(shared.figures.get(own.host))
  const byHost = new Map(rows.map((r) => [r.domain, r]))
  const inPool = shared.sides.slice(1).filter((s) => byHost.has(s.host))
  // No pool host among the competitors: the strongest market competitors instead.
  const list = inPool.length
    ? inPool.map((side) => ({ side, row: byHost.get(side.host)! }))
    : rows.slice(0, 6).map((row, i) => ({
        side: sideOf({ host: row.domain, label: null, own: false }, i + 1),
        row,
      }))
  const max = Math.max(1, ...list.map((l) => l.row.intersections ?? 0))
  return (
    <Card
      title={t('caOverlap')}
      note={doc ? t('caMarketAsOf', { date: formatDay(doc.date, locale, false) }) : undefined}
      foot={
        <span className="ca-legend">
          <span>
            {inPool.length
              ? t('caOverlapFoot', {
                  count: fmt.int(inPool.length),
                  total: fmt.int(shared.sides.length - 1),
                })
              : t('caOverlapMarket')}
          </span>
        </span>
      }
    >
      <div className="ca-mini">
        <Table caption={t('caOverlap')}>
          <thead>
            <tr>
              <th scope="col">
                <span className="ca-hidden">{t('caDomain')}</span>
              </th>
              <th scope="col">{t('caCommon')}</th>
              <th scope="col" className="number">
                {t('caKeywordsCol')}
              </th>
              <th scope="col" className="number">
                {t('caAvgShort')}
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map(({ side, row }) => (
              <tr key={side.host}>
                <th scope="row">
                  <DomainName side={side} short />
                </th>
                <td className="ca-bar-cell">
                  <Meter parts={[{ share: (row.intersections ?? 0) / max, color: side.color }]} />
                </td>
                <td className="number">
                  <b className="ca-num">{fmt.int(row.intersections)}</b>
                </td>
                <td className="number">{fmt.dec(row.averagePosition)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

function Head({
  label,
  note,
  title,
  number = false,
  first = false,
}: {
  label: string
  note: string
  title?: string
  number?: boolean
  first?: boolean
}) {
  return (
    <th
      scope="col"
      title={title}
      className={[number ? 'number' : '', first ? 'ca-first-market' : ''].join(' ').trim() || undefined}
    >
      <span className="ca-head">{label}</span>
      <small>{note}</small>
    </th>
  )
}
