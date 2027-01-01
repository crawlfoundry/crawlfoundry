import { MetricMoney } from './order-money.tsx'
import type { ReactNode } from 'react'
import { Notice, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import {
  authorityOf,
  bandsOf,
  linkGapRows,
  linkRow,
  shortHost,
  type Line,
  type Side,
} from './competitors-data.ts'
import { Delta, Mark, Meter } from './competitors-chart.tsx'
import {
  type Shared,
  useGapSummary,
  Authority,
  authoritySteps,
  DomainName,
  FetchButton,
  Card,
  bandNames,
  BandLegend,
  Diverge,
} from './competitors-parts.tsx'

// Rows of a card: one per side, the own website first and outlined.
function SideRows({
  shared,
  caption,
  head,
  row,
  className = '',
}: {
  shared: Shared
  caption: string
  head: ReactNode
  row: (side: Side, i: number) => ReactNode
  className?: string
}) {
  const { t } = usePage()
  return (
    <div className={'ca-mini ' + className}>
      <Table caption={caption}>
        <thead>
          <tr>
            <th scope="col">
              <span className="ca-hidden">{t('caDomain')}</span>
            </th>
            {head}
          </tr>
        </thead>
        <tbody>
          {shared.sides.map((side, i) => (
            <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
              <th scope="row">
                <DomainName side={side} short />
              </th>
              {row(side, i)}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

export function Distribution({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  if (!shared.measured) return <MarketDistribution shared={shared} />
  return (
    <Card
      title={t('caDistribution')}
      note={t('caAsOf', { date: shared.data.day ? formatDay(shared.data.day, locale) : '–' })}
      foot={<BandLegend />}
    >
      <SideRows
        shared={shared}
        caption={t('caDistribution')}
        head={
          <>
            <th scope="col">{t('caShare')}</th>
            <th scope="col" className="number">
              {t('caKeywordsCol')}
            </th>
          </>
        }
        row={(_, i) => {
          const host = shared.data.hosts[i]!
          const total = host.bands.reduce((a, b) => a + b, 0)
          return (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-bands"
                  role="img"
                  aria-label={host.bands
                    .map((b, k) => `${t('caBands', { band: bandNames[k]! })}: ${b}`)
                    .join(', ')}
                  title={host.bands.map((b, k) => `${bandNames[k]}: ${fmt.int(b)}`).join(' · ')}
                >
                  <Meter
                    parts={host.bands.map((b, k) => ({
                      share: total ? b / total : 0,
                      className: 'ca-rank r' + (k + 1),
                    }))}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">{fmt.int(host.keywords)}</b>
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

// Without the own measurement: rank bands of the organic market keywords per domain.
function MarketDistribution({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const date = newest(shared, 'totals')
  return (
    <Card
      title={t('caDistribution')}
      note={date ? t('caMarketAsOf', { date: formatDay(date, locale, false) }) : t('caMarket')}
      foot={<BandLegend />}
    >
      <SideRows
        shared={shared}
        caption={t('caDistribution')}
        head={
          <>
            <th scope="col">{t('caShare')}</th>
            <th scope="col" className="number">
              {t('caKeywordsCol')}
            </th>
          </>
        }
        row={(side) => {
          const market = shared.markets.get(side.host)
          const bands = bandsOf(market)
          if (!bands && market?.organic)
            return (
              <>
                <td>–</td>
                <td className="number">
                  <b className="ca-num">{fmt.big(market.organic.keywords)}</b>
                </td>
              </>
            )
          if (!bands)
            return (
              <td colSpan={2} className="ca-row-fetch">
                <RowFetch shared={shared} side={side} module="history" />
              </td>
            )
          const total = bands.reduce((a, b) => a + b, 0)
          return (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-bands"
                  role="img"
                  aria-label={bands
                    .map((b, k) => `${t('caBands', { band: bandNames[k]! })}: ${b}`)
                    .join(', ')}
                  title={bands.map((b, k) => `${bandNames[k]}: ${fmt.int(b)}`).join(' · ')}
                >
                  <Meter
                    parts={bands.map((b, k) => ({
                      share: total ? b / total : 0,
                      className: 'ca-rank r' + (k + 1),
                    }))}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">{fmt.big(market?.organic?.keywords)}</b>
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

export function MovesCard({ shared, span }: { shared: Shared; span: string }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  // Without a compared own measurement the market counts new and lost organic keywords.
  const market = !shared.measured || shared.data.compared === 0
  const moves = shared.sides.map((side, i) => {
    if (!market) {
      const h = shared.data.hosts[i]!
      return { entered: h.entered, left: h.left }
    }
    const o = shared.markets.get(side.host)?.organic
    return o ? { entered: o.new ?? 0, left: o.lost ?? 0 } : undefined
  })
  const max = Math.max(1, ...moves.flatMap((m) => (m ? [m.entered, m.left] : [])))
  const date = newest(shared, 'totals')
  return (
    <Card
      title={t('caMoves')}
      note={
        !market
          ? t('caTop10In', { span })
          : date
            ? t('caMarketAsOf', { date: formatDay(date, locale, false) })
            : t('caMarket')
      }
      foot={
        <span className="ca-legend">
          <span>
            <i className="ca-key lost" />▼ {t('caLost')}
          </span>
          <span>
            <i className="ca-key won" />▲ {t('caWon')}
          </span>
          <span className="ca-grow" />
          <span>{t(market ? 'caMovesMarketNote' : 'caMovesNote')}</span>
        </span>
      }
    >
      <SideRows
        shared={shared}
        caption={t('caMoves')}
        className="ca-moves-table"
        head={
          <>
            <th scope="col" className="number">
              {t('caLost')}
            </th>
            <th scope="col">
              <span className="ca-hidden">{t('caMoves')}</span>
            </th>
            <th scope="col">{t('caWon')}</th>
            <th scope="col" className="number">
              {t('caBalance')}
            </th>
          </>
        }
        row={(side, i) => {
          const h = moves[i]
          if (!h)
            return (
              <td colSpan={4} className="ca-row-fetch">
                <RowFetch shared={shared} side={side} module="history" />
              </td>
            )
          const balance = h.entered - h.left
          return (
            <>
              <td className="number ca-lost-num">{fmt.int(h.left)}</td>
              <td className="ca-bar-cell">
                <Diverge left={h.left} entered={h.entered} max={max} />
              </td>
              <td className="ca-won-num">{fmt.int(h.entered)}</td>
              <td className="number">
                <Delta value={balance} text={fmt.signed(balance)} />
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

// A value in a cell tinted by its share of the column maximum.
function Heat({ value, max, text, own }: { value: number; max: number; text: string; own: boolean }) {
  const level = max ? Math.ceil((value / max) * 5) : 0
  return <span className={'ca-heatcell h' + level + (own ? ' own' : '')}>{text}</span>
}
function HeatLegend({ low, high }: { low: string; high: string }) {
  return (
    <span className="ca-legend">
      <span>
        <i className="ca-heatkey h1" />
        {low}
      </span>
      <span>
        <i className="ca-heatkey h3" />
        <i className="ca-heatkey h5" />
        {high}
      </span>
    </span>
  )
}

export function Features({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const has = shared.data.hosts.some((h) => h.ai !== null)
  const cols = ['ai', 'snippet', 'local'] as const
  const max = Object.fromEntries(
    cols.map((c) => [c, Math.max(0, ...shared.data.hosts.map((h) => h[c] ?? 0))]),
  ) as Record<(typeof cols)[number], number>
  return (
    <Card
      title={t('caFeatures')}
      note={t('caHitsAsOf', {
        date: shared.data.day ? formatDay(shared.data.day, locale, false) : '–',
      })}
      foot={<HeatLegend low={t('caFew')} high={t('caMany')} />}
    >
      {!has ? (
        <Notice icon="info" title={t('caFeaturesNone')} />
      ) : (
        <SideRows
          shared={shared}
          caption={t('caFeatures')}
          className="ca-heat-table"
          head={
            <>
              <th scope="col">{t('caFeatureAi')}</th>
              <th scope="col">{t('caFeatureSnippet')}</th>
              <th scope="col">{t('caFeatureLocal')}</th>
            </>
          }
          row={(side, i) => {
            const h = shared.data.hosts[i]!
            return cols.map((c) => (
              <td key={c}>
                <Heat value={h[c] ?? 0} max={max[c]} text={fmt.int(h[c])} own={side.own} />
              </td>
            ))
          }}
        />
      )}
    </Card>
  )
}

// One missing module of a row: the price on a small button.
export function RowFetch({
  shared,
  side,
  module,
}: {
  shared: Shared
  side: Side
  module: Line['module']
}) {
  return <FetchButton shared={shared} lines={[{ domain: side.host, module }]} domain={side.host} small />
}

export function PaidCard({ shared, span }: { shared: Shared; span: string }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const value = (s: Side) => {
    const row = shared.markets.get(s.host)
    return {
      organic:
        row?.organic?.trafficValueUsd == null ? null : row.organic.trafficValueUsd * shared.months,
      paid: row?.paid?.trafficValueUsd == null ? null : row.paid.trafficValueUsd * shared.months,
      has: !!row,
    }
  }
  const max = Math.max(1, ...shared.sides.map((s) => (value(s).organic ?? 0) + (value(s).paid ?? 0)))
  const date = newest(shared, 'totals')
  return (
    <Card
      title={t('caPaid')}
      note={date ? t('caAsOf', { date: formatDay(date, locale, false) }) : t('caSumIn', { span })}
      foot={
        <span className="ca-legend">
          <span>
            <i className="ca-key organic" />
            {t('caOrganic')}
          </span>
          <span>
            <i className="ca-key paid" />
            {t('caPaidShort')}
          </span>
          <span className="ca-grow" />
          <span>{t('caValueSum', { span, currency: fmt.currency })}</span>
        </span>
      }
    >
      <SideRows
        shared={shared}
        caption={t('caPaid')}
        head={
          <>
            <th scope="col">{t('caValueSplit')}</th>
            <th scope="col" className="number">
              {t('caValue')}
            </th>
          </>
        }
        row={(side) => {
          const v = value(side)
          return v.has ? (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-stack"
                  title={`${t('caOrganic')}: ${fmt.money(v.organic)} · ${t('caPaidShort')}: ${fmt.money(v.paid)}`}
                >
                  <Meter
                    parts={[
                      { share: (v.organic ?? 0) / max, color: side.color },
                      { share: (v.paid ?? 0) / max, className: 'paid' },
                    ]}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">
                  <MetricMoney
                    value={v.organic === null || v.paid === null ? null : v.organic + v.paid}
                    rate={fmt.eurPerUsd}
                  />
                </b>
              </td>
            </>
          ) : (
            <td colSpan={2} className="ca-row-fetch">
              <RowFetch shared={shared} side={side} module="history" />
            </td>
          )
        }}
      />
    </Card>
  )
}

function newest(shared: Shared, module: 'totals' | 'linkTotals') {
  return shared.sides
    .map((s) => {
      const f = shared.figures.get(s.host)
      return module === 'totals' ? shared.markets.get(s.host)?.date : f?.links?.date
    })
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
}

export function LinkCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const date = newest(shared, 'linkTotals')
  const own = authorityOf(linkRow(shared.figures.get(shared.sides[0]!.host))?.rank)
  return (
    <Card
      title={t('caLinks')}
      note={date ? t('caAsOf', { date: formatDay(date, locale, false) }) : undefined}
      foot={
        <span className="ca-legend">
          <span>
            <i className="ca-key follow" />
            Follow
          </span>
          <span>
            <i className="ca-key nofollow" />
            Nofollow
          </span>
          <span className="ca-grow" />
          {own && <span className="ca-step">{t(authoritySteps[own.tone])}</span>}
        </span>
      }
    >
      <SideRows
        shared={shared}
        caption={t('caLinks')}
        head={
          <>
            <th scope="col">{t('caFollow')}</th>
            <th scope="col" className="number">
              {t('caDomainsShort')}
            </th>
            <th scope="col" className="number">
              {t('caAuthority')}
            </th>
          </>
        }
        row={(side) => {
          const row = linkRow(shared.figures.get(side.host))
          if (!row)
            return (
              <td colSpan={3} className="ca-row-fetch">
                <RowFetch shared={shared} side={side} module="linkTotals" />
              </td>
            )
          const follow = row.links && row.nofollow != null ? 1 - row.nofollow / row.links : null
          return (
            <>
              <td className="ca-bar-cell">
                {follow === null ? (
                  '–'
                ) : (
                  <span
                    className="ca-stack"
                    title={`Follow ${fmt.pct(follow * 100)} · ${t('caSpam')} ${fmt.int(row.spam)}`}
                  >
                    <Meter
                      parts={[
                        { share: follow, className: 'follow' },
                        { share: 1 - follow, className: 'nofollow' },
                      ]}
                    />
                  </span>
                )}
              </td>
              <td className="number">
                <b className="ca-num">{fmt.big(row.domains)}</b>
              </td>
              <td className="number">
                <Authority value={authorityOf(row.rank)} />
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

export function AiCard({ shared, span }: { shared: Shared; span: string }) {
  const { t } = usePage()
  const { fmt } = shared
  const { answers } = shared.data
  const models = answers.models.slice(0, 4)
  const share = (m: (typeof models)[number], i: number) =>
    m.answers ? ((m.cited[i] ?? 0) / m.answers) * 100 : 0
  const max = Math.max(1, ...models.flatMap((m) => shared.sides.map((_, i) => share(m, i))))
  return (
    <Card
      title={t('caAi')}
      note={answers.total ? t('caAiNote', { count: fmt.int(answers.total), span }) : t('caIn', { span })}
      foot={<HeatLegend low={t('caRare')} high={t('caOften')} />}
    >
      {!models.length ? (
        <Notice icon="bot" title={t('caAiNone')} />
      ) : (
        <SideRows
          shared={shared}
          caption={t('caAi')}
          className="ca-heat-table"
          head={models.map((m) => (
            <th key={m.model} scope="col" title={m.model}>
              {modelName(m.model)}
            </th>
          ))}
          row={(side, i) =>
            models.map((m) => (
              <td key={m.model}>
                <Heat value={share(m, i)} max={max} text={fmt.int(share(m, i)) + ' %'} own={side.own} />
              </td>
            ))
          }
        />
      )}
    </Card>
  )
}
// Short column names: the model family without version noise.
function modelName(model: string) {
  const name = model.split(/[/:]/).at(-1) ?? model
  return name.length > 12 ? name.slice(0, 11) + '…' : name
}

// Referring domains that link to competitors but not to the own website.
export function LinkGapCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const rivals = shared.sides.slice(1)
  const own = shared.gapDomain
  const sideOf = new Map(rivals.map((side) => [side.host, side]))
  const summary = useGapSummary(shared)
  const rows = linkGapRows(shared.gaps, [...sideOf.keys()])
  const list = rows.slice(0, 10)
  const lines: Line[] = own
    ? rivals
        .filter((s) => shared.due({ domain: own, module: 'linkGap', rival: s.host }))
        .map((s) => ({ domain: own, module: 'linkGap', rival: s.host }))
    : []
  const dates = [...shared.gaps.values()].map((g) => g.date).sort()
  return (
    <Card
      title={t('caLinkGap')}
      className="ca-wide"
      note={
        dates.length
          ? t('caLinkGapNote', {
              count: fmt.int(rows.length),
              date: [
                t('caAsOf', { date: formatDay(dates.at(-1)!, locale, false) }),
                ...[...shared.gaps].flatMap(([host, g]) => (g.partial ? [host + ' ' + summary(g)] : [])),
              ].join(' · '),
            })
          : t('caLinkGapIntro')
      }
      tools={
        lines.length > 0 && (
          <FetchButton
            shared={shared}
            lines={lines}
            domain={t('caLinkGap')}
            label={dates.length ? t('caLinkGapMore', { count: lines.length }) : t('caLinkGapFetch')}
          />
        )
      }
      foot={
        list.length > 0 && (
          <span className="ca-legend">
            <span>
              {t('caLinkGapFoot', {
                shown: fmt.int(list.length),
                total: fmt.int(rows.length),
                fetched: fmt.int(shared.gaps.size),
                rivals: fmt.int(rivals.length),
              })}
            </span>
          </span>
        )
      }
    >
      {list.length ? (
        <div className="ca-mini ca-gap-table">
          <Table caption={t('caLinkGap')}>
            <thead>
              <tr>
                <th scope="col">{t('caReferrer')}</th>
                <th scope="col">{t('caLinksTo')}</th>
                <th scope="col" className="number">
                  {t('caLinksCount')}
                </th>
                <th scope="col" className="number">
                  {t('caAuthority')}
                </th>
                <th scope="col" className="number">
                  {t('caSpam')}
                </th>
                <th scope="col" className="number">
                  {t('caFirstSeen')}
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((row) => (
                <tr key={row.domain}>
                  <th scope="row">
                    <bdi className="ca-truncate">{row.domain}</bdi>
                  </th>
                  <td>
                    <span className="ca-marks">
                      {row.rivals.map((host) => (
                        <span key={host} title={host} className="ca-mark-chip">
                          <Mark side={sideOf.get(host)!} />
                          {shortHost(host)}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="number">{fmt.int(row.links)}</td>
                  <td className="number">
                    <Authority value={authorityOf(row.rank)} />
                  </td>
                  <td className="number">{fmt.int(row.spam)}</td>
                  <td className="number">{row.first ? formatDay(row.first, locale, false) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Notice
          icon="link"
          title={t(dates.length ? 'caLinkGapEmpty' : 'caLinkGapNone')}
          description={t('caLinkGapHint')}
        />
      )}
    </Card>
  )
}
