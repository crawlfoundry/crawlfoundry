import { MetricMoney } from './order-money.tsx'
import { useEffect, useRef } from 'react'
import { Button, Icon, Segments, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { serpLabel } from './rankings-serp-types.ts'
import { useLibrary } from './keyword-library-query.ts'
import { rankingFilter } from './ranking-data.ts'
import { rankingTarget } from './keyword-region.ts'
import {
  buckets,
  concentration,
  depthSplit,
  domainTraffic,
  difficultyBounds,
  difficultyLabels,
  historySeries,
  keywordEntity,
  monthsBack,
  movements,
  pageKey,
  pageList,
  pageMoves,
  paidKeywords,
  serpCounts,
  totalsRow,
  volumeBounds,
  volumeLabels,
  type PageRow,
  type Ranked,
} from '@crawlfoundry/contracts/domain-view'
import { OpenList } from './keyword-window.tsx'
import { BarList, Columns, Diverge, Swatch, TimeChart } from './domain-view-charts.tsx'
import { Whole } from './target-field.tsx'
import {
  AllLink,
  Card,
  Missing,
  Num,
  Renew,
  Row,
  SavedNote,
  Table,
  useListQuery,
} from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import { useWindow } from './domain-view-open.ts'
import { Distribution, TopPages } from './domain-view-overview.tsx'
import { KeywordList, keywordColumns } from './domain-view-keywords.tsx'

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
        <Whole on={!!shared.target}>
          <Paid shared={shared} span={quarter} />
          {shared.own && <Tracking shared={shared} span={3} />}
        </Whole>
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
  const { open } = useWindow()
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
          open: v ? () => open({ kind: 'keywords', axis: 'difficulty', value: String(i) }) : undefined,
        }))}
      />
    </Card>
  )
}

function LongTail({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { open } = useWindow()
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
          open: v ? () => open({ kind: 'keywords', axis: 'volume', value: String(i) }) : undefined,
        }))}
      />
    </Card>
  )
}

function Moves({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t } = usePage()
  const { open } = useWindow()
  const m = movements(shared.docs, shared.ranked)
  const losses = !shared.target && !shared.foreign && shared.groups.includes('keywords')
  const lost = () => open({ kind: 'keywords', axis: 'change', value: 'lost' })
  const foot = losses && (
    <>
      <Button variant="link" onClick={lost}>
        {t('mrLostKeywords')}
      </Button>
      <Renew shared={shared} block="losses" />
    </>
  )
  if (!m && !losses) return <Missing shared={shared} block="rankings" title={t('dvMoves')} span={span} />
  const items = !m
    ? []
    : [
        { key: 'new', label: t('dvNew'), value: m.new, color: 'var(--viz-new)' },
        { key: 'up', label: t('dvUp'), value: m.up, color: 'var(--viz-up)' },
        { key: 'same', label: t('dvSame'), value: m.same, color: 'var(--viz-flat)' },
        { key: 'down', label: t('dvDown'), value: m.down, color: 'var(--viz-down)' },
        { key: 'lost', label: t('dvKwLost'), value: m.lost, color: 'var(--viz-lost)' },
        // A list that does not tell a figure leaves its column out.
      ].flatMap(({ value, ...item }) => (value === null ? [] : [{ ...item, value }]))
  if (!items.length)
    return (
      <Card title={t('dvMoves')} span={span} foot={foot}>
        <span className="dv-state-text">{t('dvNoData')}</span>
      </Card>
    )
  return (
    <Card
      title={t('dvMoves')}
      info={t(shared.target ? 'tgMovesInfo' : 'dvMovesInfo')}
      span={span}
      foot={foot}
    >
      <Columns
        label={t('dvMoves')}
        height={200}
        format={(v) => shared.fmt.int(v)}
        items={items.map(({ key, ...i }) => ({
          ...i,
          tip: t('dvKeywords'),
          open:
            key === 'lost'
              ? losses
                ? lost
                : undefined
              : i.value && shared.ranked.length
                ? () => open({ kind: 'keywords', axis: 'change', value: key })
                : undefined,
        }))}
      />
    </Card>
  )
}

