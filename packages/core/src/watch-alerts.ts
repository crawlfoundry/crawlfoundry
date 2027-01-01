import type { NotificationThreshold } from '@crawlfoundry/contracts/automation'
import { type automation, measurementAlerts, type Tx, watch } from '@crawlfoundry/database'
import { evaluateAlert, type AlertDetail } from './automation-alerts.ts'
import { type MeasurementHit, measurementMeasures } from './measurement-alerts.ts'
import {
  clicksDropped,
  type DropSignal,
  measurementStopped,
  type OutageSignal,
  visitsDropped,
} from './measurement-signals.ts'

// The limits beside automation-alerts.ts that need more than the run itself: AI answers, chosen
// pages, and what a schedule of the kind watch finds stored. Facts are only read for a rule that asks.
type Metric = NotificationThreshold['metric']
type Hit = Omit<AlertDetail, 'metric' | 'threshold'>
// going: a state that lasts and is reported once. unknown keeps what was known before.
type Finding = { hit: Hit | null; going?: boolean | undefined }

// Answers are counted shortly after a run. Later than this the rest is reported without them.
const patience = 1_800_000
const day = (value: string) => Date.parse(value)

const plain = (found: MeasurementHit | null): Hit | null => {
  if (!found) return null
  const { pages, ...rest } = found
  return { ...rest, ...(pages && { pages: pages.map((path) => ({ path })) }) }
}
const drop = (signal: DropSignal): Finding =>
  signal.state === 'unknown'
    ? { hit: null, going: undefined }
    : {
        hit:
          signal.state === 'raised'
            ? { at: day(signal.from), before: signal.before, now: signal.now, until: day(signal.to) }
            : null,
        going: signal.state === 'raised',
      }
function outage(found: watch.WatchFacts, now: number, days: number): Finding {
  // Longer than four weeks no source keeps enough days to compare.
  const limit = { days: Math.min(28, Math.max(1, Math.round(days))) }
  const signals: [NonNullable<AlertDetail['source']>, OutageSignal][] = [
    ['search', measurementStopped({ googleSearch: found.googleSearch }, now, limit)],
    ['visits', measurementStopped({ monitoring: found.monitoring }, now, limit)],
  ]
  for (const [source, signal] of signals)
    if (signal.state === 'raised')
      return { hit: { at: day(signal.since), source, cause: signal.cause }, going: true }
  return { hit: null, going: signals.some(([, { state }]) => state === 'quiet') ? false : undefined }
}
// The measurement that lost most, when several ended since the date before.
async function local(
  tx: Tx,
  { local: runs }: watch.WatchFacts,
  metric: 'local_found_drop' | 'local_top3_drop',
  limit: number,
): Promise<Finding> {
  const hits = []
  for (const run of runs) {
    const hit = measurementMeasures[metric](await measurementAlerts.local(tx, run), limit)
    if (hit) hits.push(hit)
  }
  const lost = ({ before = 0, now = 0 }: MeasurementHit) => before - now
  return { hit: plain(hits.sort((a, b) => lost(b) - lost(a))[0] ?? null) }
}
function waiting({ tasks }: watch.WatchFacts, limit: number): Finding {
  // The newest comes first.
  const [last] = tasks
  if (!last || tasks.length < limit) return { hit: null }
  const shown = tasks.slice(0, 3).map(({ kind, number }) => ({ kind, number }))
  return { hit: { at: last.at, count: tasks.length, tasks: shown } }
}

// Every limit the run crossed, with the rule that set it. Null: the answers of the run are still
// being counted, so ask again.
export async function crossedLimits(tx: Tx, facts: automation.AlertFacts, nowMs: number) {
  const { runId, toolKind, finishedAt } = facts
  const limits = facts.rules.flatMap(({ id, event, threshold }) =>
    event === 'threshold_reached' && threshold ? [{ id, ...threshold }] : [],
  )
  const wants = (...metrics: Metric[]) => limits.some(({ metric }) => metrics.includes(metric))
  const completed = facts.status === 'completed'
  const visibility =
    completed && !facts.stale && wants('mentions_drop', 'voice_drop', 'citations_lost')
      ? await measurementAlerts.visibility(tx, runId)
      : null
  if (visibility?.waiting && nowMs - (finishedAt ?? 0) < patience) return null
  const targets =
    completed && !facts.stale && wants('target_changed')
      ? await measurementAlerts.targets(tx, runId)
      : null
  const seen = completed && toolKind === 'watch' ? await watch.facts(tx, runId) : null

  async function find(metric: Metric, value: number): Promise<Finding> {
    switch (metric) {
      case 'mentions_drop':
      case 'voice_drop':
      case 'citations_lost':
        return { hit: plain(measurementMeasures[metric](visibility, value)) }
      case 'top10_lost':
        return { hit: plain(measurementMeasures[metric](facts.rankings, value)) }
      case 'target_changed':
        return { hit: plain(measurementMeasures[metric](targets, value)) }
      case 'clicks_drop':
        return seen ? drop(clicksDropped(seen.googleSearch, { percent: value })) : { hit: null }
      case 'visits_drop':
        return seen ? drop(visitsDropped(seen.monitoring, { percent: value })) : { hit: null }
      case 'measurement_stopped':
        return seen ? outage(seen, finishedAt ?? nowMs, value) : { hit: null }
      case 'local_found_drop':
      case 'local_top3_drop':
        return seen ? local(tx, seen, metric, value) : { hit: null }
      case 'tasks_waiting':
        return seen ? waiting(seen, value) : { hit: null }
      case 'budget_below_pct':
      case 'errors_min':
      case 'index_dropped':
      case 'links_lost':
      case 'links_gained':
      case 'rank_drop':
      case 'score_drop':
      case 'visibility_drop':
        return { hit: evaluateAlert(facts, { metric, value }) }
    }
  }

  const crossed: { rule: string; alert: AlertDetail }[] = []
  const raised: string[] = []
  for (const { id, metric, value } of limits) {
    const { hit, going } = await find(metric, value)
    // A changed limit is a new question.
    const mark = `${id}:${value}`
    const known = seen?.raised.includes(mark) ?? false
    if (going ?? (known && !hit)) raised.push(mark)
    if (hit && !(going && known)) crossed.push({ rule: id, alert: { ...hit, metric, threshold: value } })
  }
  if (seen) await watch.note(tx, runId, raised)
  return crossed
}
