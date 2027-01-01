import type {
  ConnectAgentCall,
  ConnectAgentProfile,
  ConnectCall,
  RelayRequest,
} from '@crawlfoundry/contracts/connect'
import { ConnectAgentReply } from '@crawlfoundry/contracts/connect'
import { orderable, type AgentModelCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { agentModels, connect, type Database } from '@crawlfoundry/database'
import { loopLimits } from './agent-loop.ts'
import { fileHistory } from './model-round.ts'
import { fileSpecs } from './agent-catalog.ts'
import { playbook, playbookVersion } from './agent-roles.ts'
import { toolSpecs, toolsFor, type EvidenceReader } from './agent-tools.ts'
import { modelTariff, offeringRules, publishCatalog } from './platform-catalog.ts'
import {
  maximumRequestUsd,
  modelState,
  orderedPrice,
  priceProof,
  typicalRunMilliCents,
} from './agent-model-catalog.ts'
import { decimal, units } from './amount.ts'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'
import {
  estimateTokens,
  platformPrice,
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
  call.action !== 'agent-models' && call.action.startsWith('agent-')

const evidence = (kinds: ConnectAgentProfile['evidence']): EvidenceReader =>
  Object.fromEntries(kinds.map((kind) => [kind, () => Promise.reject(new Error('Not at the relay'))]))

export function agentRequest(call: Extract<ConnectAgentCall, { action: 'agent-turn' }>) {
  const { profile } = call
  const tools = toolSpecs(
    toolsFor(profile.role, {
      evidence: evidence(profile.evidence),
      knowledge: profile.knowledge,
      company: profile.company,
      direct: true,
    }),
  )
  const files = profile.files === true && profile.role === 'maker'
  if (files) tools.push(...fileSpecs)
  const messages: ChatMessage[] = [
    { role: 'system', content: playbook(profile, files) },
    ...call.messages,
  ]
  return {
    model: profile.model,
    messages: files ? fileHistory(messages, loopLimits.toolChars) : messages,
    tools,
  }
}

export type AgentRelay = (db: Database, request: RelayRequest, keyHash: string) => Promise<unknown>

// Simulations can supply a list instead of the operator's daily catalog.
export function agentRelay(
  models: ModelGateway,
  list?: () => Promise<AgentModelCatalog | null>,
): AgentRelay {
  // Selling model access needs the supplier's written consent (plan 5.4).
  // SQL refuses independently through billing.connect_agents_released().
  if (!models.simulated) throw new Error('Agent runs through Connect are not released')

  // One list for the offer and for every check, with the rules of the operator.
  async function currentSale(db: Database) {
    if (list) {
      const catalog = await list()
      if (!catalog) return null
      const eurPerUsd = models.eurPerUsd?.()
      if (!eurPerUsd) throw new Fault('unavailable')
      return { catalog, eurPerUsd, rules: offeringRules }
    }
    if (db.serviceMode === 'cloud' || db.serviceMode === 'connect-cloud')
      return db.entry(agentModels.relayCatalog)
    return null
  }
  type Sale = NonNullable<Awaited<ReturnType<typeof currentSale>>>
  const publish = ({ catalog, eurPerUsd, rules }: Sale) =>
    catalog.models.length ? publishCatalog(catalog, eurPerUsd, 'connect', rules) : null
  // Whether an order without a tariff may still name this model.
  function closed({ catalog, eurPerUsd, rules }: Sale, name: string, listed: boolean) {
    if (catalog.models.some((m) => m.model === name)) return !listed
    if (!catalog.retired.some((m) => m.model === name))
      return rules.blocked.includes(name) || catalog.held.some((m) => m.model === name)
    return !orderable(modelState(catalog, name, { rules, eurPerUsd, channel: 'connect' }))
  }

  function salePrice(sale: Sale, { model, priceHash, tariff }: ConnectAgentProfile, rate?: string) {
    if (!rate) {
      const current = publish(sale)
      const price = current?.models.find((m) => m.model === model)?.price
      if (!price || priceProof(price).hash !== priceHash) throw new Fault('forbidden')
      // Older buyers still send the digest of the complete offer.
      if (tariff !== modelTariff('connect', sale.eurPerUsd, priceHash) && tariff !== current?.tariff)
        throw new Fault('forbidden')
      return price
    }
    // agentBegin checks the exact profile accepted at open, including its tariff.
    const kept = orderedPrice(sale.catalog, { model, hash: priceHash }, Date.now())
    const { blocked, allowStorage, maximumRunCents } = sale.rules
    if (
      !kept?.price.route ||
      blocked.includes(model) ||
      (!allowStorage && kept.price.route.storage !== 'none') ||
      (maximumRunCents !== null &&
        typicalRunMilliCents(kept.price, rate, 'connect') > maximumRunCents * 1000)
    )
      throw new Fault('forbidden')
    return kept.price
  }

  async function catalogue(db: Database, profile: ConnectAgentProfile, rate?: string) {
    const { model: name, priceHash: hash, tariff, playbookVersion: version } = profile
    if (version !== playbookVersion) throw new Fault('forbidden')
    const sale = await currentSale(db)
    let price
    if (tariff) {
      if (!sale) throw new Fault('forbidden')
      price = salePrice(sale, profile, rate)
    } else {
      const listed = sale && publish(sale)?.models.some((m) => m.model === name)
      if (priceProofOfFallback(name) !== hash || (sale && closed(sale, name, !!listed)))
        throw new Fault('forbidden')
      if (sale) price = orderedPrice(sale.catalog, { model: name, hash }, Date.now())?.price
    }
    const model = models.open({ provider: platformProvider, model: name, price })
    if (
      !model ||
      priceProof(model.price).hash !== hash ||
      (!rate && sale && model.eurPerUsd !== sale.eurPerUsd)
    )
      throw new Fault('forbidden')
    return { ...model, eurPerUsd: rate ?? model.eurPerUsd }
  }

  function priceProofOfFallback(name: string) {
    const price = platformPrice(name)
    return price && priceProof(price).hash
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
    const { round, profile } = call
    const view = async () =>
      ConnectAgentReply.parse(await db.entry((tx) => connect.agentControl(tx, order, round)))
    const { reply, eurPerUsd } = await db.entry((tx) => connect.agentTurnView(tx, order, round))
    const before = ConnectAgentReply.parse(reply)
    // A repeated round only reads its first answer.
    if (before.kind !== 'agent-open' || before.turn) return before
    if (!eurPerUsd) throw new Fault('forbidden')
    const model = await catalogue(db, profile, eurPerUsd)
    const { tools, messages } = agentRequest(call)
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
          : outcome && !outcome.ok && outcome.confirmedUnbilled
            ? { state: 'failed', ...(outcome.reason === 'model_price' && { reason: outcome.reason }) }
            : { state: 'lost' },
      ),
    )
    return view()
  }

  return async (db, request, keyHash) => {
    const { call } = request
    if (call.action === 'agent-models') {
      const sale = await currentSale(db)
      return { kind: 'agent-models', catalog: sale && publish(sale) }
    }
    if (!agentCall(call)) throw new Fault('forbidden')
    const order = { request, keyHash, operation: call.operation }
    if (call.action === 'agent-turn') return turn(db, order, call)
    if (call.action === 'agent-status')
      return db.entry((tx) => connect.agentControl(tx, order, call.round))
    if (call.action === 'agent-close')
      return db.entry((tx) => connect.agentControl(tx, order, null, true))
    const { eurPerUsd } = await catalogue(db, call.profile)
    if (call.priceVersion !== 1) throw new Fault('forbidden')
    const hash = { body: digest(JSON.stringify(call)), profile: digest(JSON.stringify(call.profile)) }
    return db.entry((tx) =>
      connect.agentOpen(tx, order, call, hash, { model: call.profile.model, eurPerUsd }),
    )
  }
}
