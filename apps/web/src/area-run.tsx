import { Dialog, Notice } from '@crawlfoundry/ui'
import type { AreaRunReport, AreaSchedule } from '@crawlfoundry/contracts/documents'
import { areaTime } from './area-data.ts'
import { displayDate, usePage } from './context.ts'
import { failureView, type FailureInput } from './failure-view.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { euro, unitPrice } from './order-money.tsx'
import type { Locale, Translate } from './messages.ts'

const reasons = {
  permission: 'amReasonPermission',
  rates: 'amReasonRates',
  budget: 'amReasonBudget',
  selection: 'amReasonSelection',
} as const
const families = {
  permission: 'user',
  rates: 'operator',
  budget: 'user',
  selection: 'user',
} as const satisfies Record<keyof typeof reasons, FailureInput['family']>
const states = {
  waiting: 'amRunWaiting',
  running: 'arRunning',
  ready: 'amRunReady',
  partial: 'amRunPartial',
  failed: 'amRunFailed',
  unresolved: 'amRunUnresolved',
  refused: 'amRunRefused',
} as const

export const runTitle = (report: AreaRunReport, t: Translate) => t(states[report.state])

// Why it stopped, and what it cost. Without a reported amount the cost stays open.
export function runFacts(report: AreaRunReport, t: Translate, locale: Locale) {
  const { chargedCents, chargedUsd, state } = report
  // The reason belongs to the schedule. It explains a refused run, after any other one it
  // only says why the next date is off.
  const reason = state === 'refused' ? report.reason : null
  const view = failureView({
    family: reason ? families[reason] : 'transient',
    chargedCents,
    ...(chargedUsd !== undefined && { chargedUsd }),
    // A new measurement always asks for its price first, so no retry is promised here.
    retryCents: null,
    operator: false,
    reference: report.scheduleId,
  })
  const amount =
    chargedUsd != null
      ? unitPrice(chargedUsd, locale)
      : chargedUsd === undefined && chargedCents !== null
        ? euro(chargedCents, locale)
        : null
  const cost =
    state === 'waiting' || state === 'running'
      ? null
      : view.nothingCharged
        ? t('esNothingCharged')
        : amount && t('amCharged', { amount })
  return {
    reason: reason && t(reasons[reason]),
    stopped: !reason && report.reason && t('amNextOff', { reason: t(reasons[report.reason]) }),
    cost,
    reference: view.reference,
  }
}

export function RunProblem({ report }: { report: AreaRunReport }) {
  const { t, locale } = usePage()
  const { reason, cost, reference } = runFacts(report, t, locale)
  return (
    <Notice
      tone="amber"
      title={runTitle(report, t)}
      description={[reason, cost, reference && t('fvReference', { id: reference })]
        .filter(Boolean)
        .join(' · ')}
    />
  )
}

export function useAreaRun(schedule: AreaSchedule | undefined, enabled = true) {
  const { client } = usePage()
  return useSiteQuery(
    ['area-run', schedule?.id, schedule?.version],
    (signal) => client.areaRun(schedule?.id ?? '', signal),
    enabled && Boolean(schedule),
  )
}

export function LastRunDialog({ schedule, close }: { schedule: AreaSchedule; close: () => void }) {
  const { t, locale } = usePage()
  const query = useAreaRun(schedule)
  return (
    <Dialog title={t('amLastRun')} closeLabel={t('close')} close={close} dismissible>
      <ResultPanel query={query}>
        {(report) => {
          const { reason, stopped, cost, reference } = runFacts(report, t, locale)
          const planned = report.state !== 'waiting' || schedule.state === 'active'
          const next = schedule.nextAt !== null && areaTime(schedule.nextAt, locale)
          const rows = [
            [t('arSetupTitle'), schedule.config.location],
            [t('status'), planned ? runTitle(report, t) : t('amNotMeasured')],
            [t('amReason'), reason],
            [t('arObservation'), report.at !== null && displayDate(report.at, locale)],
            [t('amCost'), cost],
            [t('amNextDate'), stopped || next],
            [t('amReference'), reference],
          ] as const
          return (
            <dl className="rk-add-facts">
              {rows.map(
                ([label, value]) =>
                  value && (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>
                        <bdi>{value}</bdi>
                      </dd>
                    </div>
                  ),
              )}
            </dl>
          )
        }}
      </ResultPanel>
    </Dialog>
  )
}
