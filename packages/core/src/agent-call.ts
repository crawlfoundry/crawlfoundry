import { randomUUID } from 'node:crypto'
import type { agents } from '@crawlfoundry/database'
import type { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { decimal, units } from './amount.ts'
import { channelCents } from './wallet-purchase.ts'
import { maximumRequestUsd } from './agent-model-catalog.ts'
import {
  estimateTokens,
  operatorCents,
  runCents,
  usageUsd,
  type ChatOutcome,
  type ChatRefusal,
  type ChatRequest,
  type ChatModel,
  type RunPrice,
} from './providers/agent-models.ts'

export type Lease = agents.Lease
export type AgentMeter<L = Lease> = {
  reserve(call: Omit<agents.AgentCall, 'lease'> & { lease: L }): Promise<string>
  record(lease: L, ref: string, receipt: ProviderReceipt): Promise<boolean>
  settle(ref: string, costCents: number): Promise<unknown>
}
// Raised by the store when the run's generation is no longer current.
export class StaleLease extends Error {
  constructor() {
    super('stale_lease')
  }
}

// Exact accounting of one run in cents. Reservations are synchronous, so
// concurrent calls can never hold more than the limit together.
export class RunBudget {
  readonly limit: number
  #spent: number
  #held = 0
  constructor(limit: number, spent = 0) {
    this.limit = Math.max(0, limit)
    this.#spent = Math.min(Math.max(0, spent), this.limit)
  }
  get spent() {
    return this.#spent
  }
  get remaining() {
    return this.limit - this.#spent - this.#held
  }
  reserve(cents: number) {
    if (!Number.isInteger(cents) || cents <= 0 || cents > this.remaining) return null
    this.#held += cents
    return { cents, open: true }
  }
  // Charges at most the reserved amount and frees the hold once.
  settle(hold: { cents: number; open: boolean }, actual: number) {
    if (!hold.open) return 0
    hold.open = false
    const charged = Math.min(Math.max(0, Math.ceil(actual)), hold.cents)
    this.#held -= hold.cents
    this.#spent += charged
    return charged
  }
}

// A run keeps the same model, spending limit and lease across every round.
export type RunCall<L = Lease> = {
  lease: L
  budget: RunBudget
  price: RunPrice
  meter: AgentMeter<L>
  sale?: { usd: bigint } | undefined
  model: { client: ChatModel; price: AgentModelPrice; eurPerUsd: string }
  renew(): Promise<boolean>
}
type Call<L> = RunCall<L> & {
  inputTokens?: number
  retryBusy?: boolean
  authorizeClose?: (ref: string) => Promise<boolean>
  round: number
  request: ChatRequest
  specChars: number
  minOutputTokens: number
}

// Leave room for another answer before adding file text to the conversation.
export function fitsFileRound(
  { model, price, budget }: RunCall,
  request: Omit<ChatRequest, 'maxOutputTokens'>,
  output: number,
) {
  const raw = JSON.stringify(request)
  const input =
    price.billed && price.channel === 'connect'
      ? Buffer.byteLength(raw) + 64 * (request.tools.length + request.messages.length + 1)
      : estimateTokens(raw.length)
  const usd = maximumRequestUsd(model.price, input, output)
  return runCents(usd, model.eurPerUsd, price) <= budget.remaining
}

// The largest answer the rest of the approved budget still covers.
function reserveOutput<L>({
  request,
  inputTokens,
  specChars,
  minOutputTokens,
  budget,
  price,
  model,
}: Call<L>) {
  const tokens = inputTokens ?? estimateTokens(JSON.stringify(request.messages).length + specChars)
  let output = request.maxOutputTokens
  for (;;) {
    const usd = maximumRequestUsd(model.price, tokens, output)
    const hold = budget.reserve(runCents(usd, model.eurPerUsd, price))
    if (hold) return { hold, output, operatorMaximum: operatorCents(usd, model.eurPerUsd) }
    if (output <= minOutputTokens) return null
    output = Math.max(minOutputTokens, Math.floor(output / 2))
  }
}

type Result =
  | { outcome: ChatOutcome; cost: number }
  | 'unknown'
  | 'stopped'
  | 'budget'
  | ChatRefusal
  | 'key_limit'
  | 'no_model'

function hasReceipt(outcome: ChatOutcome) {
  return (
    outcome.receipt?.hash &&
    outcome.receipt.provider === 'openrouter' &&
    outcome.receipt.usd &&
    outcome.ok &&
    outcome.usage?.costUsd === outcome.receipt.usd
  )
}

// From provider reservation until a confirmed receipt, exceptions are ambiguous.
// Never retry a call or run tools while its payment is unresolved.
export async function meteredCall<L>(call: Call<L>): Promise<Result> {
  const { budget, price, lease, meter, request, model, round } = call
  if (call.authorizeClose && request.tools.length) return 'stopped'
  if (request.model !== model.price.model) return 'no_model'
  const reservation = reserveOutput(call)
  if (!reservation) return 'budget'
  const { hold, output, operatorMaximum } = reservation
  const ref = randomUUID()
  const metered = await meter.reserve({
    lease,
    ref,
    round,
    ...(call.authorizeClose && { closing: true }),
    model: request.model,
    channel: price.billed ? price.channel : 'selfhost',
    eurPerUsd: model.eurPerUsd,
    priorCents: price.billed ? budget.spent : 0,
    maximumCents: hold.cents,
    operatorMaximum,
  })
  if (metered !== 'ok') {
    budget.settle(hold, 0)
    if (metered === 'stopped') return 'stopped'
    return metered === 'limit' ? 'key_limit' : 'no_model'
  }

  let stopped = false
  let lost = false
  const authorize = async () => {
    if (stopped) return false
    try {
      stopped = !(await (call.authorizeClose ? call.authorizeClose(ref) : call.renew()))
    } catch (error) {
      lost = error instanceof StaleLease
      stopped = true
    }
    return !stopped
  }
  try {
    const outcome = await model.client.chat(
      { ...request, maxOutputTokens: output, ...(call.sale && { verifyModel: true }) },
      authorize,
    )
    if (outcome.receipt && !(await meter.record(lease, ref, outcome.receipt))) return 'unknown'
    if (outcome.ok ? !outcome.usage : !outcome.confirmedUnbilled) return 'unknown'
    if (price.billed && (price.instruction || call.sale) && outcome.ok && !hasReceipt(outcome))
      return 'unknown'
    const usd = outcome.ok && outcome.usage ? usageUsd(model.price, outcome.usage) : null
    const actual = usd ? operatorCents(usd, model.eurPerUsd) : 0
    const charge = usd ? runCents(usd, model.eurPerUsd, price) : 0
    // A usage-only response can also exceed the estimate. Never turn either
    // overrun into an apparently exact receipt by clipping it to the hold.
    if (actual > operatorMaximum || charge > hold.cents) return 'unknown'
    if (!(await meter.settle(ref, actual))) return 'unknown'
    // Only the increase in the rounded order total consumes the wallet.
    let increment = charge
    if (call.sale && usd) {
      call.sale.usd += units(usd)
      increment = channelCents('cloud', decimal(call.sale.usd), model.eurPerUsd) - budget.spent
    }
    const cost = budget.settle(hold, increment)
    if (lost) throw new StaleLease()
    if (stopped) return 'stopped'
    if (!outcome.ok && outcome.reason && !(call.retryBusy && outcome.reason === 'provider_busy'))
      return outcome.reason
    return { outcome, cost }
  } catch (error) {
    if (error instanceof StaleLease && lost) throw error
    return 'unknown'
  }
}
