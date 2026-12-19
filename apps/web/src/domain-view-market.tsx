import { useState } from 'react'
import {
  Button,
  Check,
  Dialog,
  Icon,
  Segments,
  type Column,
  type SelectionAction,
} from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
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
  type CardStatus,
  type FieldEntry,
  sameSite,
  entityRow,
} from './domain-view-data.ts'
import { BarList, Columns, Diverge, Scatter, Stack, Strip, CellBar } from './domain-view-charts.tsx'
import {
  AllLink,
  Bar,
  Card,
  Fit,
  FullList,
  Missing,
  Num,
  Renew,
  Row,
  StateCard,
  Table,
  useChosen,
  useFit,
  useOpenList,
  usePickColumn,
} from './domain-view-parts.tsx'
import type { Shared } from './domain-view-model.ts'
import { KeywordList, KeywordTable, keywordColumns } from './domain-view-overview.tsx'

type Rival = Shared['rivals'][number]
type View = 'shared' | 'winners' | 'leaders'
type PoolTarget = 'confirmed' | 'suggested' | 'hidden'

// Puts hosts into a state of the competitor pool, the one source of the
// comparison: confirmed hosts are compared, hidden ones never show.
function usePoolChange(shared: Shared, done?: () => void) {
  const pool = usePoolApi()
  const { run, pending, problem } = useCommand('domain-view-pool')
  const change = (domains: string[], state: PoolTarget) =>
    run(
      async () => {
        for (const domain of domains) await pool.change({ domain, state, source: 'analysis' })
      },
      () => {
        done?.()
        shared.refreshPool()
      },
    )
  return { change, pending, problem }
}

// The comparison of one competitor: compared or not, and hidden for good.
function CompareTools({
  shared,
  domain,
  change,
  pending,
  hide = true,
}: {
  shared: Shared
  domain: string
  change: (domains: string[], state: PoolTarget) => void
  pending: boolean
  // The card leaves hiding to the selection bar and the comparison dialog.
  hide?: boolean
}) {
  const { t, site } = usePage()
  const compared = shared.compared.includes(domain)
  // The own website never joins its own competitor pool.
  const manage = shared.canManagePool && !sameSite(domain, site.domain)
  const label = compared ? t('dvInCompareRemove') : t('dvAddCompare')
  return (
    <span className="dv-row-tools">
      {shared.own && manage ? (
        <Button
          variant="ghost"
          className={'dv-compare' + (compared ? ' on' : '')}
          icon={compared ? 'check' : 'plus'}
          aria-pressed={compared}
          title={label}
          aria-label={label + ' · ' + domain}
          disabled={pending}
          onClick={() => change([domain], compared ? 'suggested' : 'confirmed')}
        />
      ) : (
        compared && (
          <span className="dv-in-pool" title={t('dvInCompare')}>
            <Icon name="check" />
          </span>
        )
      )}
      {manage && hide && (
        <Button
          variant="ghost"
          icon="unwatch"
          title={t('dvHide')}
          aria-label={t('dvHide') + ' · ' + domain}
          disabled={pending}
          onClick={() => change([domain], 'hidden')}
        />
      )}
    </span>
  )
}

