import { setTimeout as sleep } from 'node:timers/promises'
import type { AgentRunId } from '@crawlfoundry/contracts/agents'
import type {
  ConnectAgentCall,
  ConnectAgentProfile,
  ConnectAgentReceipt,
} from '@crawlfoundry/contracts/connect'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import type { ConnectClient } from './connect.ts'
import { Fault } from './fault.ts'
import {
  connectModels,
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
  models: ModelGateway
  run(runId: AgentRunId, maximumCents: number, profile: ConnectAgentProfile): RemoteRun
  close(runId: AgentRunId): Promise<ConnectAgentReceipt | null>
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
        if (reply.kind === 'agent-unknown')
          return {
            saleId: runId,
            grantId: peer.id,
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
      } catch {
        // Retried here, later by the reconciliation pass.
      }
    }
    return null
  }

  return {
    grantId: peer.id,
    models: {
      available: () => connectModels,
      open({ model }) {
        const price = platformPrice(model)
        return (
          price && {
            // Every call of such a run goes through the order below.
            client: { chat: () => Promise.resolve({ ok: false, confirmedUnbilled: true }) },
            eurPerUsd: '1',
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

export type ConnectRunStore = {
  held(limit: number): Promise<{ runId: AgentRunId; grantId: string }[]>
  recover(runId: AgentRunId, receipt: ConnectAgentReceipt): Promise<boolean>
}
// Settles held runs from the relay's receipt. Repeating it changes nothing.
export async function reconcileConnect(store: ConnectRunStore, connect: ConnectAgents) {
  let settled = 0
  for (const { runId, grantId } of await store.held(20)) {
    if (grantId !== connect.grantId) continue
    const receipt = await connect.close(runId)
    // The relay is away. The next pass asks again.
    if (!receipt) break
    if (await store.recover(runId, receipt)) settled++
  }
  return settled
}
