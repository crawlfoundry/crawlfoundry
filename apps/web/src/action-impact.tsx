import { useState } from 'react'
import type { ImpactMeasurement, ImpactView } from '@crawlfoundry/contracts/agents'
import { impactDays, impactOnce } from '@crawlfoundry/contracts/agents'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import {
  Button,
  DataTable,
  EmptyState,
  GhostChart,
  GhostKpis,
  Notice,
  Panel,
  Segments,
  Share,
  Table,
  TimeChart,
  Trend,
} from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { useConnect } from './connect-visit.ts'
import { useReadFailure } from './action-failure.tsx'
import { monthlyWork, workMilestones } from './action-data.ts'
import { formatDay } from './analytics-labels.ts'
import { useAgents, useImpact } from './action-api.ts'
import { agentName, euro } from './agents-labels.ts'
import { taskTitle } from './task-card.tsx'
import type { Label, Locale, Translate } from './messages.ts'

type Metric = 'clicks' | 'impressions' | 'ctr' | 'position'
type Search = NonNullable<ImpactView['search']>
type Tone = 'good' | 'bad' | 'warn' | 'quiet'
const metrics = ['clicks', 'impressions', 'ctr', 'position'] as const satisfies Metric[]
const metricLabel = {
  clicks: 'msClicks',
  impressions: 'msImpressions',
  ctr: 'msCtr',
  position: 'msPosition',
} as const satisfies Record<Metric, Label>

function format(locale: Locale, metric: Metric, value: number | null) {
  if (value === null) return '—'
  if (metric === 'ctr')
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(value)
  if (metric === 'position')
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
      value,
    )
  return new Intl.NumberFormat(locale, {
    notation: value >= 100_000 ? 'compact' : 'standard',
    maximumFractionDigits: value >= 100_000 ? 2 : 0,
  }).format(value)
}

// Clicks and impressions change in percent, the click rate in percentage points
// and the position in places, where lower is better.
function change(
  locale: Locale,
  t: Translate,
  metric: Metric,
  current: number | null,
  previous: number | null,
) {
  if (current === null || previous === null) return null
  const signed = (value: number, digits: number) =>
    new Intl.NumberFormat(locale, {
      signDisplay: 'exceptZero',
      maximumFractionDigits: digits,
      minimumFractionDigits: digits,
    }).format(value)
  if (metric === 'position') {
    const delta = current - previous
    return { text: signed(delta, 1), tone: (delta < 0 ? 'good' : delta > 0 ? 'bad' : 'quiet') as Tone }
  }
  if (metric === 'ctr') {
    const delta = (current - previous) * 100
    return {
      text: t('acPoints', { value: signed(delta, 2) }),
      tone: (delta > 0 ? 'good' : delta < 0 ? 'bad' : 'quiet') as Tone,
    }
  }
  if (!previous) return null
  const delta = (current / previous - 1) * 100
  return {
    text: signed(delta, 1) + ' %',
    tone: (delta > 0 ? 'good' : delta < 0 ? 'bad' : 'quiet') as Tone,
  }
}

function percent(locale: Locale, ratio: number | null) {
  if (ratio === null || !Number.isFinite(ratio)) return null
  return (
    new Intl.NumberFormat(locale, { signDisplay: 'exceptZero', maximumFractionDigits: 0 }).format(
      ratio * 100,
    ) + ' %'
  )
}

type Finished = ImpactMeasurement & Record<'before' | 'after', NonNullable<ImpactMeasurement['after']>>
// Interim values are not a result.
const results = (view: ImpactView | null) =>
  (view?.measurements ?? []).filter(
    (m): m is Finished => m.state === 'done' && m.before !== null && m.after !== null,
  )

function clickSums(done: Finished[]) {
  const counted = impactOnce(done)
  return {
    before: counted.reduce((sum, m) => sum + m.before.clicks, 0),
    after: counted.reduce((sum, m) => sum + m.after.clicks, 0),
  }
}

