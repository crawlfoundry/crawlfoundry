import { useState } from 'react'
import { Button, Loading, Notice, PageHeader, Table } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { formatDay } from './analytics-labels.ts'
import { linkRow, missing, pageRows, totalsRow, useDuel, type Side } from './competitors-data.ts'
import { Glyph, LineChart, Mark, Meter } from './competitors-chart.tsx'
import {
  BandBar,
  BandLegend,
  Card,
  DomainName,
  FetchButton,
  latestOf,
  pct,
  usePriceText,
  useSpan,
  type Shared,
} from './competitors.tsx'

// Two domains of the pool against each other. The pair lives in the address.
export function Duel({ shared, a, b }: { shared: Shared; a: string; b: string }) {
  const { t, locale, search, go, path } = usePage()
  const span = useSpan()
  const duel = useDuel(shared.r, a, b)
  const ia = shared.data.hosts.findIndex((h) => h.host === a)
  const ib = shared.data.hosts.findIndex((h) => h.host === b)
  const back = () => go(path, { ...search, cpView: undefined, cpA: undefined, cpB: undefined })
  const valid = ia >= 0 && ib >= 0 && ia !== ib
  const A = valid ? shared.sides[ia]! : undefined
  const B = valid ? shared.sides[ib]! : undefined
  const lines = valid
    ? [a, b].flatMap((domain) =>
        missing(shared.figures.get(domain), ['totals', 'linkTotals', 'pages']).map((module) => ({
          domain,
          module,
        })),
      )
    : []
  const price = usePriceText(shared, lines)
  return (
    <>
      <PageHeader
        title={t('caDuel')}
        lead={
          <Button variant="ghost" icon="left" onClick={back}>
            {t('caBack')}
          </Button>
        }
        context={
          A &&
          B && (
            <span className="ca-pair">
              <DomainName side={A} />
              <span className="ca-vs">vs</span>
              <DomainName side={B} />
            </span>
          )
        }
        actions={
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
        <LoadProblem
          error={duel.error}
          retry={() => {
            duel.refetch().catch(() => undefined)
          }}
        />
      ) : !duel.data ? (
        <Loading label={t('loading')} />
      ) : (
        <DuelBody
          shared={shared}
          A={A}
          B={B}
          ia={ia}
          ib={ib}
          data={duel.data}
          span={span}
          locale={locale}
        />
      )}
    </>
  )
}

