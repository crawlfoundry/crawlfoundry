import { useEffect, useState, type ReactNode } from 'react'
import { shortReference } from '@crawlfoundry/contracts/errors'
import {
  studyFailureFamily,
  type StudyHead,
  type StudyPlan,
  type StudyScope,
} from '@crawlfoundry/contracts/competitor-study'
import {
  Button,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  type EmptyStateKind,
} from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { useStudyApi } from './competitor-study-api.ts'
import {
  hasResult,
  useDelivery,
  useStudyRefresh,
  type MissingPart,
  type useStudyPlan,
} from './competitor-study-data.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ProblemReference } from './evidence.tsx'
import { failureLabel } from './failure-reasons.ts'
import { ResultPanel, useCommand } from './feature-state.tsx'

// Everything before the first result: whom to look at, what is missing, how far a run is and why
// it stopped.

// A delivery that takes longer than this no longer holds anybody up.
const patience = 10 * 60000

export function GhostStudy() {
  const { t } = usePage()
  return (
    <div className="stack">
      <GhostKpis labels={[t('cyVisitsMonth'), t('cyFourFifths'), t('cyUnfound'), t('cyMoves')]} />
      <GhostGrid columns="minmax(0, 1.9fr) minmax(0, 1fr)">
        <GhostChart label={t('cyMap')} />
        <GhostList label={t('cyBetter')} rows={6} />
      </GhostGrid>
    </div>
  )
}

export function ChooseRival({ choose, gone }: { choose: () => void; gone?: unknown }) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart)
  return (
    <EmptyState
      state={gone ? 'failed' : site.canStart ? 'start' : 'locked'}
      backdrop={<GhostStudy />}
      title={t(gone ? 'cyGone' : 'cyChooseTitle')}
      note={t(gone ? 'cyGoneText' : 'cyChooseText')}
      fine={!!gone && <ProblemReference error={gone} />}
      ask={lock.ask}
      action={
        site.canStart && (
          <Button variant="primary" icon="team" onClick={choose}>
            {t('cyChoose')}
          </Button>
        )
      }
    />
  )
}

export function useStudyStart(started: (run: StudyHead) => void) {
  const api = useStudyApi()
  const refresh = useStudyRefresh()
  const command = useCommand('competitor-study')
  return {
    command,
    start: (scope: StudyScope, repeatOf?: string) => {
      const input = { scope, requestId: crypto.randomUUID(), ...(repeatOf && { repeatOf }) }
      command.run(
        () => api.start(input),
        (run) => {
          refresh().catch(() => undefined)
          started(run)
        },
      )
    },
  }
}

// Lists that were ordered. Once they are here, the run starts a single time.
export function useOrdered(
  scope: StudyScope | undefined,
  plan: StudyPlan | undefined,
  start: (scope: StudyScope) => void,
) {
  const refresh = useStudyRefresh()
  const [order, setOrder] = useState<{ key: string; parts: MissingPart[]; at: number }>()
  const [now, tick] = useState(() => Date.now())
  const key = JSON.stringify(scope)
  const mine = order?.key === key ? order : undefined
  const missing = plan?.missing ?? []
  const delivery = useDelivery(scope, mine?.parts ?? missing, !!mine)
  const open = mine?.parts.filter((part) => missing.includes(part)) ?? []
  const fresh = !!mine && delivery.dataUpdatedAt > mine.at
  const failed = fresh && !delivery.data?.running ? delivery.data?.failed : undefined
  const running = delivery.data?.running === true
  useEffect(() => {
    // Lists that somebody ordered before this page was opened.
    if (!mine && running && missing.length) setOrder({ key, parts: missing, at: Date.now() })
  }, [mine, running, key])
  useEffect(() => {
    if (!mine) return
    const timer = window.setInterval(() => tick(Date.now()), 5000)
    return () => window.clearInterval(timer)
  }, [mine])
  useEffect(() => {
    if (!mine || !scope || !plan || open.length) return
    setOrder(undefined)
    if (!plan.active) start(scope)
  }, [mine, open.length, plan])
  return {
    waiting: !!mine && !failed,
    late: !!mine && now - mine.at > patience,
    failed,
    forget: () => setOrder(undefined),
    ordered: (parts: MissingPart[]) => {
      setOrder({ key, parts, at: Date.now() })
      refresh().catch(() => undefined)
    },
  }
}

