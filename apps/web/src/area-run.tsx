import type { AreaRunReport, AreaSchedule } from '@crawlfoundry/contracts/documents'
import { failureView, type FailureInput } from './failure-view.ts'
import { euro, supplierAmount } from './order-money.tsx'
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
export function runFacts(report: AreaRunReport, t: Translate, locale: Locale, rate?: string) {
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
      ? supplierAmount(chargedUsd, locale, rate, false, chargedCents)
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

// Its date has come, so the run begins any moment.
export const startsNow = (schedule: AreaSchedule) =>
  schedule.state === 'active' && schedule.nextAt !== null && schedule.nextAt <= Date.now()