type DuelData = NonNullable<ReturnType<typeof useDuel>['data']>
function DuelBody({
  shared,
  A,
  B,
  ia,
  ib,
  data,
  span,
  locale,
}: {
  shared: Shared
  A: Side
  B: Side
  ia: number
  ib: number
  data: DuelData
  span: string
  locale: string
}) {
  const { t } = usePage()
  const ha = shared.data.hosts[ia]!
  const hb = shared.data.hosts[ib]!
  const la = latestOf(shared.timeline, A)
  const lb = latestOf(shared.timeline, B)
  const ta = totalsRow(shared.figures.get(A.host))
  const tb = totalsRow(shared.figures.get(B.host))
  const ka = linkRow(shared.figures.get(A.host))
  const kb = linkRow(shared.figures.get(B.host))
  const n = (v: number | null | undefined) => (v == null ? '–' : Math.round(v).toLocaleString(locale))
  type Row = {
    label: string
    a: number | null | undefined
    b: number | null | undefined
    text: (v: number) => string
    low?: boolean
    note?: string
  }
  const rows: Row[] = [
    { label: t('caKeywordsCol'), a: ha.keywords, b: hb.keywords, text: n },
    { label: t('caTop3'), a: ha.top3, b: hb.top3, text: n },
    { label: t('caTop10'), a: ha.top10, b: hb.top10, text: n },
    { label: t('caVisibility'), a: la?.visibility, b: lb?.visibility, text: (v) => pct(v, locale) },
    {
      label: t('caAvg'),
      a: la?.averagePosition,
      b: lb?.averagePosition,
      text: (v) => v.toFixed(1),
      low: true,
    },
    {
      label: t('caWon'),
      a: ha.entered,
      b: hb.entered,
      text: (v) => '+' + n(v),
      note: t('caIn', { span }),
    },
    {
      label: t('caLost'),
      a: ha.left,
      b: hb.left,
      text: (v) => (v ? '−' + n(v) : '0'),
      low: true,
      note: t('caIn', { span }),
    },
    ...(ta || tb
      ? [
          {
            label: t('caTraffic'),
            a: ta?.organic?.traffic,
            b: tb?.organic?.traffic,
            text: n,
            note: t('caTrafficNote'),
          },
          {
            label: t('caValue'),
            a: ta?.organic?.trafficValueUsd,
            b: tb?.organic?.trafficValueUsd,
            text: (v: number) => n(v) + ' USD',
          },
        ]
      : []),
    ...(ka || kb
      ? [
          { label: t('caAuthority'), a: ka?.rank, b: kb?.rank, text: n },
          { label: t('caDomains'), a: ka?.domains, b: kb?.domains, text: n },
        ]
      : []),
  ]
  const both = data.points.filter((p) => p.a !== null && p.b !== null)
  const winsA = data.points.filter((p) => (p.a ?? 999) < (p.b ?? 999)).length
  const winsB = data.points.filter((p) => (p.b ?? 999) < (p.a ?? 999)).length
  const beats = data.points.filter((p) => p.b !== null && (p.a ?? 999) > p.b).slice(0, 8)
  const timeline = shared.timeline
  const days = [...new Set((timeline?.own.points ?? []).map((p) => p.day))].sort()
  const series = (side: Side) => {
    const s = side.own ? timeline?.own : timeline?.items.find((i) => i.host === side.host)
    const byDay = new Map((s?.points ?? []).map((p) => [p.day, p.sample ? p.visibility : null]))
    return days.map((d) => byDay.get(d) ?? null)
  }
  const pages = pageRows(shared.figures.get(B.host)).slice(0, 8)
  const pageLines = missing(shared.figures.get(B.host), ['pages']).map((module) => ({
    domain: B.host,
    module,
  }))
  const models = shared.data.answers.models
  return (
    <>
      <div className="ca-duel-top">
        <Card
          title={t('caPair')}
          note={t('caPairWins', { a: A.host, b: B.host, wa: n(winsA), wb: n(winsB) })}
        >
          <div className="ca-pairs">
            <Table caption={t('caPair')}>
              <tbody>
                {rows.map((row) => {
                  // Positions: the better (smaller) one gets the longer bar.
                  const position = row.label === t('caAvg')
                  const bar = (v: number | null | undefined) => (v == null ? 0 : position ? 101 - v : v)
                  const max = Math.max(bar(row.a), bar(row.b)) || 1
                  const better =
                    row.a == null || row.b == null || row.a === row.b
                      ? undefined
                      : row.a < row.b === !!row.low
                        ? 'a'
                        : 'b'
                  return (
                    <tr key={row.label}>
                      <td className={'ca-pair-val a' + (better === 'a' ? ' lead' : '')}>
                        {row.a == null ? '–' : row.text(row.a)}
                      </td>
                      <td className="ca-pair-bar a">
                        <Meter flip parts={[{ share: bar(row.a) / max, color: A.color }]} />
                      </td>
                      <th scope="row">
                        {row.label}
                        {row.note && <small>{row.note}</small>}
                      </th>
                      <td className="ca-pair-bar b">
                        <Meter parts={[{ share: bar(row.b) / max, color: B.color }]} />
                      </td>
                      <td className={'ca-pair-val b' + (better === 'b' ? ' lead' : '')}>
                        {row.b == null ? '–' : row.text(row.b)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </Table>
          </div>
        </Card>
        <Card title={t('caField')} note={t('caShared', { count: n(both.length) })}>
          <Field A={A} B={B} points={data.points} />
          <p className="ca-foot">{t('caFieldNote', { a: A.host })}</p>
        </Card>
      </div>
      <div className="ca-cards">
        <Card title={t('caHistory')} note={t('caVisibility')}>
          {timeline ? (
            <LineChart
              days={days}
              lines={[
                { key: A.host, side: A, values: series(A) },
                { key: B.host, side: B, values: series(B) },
              ]}
              format={(v) => pct(v, locale)}
              dayText={(d) => formatDay(d, locale as 'de', false)}
              height={150}
              label={t('caHistory')}
            />
          ) : (
            <Loading label={t('loading')} />
          )}
        </Card>
        <Card title={t('caDistribution')} note={<BandLegend />}>
          <ul className="ca-rows">
            {[
              [A, ha],
              [B, hb],
            ].map(([side, host]) => (
              <li key={(side as Side).host} className={(side as Side).own ? 'own' : undefined}>
                <DomainName side={side as Side} />
                <BandBar host={host as typeof ha} side={side as Side} />
                <b>{n((host as typeof ha).keywords)}</b>
              </li>
            ))}
          </ul>
        </Card>
        <Card title={t('caLeads')} note={t('caLeadsCount', { count: n(data.changes) })}>
          {data.recent.length ? (
            <ul className="ca-list">
              {data.recent.map((r) => {
                const side = r.leader === 'a' ? A : B
                return (
                  <li key={r.phrase + r.day}>
                    <bdi className="ca-truncate">{r.phrase}</bdi>
                    <span className="ca-lead">
                      <Mark side={side} />
                      {t('caLeadTo', { domain: side.own ? t('caYou') : side.host })}
                    </span>
                    <span className="sub">{formatDay(r.day, locale as 'de', false)}</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <Notice icon="info" title={t('caLeadsNone')} />
          )}
        </Card>
      </div>
      <div className="ca-cards">
        <Card
          title={A.own ? t('caBeats', { domain: B.host }) : t('caBeatsOther', { a: B.host, b: A.host })}
        >
          {beats.length ? (
            <ul className="ca-list">
              {beats.map((p) => (
                <li key={p.phrase}>
                  <bdi className="ca-truncate">{p.phrase}</bdi>
                  <span className="ca-chips">
                    <span className={'ca-chip lead ' + B.tone}>{p.b}</span>
                    <span className="ca-chip muted">{p.a ?? '–'}</span>
                  </span>
                  <span className="sub">{p.volume === null ? '–' : n(p.volume)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Notice icon="info" title={t('caBeatsNone', { domain: B.host })} />
          )}
        </Card>
        <Card title={t('caPages', { domain: B.host })}>
          {pages.length ? (
            <ul className="ca-list">
              {pages.map((p) => (
                <li key={p.url}>
                  <bdi className="ca-truncate" title={p.url}>
                    {p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}
                  </bdi>
                  <span className="sub">{n(p.organic?.traffic)}</span>
                </li>
              ))}
            </ul>
          ) : pageLines.length ? (
            <div className="ca-card-empty">
              <p className="sub">{t('caEmptyCard')}</p>
              <FetchButton shared={shared} lines={pageLines} domain={B.host} label={t('caPagesFetch')} />
            </div>
          ) : (
            <Notice icon="info" title={t('caPagesNone')} />
          )}
        </Card>
        <Card
          title={t('caAiDuel')}
          note={
            shared.data.answers.total
              ? t('caAiNote', { count: n(shared.data.answers.total) })
              : undefined
          }
        >
          {models.length ? (
            <div className="ca-mini">
              <Table caption={t('caAiDuel')}>
                <tbody>
                  {models.map((m) => (
                    <tr key={m.model}>
                      <th scope="row">
                        <bdi className="ca-truncate">{m.model}</bdi>
                      </th>
                      {[
                        [A, m.cited[ia] ?? 0],
                        [B, m.cited[ib] ?? 0],
                      ].map(([side, v]) => (
                        <td key={(side as Side).host} className="number">
                          <span className="ca-cite">
                            <Mark side={side as Side} />
                            {t('caAiCited', { count: n(v as number), total: n(m.answers) })}
                          </span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : (
            <Notice icon="bot" title={t('caAiNone')} />
          )}
        </Card>
      </div>
    </>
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
  const size = 220
  const pad = 22
  // Logarithmic: the first page gets most of the room, a missing side sits on the edge.
  const scale = (v: number | null) =>
    pad + (Math.log(Math.min(v ?? 101, 101)) / Math.log(101)) * (size - pad - 16)
  const shown = points.slice(0, 600)
  const p = hover === undefined ? undefined : shown[hover]
  return (
    <div className="ca-field">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={t('caField')}
        onPointerLeave={() => setHover(undefined)}
      >
        <line x1={pad} y1={pad} x2={size - 16} y2={size - 16} className="ca-grid" />
        <rect x={pad} y={pad} width={size - pad - 16} height={size - pad - 16} className="ca-frame" />
        {[1, 3, 10, 30, 100].map((v) => (
          <g key={v}>
            <text x={scale(v)} y={pad - 6} className="ca-tick" textAnchor="middle">
              {v}
            </text>
            <text x={pad - 4} y={scale(v) + 3} className="ca-tick" textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {shown.map((point, i) => {
          const lead = (point.a ?? 999) < (point.b ?? 999) ? A : B
          return (
            <g key={point.phrase} onPointerEnter={() => setHover(i)} className="ca-dot">
              <Glyph
                shape={lead.shape}
                color={lead.color}
                x={scale(point.a)}
                y={scale(point.b)}
                r={hover === i ? 4.5 : 3}
              />
            </g>
          )
        })}
      </svg>
      <div className="ca-field-axes">
        <span>
          <Mark side={A} /> <bdi>{A.own ? t('caYou') : A.host}</bdi> →
        </span>
        <span>
          <Mark side={B} /> <bdi>{B.own ? t('caYou') : B.host}</bdi> ↓
        </span>
      </div>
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
