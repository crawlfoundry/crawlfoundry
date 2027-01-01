import { useQuery } from '@tanstack/react-query'
import { Button, Icon } from '@crawlfoundry/ui'
import { Whole } from './target-field.tsx'
import { usePage } from './context.ts'
import { serpLabel } from './rankings-serp-types.ts'
import {
  authorityGap,
  brandSplit,
  chances,
  historySeries,
  monthsBack,
  pushing,
  trafficAtRisk,
  zoneOf,
  zoneTotals,
} from '@crawlfoundry/contracts/domain-view'
import { BarList, Scatter, Stack, TimeChart, Swatch } from './domain-view-charts.tsx'
import {
  AllLink,
  Card,
  Fit,
  Legend,
  Missing,
  Num,
  Renew,
  Row,
  useFit,
  useMonthNote,
} from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import { useWindow } from './domain-view-open.ts'
import { zoneStyle, keywordColumns, KeywordTable } from './domain-view-keywords.tsx'

export const toneColor = {
  good: 'var(--viz-good)',
  warn: 'var(--viz-warn)',
  bad: 'var(--viz-bad)',
  neutral: 'var(--viz-neutral)',
}

// ---------------------------------------------------------------------------
// Opportunities
export function OpportunitiesTab({ shared }: { shared: Shared }) {
  const { t } = usePage()
  if (!shared.ranked.length)
    return (
      <>
        <Row>
          <Missing shared={shared} block="rankings" title={t('dvPotential')} span={8} />
          <Missing shared={shared} block="rankings" title={t('dvZones')} span={4} />
        </Row>
        <Row>
          <Missing shared={shared} block="rankings" title={t('dvChances')} span={8} />
          <Missing shared={shared} block="rankings" title={t('dvRisk')} span={4} />
        </Row>
        <Row>
          <Whole on={!!shared.target}>
            <Reach shared={shared} />
          </Whole>
          <Missing shared={shared} block="rankings" title={t('dvAuthorityGap')} span={4} />
          <Missing shared={shared} block="rankings" title={t('dvBrand')} span={4} />
        </Row>
      </>
    )
  return (
    <>
      <Row>
        <Potential shared={shared} />
        <Zones shared={shared} />
      </Row>
      <Row>
        <Chances shared={shared} />
        <Risk shared={shared} />
      </Row>
      <Row>
        <Whole on={!!shared.target}>
          <Reach shared={shared} />
        </Whole>
        <AuthorityGap shared={shared} />
        <Brand shared={shared} />
      </Row>
    </>
  )
}