// One task: what was measured so far and what else may explain it.
function reading(t: Translate, locale: Locale, view: ImpactView, m: ImpactMeasurement) {
  const running = m.state === 'measuring'
  const { before, after, days, context } = m
  const compared = before && after && (running || m.state === 'done') ? { before, after } : null
  const perDay = (clicks: number, count: number) => clicks / Math.max(1, count)
  // Windows of different length only compare per day.
  const ratio = compared?.before.clicks
    ? perDay(compared.after.clicks, days.after) / perDay(compared.before.clicks, days.before) - 1
    : null
  const average = (clicks: number, count: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(perDay(clicks, count))
  const both = (metric: Metric) =>
    compared &&
    format(locale, metric, compared.before[metric]) +
      ' → ' +
      format(locale, metric, compared.after[metric])
  const ai = (key: 'clicks' | 'impressions') => {
    if (m.state !== 'done' || !before?.searchAi || !after?.searchAi) return null
    return format(locale, key, before.searchAi[key]) + ' → ' + format(locale, key, after.searchAi[key])
  }
  // Nothing before has no percentage.
  const change = (pair: ImpactMeasurement['context']['site']) =>
    pair?.before ? percent(locale, pair.after / pair.before - 1) : null
  const site = change(context.site)
  const lastYear = change(context.lastYear)
  const others = context.others.length
  const state = () => {
    if (m.state === 'ended') return t('acImpactEnded')
    if (m.state === 'not_measurable')
      return t(m.reason === 'no_pages' ? 'acImpactNoPages' : 'acImpactMissingDays')
    if (!running) return t('acMeasured', { total: days.after })
    if (!days.after && (view.connection !== 'ready' || m.failure)) return t('acImpactWaits')
    return t('acMeasuringDay', { day: days.after, total: impactDays })
  }
  return {
    running,
    ratio,
    state: state(),
    share: running ? days.after / impactDays : m.state === 'done' ? 1 : 0,
    values:
      compared &&
      (running
        ? t('acPerDay', {
            before: average(compared.before.clicks, days.before),
            after: average(compared.after.clicks, days.after),
          })
        : both('clicks')),
    // Another task on the same pages limits what the number says, so it stays in sight.
    notes: [
      site && t('acImpactSite', { change: site }),
      compared && others > 0 && t('acImpactOthers', { count: others }),
    ].filter((note) => !!note),
    facts: [
      { label: t('msImpressions'), value: running ? null : both('impressions') },
      { label: t('kvAiClicks'), value: ai('clicks') },
      { label: t('kvAiImpressions'), value: ai('impressions') },
      { label: t('msPosition'), value: running ? null : both('position') },
      { label: t('acImpactLastYear'), value: lastYear },
      {
        label: t('acImpactBefore'),
        // Search Console delivers the last day before the change within three days.
        value:
          m.beforeReadAt !== null && m.beforeReadAt - m.liveAt > 3 * 86_400_000
            ? t('acImpactFilled')
            : null,
      },
    ],
  }
}

// Why the search development of the website is empty, and whether connecting helps.
// Finished results outlive a disconnected Search Console and must not be denied.
function searchGap(t: Translate, view: ImpactView | null) {
  const kept = view?.measurements.some((m) => m.state === 'done') ?? false
  const running = view?.measurements.some((m) => m.state === 'measuring') ?? false
  if (view?.connection === 'ready')
    return { title: t('acSearchPending'), note: t('acSearchPendingHint'), connect: false }
  return {
    title: t(
      view?.connection === 'failed' ? 'acImpactReconnect' : kept ? 'acSearchGone' : 'acNoSearchYet',
    ),
    note: [kept && t('acSearchGoneHint'), t(running ? 'acImpactConnectHint' : 'acImpactEmptyHint')]
      .filter((text) => !!text)
      .join(' '),
    connect: true,
  }
}

// Whoever may connect does it right here. Everyone else reads whom to ask.
export function ConnectSearch({
  view,
  primary = false,
}: {
  view: ImpactView | null
  primary?: boolean
}) {
  const { t, site, openSite } = usePage()
  const connect = useConnect()
  return (
    <Button
      variant={primary ? 'primary' : 'plain'}
      icon="link"
      onClick={() =>
        site.canManage
          ? connect('google', { change: view?.connection === 'failed' })
          : openSite(site, '/uebersicht', { tab: 'google' })
      }
    >
      {t('gcConnect')}
    </Button>
  )
}

export function Kpi({
  label,
  value,
  note,
  tone = 'quiet',
  noteTone = tone,
}: {
  label: string
  value: string
  note?: string | null
  tone?: Tone
  noteTone?: Tone
}) {
  return (
    <div className="ac-kpi">
      <span className="sub">{label}</span>
      <strong data-tone={tone}>{value}</strong>
      <span className="ac-kpi-note" data-tone={noteTone}>
        {note ?? ''}
      </span>
    </div>
  )
}

function monthName(locale: Locale, month: string, style: 'long' | 'short' = 'long') {
  return new Intl.DateTimeFormat(locale, { month: style, timeZone: 'UTC' }).format(
    new Date(month + '-01T00:00:00Z'),
  )
}

// Without a connection nothing is being measured, so the tile must not claim it.
function measuring(t: Translate, view: ImpactView | null, done: number) {
  if (done) return t('acPagesMeasured', { count: done })
  if (!view) return null
  if (!view.fixes.live) return t('acNothingLive')
  if (view.connection !== 'ready') return t('acNeedsSearch')
  return view.measurements.some((m) => m.state === 'measuring') ? t('acStillMeasuringShort') : null
}

function Kpis({ waiting, view, now }: { waiting: number | null; view: ImpactView | null; now: number }) {
  const { t, locale } = usePage()
  const current = view?.months.at(-1)
  const previous = view?.months.at(-2)
  const delta = current && previous ? current.live - previous.live : null
  const done = results(view)
  const { before, after } = clickSums(done)
  const clicks = before ? percent(locale, after / before - 1) : null
  const signed = (value: number) =>
    new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' }).format(value)
  return (
    <div className="panel ac-kpis">
      <Kpi
        label={t('acFixedIn', {
          month: monthName(locale, current?.month ?? new Date(now).toISOString().slice(0, 7)),
        })}
        value={current ? String(current.live) : '—'}
        tone={current?.live ? 'good' : 'quiet'}
        // Fewer than last month is no failure, but no success either.
        noteTone={delta !== null && delta > 0 ? 'good' : 'quiet'}
        note={
          delta !== null && previous
            ? t('acVsMonth', { change: signed(delta), month: monthName(locale, previous.month) })
            : null
        }
      />
      <Kpi
        label={t('acWaitingCrawl')}
        value={waiting === null ? '—' : String(waiting)}
        tone={waiting ? 'warn' : 'quiet'}
      />
      <Kpi
        label={t('acClicksChanged')}
        value={clicks ?? '—'}
        tone={clicks === null ? 'quiet' : after >= before ? 'good' : 'bad'}
        note={measuring(t, view, done.length)}
      />
      <Kpi
        label={t('acCostPerFix')}
        note={view?.costs && !view.fixes.live ? t('acNothingLive') : null}
        value={view?.costPerFixCents == null ? '—' : euro(locale, view.costPerFixCents)}
      />
    </div>
  )
}

function Compare({
  metric,
  series,
  period,
  previousPeriod,
  tasks,
}: {
  metric: Metric
  series: Search[Metric]['series']
  period: ImpactView['period']
  previousPeriod: ImpactView['previousPeriod']
  tasks: ActionPackage[]
}) {
  const { t, locale } = usePage()
  if (!series.some((row) => row.current !== null || row.previous !== null))
    return <p className="sub ac-chart-empty">{t('acNoSeries')}</p>
  const byDay = new Map<string, string>()
  for (const [day, { applied, rechecked }] of workMilestones(tasks, period)) {
    const notes = []
    if (applied) notes.push(t('acStepApplied') + ' · ' + String(applied))
    if (rechecked) notes.push(t('acChecked') + ' · ' + String(rechecked))
    byDay.set(day, notes.join(' · '))
  }
  const previous = previousPeriod
    ? {
        label: t('acPriorPeriod'),
        points: series.map(({ previous }, i) => ({
          date: shiftDay(previousPeriod.from, i),
          value: previous,
        })),
      }
    : undefined
  const label = t(metricLabel[metric])
  return (
    <div className="ac-compare monitor-plot" data-metric={metric}>
      <TimeChart
        key={metric}
        height={238}
        title={label}
        series={{
          label: t('acCurrentPeriod'),
          points: series.map(({ day, current }) => ({ date: day, value: current })),
        }}
        previous={previous}
        events={{ label: t('acMarkers'), byDay }}
        tick={(day) => formatDay(day, locale, false)}
        date={(day) => formatDay(day, locale)}
        display={(value) => format(locale, metric, value)}
        unavailable={t('msUnavailable')}
        reverse={metric === 'position'}
        floor={metric === 'position' ? 1 : 0}
        fractional={metric === 'ctr' || metric === 'position'}
      />
      {byDay.size > 0 && <p className="sub">{t('acMarkerHint')}</p>}
      <details className="monitor-days">
        <summary>{t('msDayTable')}</summary>
        <DataTable
          caption={label}
          rows={series}
          identify={(row) => row.day}
          empty={null}
          columns={[
            {
              id: 'day',
              title: t('msDay'),
              mobile: true,
              display: ({ day }) => (
                <>
                  {formatDay(day, locale)}
                  {byDay.has(day) && <div className="sub">{byDay.get(day)}</div>}
                </>
              ),
            },
            {
              id: 'current',
              title: t('acCurrentPeriod'),
              mobile: true,
              numeric: true,
              display: (row) => format(locale, metric, row.current),
            },
            {
              id: 'previous',
              title: t('acPriorPeriod'),
              mobile: true,
              numeric: true,
              display: (row) => format(locale, metric, row.previous),
            },
          ]}
        />
      </details>
    </div>
  )
}

function Brought({ query, tasks }: { query: ReturnType<typeof useImpact>; tasks: ActionPackage[] }) {
  const { t, locale, site } = usePage()
  const view = query.data?.view ?? null
  const state = query.status
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  const [mode, setMode] = useState<'one' | 'four'>('one')
  const [metric, pick] = useState<Metric>('clicks')
  const search = view?.search
  const gap = searchGap(t, view)
  if (!view || !search)
    return (
      <EmptyState
        state={state === 'pending' ? 'running' : state === 'error' ? 'failed' : 'empty'}
        title={state === 'error' ? failure.title : state === 'pending' ? t('loading') : gap.title}
        note={state === 'success' ? gap.note : undefined}
        {...(state === 'error'
          ? { action: failure.action, fine: failure.fine, reference: failure.reference }
          : {
              action: state === 'success' && gap.connect && site.canStart && (
                <ConnectSearch view={view} primary />
              ),
            })}
        backdrop={
          <>
            <GhostKpis labels={metrics.map((m) => t(metricLabel[m]))} />
            <GhostChart label={t('acBrought')} />
          </>
        }
      />
    )
  const periodLabel = ({ from, to }: ImpactView['period']) =>
    t('msPeriod', { from: formatDay(from, locale, false), to: formatDay(to, locale, false) })
  const current = periodLabel(view.period)
  const hint = view.previousPeriod
    ? t('acBroughtComparison', { current, previous: periodLabel(view.previousPeriod) })
    : t('acBroughtHint', { current })
  const tile = (m: Metric) => {
    const kpi = search[m]
    const delta = change(locale, t, m, kpi.current, kpi.previous)
    const content = (
      <>
        <span className="sub">{t(metricLabel[m])}</span>
        <strong>{format(locale, m, kpi.current)}</strong>
        <span className="ac-kpi-note">
          {delta && <b data-tone={delta.tone}>{delta.text}</b>}{' '}
          <span className="sub">{t('acBefore', { value: format(locale, m, kpi.previous) })}</span>
        </span>
        <span className="ac-spark" data-metric={m}>
          <Trend
            label={t(metricLabel[m])}
            values={kpi.series.map((p) => p.current).filter((v): v is number => v !== null)}
            reverse={m === 'position'}
          />
        </span>
      </>
    )
    return mode === 'one' ? (
      <Button
        key={m}
        variant="row"
        className="ac-tile"
        aria-pressed={metric === m}
        onClick={() => pick(m)}
      >
        {content}
      </Button>
    ) : (
      <div key={m} className="ac-tile">
        {content}
      </div>
    )
  }
  return (
    <Panel
      className="ac-brought"
      title={
        <>
          {t('acBrought')} <span className="sub">{hint}</span>
        </>
      }
      tools={
        <Segments
          label={t('acChartMode')}
          value={mode}
          change={setMode}
          options={[
            { value: 'one', label: t('acOneLarge') },
            { value: 'four', label: t('acAllFour') },
          ]}
        />
      }
    >
      <div className="feature-pad stack">
        <div className={'ac-tiles ' + mode}>{metrics.map(tile)}</div>
        {mode === 'one' && (
          <Compare
            metric={metric}
            series={search[metric].series}
            period={view.period}
            previousPeriod={view.previousPeriod}
            tasks={tasks}
          />
        )}
      </div>
    </Panel>
  )
}

// Google announces its ranking updates here. Crawl Foundry stores none of them.
const googleUpdates = 'https://status.search.google.com/products/rGHU1u87FJnkP6W2GwMi/history'

type Part = 'months' | 'search' | 'before' | 'agents' | 'terms' | 'cost'
const parts = {
  months: 'acMonths',
  search: 'acSearch',
  before: 'acBeforeAfter',
  agents: 'acByAgent',
  terms: 'acNewTerms',
  cost: 'acCostPerFix',
} as const satisfies Record<Part, Label>

function Bar({ share, tone = 'good' }: { share: number; tone?: Tone | 'info' }) {
  return (
    <span className="ac-bar" data-tone={tone}>
      <Share value={share * 100} />
    </span>
  )
}

function Work({ tasks, view, now }: { tasks: ActionPackage[]; view: ImpactView | null; now: number }) {
  const { t, locale, site, openSite } = usePage()
  const agents = useAgents().data?.view?.agents ?? []
  const [part, choose] = useState<Part>('months')
  const name = (agentId: string) => {
    const agent = agents.find((row) => row.agentId === agentId)
    return agent ? (agent.name ?? t(agentName[agent.type])) : t('agAgent')
  }
  const title = (packageId: string, fallback: string) => {
    const task = tasks.find((item) => item.packageId === packageId)
    return task ? taskTitle(t, task).title : fallback
  }
  const open = (packageId: string) => openSite(site, '/action', { task: packageId, action: 'wirkung' })
  const nothing = (label: Label) => <p className="sub ac-part-empty">{t(label)}</p>
  function body() {
    switch (part) {
      case 'months': {
        // Live work from the agents where known, crawl confirmations from the packages.
        const rows = monthlyWork(tasks, now).map((m) => ({
          month: m.month,
          live: view?.months.find((row) => row.month === m.month)?.live ?? null,
          fixed: m.fixed,
        }))
        const top = Math.max(1, ...rows.map((r) => Math.max(r.live ?? 0, r.fixed)))
        return (
          <ol className="ac-months">
            {rows.map((row) => (
              <li key={row.month}>
                <span>{monthName(locale, row.month, 'short')}</span>
                {row.live === null ? (
                  <>
                    <span />
                    <span>—</span>
                  </>
                ) : (
                  <>
                    <Bar share={row.live / top} tone="info" />
                    <span>{t('acLiveCount', { count: row.live })}</span>
                  </>
                )}
                {row.fixed !== null && (
                  <>
                    <Bar share={row.fixed / top} />
                    <span>{t('acConfirmedCount', { count: row.fixed })}</span>
                  </>
                )}
              </li>
            ))}
          </ol>
        )
      }
      case 'search': {
        const done = results(view)
        if (!done.length) return nothing(view ? 'acNothingMeasured' : 'acNoAgentData')
        const { before, after } = clickSums(done)
        const more = done.filter((m) => m.after.clicks > m.before.clicks).length
        const fewer = done.filter((m) => m.after.clicks < m.before.clicks).length
        return (
          <div className="ac-search-stats">
            <Kpi
              label={t('acClicksOnChanged')}
              value={format(locale, 'clicks', after)}
              note={t('acVsBefore', { value: format(locale, 'clicks', before) })}
              tone={after >= before ? 'good' : 'bad'}
            />
            <Kpi label={t('acPagesMore')} value={String(more)} tone={more ? 'good' : 'quiet'} />
            <Kpi label={t('acPagesFewer')} value={String(fewer)} tone={fewer ? 'bad' : 'quiet'} />
          </div>
        )
      }
      case 'before': {
        const measured = view?.measurements ?? []
        const checks = tasks.filter((task) => task.kind !== 'search' && task.after?.state === 'retained')
        // One line per task. The recheck of a measured task stands in its line.
        const rechecked = checks.filter((task) => !measured.some((m) => m.packageId === task.packageId))
        const day = (time: number) =>
          new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(time)
        const checked = (packageId: string) => {
          const task = checks.find((row) => row.packageId === packageId)
          return { label: t('acRecheck'), value: task ? t(task.state) : null }
        }
        if (!measured.length && !rechecked.length) return nothing('acNothingMeasured')
        return (
          <>
            {/* Without a chart the area above already says so and offers the way. */}
            {view?.search &&
              view.connection !== 'ready' &&
              measured.some((m) => m.state === 'measuring') && (
                <Notice
                  tone="amber"
                  title={t(view.connection === 'missing' ? 'acImpactConnect' : 'acImpactReconnect')}
                  description={t('acImpactConnectHint')}
                  action={site.canStart && <ConnectSearch view={view} />}
                />
              )}
            <p className="sub">
              {t('acWindowHint')}{' '}
              <a className="btn link" href={googleUpdates} target="_blank" rel="noreferrer">
                {t('acGoogleUpdates')}
              </a>
            </p>
            <ul className="feature-plain ac-measures">
              {measured.map((m) => {
                if (!view) return null
                const { running, ratio, state, share, values, notes, facts } = reading(
                  t,
                  locale,
                  view,
                  m,
                )
                const live = { label: t('acLiveAt'), value: displayDate(m.liveAt, locale) }
                const more = [live, ...facts, checked(m.packageId)].filter((fact) => fact.value !== null)
                return (
                  <li key={m.packageId}>
                    <div className="ac-measure-task">
                      <Button
                        variant="row"
                        className="ac-measure-title"
                        onClick={() => open(m.packageId)}
                      >
                        <strong>{title(m.packageId, m.pages[0] ?? t('acTask'))}</strong>
                        <span className="sub">
                          {[t('acLiveSince', { date: day(m.liveAt) }), ...notes].join(' · ')}
                        </span>
                      </Button>
                      {more.length > 0 && (
                        <details>
                          <summary>{t('mvOpenDetail')}</summary>
                          <dl>
                            {more.map((fact) => (
                              <div key={fact.label}>
                                <dt>{fact.label}</dt>
                                <dd>{fact.value}</dd>
                              </div>
                            ))}
                          </dl>
                        </details>
                      )}
                    </div>
                    <span className="ac-measure-bar">
                      <Bar share={share} tone={running ? 'warn' : 'good'} />
                      <span className="sub" data-tone={running ? 'warn' : 'quiet'}>
                        {state}
                      </span>
                    </span>
                    <span className="ac-measure-values">{values}</span>
                    <span
                      className="ac-measure-change"
                      data-tone={running || ratio === null ? 'quiet' : ratio >= 0 ? 'good' : 'bad'}
                    >
                      {ratio === null
                        ? ''
                        : running
                          ? t('acSoFar', { change: percent(locale, ratio) ?? '' })
                          : percent(locale, ratio)}
                    </span>
                  </li>
                )
              })}
              {rechecked.map((task) => {
                const fixed = task.state === 'fixed'
                return (
                  <li key={task.packageId}>
                    <Button
                      variant="row"
                      className="ac-measure-title"
                      onClick={() => open(task.packageId)}
                    >
                      <strong>{taskTitle(t, task).title}</strong>
                      <span className="sub">
                        {task.after?.state === 'retained' &&
                          t('acCheckedOn', { date: displayDate(task.after.checkedAt, locale) })}
                      </span>
                    </Button>
                    <span className="ac-measure-bar">
                      <Bar share={1} tone={fixed ? 'good' : 'bad'} />
                      <span className="sub">{t('acRecheck')}</span>
                    </span>
                    <span className="ac-measure-values" />
                    <span className="ac-measure-change" data-tone={fixed ? 'good' : 'bad'}>
                      {t(task.state === 'expired' ? 'expired' : task.state)}
                    </span>
                  </li>
                )
              })}
            </ul>
          </>
        )
      }
      case 'agents': {
        const rows = view?.byAgent ?? []
        if (!rows.length) return nothing(view ? 'acNothingMeasured' : 'acNoAgentData')
        const top = Math.max(1, ...rows.map((r) => Math.abs(r.clicksChange ?? 0)))
        return (
          <ul className="feature-plain ac-agent-rows">
            {rows.map((row) => (
              <li key={row.agentId}>
                <strong>{name(row.agentId)}</strong>
                <span>
                  {t('acLiveCount', { count: row.live })}{' '}
                  <span className="sub">{t('acPreviousCount', { count: row.previousLive })}</span>
                </span>
                <span className="ac-measure-bar">
                  <Bar
                    share={Math.abs(row.clicksChange ?? 0) / top}
                    tone={(row.clicksChange ?? 0) >= 0 ? 'good' : 'bad'}
                  />
                  <span className="sub">
                    {row.clicksChange === null
                      ? row.live > 0 && t('acNoClicksBefore')
                      : t('acClicksDelta', {
                          change: percent(locale, row.clicksChange / 100) ?? '',
                        })}
                  </span>
                </span>
                <span className="sub">
                  {row.cents === null
                    ? ''
                    : euro(locale, row.cents) +
                      (row.live
                        ? ' · ' +
                          t('acPerTask', { price: euro(locale, Math.round(row.cents / row.live)) })
                        : '')}
                </span>
              </li>
            ))}
          </ul>
        )
      }
      case 'terms': {
        const rows = view?.terms ?? []
        if (!rows.length) return nothing(view ? 'acNoTerms' : 'acNoAgentData')
        return (
          <div className="ac-terms">
            <Table caption={t('acNewTerms')}>
              <thead>
                <tr>
                  <th>{t('acTerm')}</th>
                  <th className="num">{t('msPosition')}</th>
                  <th className="num">{t('msClicks')}</th>
                  <th>{t('acTask')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.term + row.packageId}>
                    <td>
                      <bdi>{row.term}</bdi>{' '}
                      {row.pageOne && <span className="ac-state good">{t('acPageOne')}</span>}
                    </td>
                    <td className="num">{format(locale, 'position', row.position)}</td>
                    <td className="num">{format(locale, 'clicks', row.clicks)}</td>
                    <td>
                      <Button variant="link" onClick={() => open(row.packageId)}>
                        {title(row.packageId, t('acTask'))}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )
      }
      case 'cost': {
        if (view?.costPerFixCents == null) {
          const hidden = agents.length > 0 && agents.every((row) => row.monthUsedCents === null)
          return nothing(view && hidden ? 'acNoCosts' : 'acNoAgentData')
        }
        const rows = view.byAgent.filter((row) => row.cents !== null && row.live > 0)
        const top = Math.max(1, ...rows.map((r) => (r.cents ?? 0) / r.live))
        return (
          <div className="stack">
            <Kpi label={t('acCostPerFix')} value={euro(locale, view.costPerFixCents)} />
            <ul className="feature-plain ac-agent-rows">
              {rows.map((row) => (
                <li key={row.agentId}>
                  <strong>{name(row.agentId)}</strong>
                  <span className="sub">{t('acLiveCount', { count: row.live })}</span>
                  <Bar share={(row.cents ?? 0) / row.live / top} tone="info" />
                  <span>{euro(locale, Math.round((row.cents ?? 0) / row.live))}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      }
    }
  }
  return (
    <Panel
      className="ac-work"
      title={t('acAgentWork')}
      tools={
        <Segments
          label={t('acAgentWork')}
          value={part}
          change={choose}
          options={(Object.keys(parts) as Part[]).map((value) => ({ value, label: t(parts[value]) }))}
        />
      }
    >
      <div className="feature-pad ac-work-body">{body()}</div>
    </Panel>
  )
}

export function Impact({
  tasks,
  waiting,
}: {
  tasks: ActionPackage[]
  waiting: number | null | undefined
}) {
  const { t, site, locale } = usePage()
  const [now] = useState(Date.now)
  const query = useImpact()
  const view = query.data?.view ?? null
  const failure = useReadFailure(query.error, () => query.refetch().catch(() => undefined))
  const gap = searchGap(t, view)
  // A pending crawl also gives the tab something to show.
  const measured =
    !!waiting ||
    tasks.some((task) => task.after?.state === 'retained') ||
    !!view?.search ||
    !!view?.measurements.length ||
    !!view?.fixes.live ||
    !!view?.months.some((month) => month.live > 0)
  if (!measured)
    return (
      <EmptyState
        state={query.isPending ? 'running' : query.isError ? 'failed' : 'connect'}
        title={query.isError ? failure.title : query.isPending ? t('loading') : gap.title}
        note={query.isSuccess ? gap.note : undefined}
        {...(query.isError
          ? { action: failure.action, fine: failure.fine, reference: failure.reference }
          : {
              action: query.isSuccess && gap.connect && site.canStart && (
                <ConnectSearch view={view} primary />
              ),
            })}
        backdrop={
          <>
            <GhostKpis
              labels={[
                t('acFixedIn', { month: monthName(locale, new Date(now).toISOString().slice(0, 7)) }),
                t('acWaitingCrawl'),
                t('acClicksChanged'),
                t('acCostPerFix'),
              ]}
            />
            <GhostKpis labels={metrics.map((m) => t(metricLabel[m]))} />
            <GhostChart label={t('acBrought')} />
            <GhostChart label={t('acAgentWork')} kind="bars" short />
          </>
        }
      />
    )
  return (
    <div className="stack ac-impact" aria-busy={query.isPending || waiting === undefined || undefined}>
      <Kpis waiting={waiting ?? null} view={view} now={now} />
      <Brought query={query} tasks={tasks} />
      <Work tasks={tasks} view={view} now={now} />
    </div>
  )
}
