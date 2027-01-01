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
import { usePoolApi } from './competitors-data.ts'
import { sharedTop10, sameSite } from '@crawlfoundry/contracts/domain-field'
import { Diverge, Stack, CellBar } from './domain-view-charts.tsx'
import {
  AllLink,
  Bar,
  Card,
  Missing,
  Renew,
  Table,
  useChosen,
  usePickColumn,
} from './domain-view-parts.tsx'
import type { Shared } from './domain-view-model.ts'
import { useRivalSource } from './domain-view-supplied.tsx'
import { useWindow } from './domain-view-open.ts'

type Rival = Shared['rivals'][number]
type View = 'shared' | 'winners' | 'leaders'
type PoolTarget = 'confirmed' | 'suggested' | 'hidden'

// Puts hosts into a state of the competitor pool, the one source of the
// comparison: confirmed hosts are compared, hidden ones never show.
export function usePoolChange(shared: Shared, done?: () => void) {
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

// Columns of a competitor: one reading each in the card, side by side in the
// window.
export function useRivalColumns(
  shared: Shared,
  change: (domains: string[], state: PoolTarget) => void,
  pending: boolean,
) {
  const { t, site, openSite, search } = usePage()
  const all = shared.rivals.filter((r) => shared.poolOf(r.domain) !== 'hidden')
  const { fmt } = shared
  const source = useRivalSource(shared)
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
    display: (r) =>
      source(
        r,
        r.intersections,
        <CellBar share={(r.intersections ?? 0) / maxShared} text={fmt.int(r.intersections)} />,
      ),
  }
  const swingCell: Column<Rival> = {
    id: 'swing',
    title: t('dvSwing'),
    header: <span className="dv-th-wrap">{t('dvSwing')}</span>,
    sort: (r) => swingOf(r).gained - swingOf(r).lost,
    display: (r) => {
      const s = swingOf(r)
      const info = t('dvSwingInfo', { gained: fmt.int(s.gained), lost: fmt.int(s.lost) })
      return (
        <span className="dv-swing" title={info}>
          <Diverge lost={s.lost} gained={s.gained} max={maxSwing} />
          <span className="dv-narrow">{info}</span>
        </span>
      )
    },
  }
  const leadCell: Column<Rival> = {
    id: 'lead',
    title: t('dvLead'),
    header: <span className="dv-th-wrap">{t('dvLead')}</span>,
    sort: (r) => {
      const own = sharedTop10(r.ownShared?.organic)
      const them = sharedTop10(r.shared?.organic)
      return own === null || them === null ? -Infinity : own - them
    },
    display: (r) => {
      const own = sharedTop10(r.ownShared?.organic)
      const them = sharedTop10(r.shared?.organic)
      if (own === null || them === null) return '–'
      const info = t('dvLeadInfo', { own: fmt.int(own), them: fmt.int(them) })
      return (
        <span className="dv-lead-bar" title={info}>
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
          <span className="dv-narrow">{info}</span>
        </span>
      )
    },
  }
  // The full list shows every reading side by side.
  const full: Column<Rival>[] = [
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
  const views: Record<View, Column<Rival>> = {
    shared: sharedCell,
    winners: swingCell,
    leaders: leadCell,
  }
  // The chosen reading stays beside the domain on a phone.
  const card = (view: View) => [domainCell, { ...views[view], mobile: true }, compareCell]
  return { duel, full, card }
}

// Organic competitors with their place in the comparison and three readings.
export function RivalsCard({ shared, span }: { shared: Shared; span: 5 | 12 }) {
  const { t } = usePage()
  const chosen = useChosen()
  const { change, pending, problem } = usePoolChange(shared, chosen.clear)
  const [view, setView] = useState<View>('shared')
  const { duel, card } = useRivalColumns(shared, change, pending)
  const { open } = useWindow()
  const all = shared.rivals.filter((r) => shared.poolOf(r.domain) !== 'hidden')
  const rows = all.slice(0, 8)
  const pick = usePickColumn<Rival>(
    chosen,
    rows.map((r) => r.domain),
    (r) => r.domain,
    (r) => r.domain,
  )
  if (!all.length) return <Missing shared={shared} block="rivals" title={t('dvRivals')} span={span} />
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
      foot={<AllLink count={all.length} open={() => open({ kind: 'rivals' })} />}
    >
      {problem}
      <Table
        caption={t('dvRivals')}
        rows={rows}
        columns={shared.canManagePool ? [pick, ...card(view)] : card(view)}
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
    </Card>
  )
}

// Choose the compared competitors: the pool of the competitor analysis.
export function EditCompare({ shared }: { shared: Shared }) {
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
