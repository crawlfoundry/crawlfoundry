import { setTimeout as sleep } from 'node:timers/promises'
import type { ReadPlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import type { AgentRunId } from '@crawlfoundry/contracts/agents'
import type {
  ConnectAgentCall,
  ConnectAgentProfile,
  ConnectAgentReceipt,
} from '@crawlfoundry/contracts/connect'
import { AgentAnswer } from '@crawlfoundry/contracts/connect-link'
import { decimal, scale, units } from './amount.ts'
import type { linkClient } from './connect-relay/client.ts'
import { markupPercent } from './wallet-purchase.ts'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import type { ConnectClient } from './connect.ts'
import { logError } from './log.ts'
import { Fault } from './fault.ts'
import {
  fallbackConnectModels,
  modelTimeoutMs,
  platformPrice,
  type ChatMessage,
  type ChatOutcome,
  type ModelGateway,
} from './providers/agent-models.ts'

// The self-host side of an agent run bought through Connect. It never holds a
// balance and never repeats a model call. A lost answer is read again by its
// round, a lost close is settled later from the relay's receipt.

type Conversation = Extract<ConnectAgentCall, { action: 'agent-turn' }>['messages']
export type RemoteTurn =
  | { outcome: ChatOutcome; spentCents: number }
  | 'stopped'
  | 'budget'
  | 'model_unavailable'
  | 'model_price'
  | 'connect_unreachable'
export type RemoteRun = {
  open(): Promise<'ready' | 'connect_denied' | 'connect_refused' | 'connect_unreachable'>
  turn(
    round: number,
    messages: readonly ChatMessage[],
    renew: () => Promise<boolean>,
  ): Promise<RemoteTurn>
  // Null while the relay cannot confirm the final amount.
  close(): Promise<ConnectAgentReceipt | null>
}
export type ConnectAgents = {
  grantId: string
  files?: () => Promise<boolean>
  catalog: ReadPlatformCatalog
  models: ModelGateway
  run(
    runId: AgentRunId,
    maximumCents: number,
    profile: ConnectAgentProfile,
    terms?: { priceVersion: number; eurPerUsd: string },
  ): RemoteRun
  close(runId: AgentRunId): Promise<ConnectAgentReceipt | null>
}

// Discovery does not grant permission to start a run.
export function connectCatalog(peer: Pick<ConnectClient, 'id' | 'send'>): ReadPlatformCatalog {
  return async (grant) => {
    if (grant !== peer.id) throw new Fault('forbidden')
    try {
      const reply = await peer.send({ action: 'agent-models' })
      if (reply.kind === 'agent-models') return reply.catalog
      throw new Fault('unavailable')
    } catch (error) {
      if (error instanceof Fault && error.code === 'invalid_request') return null
      throw error
    }
  }
}

export function connectAgents(
  peer: Pick<ConnectClient, 'id' | 'send' | 'simulated' | 'priceVersion'>,
  options: { pause?: number; patience?: number } = {},
): ConnectAgents {
  // The relay refuses as well. A live pairing must not even ask.
  if (!peer.simulated) throw new Error('Agent runs through Connect are not released')
  const { pause = 1000, patience = 200 } = options

  async function ask(call: ConnectAgentCall) {
    const reply = await peer.send(call)
    if (reply.kind === 'agent-open' || reply.kind === 'agent-closed' || reply.kind === 'agent-unknown')
      return reply
    if (reply.kind === 'pending') return reply
    throw new Fault('unavailable')
  }

  async function close(runId: AgentRunId): Promise<ConnectAgentReceipt | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await sleep(pause)
      try {
        const reply = await ask({ action: 'agent-close', operation: runId })
        if (reply.kind === 'agent-closed') return reply.receipt
        // Signed by the relay: it never sold this run, so nothing was spent.
        if (reply.kind === 'agent-unknown') return denied(runId, peer.id)
      } catch {
        // Retried here, later by the reconciliation pass.
      }
    }
    return null
  }

  return {
    grantId: peer.id,
    catalog: connectCatalog(peer),
    models: {
      available: () => fallbackConnectModels,
      open({ model, price: kept, eurPerUsd }) {
        const price = kept ?? platformPrice(model)
        return (
          price && {
            // Every call of such a run goes through the order below.
            client: { chat: () => Promise.resolve({ ok: false, confirmedUnbilled: true }) },
            eurPerUsd: eurPerUsd ?? '1',
            price,
          }
        )
      },
    },
    close,
    run(runId, maximumCents, profile) {
      const operation = runId
      return {
        close: () => close(runId),
        async open() {
          const call = {
            action: 'agent-open' as const,
            operation,
            maximumCents,
            priceVersion: peer.priceVersion,
            profile,
          }
          for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt) await sleep(pause)
            try {
              // Repeating the same operation returns the same reservation.
              const reply = await ask(call)
              if (reply.kind === 'agent-open') return 'ready'
              if (reply.kind === 'agent-closed' && reply.receipt.state === 'denied')
                return 'connect_denied'
              return 'connect_refused'
            } catch (error) {
              if (error instanceof Fault && error.code === 'forbidden') return 'connect_refused'
            }
          }
          return 'connect_unreachable'
        },
        async turn(round, messages, renew) {
          const conversation = messages.filter((m) => m.role !== 'system') as Conversation
          let accepted = false
          for (let attempt = 0; attempt < patience; attempt++) {
            if (attempt) await sleep(pause)
            // Stop, pause and a lost lease apply before each request.
            if (!(await renew())) return 'stopped'
            let seen: Awaited<ReturnType<typeof ask>>
            try {
              // The first request may have been lost before it arrived. The
              // relay accepts a round once, so it can be sent again unchanged.
              seen = await ask(
                accepted
                  ? { action: 'agent-status', operation, round }
                  : { action: 'agent-turn', operation, round, profile, messages: conversation },
              )
            } catch (error) {
              if (error instanceof Fault && error.code === 'forbidden') return 'model_unavailable'
              if (attempt >= 5 && !accepted) return 'connect_unreachable'
              continue
            }
            if (seen.kind !== 'agent-open' || !seen.turn) return 'model_unavailable'
            accepted = true
            const { spentCents } = seen
            const { state, reply } = seen.turn
            if (state === 'sent') continue
            if (state === 'budget') return 'budget'
            if (state === 'failed' && seen.turn.reason === 'model_price') return seen.turn.reason
            if (state === 'failed')
              return { outcome: { ok: false, confirmedUnbilled: true }, spentCents }
            if (state === 'lost' || !reply) return 'model_unavailable'
            const { text, toolCalls, inputTokens, outputTokens } = reply
            return {
              outcome: {
                ok: true,
                text,
                toolCalls,
                usage: { inputTokens, outputTokens, costUsd: null },
              },
              spentCents,
            }
          }
          return 'connect_unreachable'
        },
      }
    },
  }
}