export function StudyEntry({
  scope,
  confirmed,
  canBuy,
  plan: query,
  order,
  starter: { command, start },
  buy,
  show,
}: {
  scope: StudyScope
  // Only a confirmed competitor of the pool can be read.
  confirmed: boolean
  canBuy: boolean
  plan: ReturnType<typeof useStudyPlan>
  order: ReturnType<typeof useOrdered>
  starter: ReturnType<typeof useStudyStart>
  buy: () => void
  show: (run: StudyHead) => void
}) {
  const { t, site } = usePage()
  const may = site.canStart === true && confirmed
  const lock = useLocked(!site.canStart)
  const { host } = scope
  const begin = () => {
    order.forget()
    start(scope)
  }
  return (
    <>
      {command.problem}
      <ResultPanel query={query}>
        {(plan) => {
          const frame = { backdrop: <GhostStudy /> }
          const { planned, active } = plan
          if (!may)
            return (
              <EmptyState
                {...frame}
                state="locked"
                title={t('cyAsk', { host })}
                note={t('cyReadOnly')}
                ask={lock.ask}
              />
            )
          if (order.failed)
            return (
              <OrderFailed
                failed={order.failed}
                buy={canBuy ? buy : undefined}
                go={planned ? begin : undefined}
              />
            )
          if (order.waiting)
            return (
              <EmptyState
                {...frame}
                state="running"
                title={t('cyComing')}
                note={t(order.late ? 'cyComingLate' : 'cyComingText')}
                action={
                  order.late &&
                  planned > 0 && (
                    <Button icon="right" onClick={begin}>
                      {t('cyContinue')}
                    </Button>
                  )
                }
              />
            )
          if (active)
            return (
              <EmptyState
                {...frame}
                state="start"
                title={t('cyAsk', { host })}
                note={t('cyBusyElsewhere', { host: active.scope.host })}
                action={
                  <Button variant="primary" icon="right" onClick={() => show(active)}>
                    {t('cyShowRunning')}
                  </Button>
                }
              />
            )
          if (!planned)
            return (
              <EmptyState
                {...frame}
                state="empty"
                title={t('cyNoPagesTitle')}
                note={t(canBuy ? 'cyNoPagesText' : 'cyNoPagesLocked', { host })}
                action={
                  canBuy && (
                    <Button variant="primary" icon="download" onClick={buy}>
                      {t('cyGetData')}
                    </Button>
                  )
                }
              />
            )
          return (
            <EmptyState
              {...frame}
              state="start"
              title={t('cyAsk', { host })}
              note={t('cyPlanText', { pages: planned })}
              action={
                <span className="actions">
                  <Button
                    variant="primary"
                    icon={command.pending ? 'loading' : 'play'}
                    disabled={command.pending}
                    onClick={begin}
                  >
                    {t(command.pending ? 'cyStarting' : 'cyStart')}
                  </Button>
                  {canBuy && plan.missing.length > 0 && (
                    <Button icon="download" disabled={command.pending} onClick={buy}>
                      {t('cyGetData')}
                    </Button>
                  )}
                </span>
              }
              fine={<PlanFacts plan={plan} />}
            />
          )
        }}
      </ResultPanel>
    </>
  )
}

function PlanFacts({ plan: { sources, missing, reused } }: { plan: StudyPlan }) {
  const { t, locale } = usePage()
  const names = [...new Set(sources.map(({ kind }) => t(`cySource_${kind}`)))]
  const day = sources
    .map(({ day }) => day)
    .sort()
    .at(-1)
  const facts = [
    day && t('cyPlanSources', { names: names.join(', '), date: formatDay(day, locale) }),
    reused > 0 && t('cyPlanReuse', { count: reused }),
    missing.length > 0 &&
      t('cyPlanMissing', { names: missing.map((part) => t(`cyMissing_${part}`)).join(', ') }) + '.',
  ]
  return facts.filter(Boolean).join(' ')
}

