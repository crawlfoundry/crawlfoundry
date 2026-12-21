import type { Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { gapRows, standing, type CardStatus, type FieldEntry } from './domain-view-data.ts'
import { Scatter, Strip } from './domain-view-charts.tsx'
import {
  AllLink,
  Card,
  Fit,
  Missing,
  Num,
  Row,
  StateCard,
  useFit,
  useOpenList,
} from './domain-view-parts.tsx'
import type { Shared } from './domain-view-model.ts'
import { KeywordList, KeywordTable, keywordColumns } from './domain-view-keywords.tsx'
import { RivalsCard, EditCompare } from './domain-view-rivals.tsx'
import {
  Anchors,
  Origin,
  Attributes,
  Strength,
  Referrers,
  LinkedPages,
  LinksInField,
  Health,
} from './domain-view-links.tsx'

// ---------------------------------------------------------------------------
export function MarketTab({ shared }: { shared: Shared }) {
  return (
    <>
      <Row>
        <Board shared={shared} />
      </Row>
      <Row>
        <Field shared={shared} />
        <RivalsCard shared={shared} span={5} />
      </Row>
      <Row>
        <KeywordGap shared={shared} />
        <Anchors shared={shared} />
      </Row>
      <Row>
        <Origin shared={shared} />
        <Attributes shared={shared} />
        <Strength shared={shared} />
      </Row>
      <Row>
        <Referrers shared={shared} />
        <LinkedPages shared={shared} />
      </Row>
      <Row>
        <LinksInField shared={shared} />
        <Health shared={shared} />
      </Row>
    </>
  )
}

// The comparison board: each figure with the place in the field, the median
// of the competitors and the spread on one axis.
function Board({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { fmt } = shared
  const field = shared.field
  if (field.length < 2) return <Missing shared={shared} block="rivals" title={t('dvBoard')} span={12} />
  const metrics: {
    key: string
    label: string
    pick: (e: FieldEntry) => number | null
    format: (v: number | null) => string
    log: boolean
  }[] = [
    { key: 'traffic', label: t('dvTraffic'), pick: (e) => e.traffic, format: fmt.big, log: true },
    { key: 'keywords', label: t('dvKeywords'), pick: (e) => e.keywords, format: fmt.big, log: true },
    { key: 'authority', label: t('dvAuthority'), pick: (e) => e.authority, format: fmt.int, log: false },
    { key: 'domains', label: t('dvDomains'), pick: (e) => e.domains, format: fmt.big, log: true },
  ]
  return (
    <Card
      title={t('dvBoard')}
      info={t('dvBoardInfo', { count: field.length - 1 })}
      span={12}
      tools={<EditCompare shared={shared} />}
    >
      <div className="dv-board">
        {metrics.map((m) => {
          const s = standing(field, m.pick)
          const ahead = s.own !== null && s.median !== null ? s.own >= s.median : null
          return (
            <div key={m.key} className="dv-board-cell">
              <span className="dv-kpi-label">{m.label}</span>
              <span className="dv-kpi-value">
                <Num
                  big
                  text={m.format(s.own)}
                  tone={ahead === null ? 'neutral' : ahead ? 'good' : 'bad'}
                  title={t(ahead ? 'dvAboveMedian' : 'dvBelowMedian')}
                />
                {s.rank !== null && (
                  <span className="dv-rank">{t('dvRankOf', { rank: s.rank, of: s.of })}</span>
                )}
              </span>
              <Strip values={s.values} median={s.median} log={m.log} title={m.label} />
              <span className="sub" title={s.leader && !s.leader.self ? s.leader.domain : undefined}>
                {t('dvMedian')} {m.format(s.median)}
                {s.leader && !s.leader.self ? ' · ' + t('dvLeader') + ' ' + s.leader.domain : ''}
              </span>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

function Field({ shared }: { shared: Shared }) {
  const { t, site, openSite, search } = usePage()
  const dots = shared.field.filter((e) => (e.keywords ?? 0) > 0 && (e.traffic ?? 0) > 0)
  if (dots.length < 2) return <Missing shared={shared} block="rivals" title={t('dvField')} span={7} />
  const maxAuth = Math.max(1, ...dots.map((d) => d.authority ?? 0))
  return (
    <Card title={t('dvField')} info={t('dvFieldInfo')} span={7} tools={<EditCompare shared={shared} />}>
      <Scatter
        label={t('dvField')}
        logX
        logY
        height={300}
        xLabel={t('dvKeywords')}
        yLabel={t('dvTraffic')}
        format={(v) => shared.fmt.big(v)}
        select={(domain) =>
          domain !== shared.domain &&
          openSite(site, '/domains', {
            cpView: 'duel',
            cpA: shared.domain,
            cpB: domain,
            zeit: search.zeit,
          })
        }
        dots={dots.map((e, i) => ({
          key: e.domain,
          x: e.keywords!,
          y: e.traffic!,
          r: 5 + 9 * ((e.authority ?? 0) / maxAuth),
          color: e.self ? 'var(--viz-self)' : `var(--viz-domain-${(i % 9) + 1})`,
          self: e.self,
          label: e.domain,
          title: e.domain,
          tip: [
            { label: t('dvKeywords'), text: shared.fmt.big(e.keywords) },
            { label: t('dvTraffic'), text: shared.fmt.big(e.traffic) },
            { label: t('dvAuthority'), text: shared.fmt.int(e.authority) },
          ],
        }))}
      />
    </Card>
  )
}

// One state for the gap of the compared competitors: running before failed
// before missing.
function gapState(shared: Shared, rivals: string[]): CardStatus {
  const all = rivals.map((r) => shared.gapStatus(r))
  return (
    all.find((s) => s.state === 'running') ??
    all.find((s) => s.state === 'failed') ??
    all.find((s) => s.state === 'stale') ?? { state: 'missing', date: undefined, due: ['gap'] }
  )
}

function KeywordGap({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const fit = useFit(12)
  const openList = useOpenList()
  const rows = gapRows(shared.docs).filter((r) => shared.gapRivals.includes(r.rival))
  const best = new Map<string, (typeof rows)[number]>()
  for (const row of rows) {
    const held = best.get(row.phrase)
    if (!held || row.position < held.position) best.set(row.phrase, row)
  }
  const list = [...best.values()]
    .map((r) => ({
      phrase: r.phrase,
      position: r.position,
      url: r.url,
      volume: r.stats?.volume ?? null,
      traffic: r.traffic ?? null,
      difficulty: r.stats?.difficulty ?? null,
      intent: r.stats?.intent ?? null,
      cpcMinor: r.stats?.cpc?.minor ?? null,
      currency: r.stats?.cpc?.currency ?? null,
      change: null,
      serpTypes: r.stats?.serpTypes ?? [],
      branded: false,
      pageRank: null,
      serpRank: null,
      pageLinks: null,
      trend: r.stats?.trend.map((p) => p.volume) ?? [],
      rival: r.rival,
    }))
    .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))
  if (!list.length) {
    // Without compared competitors there is nothing to buy yet.
    if (!shared.gapRivals.length)
      return (
        <Card title={t('dvKeywordGap')} span={8} tools={<EditCompare shared={shared} />}>
          <p className="sub dv-quiet">{t('dvReasonNoCompetitors')}</p>
        </Card>
      )
    const rivals = shared.gapRivals.filter((r) => shared.gapStatus(r).state !== 'ready')
    if (!rivals.length)
      return (
        <Card title={t('dvKeywordGap')} span={8} tools={<EditCompare shared={shared} />}>
          <p className="sub dv-quiet">{t('dvEmpty')}</p>
        </Card>
      )
    const status = gapState(shared, rivals)
    const selected =
      status.state === 'failed' ? rivals.filter((r) => shared.gapStatus(r).state === 'failed') : rivals
    const prices = selected.map((rival) => shared.price({ module: 'gap', rival }))
    const sum = prices.every((p) => p !== undefined) ? prices.reduce((a, b) => a + b, 0) : undefined
    return (
      <StateCard
        shared={shared}
        title={t('dvKeywordGap')}
        span={8}
        status={status}
        price={sum}
        buy={() => shared.buyGaps(selected)}
        what={selected.join(' · ')}
      />
    )
  }
  type GapRow = (typeof list)[number]
  const base = keywordColumns(shared, t).filter((c) => c.id !== 'url' && c.id !== 'traffic')
  const rivalColumn: Column<GapRow> = {
    id: 'rival',
    title: t('dvRival'),
    sort: (r) => r.rival,
    display: (r) => (
      <span className="sub dv-kw" title={r.rival + ' · ' + r.position}>
        <bdi>{r.rival}</bdi> · {r.position}
      </span>
    ),
  }
  const columns: Column<GapRow>[] = [...base.slice(0, 1), rivalColumn, ...base.slice(2)]
  return (
    <Card
      title={t('dvKeywordGap')}
      info={t('dvKeywordGapInfo')}
      span={8}
      tools={<EditCompare shared={shared} />}
      foot={<AllLink count={list.length} open={() => openList('gap')} />}
    >
      <Fit fit={fit}>
        <KeywordTable
          shared={shared}
          rows={list.slice(0, fit.rows)}
          caption={t('dvKeywordGap')}
          columns={columns}
        />
      </Fit>
      <KeywordList
        shared={shared}
        list="gap"
        title={t('dvKeywordGap')}
        rows={list}
        columns={[
          ...base.slice(0, 1),
          rivalColumn,
          ...keywordColumns(shared, t, { full: true }).filter(
            (c) => !['phrase', 'position', 'traffic', 'url'].includes(c.id),
          ),
        ]}
        fallback="-volume"
        dialog
      />
    </Card>
  )
}
