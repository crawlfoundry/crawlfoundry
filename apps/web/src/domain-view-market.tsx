import { useState } from 'react'
import { Button, Icon, Segments, type Column, type SelectionAction } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import { usePoolApi } from './competitors-data.ts'
import {
  anchorRows,
  authorityTone,
  gapRows,
  linkPageRows,
  linkSummary,
  pathOf,
  referrerRows,
  sharedTop10,
  spamTone,
  standing,
  strength,
  type FieldEntry,
  sameSite,
} from './domain-view-data.ts'
import {
  BarList,
  Columns,
  Diverge,
  Scatter,
  Stack,
  Strip,
  CellBar,
  Ghost,
} from './domain-view-charts.tsx'
import {
  Bar,
  Card,
  Missing,
  Num,
  Renew,
  Row,
  Table,
  useChosen,
  usePickColumn,
} from './domain-view-parts.tsx'
import type { Shared } from './domain-view-model.ts'
import { KeywordTable, keywordColumns } from './domain-view-overview.tsx'

type Rival = Shared['rivals'][number]
type View = 'shared' | 'winners' | 'leaders'

// Organic competitors with selection into the pool of the competitor analysis,
// suggestions to confirm or hide and three readings of the comparison.
export function RivalsCard({
  shared,
  span,
  compact = false,
}: {
  shared: Shared
  span: 5 | 12
  compact?: boolean
}) {
  const { t, site, openSite, search } = usePage()
  const pool = usePoolApi()
  const { run, pending, problem } = useCommand('domain-view-pool')
  const [view, setView] = useState<View>('shared')
  const chosen = useChosen()
  const rows = shared.rivals.slice(0, compact ? 8 : 25)
  const pick = usePickColumn<Rival>(
    chosen,
    rows.map((r) => r.domain),
    (r) => r.domain,
    (r) => r.domain,
  )
  if (!rows.length) return <Missing shared={shared} block="rivals" title={t('dvRivals')} span={span} />
  const { fmt } = shared
  const setState = (domains: string[], state: 'confirmed' | 'hidden') =>
    run(
      async () => {
        for (const domain of domains) await pool.change({ domain, state, source: 'analysis' })
      },
      () => {
        chosen.clear()
        shared.refreshPool()
      },
    )
  const duel = (rival: string) =>
    openSite(site, '/domains', { cpView: 'duel', cpA: shared.domain, cpB: rival, zeit: search.zeit })
  const maxShared = Math.max(1, ...rows.map((r) => r.intersections ?? 0))
  const swing = rows.map((r) => {
    const o = r.full?.organic
    return { gained: (o?.new ?? 0) + (o?.up ?? 0), lost: (o?.down ?? 0) + (o?.lost ?? 0) }
  })
  const maxSwing = Math.max(1, ...swing.flatMap((s) => [s.gained, s.lost]))
  const poolCell: Column<Rival> = {
    id: 'pool',
    title: t('dvPool'),
    display: (r) => {
      const state = shared.poolOf(r.domain)
      if (state === 'confirmed')
        return (
          <span className="dv-in-pool" title={t('dvInPool')}>
            <Icon name="check" />
          </span>
        )
      // The own website never joins its own competitor pool.
      if (!shared.canManagePool || sameSite(r.domain, site.domain)) return null
      return (
        <span className="dv-row-tools">
          <Button
            variant="ghost"
            icon="plus"
            title={state === 'suggested' ? t('dvConfirm') : t('dvAddPool')}
            disabled={pending}
            onClick={() => setState([r.domain], 'confirmed')}
          />
          {state === 'suggested' && (
            <Button
              variant="ghost"
              icon="close"
              title={t('dvReject')}
              disabled={pending}
              onClick={() => setState([r.domain], 'hidden')}
            />
          )}
        </span>
      )
    },
  }
  const domainCell: Column<Rival> = {
    id: 'domain',
    title: t('dvDomain'),
    mobile: true,
    sort: (r) => r.domain,
    display: (r) => (
      <span className="dv-kw">
        <Button variant="link" title={t('dvCompareDuel')} onClick={() => duel(r.domain)}>
          <bdi>{r.domain}</bdi>
        </Button>
      </span>
    ),
  }
  const byView: Record<View, Column<Rival>[]> = {
    shared: [
      {
        id: 'shared',
        title: t('dvSharedKeywords'),
        numeric: true,
        sort: (r) => r.intersections ?? 0,
        display: (r) => (
          <CellBar share={(r.intersections ?? 0) / maxShared} text={fmt.int(r.intersections)} />
        ),
      },
      ...(compact
        ? []
        : [
            {
              id: 'traffic',
              title: t('dvTraffic'),
              numeric: true,
              sort: (r: Rival) => r.full?.organic?.traffic ?? -1,
              display: (r: Rival) => fmt.big(r.full?.organic?.traffic),
            },
            {
              id: 'keywords',
              title: t('dvKeywords'),
              numeric: true,
              sort: (r: Rival) => r.full?.organic?.keywords ?? -1,
              display: (r: Rival) => fmt.big(r.full?.organic?.keywords),
            },
          ]),
    ],
    winners: [
      {
        id: 'swing',
        title: t('dvSwing'),
        sort: (r) => {
          const o = r.full?.organic
          return (o?.new ?? 0) + (o?.up ?? 0) - (o?.down ?? 0) - (o?.lost ?? 0)
        },
        display: (r) => {
          const s = swing[rows.indexOf(r)]!
          return (
            <span
              className="dv-swing"
              title={t('dvSwingInfo', { gained: fmt.int(s.gained), lost: fmt.int(s.lost) })}
            >
              <Diverge lost={s.lost} gained={s.gained} max={maxSwing} />
            </span>
          )
        },
      },
      {
        id: 'net',
        title: t('dvNet'),
        numeric: true,
        sort: (r) => swing[rows.indexOf(r)]!.gained - swing[rows.indexOf(r)]!.lost,
        display: (r) => {
          const s = swing[rows.indexOf(r)]!
          const net = s.gained - s.lost
          return <Num text={fmt.signed(net)} tone={net > 0 ? 'good' : net < 0 ? 'bad' : 'neutral'} />
        },
      },
    ],
    leaders: [
      {
        id: 'lead',
        title: t('dvLead'),
        sort: (r) => (sharedTop10(r.ownShared?.organic) ?? 0) - (sharedTop10(r.shared?.organic) ?? 0),
        display: (r) => {
          const own = sharedTop10(r.ownShared?.organic) ?? 0
          const them = sharedTop10(r.shared?.organic) ?? 0
          return (
            <span
              className="dv-lead-bar"
              title={t('dvLeadInfo', { own: fmt.int(own), them: fmt.int(them) })}
            >
              <Stack
                label={t('dvLead')}
                parts={[
                  {
                    key: 'o',
                    value: own,
                    color: 'var(--viz-self)',
                    title: shared.domain + ': ' + fmt.int(own),
                  },
                  {
                    key: 'r',
                    value: them,
                    color: 'var(--viz-warn)',
                    title: r.domain + ': ' + fmt.int(them),
                  },
                ]}
              />
            </span>
          )
        },
      },
      {
        id: 'avg',
        title: t('dvAvgPos'),
        numeric: true,
        sort: (r) => r.averagePosition ?? 999,
        display: (r) => fmt.dec(r.averagePosition),
      },
    ],
  }
  const actions: SelectionAction[] = [
    {
      id: 'pool',
      label: t('dvAddPool'),
      short: t('dvAddPoolShort'),
      icon: 'plus',
      priority: 1,
      disabled: !shared.canManagePool || pending,
      run: () => setState(chosen.chosen, 'confirmed'),
    },
    {
      id: 'duel',
      label: t('dvCompareDuel'),
      short: t('dvCompare'),
      icon: 'compare',
      priority: 2,
      run: () => duel(chosen.chosen[0]!),
    },
  ]
  return (
    <Card
      title={t('dvRivals')}
      info={t('dvRivalsInfo')}
      span={span}
      tools={<Renew shared={shared} block="rivals" />}
      switcher={
        <Segments
          label={t('dvRivalView')}
          value={view}
          change={setView}
          options={[
            { value: 'shared', label: t('dvViewShared') },
            { value: 'winners', label: t('dvViewWinners') },
            { value: 'leaders', label: t('dvViewLeaders') },
          ]}
        />
      }
    >
      {problem}
      <Table
        caption={t('dvRivals')}
        rows={rows}
        columns={[pick, domainCell, ...byView[view], poolCell]}
        identify={(r) => r.domain}
      />
      {view === 'winners' && (
        <div className="dv-axis-note">
          <span>{t('dvLosing')}</span>
          <span>{t('dvGaining')}</span>
        </div>
      )}
      <Bar chosen={chosen} actions={actions} />
    </Card>
  )
}

