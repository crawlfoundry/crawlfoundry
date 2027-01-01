import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ComparisonReason } from '@crawlfoundry/contracts/content-comparison'
import { familyOf } from '@crawlfoundry/contracts/reasons'
import { contentComparison as records, type Database, type Principal } from '@crawlfoundry/database'
import { priceRefresh } from './agent-model-refresh.ts'
import { digest } from './digest.ts'
import { priceProof } from './agent-model-catalog.ts'
import { modelRate } from './agent-model-catalog-service.ts'
import { accountBinding } from './comparison-text-price.ts'
import { ComparisonPlan, ComparisonRequest, comparisonSize, type Paid } from './comparison-plan.ts'
import { comparisonAnswer, fitsComparison } from './content-comparison-topics.ts'
import { purchaseCommand } from './modules.ts'
import { modelTexts, type TextDeps } from './model-texts.ts'
import {
  platformGateway,
  platformProvider,
  usageUsd,
  type ChatOutcome,
} from './providers/agent-models.ts'
import { orderKey } from './purchases/order-key.ts'
import { units } from './amount.ts'

const ticket = z.strictObject({
  ref: z.uuid(),
  call: z.int().min(1).max(comparisonSize.groups),
  hash: z.string(),
  at: z.int(),
  sent: z.boolean(),
  first: z.boolean().optional(), // Older tickets. Only the recorded Connect confirmation permits sending.
  plan: ComparisonPlan,
  request: ComparisonRequest,
})
type Ticket = z.infer<typeof ticket>
type Permit = () => Promise<boolean>
type Delivered = { answer: string | null; usd: string | null; reason?: ComparisonReason }
const free = { answer: null, usd: '0' }
const answer = (request: Ticket['request'], outcome: ChatOutcome) =>
  outcome.ok && !outcome.toolCalls.length ? comparisonAnswer(request, outcome.text) : null
// The refusals of the chat and of a comparison share their names. Anything else stays unnamed.
export function textRefusal(outcome: ChatOutcome, personal = false) {
  if (outcome.ok) return {}
  // An empty account answers like a busy one, so the named reason comes first.
  const named = outcome.reason ?? (outcome.busy ? 'provider_busy' : undefined)
  const reason = ComparisonReason.safeParse(named).data
  // Only the owner of a personal AI account can look after it, never the operator.
  return reason && !(personal && familyOf('comparison', reason) === 'operator') ? { reason } : {}
}
const keyOf = ({ ref, call, hash }: Ticket) => ({ ref, call, hash })

// Only the first successful transition to sent permits a request.
function validRequest(task: Ticket) {
  const { request, ref, call, hash, plan } = task
  const model = 'planId' in plan ? plan.model : plan.price.model
  return (
    request.model === model &&
    digest(JSON.stringify([ref, call, request])) === hash &&
    fitsComparison(request)
  )
}

async function deliver(
  db: Database,
  task: Ticket,
  send: (permit: Permit) => Promise<Delivered | undefined>,
) {
  let sent = task.sent
  let attempted = false
  const permit = async () => {
    if (sent || attempted) return false
    attempted = true
    sent = (await db.entry((tx) => records.exchange(tx, 'send', keyOf(task)))) === true
    return sent
  }
  const result = validRequest(task) ? await send(permit) : free
  // The transport also catches database errors from authorize. Leave the ticket for the next poll.
  if (!sent && (attempted || result !== free)) return
  if (result)
    await db.entry((tx) => records.exchange(tx, 'save', { ...keyOf(task), ...result, unsent: !sent }))
}