function Serp({ shared, span }: { shared: Shared; span: 3 | 4 }) {
  const { t } = usePage()
  const { open } = useWindow()
  const counts = serpCounts(shared.ranked)
  if (!counts.length)
    return <Missing shared={shared} block="rankings" title={t('dvSerpFeatures')} span={span} />
  return (
    <Card
      title={t('dvSerpFeatures')}
      info={t('dvSerpFeaturesInfo')}
      span={span}
      foot={
        counts.length > 8 && (
          <AllLink
            count={shared.ranked.length}
            open={() => open({ kind: 'keywords', axis: 'serp', value: 'all' })}
          />
        )
      }
    >
      <BarList
        rows={counts.slice(0, 8).map((c) => ({
          key: c.type,
          label: serpLabel(c.type, t),
          value: c.keywords,
          text: shared.fmt.int(c.keywords),
          sub: shared.fmt.pct(c.share * 100),
          color: 'var(--viz-domain-8)',
          open: () => open({ kind: 'keywords', axis: 'serp', value: c.type }),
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
  const { open } = useWindow()
  const rows = paidKeywords(shared.docs, shared.domain)
  if (!paid && !shared.docs.paid)
    return <Missing shared={shared} block="ads" title={t('dvPaid')} span={span} />
  const top = rows.slice(0, 5)
  return (
    <Card
      title={t('dvPaid')}
      info={t('dvPaidInfo')}
      tools={<Renew shared={shared} block="ads" />}
      span={span}
      foot={
        rows.length > 0 && (
          <AllLink
            count={rows.length}
            open={() => open({ kind: 'keywords', axis: 'paid', value: 'all' })}
          />
        )
      }
    >
      <dl className="dv-facts row">
        <div>
          <dt>{t('dvKeywords')}</dt>
          <dd>
            {shared.fmt.big(
              paid?.keywords ??
                shared.docs.paid?.total ??
                (shared.docs.paid && !shared.docs.paid.partial ? rows.length : null),
            )}
          </dd>
        </div>
        <div>
          <dt>{t('dvTraffic')}</dt>
          <dd>{shared.fmt.big(paid?.traffic)}</dd>
        </div>
        <div>
          <dt>{t('dvAdCost')}</dt>
          <dd>
            <MetricMoney value={paid?.trafficValueUsd} rate={shared.fmt.eurPerUsd} />
          </dd>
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
            sub:
              r.cpcMinor !== null && r.currency
                ? new Intl.NumberFormat(locale, { style: 'currency', currency: r.currency }).format(
                    r.cpcMinor / 100,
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
        <p className="dv-quiet">{t(shared.docs.paid ? 'dvNoAds' : 'dvAdsMissing')}</p>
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
          // subsets of the current fetch, a folder or a page are cut here.
          server={
            show === 'all' && !shared.target
              ? {
                  kind: 'keyword',
                  read: (entity) => keywordEntity(entity, shared.domain),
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
          tools={
            shared.target && (
              <SavedNote
                shared={shared}
                count={shared.ranked.length}
                saved={shared.docs.target?.rankings}
              />
            )
          }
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
  const split = depthSplit(pages, domainTraffic(shared.docs))
  const labels = [t('dvHome'), t('dvDepth1'), t('dvDepth2'), t('dvNotLoaded')]
  const colors = ['var(--viz-info)', 'var(--viz-domain-7)', 'var(--viz-domain-2)', 'var(--viz-neutral)']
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
          text: total ? shared.fmt.pct((d.traffic / total) * 100) : '–',
          sub: d.pages === null ? null : t('dvPagesShort', { count: shared.fmt.int(d.pages) }),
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
  const { open } = useWindow()
  const pages = pageMoves(pageList(shared.docs, shared.ranked))
  if (!pages.length)
    return <Missing shared={shared} block="pages" title={t('dvPageMoves')} span={span} />
  const top = pages.slice(0, 5)
  const max = Math.max(1, ...top.flatMap((p) => [p.up ?? 0, p.down ?? 0]))
  const moved = (p: PageRow) =>
    t('dvSwingInfo', { gained: shared.fmt.int(p.up), lost: shared.fmt.int(p.down) })
  const columns: Column<PageRow>[] = [
    {
      id: 'page',
      title: t('dvPage'),
      mobile: true,
      display: (p) => {
        const name = shared.multipleHosts ? pageKey(p.url) : p.path === '/' ? t('dvHome') : p.path
        return shared.ranked.length ? (
          <OpenList cover title={p.url} open={() => open({ kind: 'page', url: p.url })}>
            {name}
          </OpenList>
        ) : (
          <bdi className="dv-url" title={p.url}>
            {name}
          </bdi>
        )
      },
    },
    {
      id: 'swing',
      title: t('dvSwing'),
      display: (p) => (
        <span title={moved(p)}>
          <Diverge lost={p.down ?? 0} gained={p.up ?? 0} max={max} />
        </span>
      ),
    },
    {
      id: 'net',
      title: t('dvNet'),
      numeric: true,
      mobile: true,
      display: (p) => {
        const net = (p.up ?? 0) - (p.down ?? 0)
        return (
          <>
            <Num text={shared.fmt.signed(net)} tone={net > 0 ? 'good' : net < 0 ? 'bad' : 'neutral'} />
            <span className="dv-narrow">{moved(p)}</span>
          </>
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
  const spread = concentration(pageList(shared.docs, shared.ranked), domainTraffic(shared.docs))
  if (!spread) return <Missing shared={shared} block="pages" title={t('dvConcentration')} span={span} />
  const { sorted, share } = spread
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
  const open = () => openSite(site, '/rankings', rankingTarget(shared.market, search.zeit))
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
  const more = (
    <Button variant="link" onClick={open}>
      {t('dvTrackingOpen')}
      <Icon name="next" />
    </Button>
  )
  return (
    <Card
      title={t('dvTracking')}
      info={t('dvTrackingInfo')}
      span={span}
      // The longer title of a folder or page leaves no room beside it.
      tools={!shared.target && more}
      foot={shared.target && more}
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