function OrderFailed({
  failed: { reason },
  buy,
  go,
}: {
  failed: NonNullable<ReturnType<typeof useOrdered>['failed']>
  buy: (() => void) | undefined
  // Set when the pages at hand are enough to begin with.
  go: (() => void) | undefined
}) {
  const { t, data } = usePage()
  return (
    <EmptyState
      state="failed"
      backdrop={<GhostStudy />}
      title={t('cyComingFailed')}
      note={t(failureLabel(reason ?? 'unknown', false, !!data.directory?.operator))}
      action={
        <span className="actions">
          {buy && (
            <Button variant="primary" icon="refresh" onClick={buy}>
              {t('cyGetData')}
            </Button>
          )}
          {go && (
            <Button icon="right" onClick={go}>
              {t('cyContinue')}
            </Button>
          )}
        </span>
      }
    />
  )
}

export function StudyRunning({ run, earlier }: { run: StudyHead; earlier: ReactNode }) {
  const { t, site } = usePage()
  const api = useStudyApi()
  const refresh = useStudyRefresh()
  const command = useCommand('competitor-study-cancel')
  const { read, planned, skipped, state } = run
  const cancel = () =>
    command.run(
      () => api.cancel(run.id),
      () => {
        refresh().catch(() => undefined)
      },
    )
  return (
    <>
      {command.problem}
      <EmptyState
        state="running"
        backdrop={<GhostStudy />}
        title={t(state in phases ? phases[state as keyof typeof phases] : 'cyPhase_reading')}
        note={skipped > 0 ? t('cySkipped', { count: skipped }) : t('cyLeave')}
        progress={{
          done: read,
          total: Math.max(planned, 1),
          label: t('cyReadOf', { read, planned }),
        }}
        cancel={
          site.canStart &&
          state !== 'cancelling' && (
            <Button variant="link" disabled={command.pending} onClick={cancel}>
              {t('cancel')}
            </Button>
          )
        }
        fine={earlier}
      />
    </>
  )
}
const phases = {
  queued: 'cyPhase_queued',
  reading: 'cyPhase_reading',
  evaluating: 'cyPhase_evaluating',
  cancelling: 'cyPhase_cancelling',
} as const

// Reading once more only helps where the obstacle can pass.
export const passing = (reason: StudyHead['reason']) =>
  !reason || studyFailureFamily[reason] === 'transient' || reason === 'invalid_response'

// A run without a result: why, and the one step that helps.
export function StudyStopped({
  run,
  again,
  busy,
  buy,
  earlier,
}: {
  run: StudyHead
  again: (() => void) | undefined
  busy: boolean
  buy: (() => void) | undefined
  earlier: ReactNode
}) {
  const { t } = usePage()
  const { reason, state, id } = run
  const kind: EmptyStateKind = state === 'failed' ? 'failed' : 'empty'
  return (
    <EmptyState
      state={kind}
      backdrop={<GhostStudy />}
      title={t(state === 'failed' ? 'cyFailed' : 'cyCancelled')}
      note={state === 'failed' && reason ? t(`cyWhy_${reason}`) : t('cyCancelledText')}
      action={
        reason === 'no_data' && buy ? (
          <Button variant="primary" icon="download" onClick={buy}>
            {t('cyGetData')}
          </Button>
        ) : (
          again &&
          passing(reason) && (
            <Button
              variant="primary"
              icon={busy ? 'loading' : 'refresh'}
              disabled={busy}
              onClick={again}
            >
              {t('cyAgain')}
            </Button>
          )
        )
      }
      fine={earlier}
      reference={
        state === 'failed'
          ? {
              text: t('fvReference', { id: shortReference(id) }),
              value: id,
              copyLabel: t('fvCopyReference'),
            }
          : undefined
      }
    />
  )
}

export function Earlier({
  heads,
  not,
  show,
}: {
  heads: StudyHead[]
  not: string
  show: (run: StudyHead) => void
}) {
  const { t } = usePage()
  const last = heads.find((run) => hasResult(run) && run.id !== not)
  if (!last) return null
  return (
    <Button variant="link" onClick={() => show(last)}>
      {t('cyEarlier')}
    </Button>
  )
}
