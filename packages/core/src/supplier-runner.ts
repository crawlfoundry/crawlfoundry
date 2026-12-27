import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { SupplierFailure } from '@crawlfoundry/contracts/data-suppliers'
import { dataSuppliers as store, keywordDiscovery, type Database, type Tx } from '@crawlfoundry/database'
import { clientOf, LinkSecret, isLinkLogin, type Client } from './connect-relay/account.ts'
import { exportPath, exportReceipt } from './ranking-sale.ts'
import { transportFor } from './providers/provider-http.ts'
import type { SeRankingAnswer } from './providers/seranking.ts'
import { ProviderError } from './fault.ts'
import { LeaseLost } from './lease-lost.ts'
import { logError, logEvent } from './log.ts'
import type { RunnerDeps } from './keyword-discovery-runner.ts'
import { balanceBefore } from './supplier-plan.ts'
import { supplierJobs, type SupplierStep } from './supplier-jobs.ts'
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

// Once a part may have left, only collect its stored answer, even after a worker restart.
async function linkedExport(
  relay: Client,
  task: keywordDiscovery.Claimed,
  part: number,
  body: object,
  recover: boolean,
  hold: () => Promise<void>,
): Promise<SeRankingAnswer> {
  const operation = task.id
  const fetch = () => relay.part({ action: 'fetch', operation, part })
  const unread = (error: unknown) => {
    logError('supplier.relay_failed', error, { operationId: operation })
    return undefined
  }
  if (!recover) {
    const opened = await relay
      .open({
        operation,
        supplier: 'seranking',
        product: 'keywordMetrics',
        usd: '0',
        credits: z.int().positive().parse(task.plan.maximumUnits),
        priceVersion: z.int().parse(task.plan.priceVersion),
        maximumCents: task.maximumCents,
      })
      .catch(unread)
    // Without a confirmed order no part leaves.
    if (!opened) return { state: 'refused', status: 503 }
    if (opened.state === 'refused') return { state: 'refused', status: 403 }
    await hold()
  }
  const first = recover
    ? fetch()
    : relay
        .part({ action: 'send', operation, part, path: exportPath, body }, () => Promise.resolve(false))
        .catch(fetch)
  let reply = await first.catch(unread)
  for (let i = 0; reply?.state === 'pending' && i < 3; i++) {
    await hold()
    reply = await fetch().catch(unread)
  }
  // The answer may still come. The next run asks again, the last one leaves the task unresolved.
  if (!reply || reply.state === 'pending') throw new LeaseLost()
  if (reply.state === 'answered') return { state: 'answered', raw: reply.answer }
  if (reply.state === 'failed' || (reply.state === 'refused' && !recover))
    return { state: 'refused', status: 403 }
  return { state: 'lost' }
}

// Step i is request i. Never repeat a request with a stored intent.
export async function supplierPurchase(db: Database, deps: RunnerDeps, lease: Lease) {
  const { task } = lease
  const job = supplierJobs[task.kind]?.(task)
  if (!job) throw new Error('Unknown purchase of the second supplier')
  const { sale } = job.binding
  const { answerBytes } = job
  const profile = deps.profile()
  const account = profile.seranking
  const link = profile.dataforseo
  const relay =
    sale?.channel === 'connect' &&
    link?.opened &&
    isLinkLogin(link.settings.login) &&
    link.grantId === job.binding.grantId
      ? clientOf(link.password, LinkSecret.parse(JSON.parse(link.password)))
      : null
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
    evidence: { after: number | null; measured: boolean; proof?: string },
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
  if (open && sale && !relay) return finish('lost_answer', false)
  if (open && !sale) {
    const before = balanceBefore(task.progress, open.step)
    const most = job.units[open.step]
    // Without the same account nothing proves what the request cost.
    if (!account || !known || before === undefined || !most) return finish('lost_answer', false)
    return clearUp(open.step, most, before, account.apiKey)
  }
  if (sale?.channel === 'connect' ? !relay : !account || !known) return finish('unavailable', false)

  const { steps, failed } = await job.prepare(work, lease.id)
  if (open && !steps.has(open.step)) return finish('lost_answer', false)
  async function runStep(step: number, part: SupplierStep): Promise<true | void> {
    const { units, count, submit, request } = part
    if (sale && !request) return finish('revoked', false)
    if (lease.purchase.stop.aborted) throw new LeaseLost()
    const recovering = open?.step === step
    const key = account?.apiKey ?? ''
    const before = sale ? { left: 0 } : await balance(key)
    if (!before) return finish('unavailable', false)
    if (!sale && before.left < units) return finish('balance', false)
    let authorized = recovering
    let revoked = false
    let attempted = false
    const authorize = async () => {
      attempted = true
      if (authorized || !lease.purchase.leave()) return false
      const decision = await work((tx) => store.send(tx, task.id, lease.id, step, units, before.left))
      revoked = decision === 'revoked'
      authorized = decision === 'ok'
      return authorized
    }
    // For Cloud take the intent after pacing, right before opening the connection.
    const cloud = sale?.channel === 'cloud'
    if (!cloud && !recovering && !(await authorize())) {
      if (revoked) return finish('revoked', false)
      throw new LeaseLost()
    }
    const send = cloud
      ? deps.send?.seranking
        ? transportFor(authorize)(deps.send.seranking)
        : seRankingHttp(answerPatience, answerBytes, authorize)
      : http(answerBytes)
    const answer =
      relay && request
        ? await linkedExport(relay, task, step + 1, request, recovering, hold)
        : await submit(send, key)
    if (!authorized) {
      if (!attempted) return finish('unavailable', false)
      if (revoked) return finish('revoked', false)
      throw new LeaseLost()
    }
    progress.asked += count
    if (answer.state === 'lost' || (sale && answer.state === 'refused' && answer.status === 408))
      return sale ? finish('lost_answer', false) : clearUp(step, units, before.left, key)
    if (answer.state === 'refused') {
      await settle(step, 0, { after: null, measured: false })
      logEvent('warn', 'supplier.refused', { operationId: task.id, status: answer.status })
      const access = [401, 402, 403].includes(answer.status)
      return finish(access ? 'refused' : answer.status === 429 ? 'busy' : 'unavailable', false)
    }
    return saveAnswer(step, part, answer, before.left, key)
  }

  async function saveAnswer(
    step: number,
    { units, request, save }: SupplierStep,
    answer: Extract<SeRankingAnswer, { state: 'answered' }>,
    before: number,
    key: string,
  ): Promise<true | void> {
    const receipt = sale && request ? exportReceipt(request, answer.raw, sale) : null
    if (sale && (!receipt || receipt.credits > units)) return finish('lost_answer', false)
    const after = sale ? null : ((await balance(key))?.left ?? null)
    const proof = after === null ? null : seRankingReceipt(units, { before, after })
    const measured = proof?.carriedOut === true
    const used = receipt?.credits ?? (measured ? proof.units : units)
    if (measured && before - (after ?? 0) > units)
      logEvent('warn', 'supplier.price_differs', { operationId: task.id })
    let missing = 0
    const evidence = receipt
      ? { after: null, measured: true, proof: receipt.proof }
      : { after, measured }
    await settle(step, used, evidence, async (tx) => {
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
    return true
  }

  for (const [step, part] of steps) {
    if (answered.has(step)) continue
    if (!(await runStep(step, part))) return
  }
  if (failed && !progress.asked) return finish('first_failed', false)
  const complete = !progress.missing
  return finish(complete ? null : 'unavailable', complete)
}
