import { useEffect, useRef } from 'react'
import { Button, Icon, Segments, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { serpLabel } from './rankings-serp-types.ts'
import { useLibrary } from './keyword-library-query.ts'
import { rankingFilter } from './ranking-data.ts'
import { regionParams } from './keyword-region.ts'
import {
  buckets,
  depthSplit,
  difficultyBounds,
  difficultyLabels,
  historySeries,
  keywordEntity,
  monthsBack,
  movements,
  pageList,
  serpCounts,
  totalsRow,
  volumeBounds,
  volumeLabels,
  type PageRow,
  type Ranked,
} from './domain-view-data.ts'
import { BarList, Columns, Diverge, Swatch, TimeChart } from './domain-view-charts.tsx'
import { Card, Missing, Num, Renew, Row, Table, useListQuery } from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import { Distribution, KeywordList, TopPages, keywordColumns } from './domain-view-overview.tsx'

type Show = 'all' | 'top3' | 'top10' | 'new' | 'up' | 'down'
const shows: Record<Show, (r: Ranked) => boolean> = {
  all: () => true,
  top3: (r) => r.position <= 3,
  top10: (r) => r.position <= 10,
  new: (r) => r.change?.state === 'new',
  up: (r) => r.change?.state === 'up',
  down: (r) => r.change?.state === 'down',
}

export function RankingsTab({ shared }: { shared: Shared }) {
  // The own website adds its free rankings measurement as a fourth card.
  const quarter = shared.own ? 3 : 4
  return (
    <>
      <Row>
        <Distribution shared={shared} span={4} />
        <Difficulty shared={shared} />
        <LongTail shared={shared} />
      </Row>
      <Row>
        <Moves shared={shared} span={quarter} />
        <Serp shared={shared} span={quarter} />
        <Paid shared={shared} span={quarter} />
        {shared.own && <Tracking shared={shared} span={3} />}
      </Row>
      <Row>
        <AllKeywords shared={shared} />
      </Row>
      <Row>
        <TopPages shared={shared} span={12} full />
      </Row>
      <Row>
        <PageMoves shared={shared} span={4} />
        <Depth shared={shared} span={4} />
        <Concentration shared={shared} span={4} />
      </Row>
    </>
  )
}

function Difficulty({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const values = shared.ranked.flatMap((r) => (r.difficulty == null ? [] : [r.difficulty]))
  if (!values.length)
    return <Missing shared={shared} block="rankings" title={t('dvDifficulty')} span={4} />
  const counts = buckets(values, difficultyBounds)
  const colors = [
    'var(--viz-good)',
    'var(--viz-rank-2)',
    'var(--viz-rank-3)',
    'var(--viz-rank-4)',
    'var(--viz-bad)',
  ]
  return (
    <Card title={t('dvDifficulty')} info={t('dvKdInfo')} span={4}>
      <Columns
        label={t('dvDifficulty')}
        height={200}
        format={(v) => shared.fmt.int(v)}
        items={counts.map((v, i) => ({
          label: difficultyLabels[i]!,
          value: v,
          color: colors[i]!,
          tip: t('dvKeywords'),
        }))}
      />
    </Card>
  )
}

function LongTail({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const values = shared.ranked.flatMap((r) => (r.volume == null ? [] : [r.volume]))
  if (!values.length)
    return <Missing shared={shared} block="rankings" title={t('dvLongTail')} span={4} />
  const counts = buckets(values, volumeBounds)
  return (
    <Card title={t('dvLongTail')} info={t('dvLongTailInfo')} span={4}>
      <Columns
        label={t('dvLongTail')}
        height={200}
        format={(v) => shared.fmt.int(v)}
        items={counts.map((v, i) => ({
          label: volumeLabels[i]!,
          value: v,
          color: `var(--viz-chan-${Math.min(7, 5 - i + 1)})`,
          tip: t('dvKeywords'),
        }))}
      />
    </Card>
  )
}

function Moves({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t } = usePage()
  const m = movements(shared.docs, shared.ranked)
  if (!m) return <Missing shared={shared} block="rankings" title={t('dvMoves')} span={span} />
  const items = [
    { label: t('dvNew'), value: m.new, color: 'var(--viz-new)' },
    { label: t('dvUp'), value: m.up, color: 'var(--viz-up)' },
    ...(m.same === null ? [] : [{ label: t('dvSame'), value: m.same, color: 'var(--viz-flat)' }]),
    { label: t('dvDown'), value: m.down, color: 'var(--viz-down)' },
    ...(m.lost === null ? [] : [{ label: t('dvKwLost'), value: m.lost, color: 'var(--viz-lost)' }]),
  ]
  return (
    <Card title={t('dvMoves')} info={t('dvMovesInfo')} span={span}>
      <Columns
        label={t('dvMoves')}
        height={200}
        format={(v) => shared.fmt.int(v)}
        items={items.map((i) => ({ ...i, tip: t('dvKeywords') }))}
      />
    </Card>
  )
}

function Serp({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t } = usePage()
  const counts = serpCounts(shared.ranked)
  if (!counts.length)
    return <Missing shared={shared} block="rankings" title={t('dvSerpFeatures')} span={span} />
  return (
    <Card title={t('dvSerpFeatures')} info={t('dvSerpFeaturesInfo')} span={span}>
      <BarList
        rows={counts.slice(0, 8).map((c) => ({
          key: c.type,
          label: serpLabel(c.type, t),
          value: c.keywords,
          text: shared.fmt.int(c.keywords),
          sub: shared.fmt.pct(c.share * 100),
          color: 'var(--viz-domain-8)',
        }))}
      />
    </Card>
  )
}

function Paid({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t, locale } = usePage()
  const dayText = useDayText()
  const paidPoints = historySeries(shared.docs, monthsBack(shared.span)).filter(
    (p) => p.paidTraffic !== null,
  )
  const paid = totalsRow(shared.docs)?.paid
  const rows = shared.docs.paid
    ? shared.docs.paid.rows.flatMap((row) => {
        const hit = row.paid?.find((h) => h.url.includes(shared.domain)) ?? row.paid?.[0]
        return hit
          ? [
              {
                phrase: row.phrase,
                position: hit.position,
                volume: row.stats?.volume ?? null,
                cpc: row.stats?.cpc ?? null,
              },
            ]
          : []
      })
    : []
  if (!paid && !rows.length)
    return <Missing shared={shared} block="figures" title={t('dvPaid')} span={span} />
  const top = [...rows].sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, 5)
  return (
    <Card title={t('dvPaid')} info={t('dvPaidInfo')} span={span}>
      <dl className="dv-facts row">
        <div>
          <dt>{t('dvKeywords')}</dt>
          <dd>{shared.fmt.big(paid?.keywords ?? (rows.length || null))}</dd>
        </div>
        <div>
          <dt>{t('dvTraffic')}</dt>
          <dd>{shared.fmt.big(paid?.traffic)}</dd>
        </div>
        <div>
          <dt>{t('dvAdCost')}</dt>
          <dd>{shared.fmt.money(paid?.trafficValueUsd)}</dd>
        </div>
      </dl>
      {top.length ? (
        <BarList
          rows={top.map((r) => ({
            key: r.phrase,
            label: <bdi>{r.phrase}</bdi>,
            title: r.phrase,
            value: r.volume ?? 0,
            text: shared.fmt.big(r.volume),
            sub: r.cpc
              ? new Intl.NumberFormat(locale, { style: 'currency', currency: r.cpc.currency }).format(
                  r.cpc.minor / 100,
                )
              : '',
            color: 'var(--viz-warn)',
          }))}
        />
      ) : paidPoints.length > 1 ? (
        <TimeChart
          label={t('dvPaid')}
          days={paidPoints.map((p) => p.day)}
          plots={[
            {
              key: 'p',
              label: t('dvTraffic'),
              color: 'var(--viz-warn)',
              values: paidPoints.map((p) => p.paidTraffic),
              area: true,
            },
          ]}
          format={(v) => shared.fmt.big(v)}
          dayText={dayText}
          height={120}
        />
      ) : (
        <p className="dv-quiet">{t('dvNoAds')}</p>
      )}
    </Card>
  )
}

function AllKeywords({ shared }: { shared: Shared }) {
  const { t, search } = usePage()
  const { query, set } = useListQuery('keywords')
  const ref = useRef<HTMLDivElement>(null)
  // Opened from the overview: the list comes into view.
  useEffect(() => {
    if (search.doList === 'keywords') ref.current?.scrollIntoView({ block: 'start' })
  }, [])
  if (!shared.ranked.length)
    return <Missing shared={shared} block="rankings" title={t('dvAllKeywords')} span={12} />
  const show: Show = query.show ?? 'all'
  const filtered = shared.ranked.filter(shows[show])
  return (
    <div className="dv-card-anchor" ref={ref}>
      <Card
        title={t('dvAllKeywords')}
        span={12}
        tools={
          <>
            <Renew shared={shared} block="rankings" />
            <Segments
              label={t('dvFilter')}
              value={show}
              change={(v) => set({ doShow: v === 'all' ? undefined : v, page: undefined })}
              options={(['all', 'top3', 'top10', 'new', 'up', 'down'] as const).map((s) => ({
                value: s,
                label: t(showLabel[s]) + ' ' + shared.fmt.int(shared.ranked.filter(shows[s]).length),
              }))}
            />
          </>
        }
      >
        <KeywordList
          shared={shared}
          list="keywords"
          title={t('dvAllKeywords')}
          rows={filtered}
          // The whole list comes paged and sorted from the profile, the
          // subsets of the current fetch are cut here.
          server={
            show === 'all'
              ? {
                  kind: 'keyword',
                  read: keywordEntity,
                  sorts: {
                    phrase: 'key',
                    position: 'position',
                    volume: 'volume',
                    traffic: 'traffic',
                    kd: 'difficulty',
                    cpc: 'cpc',
                  },
                  state: 'current',
                }
              : undefined
          }
          columns={keywordColumns(shared, t, { serp: true, full: true })}
          fallback="-traffic"
        />
      </Card>
    </div>
  )
}
const showLabel = {
  all: 'dvShowAll',
  top3: 'dvShowTop3',
  top10: 'dvShowTop10',
  new: 'dvNew',
  up: 'dvUp',
  down: 'dvDown',
} as const

function Depth({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t } = usePage()
  const pages = pageList(shared.docs, shared.ranked)
  if (!pages.length) return <Missing shared={shared} block="pages" title={t('dvDepth')} span={span} />
  const split = depthSplit(pages)
  const labels = [t('dvHome'), t('dvDepth1'), t('dvDepth2')]
  const colors = ['var(--viz-info)', 'var(--viz-domain-7)', 'var(--viz-domain-2)']
  const total = split.reduce((s, d) => s + d.traffic, 0)
  return (
    <Card title={t('dvDepth')} info={t('dvDepthInfo')} span={span}>
      <BarList
        rows={split.map((d, i) => ({
          key: String(d.depth),
          label: (
            <>
              <Swatch color={colors[i]!} />
              {labels[i]}
            </>
          ),
          value: d.traffic,
          text: shared.fmt.pct((d.traffic / (total || 1)) * 100),
          sub: t('dvPagesShort', { count: shared.fmt.int(d.pages) }),
          color: colors[i],
        }))}
      />
      <Columns
        label={t('dvDepth')}
        height={130}
        format={(v) => shared.fmt.big(v)}
        items={split.map((d, i) => ({
          label: labels[i]!,
          value: d.traffic,
          color: colors[i]!,
          tip: t('dvTraffic'),
        }))}
      />
    </Card>
  )
}

function PageMoves({ shared, span }: { shared: Shared; span: 4 | 6 }) {
  const { t } = usePage()
  const pages = pageList(shared.docs, shared.ranked).filter((p) => (p.up ?? 0) + (p.down ?? 0) > 0)
  if (!pages.length)
    return <Missing shared={shared} block="pages" title={t('dvPageMoves')} span={span} />
  const top = [...pages]
    .sort((a, b) => (b.up ?? 0) + (b.down ?? 0) - (a.up ?? 0) - (a.down ?? 0))
    .slice(0, 5)
  const max = Math.max(1, ...top.flatMap((p) => [p.up ?? 0, p.down ?? 0]))
  const columns: Column<PageRow>[] = [
    {
      id: 'page',
      title: t('dvPage'),
      mobile: true,
      display: (p) => (
        <bdi className="dv-url" title={p.url}>
          {p.path === '/' ? t('dvHome') : p.path}
        </bdi>
      ),
    },
    {
      id: 'swing',
      title: t('dvSwing'),
      display: (p) => (
        <span title={t('dvSwingInfo', { gained: shared.fmt.int(p.up), lost: shared.fmt.int(p.down) })}>
          <Diverge lost={p.down ?? 0} gained={p.up ?? 0} max={max} />
        </span>
      ),
    },
    {
      id: 'net',
      title: t('dvNet'),
      numeric: true,
      display: (p) => {
        const net = (p.up ?? 0) - (p.down ?? 0)
        return (
          <Num text={shared.fmt.signed(net)} tone={net > 0 ? 'good' : net < 0 ? 'bad' : 'neutral'} />
        )
      },
    },
  ]
  return (
    <Card title={t('dvPageMoves')} info={t('dvPageMovesInfo')} span={span}>
      <Table caption={t('dvPageMoves')} rows={top} columns={columns} identify={(p) => p.url} />
    </Card>
  )
}

// Share of the traffic on the strongest pages: a high share is a cluster risk.
function Concentration({ shared, span }: { shared: Shared; span: 4 | 6 }) {
  const { t } = usePage()
  const pages = pageList(shared.docs, shared.ranked)
  const total = pages.reduce((s, p) => s + (p.traffic ?? 0), 0)
  if (!pages.length || !total)
    return <Missing shared={shared} block="pages" title={t('dvConcentration')} span={span} />
  const sorted = pages.map((p) => p.traffic ?? 0).sort((a, b) => b - a)
  const share = (n: number) => sorted.slice(0, n).reduce((s, v) => s + v, 0) / total
  const top1 = share(1) * 100
  return (
    <Card title={t('dvConcentration')} info={t('dvConcentrationInfo')} span={span}>
      <div className="dv-lead">
        <Num big text={shared.fmt.pct(top1)} tone={top1 >= 50 ? 'bad' : top1 >= 30 ? 'warn' : 'good'} />
        <span className="sub">{t('dvConcentrationLead')}</span>
      </div>
      <BarList
        max={100}
        rows={[1, 3, 10].map((n) => ({
          key: String(n),
          label: t('dvTopPagesN', { count: n }),
          value: share(n) * 100,
          text: shared.fmt.pct(share(n) * 100),
          color: 'var(--viz-domain-4)',
        }))}
      />
      <Columns
        label={t('dvConcentration')}
        height={130}
        format={(v) => shared.fmt.big(v)}
        items={sorted.slice(0, 8).map((v, i) => ({
          label: String(i + 1),
          value: v,
          color: 'var(--viz-domain-4)',
          tip: t('dvTraffic'),
        }))}
      />
    </Card>
  )
}

// The own rankings measurement in the same market, free of charge.
function Tracking({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t, site, openSite, search } = usePage()
  const tracking = useLibrary({
    ...rankingFilter({ zeit: search.zeit }),
    market: shared.market.market,
    language: shared.market.language,
    device: shared.market.device,
  })
  const data = tracking.data
  const open = () =>
    openSite(site, '/rankings', {
      ...regionParams(shared.market),
      kwLocation: shared.market.location ?? undefined,
      zeit: search.zeit ?? '30',
    })
  if (!data?.total)
    return (
      <Card title={t('dvTracking')} span={span}>
        <p className="dv-quiet">{t('dvTrackingEmpty')}</p>
        <div className="dv-missing-foot">
          <span />
          <Button variant="ghost" icon="trend" onClick={open}>
            {t('dvTrackingOpen')}
          </Button>
        </div>
      </Card>
    )
  const top10 = data.topTen
  return (
    <Card
      title={t('dvTracking')}
      info={t('dvTrackingInfo')}
      span={span}
      tools={
        <Button variant="link" onClick={open}>
          {t('dvTrackingOpen')}
          <Icon name="next" />
        </Button>
      }
    >
      <dl className="dv-facts row">
        <div>
          <dt>{t('dvTracked')}</dt>
          <dd>{shared.fmt.int(data.total)}</dd>
        </div>
        <div>
          <dt>{t('dvShowTop10')}</dt>
          <dd>
            <Num
              text={shared.fmt.int(top10)}
              tone={top10 / (data.withSerp || 1) >= 0.3 ? 'good' : 'warn'}
            />
          </dd>
        </div>
      </dl>
      <Columns
        label={t('dvTracking')}
        height={120}
        format={(v) => shared.fmt.int(v)}
        items={[
          {
            label: t('dvNew'),
            value: data.summary?.new ?? 0,
            color: 'var(--viz-new)',
            tip: t('dvKeywords'),
          },
          {
            label: t('dvUp'),
            value: data.summary?.up ?? 0,
            color: 'var(--viz-up)',
            tip: t('dvKeywords'),
          },
          {
            label: t('dvDown'),
            value: data.summary?.down ?? 0,
            color: 'var(--viz-down)',
            tip: t('dvKeywords'),
          },
        ]}
      />
    </Card>
  )
}
