import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { SupplierFailure } from '@crawlfoundry/contracts/data-suppliers'
import { dataSuppliers as store, keywordDiscovery, type Database, type Tx } from '@crawlfoundry/database'
import { ProviderError } from './fault.ts'
import { LeaseLost } from './lease-lost.ts'
import { logEvent } from './log.ts'
import type { RunnerDeps } from './keyword-discovery-runner.ts'
import { balanceBefore } from './supplier-plan.ts'
import { supplierJobs } from './supplier-jobs.ts'
import { seRankingBalance, seRankingHttp, seRankingReceipt } from './providers/seranking.ts'
import { untilStop, type Purchase } from './purchase-stop.ts'

// The balance can follow a request a moment later. A request without an answer counts as not
// carried out only when the balance still stands at the last of these looks.
const balanceDelays = [5000, 20000, 45000]
const answerPatience = 60000

const Steps = z.object({ steps: z.array(z.int()) })

type Outcome = Parameters<typeof keywordDiscovery.finish>[3]
type Lease = {
  id: string
  task: keywordDiscovery.Claimed
  inLease: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>
  purchase: Purchase
  close: (outcome: Outcome) => Promise<void>
}
// Issues of the engine behind the reasons people see.
const issues: Record<SupplierFailure, Outcome['issue']> = {
  unavailable: 'unavailable',
  busy: 'busy',
  refused: 'unavailable',
  balance: 'unavailable',
  lost_answer: 'busy',
  first_failed: null,
  revoked: 'unavailable',
}

// One purchase from the second supplier. Step i is request i. A step whose intent is stored never
// leaves again: the free balance of the account says what became of it.
export async function supplierPurchase(db: Database, deps: RunnerDeps, lease: Lease) {
  const { task } = lease
  const job = supplierJobs[task.kind]?.(task)
  if (!job) throw new Error('Unknown purchase of the second supplier')
  const account = deps.profile().seranking
  const known = account?.grantId === job.binding.grantId && account.version === job.binding.version
  const http = (maximumBytes?: number) =>
    deps.send?.seranking ?? seRankingHttp(answerPatience, maximumBytes)
  const work = <T>(run: (tx: Tx) => Promise<T>) => db.process(run)
  const progress = { asked: 0, delivered: task.found, missing: 0 }
  if (typeof task.progress.missing === 'number') progress.missing = task.progress.missing
  if (typeof task.progress.asked === 'number') progress.asked = task.progress.asked
  const answered = new Set(task.sends.filter((s) => s.state === 'answered').map((s) => s.step))
  // The requests with stored results. A later price asks only for the others.
  const stored = new Set(Steps.catch({ steps: [] }).parse(task.progress).steps)

  async function finish(reason: SupplierFailure | null, complete: boolean) {
    const { delivered } = progress
    await lease.close({
      state: complete ? 'completed' : delivered ? 'partial' : 'failed',
      found: delivered,
      issue: reason && issues[reason],
      progress: { ...progress, steps: [...stored], reason },
    })
  }
  const hold = () =>
    lease.inLease(async (tx) => {
      if (!(await keywordDiscovery.beat(tx, task.id, lease.id, {}, progress.delivered)))
        throw new LeaseLost()
    })
  // Undefined: the account did not answer.
  const balance = (key: string) =>
    seRankingBalance(http(), key).catch((error: unknown) => {
      logEvent('warn', 'supplier.balance_unread', {
        operationId: task.id,
        kind: error instanceof ProviderError ? error.issue : 'unavailable',
      })
      return undefined
    })
  const settle = async (
    step: number,
    units: number,
    evidence: { after: number | null; measured: boolean },
    also?: (tx: Tx) => Promise<unknown>,
  ) => {
    await work(async (tx) => {
      if (!(await store.settle(tx, task.id, lease.id, step, units, evidence))) throw new LeaseLost()
      await also?.(tx)
    })
  }
  // A request without an answer. It is never repeated, whatever the balance says.
  async function clearUp(step: number, most: number, before: number, key: string) {
    const waits = deps.receiptDelays ?? balanceDelays
    let last: number | undefined
    for (const wait of waits.length ? waits : [0]) {
      await untilStop(delay(wait), lease.purchase.stop, undefined)
      if (lease.purchase.stop.aborted) throw new LeaseLost()
      await hold()
      last = (await balance(key))?.left
      if (last !== undefined && last < before) break
    }
    if (last === undefined) {
      // Nobody knows yet. The maximum stays reserved for a day and is released then.
      logEvent('warn', 'supplier.unresolved', { operationId: task.id })
      return finish('lost_answer', false)
    }
    const { carriedOut, units } = seRankingReceipt(most, { before, after: last })
    await settle(step, units, { after: last, measured: true })
    logEvent('warn', carriedOut ? 'supplier.answer_lost' : 'supplier.not_carried_out', {
      operationId: task.id,
    })
    return finish(carriedOut ? 'lost_answer' : 'unavailable', false)
  }

  const open = task.sends.find((s) => s.state === 'sent')
  if (open) {
    const before = balanceBefore(task.progress, open.step)
    const most = job.units[open.step]
    // Without the same account nothing proves what the request cost.
    if (!account || !known || before === undefined || !most) return finish('lost_answer', false)
    return clearUp(open.step, most, before, account.apiKey)
  }
  if (!account || !known) return finish('unavailable', false)

  const { steps, failed } = await job.prepare(work, lease.id)
  for (const [step, { units, count, submit, save }] of steps) {
    if (answered.has(step)) continue
    if (lease.purchase.stop.aborted) throw new LeaseLost()
    const before = await balance(account.apiKey)
    if (!before) return finish('unavailable', false)
    if (before.left < units) return finish('balance', false)
    if (!lease.purchase.leave()) throw new LeaseLost()
    const decision = await work((tx) => store.send(tx, task.id, lease.id, step, units, before.left))
    if (decision === 'revoked') return finish('revoked', false)
    if (decision !== 'ok') throw new LeaseLost()
    progress.asked += count
    const answer = await submit(http(job.answerBytes), account.apiKey)
    if (answer.state === 'lost') return clearUp(step, units, before.left, account.apiKey)
    if (answer.state === 'refused') {
      await settle(step, 0, { after: null, measured: false })
      logEvent('warn', 'supplier.refused', { operationId: task.id, status: answer.status })
      const access = [401, 402, 403].includes(answer.status)
      return finish(access ? 'refused' : answer.status === 429 ? 'busy' : 'unavailable', false)
    }
    const after = (await balance(account.apiKey))?.left ?? null
    const proof = after === null ? null : seRankingReceipt(units, { before: before.left, after })
    // An answer without a readable price costs at most what was confirmed.
    const measured = proof?.carriedOut === true
    const used = measured ? proof.units : units
    if (measured && before.left - (after ?? 0) > units)
      logEvent('warn', 'supplier.price_differs', { operationId: task.id })
    let missing = 0
    await settle(step, used, { after, measured }, async (tx) => {
      const saved = await save(tx, lease.id, answer)
      missing = saved.missing
      progress.missing += missing
      progress.delivered = saved.delivered
      if (!missing) stored.add(step)
      if (
        !(await keywordDiscovery.beat(
          tx,
          task.id,
          lease.id,
          { ...progress, steps: [...stored] },
          progress.delivered,
        ))
      )
        throw new LeaseLost()
    })
    if (missing) {
      logEvent('warn', 'supplier.unreadable', { operationId: task.id, count: missing })
    }
  }
  if (failed && !progress.asked) return finish('first_failed', false)
  const complete = !progress.missing
  return finish(complete ? null : 'unavailable', complete)
}