// ---------------------------------------------------------------------------
export function MarketTab({ shared }: { shared: Shared }) {
  return (
    <>
      <Row>
        <Board shared={shared} />
      </Row>
      <Row>
        <Field shared={shared} />
        <RivalsCard shared={shared} span={5} compact />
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
    <Card title={t('dvBoard')} info={t('dvBoardInfo', { count: field.length - 1 })} span={12}>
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
              <span className="sub">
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
    <Card title={t('dvField')} info={t('dvFieldInfo')} span={7}>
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

function KeywordGap({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const rows = gapRows(shared.docs)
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
      cpcMinor: null,
      currency: null,
      change: null,
      serpTypes: r.stats?.serpTypes ?? [],
      branded: false,
      pageRank: null,
      serpRank: null,
      pageLinks: null,
      trend: [],
      rival: r.rival,
    }))
    .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))
    .slice(0, 8)
  if (!list.length) {
    const rivals = shared.gapRivals.filter(
      (r) => shared.price({ module: 'gap', rival: r }) !== undefined,
    )
    const sum = rivals.reduce((s, r) => s + (shared.price({ module: 'gap', rival: r }) ?? 0), 0)
    return <GapMissing shared={shared} price={sum} rivals={rivals} />
  }
  const columns = keywordColumns(shared, t).filter((c) => c.id !== 'url' && c.id !== 'traffic')
  return (
    <Card title={t('dvKeywordGap')} info={t('dvKeywordGapInfo')} span={8}>
      <KeywordTable
        shared={shared}
        rows={list}
        caption={t('dvKeywordGap')}
        columns={[
          ...columns.slice(0, 1),
          {
            id: 'rival',
            title: t('dvRival'),
            sort: (r) => r.rival,
            display: (r) => (
              <span className="sub">
                <bdi>{r.rival}</bdi> · {r.position}
              </span>
            ),
          },
          ...columns.slice(2),
        ]}
      />
    </Card>
  )
}
function GapMissing({
  shared,
  price,
  rivals,
}: {
  shared: Shared
  price: number | undefined
  rivals: string[]
}) {
  const { t, locale } = usePage()
  if (!rivals.length || price === undefined)
    return <Missing shared={shared} block="rivals" title={t('dvKeywordGap')} span={8} />
  return (
    <Card title={t('dvKeywordGap')} span={8} className="dv-missing">
      <Ghost heights={[44, 70, 52, 82, 40, 66, 58]} />
      <div className="dv-missing-foot">
        <span className="sub">{rivals.join(' · ')}</span>
        {shared.canBuy && (
          <Button
            variant="ghost"
            icon={shared.busy ? 'loading' : 'download'}
            disabled={shared.busy}
            onClick={() => shared.buyGaps(rivals)}
          >
            {t('dvFetch')} · {euro(price, locale)}
          </Button>
        )}
      </div>
    </Card>
  )
}

