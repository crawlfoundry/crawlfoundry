import { priceRefresh } from './agent-model-refresh.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import type { LabReason, LabView, Sentence } from '@crawlfoundry/contracts/answer-lab'
import {
  answerLab as records,
  type Database,
  type LabBasis,
  type LabDelivery,
  type LabLease,
  type LabPage,
  type LabScore,
  type LabWrite,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { priceProof } from './agent-model-catalog.ts'
import { labPassages, labRequest, labSentences } from './answer-lab-answers.ts'
import { scoreLab } from './answer-lab-checks.ts'
import { labBinding, labChannel, labDigest } from './answer-lab-orders.ts'
import { labSearches, prepareLab } from './answer-lab-sources.ts'
import { labText } from './passages.ts'
import type { TextDeps } from './model-texts.ts'
import { noticeOperator } from './operator-notice.ts'
import { readPage } from './page-reading.ts'
import { platformGateway, platformProvider, type ChatOutcome } from './providers/agent-models.ts'

const active = (db: Database, lease: LabLease, signal: AbortSignal) =>
  !signal.aborted && lease.until > Date.now() && records.allowed(db, lease, false)

async function readLabPage(
  db: Database,
  lease: LabLease,
  page: LabPage,
  fetch: FetchPage,
  signal: AbortSignal,
): Promise<LabPage | LabReason> {
  const { url } = page
  if (!url) return 'no_text'
  const permit = async () => active(db, lease, signal)
  const result = await readPage({
    url,
    run: lease.id,
    organizationId: lease.org,
    workspaceId: lease.site,
    approvalId: lease.jobId,
    fetch,
    signal,
    permit,
  })
  if (!result.ok) {
    if (result.reason === 'empty') return 'no_text'
    return ['blocked', 'robots', 'opt_out'].includes(result.reason) ? 'no_access' : 'unreachable'
  }
  const { text } = result
  const stored = { ...page, text, at: Date.now(), version: digest(text) }
  if (!(await permit())) return 'no_access'
  await records.storeText(db, lease, stored)
  return stored
}

function questionOf(basis: LabBasis) {
  const { question } = basis.input
  if (!('text' in question)) throw new Fault('not_found')
  return labText(question.text)
}
async function prepare(db: Database, lease: LabLease, fetch: FetchPage, signal: AbortSignal) {
  const basis = await records.basis(db, lease)
  const question = questionOf(basis)
  const searches = labSearches(question, basis.language, basis.searches)
  const pages: LabPage[] = []
  const skipped: LabView['skipped'] = []
  const known = new Map(basis.pages.map((row) => [row.key, row]))
  if (known.size > 10 || [...known.values()].filter((row) => row.own).length > 1)
    throw new Fault('limit_reached')
  const deadline = Math.min(lease.until - 2000, Date.now() + 45_000)
  let remaining = [...known.values()].filter((page) => page.text === null).length
  for (const page of known.values()) {
    signal.throwIfAborted()
    let result: LabPage | LabReason = page
    if (page.text === null) {
      const ms = Math.floor((deadline - Date.now()) / remaining--)
      if (ms <= 0) result = 'interrupted'
      else {
        const part = AbortSignal.timeout(Math.min(ms, 15_000))
        try {
          result = await readLabPage(db, lease, page, fetch, AbortSignal.any([signal, part]))
        } catch (error) {
          if (!part.aborted || signal.aborted) throw error
          result = 'unreachable'
        }
      }
    }
    if (typeof result === 'string') skipped.push({ page: page.key, reason: result })
    else if (!labText(result.text ?? '')) skipped.push({ page: page.key, reason: 'no_text' })
    else pages.push(result)
  }
  signal.throwIfAborted()
  const rows = await prepareLab(question, searches, pages, basis.readings, skipped)
  signal.throwIfAborted()
  const prepared = { ...rows, searches }
  await records.prepared(db, lease, prepared)
}

async function calibrate(db: Database, lease: LabLease, signal: AbortSignal) {
  const scores: LabScore[] = []
  for (const item of await records.cases(db, lease)) {
    signal.throwIfAborted()
    if (!(await active(db, lease, signal))) return
    const score = await scoreLab(item, questionOf(item.basis), item.basis.language)
    if (score) scores.push(score)
    else await records.skip(db, lease, item.answer, 'no_text')
  }
  signal.throwIfAborted()
  await records.scores(db, lease, scores)
}

export async function runLabJob(
  db: Database,
  job: LabDelivery,
  fetch: FetchPage,
  signal: AbortSignal,
  last: boolean,
) {
  if (signal.aborted) return
  const lease = await records.claim(db, job)
  // Claim transfers a paid job to the server and returns no lease to the worker.
  if (!lease) return
  if (
    job.v !== 1 ||
    job.site !== lease.site ||
    job.org !== lease.org ||
    job.jobId !== lease.jobId ||
    job.id !== lease.id ||
    job.kind !== lease.kind ||
    !lease.generation ||
    lease.until <= Date.now()
  )
    return
  try {
    if (!(await active(db, lease, signal))) return await records.fail(db, lease, 'no_access')
    if (lease.kind === 'calibrate') await calibrate(db, lease, signal)
    else if (lease.kind === 'prepare') await prepare(db, lease, fetch, signal)
  } catch (error) {
    if (!last && !(error instanceof Fault)) throw error
    await records.fail(db, lease, error instanceof Fault ? 'no_text' : 'interrupted')
  }
}

async function finish(
  db: Database,
  item: LabWrite,
  reason: LabReason | null,
  sentences: Sentence[] = [],
  usd: string | null = '0',
  receiptId: string | null = null,
  confirmedUnbilled = true,
) {
  const { lease, operationId } = item
  const receipt = { operationId, usd, receiptId, confirmedUnbilled }
  for (let attempt = 1; ; attempt++) {
    try {
      return await records.finish(db, lease, { part: lease.part, reason, sentences }, receipt)
    } catch (error) {
      if (attempt === 4) throw error
      await delay(400 * attempt)
    }
  }
}

async function providerSetup(db: Database, item: LabWrite) {
  await records.fail(db, item.lease, 'provider_setup')
  await noticeOperator(db, { kind: 'answer_lab', operationId: item.operationId })
}

async function dispatch(db: Database, item: LabWrite, deps: TextDeps, signal: AbortSignal) {
  const { lease, question, searches, plan } = item
  if (
    plan.channel !== 'selfhost' ||
    labChannel(db) !== 'selfhost' ||
    lease.kind !== 'answer' ||
    lease.part < 1 ||
    lease.part > plan.count ||
    !(await active(db, lease, signal))
  )
    return records.fail(db, lease, 'no_access')
  const rows = labPassages(item.passages, plan.purpose)
  const request = labRequest(plan.model, plan.purpose, question, searches, rows, lease.part)
  await deps.hub.refresh()
  const binding = labBinding(deps.hub)
  if (!binding) return providerSetup(db, item)
  // A restart or a second instance knows the confirmed price only from the order.
  const { price } = plan
  if (
    !rows.some((row) => row.own) ||
    labDigest(plan, question, searches, rows, binding, plan.priceHash) !== plan.digest ||
    priceProof(price).hash !== plan.priceHash ||
    (price.route && price.route.storage !== 'none')
  )
    return records.fail(db, lease, 'no_access')
  const gateway = platformGateway(() => deps.hub.profile(), deps.send, priceRefresh(db.entry, deps.send))
  const opened = gateway.open({ provider: platformProvider, model: plan.model, price })
  if (!opened || opened.eurPerUsd !== plan.rate) return providerSetup(db, item)
  const stop = new AbortController()
  const bounded = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(55_000)])
  let checking = false
  const monitor = setInterval(() => {
    if (checking) return
    checking = true
    void Promise.resolve(active(db, lease, bounded))
      .then((ok) => {
        if (!ok) stop.abort()
      })
      .catch(() => stop.abort())
      .finally(() => {
        checking = false
      })
  }, 1000)
  let result: ChatOutcome
  let sent = false
  try {
    result = await opened.client.chat({ ...request, signal: bounded }, async () => {
      if (sent || bounded.aborted || lease.until <= Date.now() || labBinding(deps.hub) !== binding)
        return false
      sent = await records.allowed(db, lease, true)
      return sent && !bounded.aborted
    })
  } catch {
    return sent
      ? finish(db, item, 'unknown_receipt', [], null, null, false)
      : records.fail(db, lease, 'interrupted')
  } finally {
    clearInterval(monitor)
  }
  if (!sent) return records.fail(db, lease, 'no_access')
  if (!result.ok && result.confirmedUnbilled) {
    if (result.reason === 'model_price') return finish(db, item, result.reason)
    return finish(db, item, result.busy ? 'interrupted' : 'no_access')
  }
  const receipt = result.receipt?.hash ?? null
  const usd = result.receipt?.usd ?? (result.ok ? (result.usage?.costUsd ?? null) : null)
  if (usd === null) return finish(db, item, 'unknown_receipt', [], null, receipt, false)
  const sentences =
    result.ok && !result.toolCalls.length ? labSentences(result.text, rows, plan.purpose) : []
  return finish(db, item, sentences.length ? null : 'invalid_response', sentences, usd, receipt, false)
}

export async function processLab(db: Database, deps: TextDeps, signal: AbortSignal) {
  if (signal.aborted) return
  const item = await records.nextPart(db)
  if (item) await dispatch(db, item, deps, signal)
}