function denied(runId: AgentRunId, grantId: string): ConnectAgentReceipt {
  return {
    saleId: runId,
    grantId,
    operation: OrderId.parse(runId),
    fingerprint: '0'.repeat(64),
    settledAt: Date.now(),
    chargedCents: 0,
    state: 'denied',
    costUsd: '0',
    rounds: 0,
    inputTokens: 0,
    outputTokens: 0,
  }
}

type Link = Pick<ReturnType<typeof linkClient>, 'open' | 'agentTurn' | 'close' | 'part' | 'agentModels'>

// The maximum is in cents. Round down only at the last decimal place of the USD ceiling.
function agentUsd(cents: number, rate: string) {
  return decimal((BigInt(cents) * scale * scale) / (units(rate) * BigInt(100 + markupPercent.connect)))
}

export function linkedAgents(grantId: string, client: Link): ConnectAgents {
  async function close(runId: AgentRunId) {
    const result = await client.close(runId).catch(() => null)
    if (!result || result.state === 'pending') return null
    if (result.state === 'refused') return result.reason === 'unknown' ? denied(runId, grantId) : null
    const receipt = result.agent
    if (
      receipt?.grantId !== grantId ||
      receipt.operation !== String(runId) ||
      receipt.saleId !== result.saleId ||
      receipt.state !== result.state ||
      receipt.chargedCents !== result.chargedCents
    )
      return null
    return receipt
  }
  return {
    grantId,
    // Probe the strict schema before opening a sale. Older relays reject the extra field.
    files: async () => !!(await client.agentModels(undefined, true).catch(() => null)),
    catalog: async (id) => {
      if (id !== grantId) throw new Fault('forbidden')
      return client.agentModels()
    },
    models: {
      available: () => [],
      open: ({ price, eurPerUsd }) =>
        price && eurPerUsd
          ? {
              price,
              eurPerUsd,
              client: { chat: () => Promise.resolve({ ok: false, confirmedUnbilled: true }) },
            }
          : null,
    },
    // Recovery only settles delivered turns. Fetching would charge for a discarded answer.
    close,
    run(operation, maximumCents, profile, terms) {
      return {
        close: () => close(operation),
        async open() {
          if (!terms || !profile.tariff) return 'connect_refused'
          const reply = await client
            .open({
              operation,
              product: 'agent',
              supplier: 'openrouter',
              agent: profile,
              maximumCents,
              priceVersion: terms.priceVersion,
              usd: agentUsd(maximumCents, terms.eurPerUsd),
            })
            .catch(() => null)
          if (!reply) return 'connect_unreachable'
          if (reply.state === 'open') return 'ready'
          return reply.reason === 'balance' ? 'connect_denied' : 'connect_refused'
        },
        async turn(round, messages, renew) {
          const call = {
            action: 'agent-turn' as const,
            operation,
            round,
            profile,
            messages: messages.filter((m) => m.role !== 'system') as Conversation,
          }
          if (Buffer.byteLength(JSON.stringify(call)) > 990_000) return 'budget'
          if (!(await renew())) return 'stopped'
          // A lost response can never authorize a second dispatch.
          let part = await client.agentTurn(call).catch(() => null)
          const deadline = Date.now() + modelTimeoutMs + 30_000
          while (!part || part.state === 'pending') {
            if (Date.now() >= deadline) return 'connect_unreachable'
            await sleep(500)
            if (!(await renew())) return 'stopped'
            part = await client
              .part({ action: 'fetch', operation, part: round }, renew)
              .catch(() => null)
          }
          if (part.state === 'refused' && part.reason === 'budget') return 'budget'
          if (part.state === 'failed' && part.free && part.reason) return part.reason
          if (part.state !== 'answered') return 'model_unavailable'
          const { text, toolCalls, inputTokens, outputTokens, spentCents } = AgentAnswer.parse(
            JSON.parse(part.answer),
          )
          if (!(await renew())) return 'stopped'
          return {
            outcome: { ok: true, text, toolCalls, usage: { inputTokens, outputTokens, costUsd: null } },
            spentCents,
          }
        },
      }
    },
  }
}

export type ConnectRunStore = {
  held(limit: number): Promise<{ runId: AgentRunId; grantId: string }[]>
  recover(runId: AgentRunId, receipt: ConnectAgentReceipt): Promise<boolean>
}
// Settles held runs from the relay's receipt. Repeating it changes nothing.
export async function reconcileConnect(
  store: ConnectRunStore,
  connect: ConnectAgents | undefined,
  former?: (grant: string) => Promise<ConnectAgents | undefined>,
) {
  let settled = 0
  for (const { runId, grantId } of await store.held(20)) {
    try {
      const peer = grantId === connect?.grantId ? connect : await former?.(grantId)
      if (!peer || peer.grantId !== grantId) continue
      const receipt = await peer.close(runId)
      // The relay is away. The next pass asks again.
      if (!receipt) continue
      if (await store.recover(runId, receipt)) settled++
    } catch (error) {
      logError('agents.reconcile_failed', error)
    }
  }
  return settled
}
