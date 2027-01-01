import './goals.css'
import { useMemo, useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
  Loading,
  Notice,
} from '@crawlfoundry/ui'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import type { GoalAnswer, GoalReport } from '@crawlfoundry/contracts/visitor-goals'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { withoutEarlier } from './compared-report.ts'
import { overviewAgainst } from './comparison.ts'
import { displayDate, usePage, type Search } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import type { GoalView } from './goals-client.ts'
import { GoalCourse } from './goals-course.tsx'
import { ChooseGoals, eventAdministration } from './goals-choice.tsx'
import { shownMeasures } from './goals-data.ts'
import { GoalFlow } from './goals-flow.tsx'
import { GoalLists } from './goals-lists.tsx'
import { GoalTiles } from './goals-tiles.tsx'
import { useConnect, windowOf } from './connect-visit.ts'
import { useSource } from './overview-sources.ts'
import { defaultStep, periodStep } from './period.ts'
import { sourceName } from './source-info.tsx'
import { SourceStatus } from './source-install.tsx'
import { sourcePeriods, useStoredPeriod } from './window-report.tsx'

type Head = (period: boolean) => ReactNode
const spans = { '7': 7, '30': 30, '90': 90, '180': 180, '365': 365, '480': 480 } as const

function useGoals(state: SourceState) {
  const { site, client, search } = usePage()
  const { glFrom: from, glTo: to, glChannel: channel, glUnit: interval } = search
  const span = periodStep(search.zeit) ?? defaultStep
  const view: GoalView = {
    span,
    ...(from && to && from <= to && { from, to }),
    ...(channel && { channel }),
    // Single days of a long period are only noise, and seven days are no weeks.
    ...(interval && (span === '30' || span === '90') && { interval }),
  }
  const goals = useSiteQuery(['goals', { part: 'report', ...view }], async (signal) => {
    const answer = await client.goals(view, signal)
    if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return answer
  })
  // The goals are read together with the visitors of the same period.
  const indicator = site.indicators?.traffic
  const source = state.source?.provider === 'ga4' ? state.source : undefined
  const periods = sourcePeriods(indicator, source, state.canRefresh === true)
  const last = source?.snapshot?.current.period.to
  const answer = goals.data
  const open = !answer || goals.isPlaceholderData ? undefined : missing(answer)
  const stored = useStoredPeriod(
    periods && { feature: 'monitoring', key: periods.key, span: spans[span], refresh: false },
    periods?.canRefresh === true,
    false,
    last,
    { stale: indicator?.stale === true, to: last },
    open,
  )
  return { goals, stored, span, reads: periods?.canRefresh === true }
}
// The visitors of a period may be there while its goals are not, or belong to an older choice.
const missing = ({ state, outdated }: GoalAnswer) =>
  outdated ? 'choice' : state === 'not_measured' || state === 'not_delivered' ? state : undefined

function Shape() {
  const { t } = usePage()
  return (
    <>
      <GhostKpis labels={[t('glReached'), t('glPurchases'), t('glRevenue'), t('msVisits')]} />
      <GhostChart label={t('msTrend', { metric: t('glReached') })} />
      <GhostGrid columns="1fr 1fr">
        <GhostTable label={t('glFlow')} columns={[t('glChannel'), t('msVisits')]} rows={4} />
        <GhostTable label={t('goals')} columns={[t('glGoal'), t('glCount')]} rows={4} />
      </GhostGrid>
    </>
  )
}
// No source, or one that knows no goals. It is connected right here.
function Unconnected({ state }: { state: SourceState }) {
  const { t } = usePage()
  const connect = useConnect()
  const { source, canManage } = state
  const lock = useLocked(!canManage, 'settings')
  return (
    <>
      <EmptyState
        state={canManage ? 'connect' : 'locked'}
        backdrop={<Shape />}
        title={t(source ? 'glOnlyGoogle' : 'glConnectTitle')}
        note={source ? t('glOnlyGoogleNote', { source: sourceName(t, source.provider) }) : undefined}
        ask={lock.ask}
        action={
          canManage ? (
            <Button variant="primary" icon="link" onClick={() => connect('google', { provider: 'ga4' })}>
              {t(source ? 'glSwitch' : 'gcConnect')}
            </Button>
          ) : undefined
        }
        fine={canManage ? t('esFree') : undefined}
      />
    </>
  )
}

