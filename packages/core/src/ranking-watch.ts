import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Payer, WatchedSchedule, Watching } from '@crawlfoundry/contracts/agent/rankings'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  automation,
  watching,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { trackingCost, vulnerable } from './automation-runs.ts'
import { Fault } from './fault.ts'
import { moduleCommand } from './modules.ts'

// A running paid schedule measures at every run whatever is watched then. So a program that
// watches a keyword decides what the schedule spends. SQL asks for the right to do so
// (data.guard_watching). Here the new costs are held against the limit a person confirmed.

type Schedule = Awaited<ReturnType<typeof watching.schedules>>[number]
type Run = {
  schedule: Schedule
  keywords: Keyword[]
  known: ReadonlySet<Keyword['id']>
  cents: number | null
}

const centsOf = (
  s: Scope,
  { scope }: Schedule,
  keywords: Keyword[],
  known: Run['known'],
  rates?: RateCard,
) => (rates ? trackingCost(s.site, scope, keywords, known, rates).estimatedRunCents : null)
async function nextRuns(tx: Tx, s: Scope, schedules: Schedule[], rates?: RateCard) {
  const runs: Run[] = []
  for (const schedule of schedules) {
    const keywords = await automation.loadTrackingKeywordsForSchedule(tx, s.site, schedule.scope)
    const known = await vulnerable(tx, s.site, schedule.scope, keywords, rates)
    runs.push({ schedule, keywords, known, cents: centsOf(s, schedule, keywords, known, rates) })
  }
  return runs
}
// How many of the new keywords the limit still covers. More keywords never cost less.
function room(s: Scope, before: Run, after: Run, limit: number, rates: RateCard) {
  const old = new Set(before.keywords.map(({ id }) => id))
  const kept = after.keywords.filter(({ id }) => old.has(id))
  const added = after.keywords.filter(({ id }) => !old.has(id))
  let fits = 0
  let most = added.length
  while (fits < most) {
    const middle = Math.ceil((fits + most) / 2)
    const cents = centsOf(s, after.schedule, [...kept, ...added.slice(0, middle)], after.known, rates)
    if (cents !== null && cents <= limit) fits = middle
    else most = middle - 1
  }
  return fits
}
// A run beyond its limit measures nothing at all, so no program may cause one.
function within(s: Scope, before: Run, after: Run, rates?: RateCard) {
  const { name, limitCents } = after.schedule
  if (after.keywords.length <= before.keywords.length || limitCents === null) return
  if (!rates) throw new Fault('not_configured')
  if (after.cents === null) throw new Fault('unavailable')
  if (after.cents <= limitCents) return
  throw new Fault('limit_reached', {
    watching: { by: 'schedule', schedule: name, room: room(s, before, after, limitCents, rates) },
  })
}
const payer = (rates?: RateCard): Payer | null =>
  rates ? ({ selfhost: 'supplier', connect: 'connect', cloud: 'wallet' } as const)[rates.channel] : null

type Jobs = Parameters<Parameters<Database['write']>[1]>[1]
// The services of the app inside a transaction that is open already.
export const inside = (db: Database, tx: Tx, queue: Jobs): Database => ({
  ...db,
  read: (actor, run) =>
    actor.kind === 'own_agent' || actor.kind === 'chat'
      ? Promise.reject(new Fault('forbidden'))
      : run(tx),
  write: (actor, run) =>
    actor.kind === 'own_agent' || actor.kind === 'chat'
      ? Promise.reject(new Fault('forbidden'))
      : run(tx, queue),
})
// Names what a guard of watching (measurement_opening.sql) refused.
export const guarded = <T>(change: Promise<T>): Promise<T> =>
  change.catch((error: unknown) => {
    const refused = watching.refusal(error)
    if (!refused) throw error
    throw new Fault('forbidden', {
      watching:
        refused.constraint === 'watching_campaign'
          ? { by: 'campaign' }
          : { by: 'schedule', schedule: refused.detail },
    })
  })

// Runs a change of the watched keywords and tells what it means for the running schedules.
// change uses the services of the app inside this transaction, so all of it counts or nothing.
export function changeWatching<T>(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  change: (inside: Database) => Promise<T>,
): Promise<{ result: T; watching: Watching }> {
  return moduleCommand('keywords', db, actor, site, async (tx, s, queue) => {
    const schedules = await watching.schedules(tx, s)
    const rates = schedules.length ? db.keywordRates?.(s) : undefined
    const before = await nextRuns(tx, s, schedules, rates)
    const result = await guarded(change(inside(db, tx, queue)))
    const after = await nextRuns(tx, s, schedules, rates)
    const costs = after.flatMap((run, i): WatchedSchedule[] => {
      const old = before[i]
      if (!old) return []
      within(s, old, run, rates)
      return [
        {
          name: run.schedule.name,
          keywords: run.keywords.length,
          perRunCents: { before: old.cents, after: run.cents },
          limitCents: run.schedule.limitCents,
          payer: payer(rates),
        },
      ]
    })
    return { result, watching: { watched: await watching.watched(tx, s), schedules: costs } }
  })
}
