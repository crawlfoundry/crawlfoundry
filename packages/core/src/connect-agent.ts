import type {
  ConnectAgentCall,
  ConnectAgentProfile,
  ConnectCall,
  RelayRequest,
} from '@crawlfoundry/contracts/connect'
import { ConnectAgentReply } from '@crawlfoundry/contracts/connect'
import type { AgentModelCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { connect, type Database } from '@crawlfoundry/database'
import { loopLimits } from './agent-loop.ts'
import { playbook, playbookVersion } from './agent-roles.ts'
import { toolSpecs, toolsFor, type EvidenceReader } from './agent-tools.ts'
import { maximumRequestUsd, orderedPrice, priceProof } from './agent-model-catalog.ts'
import { decimal, units } from './amount.ts'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'
import {
  estimateTokens,
  platformProvider,
  runCents,
  usageUsd,
  type ChatMessage,
  type ModelGateway,
  type RunPrice,
} from './providers/agent-models.ts'

// The relay side of an agent run bought through Connect. One run is one sale:
// open reserves its maximum once, turns call the model, close captures the
// proven cost with the markup once. The relay writes the system prompt and the
// tool list itself, so a pairing never becomes a general model API.

export const agentCall = (call: ConnectCall): call is ConnectAgentCall =>
  call.action.startsWith('agent-')

const evidence = (kinds: ConnectAgentProfile['evidence']): EvidenceReader =>
  Object.fromEntries(kinds.map((kind) => [kind, () => Promise.reject(new Error('Not at the relay'))]))

export type AgentRelay = (db: Database, request: RelayRequest, keyHash: string) => Promise<unknown>

// `list` holds the models and prices this relay sells, including those of the
// previous list. Without one only the built-in models are sold.
export function agentRelay(
  models: ModelGateway,
  list?: () => Promise<AgentModelCatalog | null>,
): AgentRelay {
  // Selling model access needs the supplier's written consent (plan 5.4).
  // SQL refuses independently through billing.connect_agents_released().
  if (!models.simulated) throw new Error('Agent runs through Connect are not released')

  // The run keeps the price it was ordered at: its hash is part of the profile,
  // which no later round can change. Any other price ends the order unpaid.
  async function catalogue({ model: name, priceHash: hash, ...profile }: ConnectAgentProfile) {
    if (profile.playbookVersion !== playbookVersion) throw new Fault('forbidden')
    const sold = await list?.()
    const kept = sold ? orderedPrice(sold, { model: name, hash }, Date.now()) : null
    const model = models.open({ provider: platformProvider, model: name, price: kept?.price })
    if (!model || priceProof(model.price).hash !== hash) throw new Fault('forbidden')
    return model
  }

  // The largest answer that the rest of the order covers.
  function ceiling(
    { price, eurPerUsd }: Awaited<ReturnType<typeof catalogue>>,
    chars: number,
    spentUsd: string,
    maximumCents: number,
  ) {
    const sale: RunPrice = { billed: true, channel: 'connect', priceVersion: 1 }
    let output = loopLimits.outputTokens
    for (;;) {
      const usd = maximumRequestUsd(price, estimateTokens(chars), output)
      const total = decimal(units(spentUsd) + units(usd))
      if (runCents(total, eurPerUsd, sale) <= maximumCents) return { usd, output }
      if (output <= loopLimits.minOutputTokens) return null
      output = Math.max(loopLimits.minOutputTokens, Math.floor(output / 2))
    }
  }

  async function turn(
    db: Database,
    order: Parameters<typeof connect.agentControl>[1],
    call: Extract<ConnectAgentCall, { action: 'agent-turn' }>,
  ) {
    const model = await catalogue(call.profile)
    const { round, profile } = call
    const view = async () =>
      ConnectAgentReply.parse(await db.entry((tx) => connect.agentControl(tx, order, round)))
    const before = await view()
    // A repeated round only reads its first answer.
    if (before.kind !== 'agent-open' || before.turn) return before
    const tools = toolSpecs(
      toolsFor(profile.role, {
        evidence: evidence(profile.evidence),
        knowledge: profile.knowledge,
        company: profile.company,
        direct: true,
      }),
    )
    const messages: ChatMessage[] = [{ role: 'system', content: playbook(profile) }, ...call.messages]
    const limit = ceiling(
      model,
      JSON.stringify(messages).length + JSON.stringify(tools).length,
      before.spentUsd,
      before.maximumCents,
    )
    if (!limit) return { ...before, turn: { round, state: 'budget' as const, reply: null } }
    const hash = { body: digest(JSON.stringify(call)), profile: digest(JSON.stringify(profile)) }
    // The intent commits before the model. Only one caller ever gets true.
    if (!(await db.entry((tx) => connect.agentBegin(tx, order, round, hash, limit.usd)))) return view()
    const authorize = async () => {
      const now = await view()
      return now.kind === 'agent-open' && now.turn?.state === 'sent'
    }
    const outcome = await model.client
      .chat({ model: profile.model, messages, tools, maxOutputTokens: limit.output }, authorize)
      .catch(() => null)
    const usage = outcome?.ok ? outcome.usage : null
    await db.entry((tx) =>
      connect.agentEnd(
        tx,
        order,
        round,
        outcome?.ok && usage
          ? {
              state: 'ready',
              usd: usageUsd(model.price, usage),
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              reply: {
                text: outcome.text,
                toolCalls: outcome.toolCalls,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
              },
            }
          : { state: outcome && !outcome.ok && outcome.confirmedUnbilled ? 'failed' : 'lost' },
      ),
    )
    return view()
  }

  return async (db, request, keyHash) => {
    const { call } = request
    if (!agentCall(call)) throw new Fault('forbidden')
    const order = { request, keyHash, operation: call.operation }
    if (call.action === 'agent-turn') return turn(db, order, call)
    if (call.action === 'agent-status')
      return db.entry((tx) => connect.agentControl(tx, order, call.round))
    if (call.action === 'agent-close')
      return db.entry((tx) => connect.agentControl(tx, order, null, true))
    const { eurPerUsd } = await catalogue(call.profile)
    if (call.priceVersion !== 1) throw new Fault('forbidden')
    const hash = { body: digest(JSON.stringify(call)), profile: digest(JSON.stringify(call.profile)) }
    return db.entry((tx) =>
      connect.agentOpen(tx, order, call, hash, { model: call.profile.model, eurPerUsd }),
    )
  }
}