function Anchors({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const rows = anchorRows(shared.docs)
  if (!rows.length) return <Missing shared={shared} block="links" title={t('dvAnchors')} span={4} />
  const top = [...rows].sort((a, b) => (b.domains ?? b.links) - (a.domains ?? a.links)).slice(0, 9)
  return (
    <Card title={t('dvAnchors')} info={t('dvAnchorsInfo')} span={4}>
      <BarList
        rows={top.map((r, i) => ({
          key: (r.anchor ?? '') + i,
          label: r.anchor ? <bdi>{r.anchor}</bdi> : <span className="sub">{t('dvEmptyAnchor')}</span>,
          value: r.domains ?? r.links,
          text: shared.fmt.int(r.domains ?? r.links),
          color: 'var(--viz-domain-4)',
          title: t('dvAnchorRow', {
            domains: shared.fmt.int(r.domains),
            links: shared.fmt.int(r.links),
          }),
        }))}
      />
      <Columns
        label={t('dvAnchorKinds')}
        height={120}
        format={(v) => shared.fmt.int(v)}
        items={anchorKinds(rows, shared.domain).map((k) => ({
          label: t(k.label),
          value: k.links,
          color: k.color,
          tip: t('dvLinks'),
        }))}
      />
    </Card>
  )
}
// Anchors naming the brand or address, empty ones and all others, by links.
function anchorKinds(rows: { anchor: string | null; links: number }[], domain: string) {
  const name = domain.split('.')[0]!.toLowerCase()
  const kinds = [
    { label: 'dvAnchorBrand' as const, color: 'var(--viz-info)', links: 0 },
    { label: 'dvEmptyAnchor' as const, color: 'var(--viz-neutral)', links: 0 },
    { label: 'dvAnchorOther' as const, color: 'var(--viz-domain-4)', links: 0 },
  ]
  for (const r of rows) {
    const text = r.anchor?.toLowerCase()
    const kind = !text ? 1 : text.includes(name) || text.includes('http') ? 0 : 2
    kinds[kind]!.links += r.links
  }
  return kinds
}

function Origin({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = linkSummary(shared.docs)
  const [view, setView] = useState<'countries' | 'tlds'>('countries')
  const list = (view === 'countries' ? s?.countries : s?.tlds) ?? []
  if (!s || (!s.countries?.length && !s.tlds?.length))
    return <Missing shared={shared} block="links" title={t('dvOrigin')} span={4} />
  const total = list.reduce((sum, x) => sum + x.count, 0)
  return (
    <Card
      title={t('dvOrigin')}
      info={t('dvOriginInfo')}
      span={4}
      switcher={
        <Segments
          label={t('dvOrigin')}
          value={view}
          change={setView}
          options={[
            { value: 'countries', label: t('dvCountries') },
            { value: 'tlds', label: t('dvTlds') },
          ]}
        />
      }
    >
      <BarList
        rows={list.slice(0, 8).map((x) => ({
          key: x.name,
          label: <bdi>{x.name}</bdi>,
          value: x.count,
          text: shared.fmt.int(x.count),
          sub: shared.fmt.pct((x.count / (total || 1)) * 100),
          color: 'var(--viz-domain-1)',
        }))}
      />
    </Card>
  )
}

function Attributes({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = linkSummary(shared.docs)
  const [view, setView] = useState<'attributes' | 'types' | 'platforms'>('attributes')
  if (!s) return <Missing shared={shared} block="links" title={t('dvAttributes')} span={4} />
  const follow = s.links - (s.nofollow ?? 0)
  const list = s[view] ?? []
  const total = list.reduce((sum, x) => sum + x.count, 0)
  return (
    <Card
      title={t('dvAttributes')}
      info={t('dvAttributesInfo')}
      span={4}
      switcher={
        <Segments
          label={t('dvAttributes')}
          value={view}
          change={setView}
          options={[
            { value: 'attributes', label: t('dvRel') },
            { value: 'types', label: t('dvTypes') },
            { value: 'platforms', label: t('dvPlatforms') },
          ]}
        />
      }
    >
      <div className="dv-lead">
        <Num
          big
          text={shared.fmt.pct((follow / (s.links || 1)) * 100)}
          tone={follow / (s.links || 1) >= 0.5 ? 'good' : 'warn'}
        />
        <span className="sub">{t('dvFollowLead')}</span>
      </div>
      <Stack
        label={t('dvFollow')}
        parts={[
          {
            key: 'f',
            value: follow,
            color: 'var(--viz-good)',
            title: t('dvFollow') + ': ' + shared.fmt.int(follow),
          },
          {
            key: 'n',
            value: s.nofollow ?? 0,
            color: 'var(--viz-neutral)',
            title: t('dvNofollow') + ': ' + shared.fmt.int(s.nofollow),
          },
        ]}
      />
      {list.length ? (
        <BarList
          rows={list.slice(0, 6).map((x) => ({
            key: x.name,
            label: <bdi>{x.name}</bdi>,
            value: x.count,
            text: shared.fmt.int(x.count),
            sub: shared.fmt.pct((x.count / (total || 1)) * 100),
            color: 'var(--viz-domain-8)',
          }))}
        />
      ) : (
        <p className="dv-quiet">{t('dvNoSplit')}</p>
      )}
    </Card>
  )
}

function Strength({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = strength(referrerRows(shared.docs))
  if (!s.known) return <Missing shared={shared} block="links" title={t('dvStrength')} span={4} />
  return (
    <Card title={t('dvStrength')} info={t('dvStrengthInfo')} span={4}>
      <Columns
        label={t('dvStrength')}
        height={180}
        format={(v) => shared.fmt.int(v)}
        items={s.bins.map((v, i) => ({
          label: String(i * 10),
          value: v,
          color: i >= 6 ? 'var(--viz-good)' : i >= 3 ? 'var(--viz-warn)' : 'var(--viz-bad)',
          tip: t('dvAuthority') + ' ' + i * 10 + '–' + (i * 10 + 9),
        }))}
      />
    </Card>
  )
}

function Referrers({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const monthText = (day: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(
      Date.parse(day),
    )
  const rows = [...referrerRows(shared.docs)].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0)).slice(0, 10)
  if (!rows.length) return <Missing shared={shared} block="links" title={t('dvReferrers')} span={6} />
  type R = (typeof rows)[number]
  const columns: Column<R>[] = [
    {
      id: 'domain',
      title: t('dvDomain'),
      mobile: true,
      sort: (r) => r.domain,
      display: (r) => <bdi>{r.domain}</bdi>,
    },
    {
      id: 'auth',
      title: t('dvAuthority'),
      numeric: true,
      mobile: true,
      sort: (r) => r.rank ?? -1,
      display: (r) => {
        const v = r.rank === undefined ? null : Math.round(r.rank / 10)
        return <Num text={v === null ? '–' : String(v)} tone={authorityTone(v)} />
      },
    },
    {
      id: 'spam',
      title: t('dvSpam'),
      numeric: true,
      sort: (r) => r.spam ?? -1,
      display: (r) => (
        <Num
          text={r.spam === undefined ? '–' : String(r.spam)}
          tone={spamTone(r.spam)}
          title={t('dvSpamInfo')}
        />
      ),
    },
    {
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? monthText(r.first) : '–'),
    },
  ]
  return (
    <Card title={t('dvReferrers')} span={6}>
      <Table caption={t('dvReferrers')} rows={rows} columns={columns} identify={(r) => r.domain} />
    </Card>
  )
}

function LinkedPages({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const rows = [...linkPageRows(shared.docs)]
    .sort((a, b) => (b.domains ?? 0) - (a.domains ?? 0))
    .slice(0, 12)
  if (!rows.length) return <Missing shared={shared} block="links" title={t('dvLinkedPages')} span={6} />
  type R = (typeof rows)[number]
  const max = Math.max(1, ...rows.map((r) => r.domains ?? 0))
  const columns: Column<R>[] = [
    {
      id: 'page',
      title: t('dvPage'),
      mobile: true,
      sort: (r) => r.url,
      display: (r) => (
        <a className="dv-url" href={r.url} target="_blank" rel="noreferrer noopener" title={r.url}>
          {pathOf(r.url) === '/' ? t('dvHome') : pathOf(r.url)}
        </a>
      ),
    },
    {
      id: 'domains',
      title: t('dvRefDomains'),
      numeric: true,
      mobile: true,
      sort: (r) => r.domains ?? -1,
      display: (r) => <CellBar share={(r.domains ?? 0) / max} text={shared.fmt.int(r.domains)} />,
    },
    {
      id: 'links',
      title: t('dvLinks'),
      numeric: true,
      sort: (r) => r.links,
      display: (r) => (
        <span title={t('dvFollow') + ' ' + shared.fmt.int(r.links - (r.nofollow ?? 0))}>
          {shared.fmt.int(r.links)}
        </span>
      ),
    },
    {
      id: 'status',
      title: t('dvStatus'),
      numeric: true,
      sort: (r) => r.status ?? 0,
      display: (r) => (
        <Num
          text={r.status ? String(r.status) : '–'}
          tone={!r.status ? 'neutral' : r.status >= 400 ? 'bad' : r.status >= 300 ? 'warn' : 'good'}
        />
      ),
    },
  ]
  return (
    <Card title={t('dvLinkedPages')} span={6}>
      <Table caption={t('dvLinkedPages')} rows={rows} columns={columns} identify={(r) => r.url} />
    </Card>
  )
}

function LinksInField({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const list = shared.field.filter((e) => e.domains !== null)
  if (list.length < 2)
    return <Missing shared={shared} block="links" title={t('dvLinksInField')} span={6} />
  const sorted = [...list].sort((a, b) => b.domains! - a.domains!)
  return (
    <Card title={t('dvLinksInField')} info={t('dvLinksInFieldInfo')} span={6}>
      <BarList
        rows={sorted.map((e) => ({
          key: e.domain,
          label: e.self ? <b>{e.domain}</b> : <bdi>{e.domain}</bdi>,
          value: e.domains!,
          text: shared.fmt.big(e.domains),
          sub: e.authority === null ? '' : t('dvAuthorityShort', { value: e.authority }),
          color: e.self ? 'var(--viz-self)' : 'var(--viz-rival-1)',
        }))}
      />
    </Card>
  )
}

function Health({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const s = linkSummary(shared.docs)
  if (!s) return <Missing shared={shared} block="links" title={t('dvHealth')} span={6} />
  const items: {
    key: string
    label: string
    text: string
    tone?: 'good' | 'warn' | 'bad' | 'neutral'
    title?: string
  }[] = [
    {
      key: 'spam',
      label: t('dvSpam'),
      text: s.spam === undefined ? '–' : String(s.spam),
      tone: spamTone(s.spam),
      title: t('dvSpamInfo'),
    },
    {
      key: 'broken',
      label: t('dvBroken'),
      text: shared.fmt.int(s.broken),
      tone: (s.broken ?? 0) > 0 ? 'warn' : 'good',
    },
    {
      key: 'brokenPages',
      label: t('dvBrokenPages'),
      text: shared.fmt.int(s.brokenPages),
      tone: (s.brokenPages ?? 0) > 0 ? 'warn' : 'good',
    },
    { key: 'pages', label: t('dvLinkingPages'), text: shared.fmt.big(s.pages) },
    { key: 'ips', label: t('dvIps'), text: shared.fmt.big(s.ips) },
    { key: 'subnets', label: t('dvSubnets'), text: shared.fmt.big(s.subnets) },
    { key: 'nofollowDomains', label: t('dvNofollowDomains'), text: shared.fmt.big(s.nofollowDomains) },
    { key: 'first', label: t('dvFirstSeen'), text: s.first ? formatDay(s.first, locale) : '–' },
  ]
  return (
    <Card title={t('dvHealth')} info={t('dvHealthInfo')} span={6}>
      <dl className="dv-grid-facts">
        {items.map((i) => (
          <div key={i.key}>
            <dt>{i.label}</dt>
            <dd>
              <Num text={i.text} tone={i.tone ?? 'neutral'} title={i.title} />
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}