// Organic competitors with their place in the comparison and three readings.
export function RivalsCard({ shared, span }: { shared: Shared; span: 5 | 12 }) {
  const { t, site, openSite, search } = usePage()
  const chosen = useChosen()
  const { change, pending, problem } = usePoolChange(shared, chosen.clear)
  const [view, setView] = useState<View>('shared')
  const openList = useOpenList()
  const all = shared.rivals.filter((r) => shared.poolOf(r.domain) !== 'hidden')
  const rows = all.slice(0, 8)
  const pick = usePickColumn<Rival>(
    chosen,
    rows.map((r) => r.domain),
    (r) => r.domain,
    (r) => r.domain,
  )
  if (!all.length) return <Missing shared={shared} block="rivals" title={t('dvRivals')} span={span} />
  const { fmt } = shared
  const duel = (rival: string) =>
    openSite(site, '/domains', { cpView: 'duel', cpA: shared.domain, cpB: rival, zeit: search.zeit })
  const maxShared = Math.max(1, ...all.map((r) => r.intersections ?? 0))
  const swingOf = (r: Rival) => {
    const o = r.full?.organic
    return { gained: (o?.new ?? 0) + (o?.up ?? 0), lost: (o?.down ?? 0) + (o?.lost ?? 0) }
  }
  const maxSwing = Math.max(1, ...all.flatMap((r) => [swingOf(r).gained, swingOf(r).lost]))
  const compareCell: Column<Rival> = {
    id: 'compare',
    title: t('dvCompareColumn'),
    header: <span title={t('dvCompareColumnInfo')}>{t('dvCompareColumn')}</span>,
    display: (r) => (
      <CompareTools shared={shared} domain={r.domain} change={change} pending={pending} hide={false} />
    ),
  }
  const fullCompareCell: Column<Rival> = {
    ...compareCell,
    display: (r) => <CompareTools shared={shared} domain={r.domain} change={change} pending={pending} />,
  }
  const domainCell: Column<Rival> = {
    id: 'domain',
    title: t('dvDomain'),
    mobile: true,
    sort: (r) => r.domain,
    display: (r) => (
      <span className="dv-kw" title={r.domain}>
        <Button variant="link" title={t('dvCompareDuel')} onClick={() => duel(r.domain)}>
          <bdi>{r.domain}</bdi>
        </Button>
      </span>
    ),
  }
  const sharedCell: Column<Rival> = {
    id: 'shared',
    title: t('dvSharedKeywords'),
    header: (
      <span className="dv-th-wrap" title={t('dvSharedKeywords') + ' · ' + t('dvSharedKeywordsInfo')}>
        {t('dvSharedHead')}
      </span>
    ),
    numeric: true,
    sort: (r) => r.intersections ?? 0,
    display: (r) => (
      <CellBar share={(r.intersections ?? 0) / maxShared} text={fmt.int(r.intersections)} />
    ),
  }
  const swingCell: Column<Rival> = {
    id: 'swing',
    title: t('dvSwing'),
    header: <span className="dv-th-wrap">{t('dvSwing')}</span>,
    sort: (r) => swingOf(r).gained - swingOf(r).lost,
    display: (r) => {
      const s = swingOf(r)
      return (
        <span
          className="dv-swing"
          title={t('dvSwingInfo', { gained: fmt.int(s.gained), lost: fmt.int(s.lost) })}
        >
          <Diverge lost={s.lost} gained={s.gained} max={maxSwing} />
        </span>
      )
    },
  }
  const leadCell: Column<Rival> = {
    id: 'lead',
    title: t('dvLead'),
    header: <span className="dv-th-wrap">{t('dvLead')}</span>,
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
  }
  const byView: Record<View, Column<Rival>[]> = {
    shared: [sharedCell],
    winners: [swingCell],
    leaders: [leadCell],
  }
  // The full list shows every reading side by side.
  const fullColumns: Column<Rival>[] = [
    domainCell,
    sharedCell,
    {
      id: 'traffic',
      title: t('dvTraffic'),
      numeric: true,
      sort: (r) => r.full?.organic?.traffic ?? -1,
      display: (r) => fmt.big(r.full?.organic?.traffic),
    },
    {
      id: 'keywords',
      title: t('dvKeywords'),
      numeric: true,
      sort: (r) => r.full?.organic?.keywords ?? -1,
      display: (r) => fmt.big(r.full?.organic?.keywords),
    },
    swingCell,
    leadCell,
    {
      id: 'avg',
      title: t('dvAvgPos'),
      numeric: true,
      sort: (r) => r.averagePosition ?? 999,
      display: (r) => fmt.dec(r.averagePosition),
    },
    fullCompareCell,
  ]
  const actions: SelectionAction[] = [
    ...(shared.own
      ? [
          {
            id: 'compare',
            label: t('dvAddCompare'),
            short: t('dvAddCompareShort'),
            icon: 'plus' as const,
            priority: 1,
            disabled: !shared.canManagePool || pending,
            run: () => change(chosen.chosen, 'confirmed'),
          },
        ]
      : []),
    {
      id: 'hide',
      label: t('dvHide'),
      short: t('dvHide'),
      icon: 'unwatch',
      priority: 2,
      disabled: !shared.canManagePool || pending,
      run: () => change(chosen.chosen, 'hidden'),
    },
    {
      id: 'duel',
      label: t('dvCompareDuel'),
      short: t('dvCompare'),
      icon: 'compare',
      priority: 3,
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
      foot={<AllLink count={all.length} open={() => openList('rivals')} />}
    >
      {problem}
      <Table
        caption={t('dvRivals')}
        rows={rows}
        columns={[pick, domainCell, ...byView[view], compareCell]}
        identify={(r) => r.domain}
      />
      {/* The axis note keeps its room in every view, so the card never moves. */}
      <div
        className={'dv-axis-note' + (view === 'winners' ? '' : ' off')}
        aria-hidden={view !== 'winners'}
      >
        <span>{t('dvLosing')}</span>
        <span>{t('dvGaining')}</span>
      </div>
      <Bar chosen={chosen} actions={actions} />
      <FullList
        shared={shared}
        list="rivals"
        title={t('dvRivals')}
        server={{
          kind: 'rival',
          read: (e) => entityRow<Rival>(e),
          sorts: {
            domain: 'key',
            shared: 'shared',
            traffic: 'traffic',
            keywords: 'keywords',
            avg: 'position',
          },
          state: 'current',
        }}
        columns={fullColumns}
        fallback="-shared"
        identify={(r) => r.domain}
        dialog
      />
    </Card>
  )
}

// Choose the compared competitors: the pool of the competitor analysis.
function EditCompare({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const [open, show] = useState(false)
  const { change, pending, problem } = usePoolChange(shared)
  if (!shared.canManagePool) return null
  const hidden = shared.rivals.filter((r) => shared.poolOf(r.domain) === 'hidden')
  const shown = shared.rivals.filter((r) => shared.poolOf(r.domain) !== 'hidden')
  const extra = shared.compared.filter((h) => !shown.some((r) => r.domain === h))
  return (
    <>
      <Button variant="link" className="dv-edit-compare" onClick={() => show(true)}>
        {t('dvEditCompare')}
      </Button>
      {open && (
        <Dialog title={t('dvEditCompare')} closeLabel={t('close')} dismissible close={() => show(false)}>
          <div className="dv-compare-dialog">
            <p className="sub">{t(shared.own ? 'dvEditCompareLead' : 'dvEditCompareForeign')}</p>
            {problem}
            <ul className="dv-compare-list">
              {[...extra, ...shown.map((r) => r.domain)].map((domain) => {
                const r = shared.rivals.find((x) => x.domain === domain)
                const on = shared.compared.includes(domain)
                return (
                  <li key={domain}>
                    {shared.own ? (
                      <Check
                        label={domain}
                        checked={on}
                        disabled={pending}
                        change={(next) => change([domain], next ? 'confirmed' : 'suggested')}
                      />
                    ) : (
                      <span className={'dv-compare-name' + (on ? ' on' : '')}>
                        {on && <Icon name="check" />}
                        <bdi>{domain}</bdi>
                      </span>
                    )}
                    <span className="sub">
                      {r ? t('dvSharedShort', { count: shared.fmt.int(r.intersections) }) : ''}
                    </span>
                    <Button
                      variant="ghost"
                      icon="unwatch"
                      disabled={pending}
                      aria-label={t('dvHide') + ' · ' + domain}
                      title={t('dvHide')}
                      onClick={() => change([domain], 'hidden')}
                    />
                  </li>
                )
              })}
            </ul>
            {hidden.length > 0 && (
              <>
                <h3 className="dv-sub-title">{t('dvHidden')}</h3>
                <ul className="dv-compare-list">
                  {hidden.map((r) => (
                    <li key={r.domain}>
                      <span className="dv-compare-name">
                        <bdi>{r.domain}</bdi>
                      </span>
                      <span className="sub">
                        {t('dvSharedShort', { count: shared.fmt.int(r.intersections) })}
                      </span>
                      <Button
                        variant="ghost"
                        icon="eye"
                        disabled={pending}
                        aria-label={t('dvShowAgain') + ' · ' + r.domain}
                        title={t('dvShowAgain')}
                        onClick={() => change([r.domain], 'suggested')}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Dialog>
      )}
    </>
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
    const sum = rivals.reduce((s, r) => s + (shared.price({ module: 'gap', rival: r }) ?? 0), 0)
    if (!rivals.length)
      return (
        <Card title={t('dvKeywordGap')} span={8} tools={<EditCompare shared={shared} />}>
          <p className="sub dv-quiet">{t('dvEmpty')}</p>
        </Card>
      )
    return (
      <StateCard
        shared={shared}
        title={t('dvKeywordGap')}
        span={8}
        status={gapState(shared, rivals)}
        price={sum}
        buy={() => shared.buyGaps(rivals)}
        what={rivals.join(' · ')}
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

type AnchorRow = ReturnType<typeof anchorRows>[number]
function Anchors({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const openList = useOpenList()
  const rows = anchorRows(shared.docs)
  if (!rows.length) return <Missing shared={shared} block="links" title={t('dvAnchors')} span={4} />
  const top = [...rows].sort((a, b) => (b.domains ?? b.links) - (a.domains ?? a.links)).slice(0, 8)
  const label = (r: AnchorRow) =>
    r.anchor ? <bdi>{r.anchor}</bdi> : <span className="sub">{t('dvEmptyAnchor')}</span>
  const columns: Column<AnchorRow>[] = [
    {
      id: 'anchor',
      title: t('dvAnchor'),
      mobile: true,
      sort: (r) => r.anchor ?? '',
      display: (r) => (
        <span className="dv-kw" title={r.anchor ?? ''}>
          {label(r)}
        </span>
      ),
    },
    {
      id: 'domains',
      title: t('dvRefDomains'),
      numeric: true,
      mobile: true,
      sort: (r) => r.domains ?? -1,
      display: (r) => shared.fmt.int(r.domains),
    },
    {
      id: 'links',
      title: t('dvLinks'),
      numeric: true,
      sort: (r) => r.links,
      display: (r) => shared.fmt.int(r.links),
    },
    {
      id: 'follow',
      title: t('dvFollow'),
      numeric: true,
      sort: (r) => r.links - (r.nofollow ?? 0),
      display: (r) => shared.fmt.pct(((r.links - (r.nofollow ?? 0)) / (r.links || 1)) * 100),
    },
    {
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? formatDay(r.first, locale) : '–'),
    },
  ]
  return (
    <Card
      title={t('dvAnchors')}
      info={t('dvAnchorsInfo')}
      span={4}
      foot={<AllLink count={rows.length} open={() => openList('anchors')} />}
    >
      <BarList
        rows={top.map((r, i) => ({
          key: (r.anchor ?? '') + i,
          label: label(r),
          value: r.domains ?? r.links,
          text: shared.fmt.int(r.domains ?? r.links),
          color: 'var(--viz-domain-4)',
          title:
            (r.anchor ?? t('dvEmptyAnchor')) +
            ' · ' +
            t('dvAnchorRow', { domains: shared.fmt.int(r.domains), links: shared.fmt.int(r.links) }),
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
      <FullList
        shared={shared}
        list="anchors"
        title={t('dvAnchors')}
        server={{
          kind: 'anchor',
          read: (e) => entityRow<AnchorRow>(e),
          sorts: { anchor: 'key', domains: 'domains', links: 'links', first: 'first' },
          state: 'current',
        }}
        columns={columns}
        fallback="-domains"
        identify={(r) => r.anchor ?? ''}
        dialog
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
        slots={8}
        rows={list.slice(0, 8).map((x) => ({
          key: x.name,
          label: <bdi>{x.name}</bdi>,
          value: x.count,
          text: shared.fmt.int(x.count),
          sub: shared.fmt.pct((x.count / (total || 1)) * 100),
          color: 'var(--viz-domain-1)',
          title: x.name,
        }))}
      />
    </Card>
  )
}

function Attributes({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const s = linkSummary(shared.docs)
  const [view, setView] = useState<'attributes' | 'types' | 'locations' | 'platforms'>('attributes')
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
            { value: 'locations', label: t('dvLocations') },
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
          slots={6}
          rows={list.slice(0, 6).map((x) => ({
            key: x.name,
            label: <bdi>{x.name}</bdi>,
            value: x.count,
            text: shared.fmt.int(x.count),
            sub: shared.fmt.pct((x.count / (total || 1)) * 100),
            color: 'var(--viz-domain-8)',
            title: x.name,
          }))}
        />
      ) : (
        <p className="dv-quiet dv-bars-note">{t('dvNoSplit')}</p>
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

type ReferrerRow = ReturnType<typeof referrerRows>[number]
function Referrers({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const openList = useOpenList()
  const monthText = (day: string) =>
    new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(
      Date.parse(day),
    )
  const all = referrerRows(shared.docs)
  if (!all.length) return <Missing shared={shared} block="links" title={t('dvReferrers')} span={6} />
  const rows = [...all].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0)).slice(0, 10)
  const columns: Column<ReferrerRow>[] = [
    {
      id: 'domain',
      title: t('dvDomain'),
      mobile: true,
      sort: (r) => r.domain,
      display: (r) => (
        <span className="dv-kw" title={r.domain}>
          <bdi>{r.domain}</bdi>
        </span>
      ),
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
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? monthText(r.first) : '–'),
    },
  ]
  return (
    <Card
      title={t('dvReferrers')}
      span={6}
      foot={<AllLink count={all.length} open={() => openList('referrers')} />}
    >
      {/* The card leaves the first sighting to the full list, so it never scrolls. */}
      <Table
        caption={t('dvReferrers')}
        rows={rows}
        columns={columns.filter((c) => c.id !== 'first')}
        identify={(r) => r.domain}
      />
      <FullList
        shared={shared}
        list="referrers"
        title={t('dvReferrersAll')}
        server={{
          kind: 'referrer',
          read: (e) => entityRow<ReferrerRow>(e),
          sorts: { domain: 'key', auth: 'rank', spam: 'spam', links: 'links', first: 'first' },
          state: 'current',
        }}
        columns={columns}
        fallback="-auth"
        identify={(r) => r.domain}
        dialog
      />
    </Card>
  )
}

type LinkPageRow = ReturnType<typeof linkPageRows>[number]
function LinkedPages({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const openList = useOpenList()
  const all = linkPageRows(shared.docs)
  if (!all.length) return <Missing shared={shared} block="links" title={t('dvLinkedPages')} span={6} />
  const rows = [...all].sort((a, b) => (b.domains ?? 0) - (a.domains ?? 0)).slice(0, 10)
  const max = Math.max(1, ...all.map((r) => r.domains ?? 0))
  const columns: Column<LinkPageRow>[] = [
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
  const full: Column<LinkPageRow>[] = [
    ...columns,
    {
      id: 'first',
      title: t('dvFirstSeen'),
      numeric: true,
      sort: (r) => r.first ?? '',
      display: (r) => (r.first ? formatDay(r.first, locale) : '–'),
    },
  ]
  return (
    <Card
      title={t('dvLinkedPages')}
      span={6}
      foot={<AllLink count={all.length} open={() => openList('linkPages')} />}
    >
      <Table caption={t('dvLinkedPages')} rows={rows} columns={columns} identify={(r) => r.url} />
      <FullList
        shared={shared}
        list="linkPages"
        title={t('dvLinkedPages')}
        server={{
          kind: 'linkPage',
          read: (e) => entityRow<LinkPageRow>(e),
          sorts: { page: 'key', domains: 'domains', links: 'links', first: 'first' },
          state: 'current',
        }}
        columns={full}
        fallback="-domains"
        identify={(r) => r.url}
        dialog
      />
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
    <Card
      title={t('dvLinksInField')}
      info={t('dvLinksInFieldInfo')}
      span={6}
      tools={<EditCompare shared={shared} />}
    >
      <BarList
        slots={8}
        rows={sorted.map((e) => ({
          key: e.domain,
          label: e.self ? <b>{e.domain}</b> : <bdi>{e.domain}</bdi>,
          value: e.domains!,
          text: shared.fmt.big(e.domains),
          sub: e.authority === null ? '' : t('dvAuthorityShort', { value: e.authority }),
          color: e.self ? 'var(--viz-self)' : 'var(--viz-rival-1)',
          title: e.domain,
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