function Stand({ report, readAt }: { report: GoalReport; readAt: number | null }) {
  const { t, locale } = usePage()
  const day = (value: string) => formatDay(value, locale)
  const { from, to } = report.section ?? report.period
  return (
    <p className="page-stand">
      <span>
        {t('glStand', { time: displayDate(readAt ?? 0, locale), from: day(from), to: day(to) })}{' '}
        {report.compare &&
          t('glCompared', { from: day(report.compare.from), to: day(report.compare.to) })}
        {report.since && t('glSince', { date: day(report.since) })}
      </span>
      {report.sells.revenue && <span>{t('glCurrency')}</span>}
      {report.withheld && <span>{t('glWithheld')}</span>}
    </p>
  )
}

function View({ state, head }: { state: SourceState; head: Head }) {
  const page = usePage()
  const { t, search, path, go } = page
  const connect = useConnect()
  const { source, canManage } = state
  const fix = source && canManage ? () => connect(...windowOf(source.provider)) : undefined
  const { goals, stored, span, reads } = useGoals(state)
  const [choosing, choose] = useState(false)
  const show = (next: Partial<Search>) => go(path, { ...search, ...next }, true)
  const plain = overviewAgainst(page) === 'none'
  const answer = useMemo(
    () => (plain && goals.data ? withoutEarlier(goals.data) : goals.data),
    [goals.data, plain],
  )
  if (goals.isError)
    return (
      <>
        {head(true)}
        <LoadProblem query={goals} />
      </>
    )
  if (answer?.state === 'not_connected' || answer?.state === 'unsupported')
    return (
      <>
        {head(false)}
        <Unconnected state={state} />
      </>
    )
  const report = answer?.report
  const manage = answer?.source?.canManage === true
  const window = choosing && (
    <ChooseGoals
      span={span}
      close={() => choose(false)}
      saved={() => {
        choose(false)
        // A failed reading shows itself (goals.isError).
        goals.refetch().catch(() => undefined)
      }}
    />
  )
  if (report && !report.goalCount)
    return (
      <>
        {head(true)}
        {stored.controls}
        {answer.outdated && stored.loading ? (
          <Loading label={t('glReading')} />
        ) : (
          <EmptyState
            state="empty"
            backdrop={<Shape />}
            title={t('glNone')}
            note={t('glNoneNote')}
            action={
              <>
                <Button variant="primary" icon="check" onClick={() => choose(true)}>
                  {t(manage ? 'glChoose' : 'glShown')}
                </Button>
                {manage && (
                  <a className="btn plain" href={eventAdministration} target="_blank" rel="noreferrer">
                    {t('glMark')}
                  </a>
                )}
              </>
            }
          />
        )}
        {window}
      </>
    )
  if (!answer || !report)
    return (
      <>
        {head(true)}
        {state.source && <SourceStatus state={state} source={state.source} fix={fix} />}
        {stored.controls}
        {!answer || stored.loading || state.source?.loading ? (
          <Loading label={t(state.source?.loading ? 'scFirst' : 'loading')} />
        ) : answer.state === 'not_delivered' ? (
          <Notice icon="warning" tone="amber" title={t('glRefused')} description={t('glRefusedNote')} />
        ) : (
          <Notice title={t(reads ? 'scWaiting' : span === '30' ? 'ovaLater' : 'ovaOtherSpan')} />
        )}
      </>
    )
  const measures = shownMeasures(report)
  const measure = measures.find((key) => key === search.glShow) ?? 'goals'
  const parts = {
    ...{ report, measure, show },
    // Unknown channels of an old address count as none.
    channel: report.channel,
  }
  return (
    <>
      {head(true)}
      {state.source && <SourceStatus state={state} source={state.source} fix={fix} />}
      {stored.controls}
      <div className="stack gl-page" aria-busy={goals.isPlaceholderData}>
        <GoalTiles
          {...parts}
          measures={measures}
          status={!answer.outdated ? undefined : stored.loading ? 'glReading' : 'glWaits'}
          manage={manage}
          choose={() => choose(true)}
        />
        <GoalCourse {...parts} />
        <GoalFlow {...parts} />
        <GoalLists {...parts} />
        <Stand report={report} readAt={answer.readAt} />
      </div>
      {window}
    </>
  )
}

export function Goals({ head }: { head: Head }) {
  const query = useSource('monitoring')
  return (
    <div className="stack">
      <ResultPanel query={query} head={head(false)}>
        {(state) => <View state={state} head={head} />}
      </ResultPanel>
    </div>
  )
}
export type GoalPart = {
  report: GoalReport
  measure: keyof GoalReport['totals']
  channel: string | null
  show: (next: Partial<Search>) => void
}