async function relay(
  db: Database,
  deps: TextDeps,
  task: Ticket,
  plan: z.infer<typeof Paid>,
  permit: Permit,
) {
  const link = plan.connect
  if (!link || link.expiresAt <= 0 || priceProof(plan.price).hash !== plan.binding) return free
  const client = await deps.connect?.textClient(link.grantId, task.sent)
  if (!client) return task.sent ? undefined : free
  const { ref: operation, call: part } = task
  const current = async () =>
    (await db.entry((tx) => records.exchange(tx, 'current', keyOf(task)))) === true
  if (!task.sent) {
    if (!link.opened) {
      if (!(await current())) return free
      const opened = await client.open({
        operation,
        product: 'text',
        supplier: 'openrouter',
        usd: link.usd,
        maximumCents: plan.maximumCents,
        priceVersion: link.priceVersion,
      })
      if (opened.state !== 'open') return free
      if ((await db.entry((tx) => records.exchange(tx, 'opened', keyOf(task)))) !== true) return
    }
    if (!(await permit())) return
    await client.sendText(
      operation,
      'text/comparison',
      {
        model: plan.price.model,
        priceHash: plan.binding,
        request: task.request,
      },
      part,
    )
  }
  if (!(await current())) return
  const reply = await client.part({ action: 'fetch', operation, part }, current)
  if (reply.state === 'pending') return
  if (reply.state === 'failed' && reply.free && reply.reason) return { ...free, reason: reply.reason }
  if (reply.state !== 'answered') return { answer: null, usd: null }
  try {
    const raw: unknown = JSON.parse(reply.answer)
    return { answer: typeof raw === 'string' ? comparisonAnswer(task.request, raw) : null, usd: '0' }
  } catch {
    return free
  }
}

export async function processComparisonText(db: Database, deps: TextDeps, signal: AbortSignal) {
  if (signal.aborted) return
  const task = ticket.nullable().parse(await db.entry((tx) => records.exchange(tx, 'next', {})))
  if (!task) return
  const { plan } = task
  if ('planId' in plan || (task.sent && !plan.connect)) return
  await deliver(db, task, async (permit) => {
    if (plan.way === 'connect') return relay(db, deps, task, plan, permit)
    if (
      plan.connect ||
      (await modelRate(deps.hub)) !== plan.rate ||
      accountBinding(deps.hub) !== plan.binding
    )
      return free
    const gateway = platformGateway(
      () => deps.hub.profile(),
      deps.send,
      priceRefresh(db.entry, deps.send),
    )
    const { price } = plan
    const opened = gateway.open({ provider: platformProvider, model: price.model, price })
    if (!opened) return free
    const result = await opened.client.chat({ ...task.request, signal }, () =>
      signal.aborted ? Promise.resolve(false) : permit(),
    )
    const usd = result.ok
      ? result.usage && usageUsd(price, result.usage)
      : result.confirmedUnbilled
        ? '0'
        : (result.receipt?.usd ?? null)
    return {
      answer: answer(task.request, result),
      usd: usd && units(usd) <= units(plan.unitUsd) ? usd : null,
      ...textRefusal(result),
    }
  })
}

// Personal calls need a live session. Neither the queue nor a stored plan carries one.
export async function personalComparison(
  db: Database,
  deps: TextDeps,
  actor: Principal,
  site: WorkspaceId,
  run: string,
) {
  if (actor.kind !== 'session') return
  const task = await purchaseCommand('content', db, actor, site, async (tx) =>
    ticket.nullable().parse(await records.exchange(tx, 'personal', { run })),
  )
  if (!task) return
  const { plan, request, call } = task
  if (!('planId' in plan)) return
  const ref = orderKey(task.ref, call)
  const service = modelTexts(db, deps, comparisonSize)
  const current = keyOf(task)
  const order = await purchaseCommand('content', db, actor, site, async (tx, s) => {
    if (!validRequest(task)) {
      await records.exchange(tx, 'save', { ...current, ...free, unsent: true })
      return
    }
    if ((await records.exchange(tx, 'send', { ...current, personalRef: ref })) !== true) return
    return service.orderText(tx, s, actor, plan, {
      ref,
      automatic: false,
      source: 'comparison',
      rate: null,
      agreedCents: 0,
    })
  })
  if (!order) return
  let text: string | null = null
  let refused: ReturnType<typeof textRefusal> = {}
  if (order.status === 'ok' && 'planId' in order && order.planId === plan.planId) {
    const { outcome } = await service.ask(ref, order, () => ({
      ...request,
      signal: AbortSignal.timeout(90_000),
      maxOutputTokens: Math.min(2048, request.maxOutputTokens),
    }))
    text = answer(request, outcome)
    refused = textRefusal(outcome, true)
    await service.settle(ref, text ? 'ready' : 'failed', null, order)
  }
  await purchaseCommand('content', db, actor, site, (tx) =>
    records.exchange(tx, 'save', { ...current, answer: text, usd: '0', unsent: false, ...refused }),
  )
}