function Chances({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const fit = useFit(12)
  const { open } = useWindow()
  const all = chances(shared.ranked)
  const columns = keywordColumns(shared, t, { gain: true })
  return (
    <Card
      title={t('dvChances')}
      info={t('dvChancesInfo')}
      span={8}
      tools={<Renew shared={shared} block="rankings" />}
      foot={
        all.length > 0 && (
          <AllLink
            count={all.length}
            open={() => open({ kind: 'keywords', axis: 'chance', value: 'all' })}
          />
        )
      }
    >
      <Fit fit={fit}>
        <KeywordTable
          shared={shared}
          rows={all.slice(0, fit.rows)}
          caption={t('dvChances')}
          columns={columns}
        />
      </Fit>
    </Card>
  )
}

function Potential({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const rows = shared.ranked.filter((r) => r.position <= 50 && (r.volume ?? 0) > 0)
  if (!rows.length)
    return (
      <Card title={t('dvPotential')} info={t('dvPotentialInfo')} span={8}>
        <p role="status" className="sub">
          {t('dvNoVolume')}
        </p>
      </Card>
    )
  const maxTraffic = Math.max(1, ...rows.map((r) => r.traffic ?? 0))
  return (
    <Card
      title={t('dvPotential')}
      info={t('dvPotentialInfo')}
      span={8}
      tools={
        <Legend
          items={(['top', 'strike', 'page2', 'far'] as const).map((z) => ({
            label: t(zoneStyle[z].label),
            color: zoneStyle[z].color,
          }))}
        />
      }
    >
      <Scatter
        label={t('dvPotential')}
        xLabel={t('dvPosition')}
        yLabel={t('dvVolume')}
        xRange={[1, 50]}
        logY
        height={280}
        zones={[
          { from: 1, to: 3.5, color: 'var(--viz-good)', label: t('dvZoneTop') },
          { from: 3.5, to: 10.5, color: 'var(--viz-info)', label: t('dvZoneStrike') },
          { from: 10.5, to: 20.5, color: 'var(--viz-warn)', label: t('dvZonePage2') },
        ]}
        format={(v) => shared.fmt.big(v)}
        formatX={(v) => String(Math.round(v))}
        dots={rows.map((r) => {
          const zone = zoneOf(r.position)
          return {
            key: r.phrase,
            x: r.position,
            y: r.volume ?? 1,
            r: 3 + 9 * Math.sqrt((r.traffic ?? 0) / maxTraffic),
            color: zoneStyle[zone].color,
            title: r.phrase,
            tip: [
              { label: t('dvPosition'), text: String(r.position) },
              { label: t('dvVolume'), text: shared.fmt.big(r.volume) },
              { label: t('dvTraffic'), text: shared.fmt.big(r.traffic) },
              { label: t('dvKd'), text: r.difficulty == null ? '–' : String(r.difficulty) },
            ],
          }
        })}
      />
    </Card>
  )
}

function Zones({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { open } = useWindow()
  const zones = zoneTotals(shared.ranked)
  const gain = zones.reduce((s, z) => s + z.gain, 0)
  return (
    <Card title={t('dvZones')} info={t('dvZonesInfo')} span={4}>
      <div className="dv-lead">
        <Num big text={'+' + shared.fmt.big(gain)} tone="good" />
        <span className="sub">{t('dvGainLead')}</span>
      </div>
      <BarList
        rows={zones.map((z) => ({
          key: z.zone,
          label: (
            <>
              <Swatch color={zoneStyle[z.zone].color} />
              {t(zoneStyle[z.zone].label)}
            </>
          ),
          value: z.keywords,
          text: t('dvKeywordsShort', { count: shared.fmt.int(z.keywords) }),
          sub: z.gain
            ? t('dvGainVisits', { count: shared.fmt.big(z.gain) })
            : t('dvVisitsShort', { count: shared.fmt.big(z.traffic) }),
          color: zoneStyle[z.zone].color,
          open: z.keywords ? () => open({ kind: 'keywords', axis: 'zone', value: z.zone }) : undefined,
          title: t('dvZoneRow', {
            keywords: shared.fmt.int(z.keywords),
            traffic: shared.fmt.big(z.traffic),
          }),
        }))}
      />
    </Card>
  )
}

// Where elements of the result page take clicks: the visits of the top 10
// keywords below such elements and the share they probably take, by element.
function Risk({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { open } = useWindow()
  const risk = trafficAtRisk(shared.ranked)
  const known = shared.ranked.some((r) => r.serpTypes.length)
  if (!known) return <Missing shared={shared} block="rankings" title={t('dvRisk')} span={4} />
  const share = (risk.share ?? 0) * 100
  const { fmt } = shared
  return (
    <Card
      title={t('dvRisk')}
      info={t('dvRiskInfo')}
      span={4}
      foot={
        risk.keywords > 0 && (
          <AllLink
            count={risk.keywords}
            open={() => open({ kind: 'keywords', axis: 'risk', value: 'all' })}
          />
        )
      }
    >
      <div className="dv-lead">
        <Num
          big
          text={'≈ ' + fmt.pct(share)}
          tone={share >= 20 ? 'bad' : share >= 8 ? 'warn' : 'good'}
          title={t('dvRiskShareInfo')}
        />
        <span className="sub">
          {t('dvRiskLead', { lost: fmt.big(risk.lost), total: fmt.big(risk.total) })}
        </span>
      </div>
      <p className="sub dv-risk-exposed">
        {t('dvRiskExposed', {
          visits: fmt.big(risk.exposed),
          keywords: fmt.int(risk.keywords),
        })}
      </p>
      <BarList
        slots={6}
        rows={risk.byType.slice(0, 6).map((x) => ({
          key: x.type,
          label: serpLabel(x.type, t),
          value: x.lost,
          text: '−' + fmt.big(x.lost),
          sub: t('dvRiskRowSub', { visits: fmt.big(x.traffic), keywords: fmt.int(x.keywords) }),
          color: 'var(--viz-warn)',
          open: () => open({ kind: 'keywords', axis: 'risk', value: x.type }),
          title: t('dvRiskRow', {
            element: serpLabel(x.type, t),
            lost: fmt.big(x.lost),
            visits: fmt.big(x.traffic),
            keywords: fmt.int(x.keywords),
            weight: fmt.int(x.weight * 100),
          }),
        }))}
      />
      <h3 className="dv-sub-title">{t('dvRiskKeywords')}</h3>
      <BarList
        slots={5}
        rows={risk.rows.slice(0, 5).map((r) => ({
          key: r.phrase,
          label: <bdi>{r.phrase}</bdi>,
          value: r.lost,
          text: '−' + fmt.big(r.lost),
          sub: t('dvVisitsShort', { count: fmt.big(r.traffic) }),
          color: 'var(--viz-bad)',
          title:
            r.phrase +
            ' · ' +
            t('dvPosition') +
            ' ' +
            r.position +
            ' · ' +
            r.serpTypes
              .filter((x) => pushing.includes(x))
              .map((x) => serpLabel(x, t))
              .join(', '),
        }))}
      />
    </Card>
  )
}

function Reach({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const dayText = useDayText()
  const note = useMonthNote(shared)
  const points = historySeries(shared.docs, monthsBack(shared.span)).filter((p) => p.strike !== null)
  if (points.length < 2) return <Missing shared={shared} block="figures" title={t('dvReach')} span={4} />
  return (
    <Card
      title={t('dvReach')}
      info={t('dvReachInfo')}
      span={4}
      tools={
        <Legend
          items={[
            { label: '4–10', color: 'var(--viz-info)' },
            { label: '11–20', color: 'var(--viz-warn)' },
          ]}
        />
      }
    >
      <TimeChart
        label={t('dvReach')}
        days={points.map((p) => p.day)}
        plots={[
          {
            key: 's',
            label: t('dvZoneStrike'),
            color: 'var(--viz-info)',
            values: points.map((p) => p.strike),
          },
          {
            key: 'p',
            label: t('dvZonePage2'),
            color: 'var(--viz-warn)',
            values: points.map((p) => p.page2),
          },
        ]}
        format={(v) => shared.fmt.big(v)}
        dayText={dayText}
        note={note}
        height={170}
      />
    </Card>
  )
}

function AuthorityGap({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { open } = useWindow()
  const known = authorityGap(shared.ranked)
  if (!known) return <Missing shared={shared} block="rankings" title={t('dvAuthorityGap')} span={4} />
  const { average: avg, rows } = known
  const top = rows.slice(0, 6)
  return (
    <Card
      title={t('dvAuthorityGap')}
      info={t('dvAuthorityGapInfo')}
      span={4}
      foot={
        <AllLink
          count={rows.length}
          open={() => open({ kind: 'keywords', axis: 'authority', value: 'all' })}
        />
      }
    >
      <div className="dv-lead">
        <Num
          big
          text={(avg > 0 ? '−' : '+') + Math.abs(avg)}
          tone={avg > 15 ? 'bad' : avg > 0 ? 'warn' : 'good'}
        />
        <span className="sub">{t('dvAuthorityGapLead')}</span>
      </div>
      <BarList
        rows={top.map((r) => ({
          key: r.phrase,
          label: <bdi>{r.phrase}</bdi>,
          value: Math.max(0, r.gap!),
          text: t('dvPoints', { value: (r.gap! > 0 ? '−' : '+') + Math.abs(r.gap!) }),
          tone: r.gap! > 15 ? 'bad' : r.gap! > 0 ? 'warn' : 'good',
          color: r.gap! > 15 ? 'var(--viz-bad)' : 'var(--viz-warn)',
          title: r.phrase + ' · ' + t('dvPosition') + ' ' + r.position,
        }))}
      />
    </Card>
  )
}

function Brand({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { open } = useWindow()
  const split = brandSplit(shared.ranked)
  const share = split.share === null ? null : split.share * 100
  return (
    <Card title={t('dvBrand')} info={t('dvBrandInfo')} span={4}>
      <div className="dv-lead">
        <Num
          big
          text={shared.fmt.pct(share)}
          tone={share !== null && share >= 60 ? 'warn' : 'neutral'}
        />
        <span className="sub">{t('dvBrandLead')}</span>
      </div>
      {split.brand.traffic !== null && split.other.traffic !== null && (
        <Stack
          label={t('dvBrand')}
          parts={[
            {
              key: 'b',
              value: split.brand.traffic,
              color: 'var(--viz-domain-2)',
              title: t('dvBrandKeywords'),
            },
            {
              key: 'o',
              value: split.other.traffic,
              color: 'var(--viz-info)',
              title: t('dvOtherKeywords'),
            },
          ]}
        />
      )}
      <BarList
        rows={[
          {
            key: 'b',
            label: (
              <>
                <Swatch color={'var(--viz-domain-2)'} />
                {t('dvBrandKeywords')}
              </>
            ),
            value: split.brand.traffic ?? 0,
            text: shared.fmt.big(split.brand.traffic),
            sub: t('dvKeywordsShort', { count: shared.fmt.int(split.brand.keywords) }),
            color: 'var(--viz-domain-2)',
            open: split.brand.keywords
              ? () => open({ kind: 'keywords', axis: 'brand', value: 'brand' })
              : undefined,
          },
          {
            key: 'o',
            label: (
              <>
                <Swatch color={'var(--viz-info)'} />
                {t('dvOtherKeywords')}
              </>
            ),
            value: split.other.traffic ?? 0,
            text: shared.fmt.big(split.other.traffic),
            sub: t('dvKeywordsShort', { count: shared.fmt.int(split.other.keywords) }),
            color: 'var(--viz-info)',
            open: split.other.keywords
              ? () => open({ kind: 'keywords', axis: 'brand', value: 'other' })
              : undefined,
          },
        ]}
      />
    </Card>
  )
}

// Findings of the latest site audit for one page, read when the row shows.
export function PageFindings({
  path,
  audit,
}: {
  path: string
  audit: NonNullable<ReturnType<typeof usePage>['site']['latest']>
}) {
  const { t, site, client, openSite } = usePage()
  const address = path.split('?')[0]!
  const q = useQuery({
    queryKey: ['dv-audit-page', site.workspaceId, audit.auditId, address],
    retry: false,
    staleTime: 300000,
    queryFn: async ({ signal }) => {
      const answer = await client.insights(
        audit.auditId,
        { part: 'inventory', page: '1', term: address },
        signal,
      )
      if (answer.part !== 'inventory') return null
      const clean = (x: string) => x.replace(/\/$/, '') || '/'
      return answer.rows.find((r) => clean(r.path) === clean(address)) ?? null
    },
  })
  const hit = q.data
  if (q.isPending) return <span className="sub">…</span>
  if (!hit)
    return (
      <span className="sub" title={t('dvNotAudited')}>
        –
      </span>
    )
  const n = hit.issues.length
  return (
    <Button
      variant="link"
      title={t('dvOpenAudit')}
      onClick={() =>
        openSite(site, '/audit', { ansicht: 'urls', report: audit.auditId, url: hit.urlId })
      }
    >
      <Num text={String(n)} tone={n === 0 ? 'good' : n > 3 ? 'bad' : 'warn'} />
      <Icon name="audit" />
    </Button>
  )
}
