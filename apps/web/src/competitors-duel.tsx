import { useState } from 'react'
import { Button, Loading, Notice, PageHeader, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { formatDay } from './analytics-labels.ts'
import {
  authorityOf,
  linkRow,
  missing,
  pageRows,
  shortHost,
  useDuel,
  type Line,
  type Side,
} from './competitors-data.ts'
import { Glyph, Mark } from './competitors-chart.tsx'
import {
  Authority,
  Card,
  DomainName,
  FetchButton,
  latestOf,
  usePriceText,
  useGapSummary,
  useSpan,
  type Shared,
} from './competitors-parts.tsx'
import { WordsFile } from './competitors-words-actions.tsx'
import { DuelKeywordGap } from './competitors-gap.tsx'
import { boughtOn } from './supplier-reading.ts'
import { OriginFigure } from './supplier-value.tsx'
import {
  type DuelData,
  type Row,
  marketLeads,
  MarketMirror,
  PairRow,
  Rank,
  DuelHistory,
  MirrorBands,
} from './competitors-mirror.tsx'

// Two domains of the pool against each other. The pair lives in the address and
// the own website always stands on the left.
const fieldLimit = 600

export function Duel({ shared, a, b }: { shared: Shared; a: string; b: string }) {
  const { t, search, go, path } = usePage()
  const span = useSpan()
  const duel = useDuel(shared.r, a, b)
  const ia = shared.data.hosts.findIndex((h) => h.host === a)
  const ib = shared.data.hosts.findIndex((h) => h.host === b)
  const back = () => go(path, { ...search, cpView: undefined, cpA: undefined, cpB: undefined })
  const valid = ia >= 0 && ib >= 0 && ia !== ib
  const A = valid ? shared.sides[ia]! : undefined
  const B = valid ? shared.sides[ib]! : undefined
  const lines: Line[] = valid
    ? [
        ...shared.renewals,
        ...shared.marketLines.filter(
          (l) => !shared.stored(l) && l.module === 'history' && (l.domain === a || l.domain === b),
        ),
        ...[a, b].flatMap((domain) =>
          missing(shared.figures.get(domain), ['linkTotals', 'pages']).map((module) => ({
            domain,
            module,
          })),
        ),
        ...(['gap', 'linkGap'] as const)
          .map((module) => ({ domain: a, module, rival: b }))
          .filter((l) => !shared.stored(l)),
      ]
    : []
  const price = usePriceText(shared, lines)
  return (
    <>
      <PageHeader
        title={t('caDuel')}
        trail={[{ label: t('competition'), open: back }]}
        filters={
          A &&
          B && (
            <span className="ca-pair">
              <DomainName side={A} />
              <span className="ca-vs">{t('caVersus')}</span>
              <DomainName side={B} />
            </span>
          )
        }
        main={
          shared.prices?.canBuy &&
          lines.length > 0 &&
          price && (
            <Button
              variant="primary"
              icon="download"
              disabled={shared.busy}
              onClick={() => shared.buy(lines)}
            >
              {t('caFetchAll')} · {price}
            </Button>
          )
        }
      />
      {!A || !B ? (
        <Notice
          tone="amber"
          title={t('wrongTarget')}
          action={<Button onClick={back}>{t('caBack')}</Button>}
        />
      ) : duel.isError ? (
        <LoadProblem query={duel} />
      ) : !duel.data ? (
        <Loading label={t('loading')} />
      ) : (
        <DuelBody shared={shared} A={A} B={B} ia={ia} ib={ib} data={duel.data} span={span} />
      )}
    </>
  )
}

function DuelBody({
  shared,
  A,
  B,
  ia,
  ib,
  data,
  span,
}: {
  shared: Shared
  A: Side
  B: Side
  ia: number
  ib: number
  data: DuelData
  span: string
}) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const [file, showFile] = useState(false)
  const ha = shared.data.hosts[ia]!
  const hb = shared.data.hosts[ib]!
  const la = latestOf(shared.timeline, A)
  const lb = latestOf(shared.timeline, B)
  const cited = (i: number) =>
    shared.data.answers.total
      ? shared.data.answers.models.reduce((sum, m) => sum + (m.cited[i] ?? 0), 0)
      : null
  const now = t('caNow')
  const inSpan = t('caIn', { span })
  const compared = shared.data.compared > 0
  function marketRows(): Row[] {
    const ma = shared.markets.get(A.host)
    const mb = shared.markets.get(B.host)
    const ka = linkRow(shared.figures.get(A.host))
    const kb = linkRow(shared.figures.get(B.host))
    const sum = (v: number | undefined) => (v == null ? undefined : v * shared.months)
    const sumSpan = t('caSumIn', { span })
    return [
      {
        label: t('caTraffic'),
        note: sumSpan,
        a: sum(ma?.organic?.traffic),
        b: sum(mb?.organic?.traffic),
        text: fmt.big,
      },
      {
        label: t('caPaidTraffic'),
        note: sumSpan,
        a: sum(ma?.paid?.traffic),
        b: sum(mb?.paid?.traffic),
        text: fmt.big,
      },
      {
        label: t('caValue'),
        note: sumSpan,
        a: sum(ma?.organic?.trafficValueUsd),
        b: sum(mb?.organic?.trafficValueUsd),
        text: fmt.money,
      },
      {
        label: t('caKeywordsMarket'),
        note: now,
        a: ma?.organic?.keywords,
        b: mb?.organic?.keywords,
        text: fmt.big,
      },
      { label: t('caDomainsShort'), note: now, a: ka?.domains, b: kb?.domains, text: fmt.big },
      {
        label: t('caAuthority'),
        note: t('caScale'),
        a: authorityOf(ka?.rank)?.value,
        b: authorityOf(kb?.rank)?.value,
        text: fmt.int,
      },
    ]
  }
  const rows: Row[] = [
    {
      label: t('caVisibility'),
      note: now,
      a: la?.visibility,
      b: lb?.visibility,
      text: fmt.pct,
      own: true,
    },
    { label: t('caTop10'), note: now, a: ha.top10, b: hb.top10, text: fmt.int, own: true },
    { label: t('caTop3'), note: now, a: ha.top3, b: hb.top3, text: fmt.int, own: true },
    ...(compared
      ? [
          {
            label: t('caNewTop10'),
            note: inSpan,
            a: ha.entered,
            b: hb.entered,
            text: fmt.int,
            own: true,
          },
          {
            label: t('caLostTop10'),
            note: inSpan,
            a: ha.left,
            b: hb.left,
            text: fmt.int,
            low: true,
            own: true,
          },
        ]
      : []),
    {
      label: t('caAvg'),
      note: now,
      a: la?.averagePosition,
      b: lb?.averagePosition,
      text: (v) => fmt.dec(v),
      low: true,
      own: true,
    },
    { label: t('caAiMentions'), note: inSpan, a: cited(ia), b: cited(ib), text: fmt.int },
    ...marketRows(),
  ]
  // Rows with a value on at least one side. Without the own measurement only market rows.
  const shown = rows.filter((row) => (shared.measured || !row.own) && (row.a != null || row.b != null))
  // Keywords of both: the own measurement and the keyword gap of the market,
  // where B ranks and A does not. Each keyword once, the measurement first.
  const gap = A.host === shared.gapDomain ? shared.keywordGaps.get(B.host) : undefined
  const gapSummary = useGapSummary(shared)
  const seen = new Set(data.points.map((p) => p.phrase.toLowerCase()))
  const points = [
    ...data.points,
    ...(data.points.length < data.total ? [] : (gap?.report.rows ?? []))
      .filter((row) => !seen.has(row.phrase.toLowerCase()))
      .map((row) => ({
        phrase: row.phrase,
        volume: row.stats?.volume ?? null,
        volumeSource: boughtOn(gap?.date),
        a: null,
        b: row.position,
      })),
  ]
  const winsA = data.winsA
  const winsB = data.winsB + (points.length - data.points.length)
  const beating = points
    .filter((p) => p.b !== null && (p.a ?? 999) > p.b)
    .toSorted((x, y) => (y.volume ?? -1) - (x.volume ?? -1))
  const beats = beating.slice(0, 5)
  const nameA = A.own ? t('caYou') : shortHost(A.host)
  const nameB = shortHost(B.host)
  const leads = marketLeads(shared, A, B)
  const date = [shared.data.day, gap?.date]
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
  return (
    <>
      <div className="ca-duel-top">
        <Card
          title={t('caPair')}
          note={t(shared.measured ? 'caPairNote' : 'caOwnNone')}
          tools={
            points.length > 0 && (
              <span className="ca-pair-score">
                <span className={'ca-score ' + A.tone}>
                  <Mark side={A} />
                  {t('caAheadCount', { count: fmt.int(winsA), name: nameA })}
                </span>
                <span className={'ca-score ' + B.tone}>
                  <Mark side={B} />
                  {t('caAheadCount', { count: fmt.int(winsB), name: nameB })}
                </span>
              </span>
            )
          }
        >
          <div className="ca-pairs">
            <Table caption={t('caPair')}>
              <tbody>
                {shown.map((row) => (
                  <PairRow key={row.label} row={row} A={A} B={B} nameA={nameA} nameB={nameB} />
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
        {points.length ? (
          <Card
            title={t('caField')}
            tools={
              data.total > 0 && (
                <Button icon="download" variant="ghost" onClick={() => showFile(true)}>
                  {t('cgDuelFile')}
                </Button>
              )
            }
            note={
              data.points.length < data.total || points.length > fieldLimit
                ? t('caFieldShown', {
                    shown: fmt.int(Math.min(points.length, fieldLimit)),
                    total: fmt.int(data.total + points.length - data.points.length),
                    shared: fmt.int(data.shared),
                  })
                : gap
                  ? t('caFieldGapNote', {
                      shared: fmt.int(data.shared),
                      gap: gap.partial ? gapSummary(gap) : fmt.int(points.length - data.points.length),
                    })
                  : t('caShared', { count: fmt.int(data.shared) })
            }
            foot={
              <span className="ca-legend">
                <span>
                  <Mark side={A} /> {t('caLeadTo', { domain: nameA })}
                </span>
                <span>
                  <Mark side={B} /> {t('caLeadTo', { domain: nameB })}
                </span>
                <span className="ca-grow" />
                <span>○ {t('caTied')}</span>
                <span>{t('caFieldMissing')}</span>
              </span>
            }
          >
            <Field A={A} B={B} points={points} />
            {file && (
              <WordsFile
                asked={{
                  kind: 'competitors.duel',
                  filter: { a: A.host, b: B.host, period: shared.r.period, filter: shared.r.filter },
                }}
                count={data.total}
                close={() => showFile(false)}
              />
            )}
          </Card>
        ) : (
          <DuelKeywordGap shared={shared} A={A} B={B} nameA={nameA} nameB={nameB} />
        )}
      </div>
      <div className="ca-cards">
        <DuelHistory shared={shared} A={A} B={B} />
        {shared.measured ? (
          <Card
            title={t('caDistribution')}
            note={t('caShareAsOf', {
              date: shared.data.day ? formatDay(shared.data.day, locale, false) : '–',
            })}
            foot={
              <span className="ca-legend">
                <span>
                  <Mark side={A} /> {nameA} · {t('caKeywordCount', { count: fmt.int(ha.keywords) })}
                </span>
                <span>
                  <Mark side={B} /> {nameB} · {t('caKeywordCount', { count: fmt.int(hb.keywords) })}
                </span>
              </span>
            }
          >
            <MirrorBands A={A} B={B} a={ha.bands} b={hb.bands} fmt={fmt} />
          </Card>
        ) : (
          <MarketMirror shared={shared} A={A} B={B} nameA={nameA} nameB={nameB} />
        )}
        {data.recent.length && !shared.gapProblem ? (
          <Card
            title={t('caLeads')}
            note={`${nameA} · ${nameB} · ${t('caIn', { span })}`}
            foot={
              <span className="ca-legend">
                <span>
                  {t('caLeadsFoot', { count: fmt.int(data.changes), shown: data.recent.length })}
                </span>
              </span>
            }
          >
            <div className="ca-mini ca-list-table">
              <Table caption={t('caLeads')}>
                <thead>
                  <tr>
                    <th scope="col">{t('caKeyword')}</th>
                    <th scope="col">{nameA}</th>
                    <th scope="col">{nameB}</th>
                    <th scope="col">{t('caAhead')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent.map((r) => {
                    const side = r.leader === 'a' ? A : B
                    return (
                      <tr key={r.phrase + r.day}>
                        <th scope="row">
                          <bdi className="ca-truncate">{r.phrase}</bdi>
                          <small>{formatDay(r.day, locale, false)}</small>
                        </th>
                        <td>
                          <Rank value={r.a} />
                        </td>
                        <td>
                          <Rank value={r.b} />
                        </td>
                        <td>
                          <Leader side={side} own={side === A} name={side === A ? nameA : nameB} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </Table>
            </div>
          </Card>
        ) : leads.length ? (
          <Card
            title={t('caTrafficLead')}
            note={t('caTrafficLeadNote')}
            foot={
              <span className="ca-legend">
                <span>
                  {t('caTrafficLeadFoot', {
                    count: fmt.int(leads.filter((l) => l.changed).length),
                    months: fmt.int(leads.length),
                  })}
                </span>
              </span>
            }
          >
            <div className="ca-mini ca-list-table">
              <Table caption={t('caTrafficLead')}>
                <thead>
                  <tr>
                    <th scope="col">{t('caMonth')}</th>
                    <th scope="col" className="number">
                      {nameA}
                    </th>
                    <th scope="col" className="number">
                      {nameB}
                    </th>
                    <th scope="col">{t('caAhead')}</th>
                  </tr>
                </thead>
                <tbody>
                  {leads
                    .slice(-5)
                    .toReversed()
                    .map((l) => (
                      <tr key={l.month}>
                        <th scope="row">
                          {new Date(l.month + '-01T00:00:00Z').toLocaleDateString(locale, {
                            month: 'long',
                            year: 'numeric',
                            timeZone: 'UTC',
                          })}
                          {l.changed && <small>{t('caLeadChanged')}</small>}
                        </th>
                        <td className="number">{fmt.big(l.a)}</td>
                        <td className="number">{fmt.big(l.b)}</td>
                        <td>
                          <Leader
                            side={l.leader === 'a' ? A : B}
                            own={l.leader === 'a'}
                            name={l.leader === 'a' ? nameA : nameB}
                          />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </Table>
            </div>
          </Card>
        ) : points.length ? (
          <DuelKeywordGap shared={shared} A={A} B={B} nameA={nameA} nameB={nameB} />
        ) : (
          <Card title={t('caLeads')} note={`${nameA} · ${nameB}`}>
            <Notice icon="info" title={t('caLeadsNone')} description={t('caLeadsHint')} />
          </Card>
        )}
      </div>
      <div className="ca-cards">
        <Card
          title={A.own ? t('caBeats', { domain: nameB }) : t('caBeatsOther', { a: nameB, b: nameA })}
          note={t('caBeatsNote')}
          foot={
            <span className="ca-legend">
              <span>
                {t('caBeatsFoot', {
                  count: fmt.int(beating.length),
                  date: date ? formatDay(date, locale, false) : '–',
                })}
              </span>
              <span className="ca-grow" />
              {!shared.gapProblem && !gap && A.host === shared.gapDomain && (
                <FetchButton
                  shared={shared}
                  lines={[{ domain: A.host, module: 'gap', rival: B.host }]}
                  domain={B.host}
                  label={t('caKeywordGap')}
                />
              )}
            </span>
          }
        >
          {beats.length ? (
            <div className="ca-mini ca-list-table">
              <Table caption={t('caBeats', { domain: nameB })}>
                <thead>
                  <tr>
                    <th scope="col">{t('caKeyword')}</th>
                    <th scope="col" className="number">
                      {t('caVolume')}
                    </th>
                    <th scope="col">{nameA}</th>
                    <th scope="col">{nameB}</th>
                  </tr>
                </thead>
                <tbody>
                  {beats.map((p) => (
                    <tr key={p.phrase}>
                      <th scope="row">
                        <bdi className="ca-truncate">{p.phrase}</bdi>
                      </th>
                      <td className="number">
                        <OriginFigure
                          field="volume"
                          source={p.volume == null ? undefined : p.volumeSource}
                        >
                          {fmt.int(p.volume)}
                        </OriginFigure>
                      </td>
                      <td>
                        <Rank value={p.a} />
                      </td>
                      <td>
                        <Rank value={p.b} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : (
            <Notice icon="info" title={t('caBeatsNone', { domain: nameB })} />
          )}
        </Card>
        <TopPages shared={shared} B={B} data={data} nameA={nameA} nameB={nameB} />
        <DuelGap shared={shared} A={A} B={B} nameA={nameA} nameB={nameB} />
      </div>
    </>
  )
}

function Leader({ side, own, name }: { side: Side; own: boolean; name: string }) {
  return (
    <span className={'ca-leader ' + (own ? 'up' : 'down')} title={side.host}>
      <span aria-hidden="true">{own ? '▲' : '▼'}</span>
      {name}
    </span>
  )
}

// Pages of the rival from the own measurement. The paid page module adds traffic.
function TopPages({
  shared,
  B,
  data,
  nameA,
  nameB,
}: {
  shared: Shared
  B: Side
  data: DuelData
  nameA: string
  nameB: string
}) {
  const { t } = usePage()
  const { fmt } = shared
  const paid = new Map(pageRows(shared.figures.get(B.host)).map((p) => [stripped(p.url), p]))
  const lines = missing(shared.figures.get(B.host), ['pages']).map((module) => ({
    domain: B.host,
    module,
  }))
  const pages = data.pages.slice(0, 5)
  // Without own result lists the page module of the market lists the pages.
  const market = pages.length
    ? []
    : pageRows(shared.figures.get(B.host))
        .toSorted((x, y) => (y.organic?.traffic ?? 0) - (x.organic?.traffic ?? 0))
        .slice(0, 5)
  return (
    <Card
      title={t('caPages', { domain: nameB })}
      note={paid.size ? t('caPagesPaidNote') : t('caPagesNote')}
      foot={
        <span className="ca-legend">
          <span>
            {pages.length || !market.length
              ? t('caPagesFoot', { count: fmt.int(data.pages.length) })
              : t('caPagesPaidNote')}
          </span>
          <span className="ca-grow" />
          {lines.length > 0 && <FetchButton shared={shared} lines={lines} domain={B.host} />}
        </span>
      }
    >
      {!pages.length && market.length ? (
        <div className="ca-mini ca-list-table">
          <Table caption={t('caPages', { domain: nameB })}>
            <thead>
              <tr>
                <th scope="col">{t('caPage')}</th>
                <th scope="col" className="number">
                  {t('caKeywordsCol')}
                </th>
                <th scope="col" className="number">
                  {t('caTrafficMonth')}
                </th>
              </tr>
            </thead>
            <tbody>
              {market.map((p) => (
                <tr key={p.url}>
                  <th scope="row">
                    <bdi className="ca-truncate">{pathOf(p.url)}</bdi>
                  </th>
                  <td className="number">{fmt.big(p.organic?.keywords)}</td>
                  <td className="number">{fmt.big(p.organic?.traffic)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : pages.length ? (
        <div className="ca-mini ca-list-table">
          <Table caption={t('caPages', { domain: nameB })}>
            <thead>
              <tr>
                <th scope="col">{t('caPage')}</th>
                <th scope="col" className="number">
                  {paid.size ? t('caTrafficMonth') : t('caVolume')}
                </th>
                <th scope="col">{nameA}</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((p) => {
                const traffic = paid.get(stripped(p.url))?.organic?.traffic
                return (
                  <tr key={p.url}>
                    <th
                      scope="row"
                      title={t('caPageKeywords', { count: fmt.int(p.keywords), best: p.best })}
                    >
                      <bdi className="ca-truncate">{pathOf(p.url)}</bdi>
                    </th>
                    <td className="number">{fmt.int(paid.size ? traffic : p.volume)}</td>
                    <td>
                      <span className={'ca-have ' + (p.shared ? 'yes' : 'no')}>
                        {p.shared
                          ? t('caHave', { count: fmt.int(p.shared), total: fmt.int(p.keywords) })
                          : t('caMissing')}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </div>
      ) : (
        <Notice icon="info" title={t('caPagesNone', { domain: nameB })} />
      )}
    </Card>
  )
}
const pathOf = (url: string) => {
  const path = url.replace(/^https?:\/\/[^/]+/, '') || '/'
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}
const stripped = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

// Referring domains of the rival that do not link to the left side.
function DuelGap({
  shared,
  A,
  B,
  nameA,
  nameB,
}: {
  shared: Shared
  A: Side
  B: Side
  nameA: string
  nameB: string
}) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const summary = useGapSummary(shared)
  if (shared.linkProblem) return <Card title={t('caLinkGap')}>{shared.linkProblem}</Card>
  const gap = shared.gaps.get(B.host)
  const rows = (gap?.report.rows ?? [])
    .toSorted((x, y) => (y.rank ?? 0) - (x.rank ?? 0) || y.links - x.links)
    .slice(0, 5)
  const lines: Line[] = [{ domain: A.host, module: 'linkGap', rival: B.host }]
  return (
    <Card
      title={t('caLinkGap')}
      note={
        gap
          ? t('caAsOf', { date: formatDay(gap.date, locale, false) })
          : t('caLinkGapDuel', { a: nameA, b: nameB })
      }
      foot={
        <span className="ca-legend">
          {gap && (
            <span>
              {gap.partial ? summary(gap) : t('caLinkGapDuelFoot', { count: summary(gap), name: nameA })}
            </span>
          )}
          <span className="ca-grow" />
          <FetchButton
            shared={shared}
            lines={lines}
            domain={B.host}
            label={gap ? t('caRefresh') : t('caFetch')}
          />
        </span>
      }
    >
      {rows.length ? (
        <div className="ca-mini ca-list-table">
          <Table caption={t('caLinkGap')}>
            <thead>
              <tr>
                <th scope="col">{t('caReferrer')}</th>
                <th scope="col" className="number">
                  {t('caLinksCount')}
                </th>
                <th scope="col" className="number">
                  {t('caAuthority')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.domain}>
                  <th scope="row">
                    <bdi className="ca-truncate">{row.domain}</bdi>
                  </th>
                  <td className="number">{fmt.int(row.links)}</td>
                  <td className="number">
                    <Authority value={authorityOf(row.rank)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Notice
          icon="link"
          title={t(gap ? 'caLinkGapEmpty' : 'caLinkGapNone')}
          description={t('caLinkGapDuelText', { a: nameA, b: nameB })}
        />
      )}
    </Card>
  )
}

// Every keyword as a point: position of A across, of B down. Missing sides sit on the edge.
function Field({
  A,
  B,
  points,
}: {
  A: Side
  B: Side
  points: { phrase: string; a: number | null; b: number | null; volume: number | null }[]
}) {
  const { t } = usePage()
  const [hover, setHover] = useState<number>()
  const size = 300
  const pad = 24
  const end = size - 8
  // Logarithmic: the first page gets most of the room, a missing side sits on the edge.
  const scale = (v: number | null) =>
    pad + (Math.log(Math.max(1, Math.min(v ?? 101, 101))) / Math.log(101)) * (end - pad)
  const shown = points.slice(0, fieldLimit)
  const p = hover === undefined ? undefined : shown[hover]
  return (
    <div className="ca-field">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={t('caField')}
        onPointerLeave={() => setHover(undefined)}
      >
        <path d={`M${pad} ${pad}L${end} ${end}L${end} ${pad}Z`} className="ca-zone b" />
        <path d={`M${pad} ${pad}L${end} ${end}L${pad} ${end}Z`} className="ca-zone a" />
        <line x1={pad} y1={pad} x2={end} y2={end} className="ca-grid" />
        <rect x={pad} y={pad} width={end - pad} height={end - pad} className="ca-frame" />
        {[1, 3, 10, 30, 100].map((v) => (
          <g key={v}>
            <text x={scale(v)} y={pad - 7} className="ca-tick" textAnchor="middle">
              {v}
            </text>
            <text x={pad - 5} y={scale(v) + 4} className="ca-tick" textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {shown.map((point, i) => {
          const lead = point.a === point.b ? undefined : (point.a ?? 999) < (point.b ?? 999) ? A : B
          return (
            <g key={point.phrase} onPointerEnter={() => setHover(i)} className="ca-dot">
              <Glyph
                shape={lead?.shape ?? 'ring'}
                color={lead?.color ?? 'currentColor'}
                x={scale(point.a)}
                y={scale(point.b)}
                r={hover === i ? 5.5 : 3.8}
              />
            </g>
          )
        })}
      </svg>
      {p && (
        <div className="ca-tip static" role="status">
          <b>{p.phrase}</b>
          <span>
            <Mark side={A} />
            {p.a ?? '–'}
          </span>
          <span>
            <Mark side={B} />
            {p.b ?? '–'}
          </span>
        </div>
      )}
    </div>
  )
}
