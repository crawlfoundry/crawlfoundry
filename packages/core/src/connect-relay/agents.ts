import type { PlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import type { ConnectAgentProfile } from '@crawlfoundry/contracts/connect'
import { AgentAnswer, type LinkCall } from '@crawlfoundry/contracts/connect-link'
import type { connectLinks } from '@crawlfoundry/database'
import { loopLimits, playbookVersion } from '../agent-loop.ts'
import { maximumRequestUsd, priceProof } from '../agent-model-catalog.ts'
import { decimal, units } from '../amount.ts'
import { agentRequest } from '../connect-agent.ts'
import { digest } from '../digest.ts'
import { modelTariff } from '../platform-catalog.ts'
import type { ChatOutcome } from '../providers/agent-models.ts'
import { channelCents } from '../wallet-purchase.ts'

type Turn = Extract<LinkCall, { action: 'agent-turn' }>
type Sale = connectLinks.SaleView
const invalid = (value: string) => !value.isWellFormed() || value.includes('\0')
export const agentPath = 'agent/turn'
export const profileHash = (profile: ConnectAgentProfile) => digest(JSON.stringify(profile))

export function agentModel(profile: ConnectAgentProfile, catalog: PlatformCatalog | null, rate: string) {
  const entry = catalog?.models.find((m) => m.model === profile.model)
  if (
    !entry?.price.route ||
    catalog?.eurPerUsd !== rate ||
    profile.playbookVersion !== playbookVersion ||
    profile.priceHash !== priceProof(entry.price).hash ||
    profile.tariff !== modelTariff('connect', rate, profile.priceHash)
  )
    return null
  return entry
}

// Hash the entire earlier conversation. Only the results of the requested tools are new.
async function follows(sale: Sale, call: Turn, previous: () => Promise<string | null>) {
  const { round, messages } = call
  if (sale.parts.length !== round - 1) return false
  if (round === 1) return messages.length === 1
  const last = sale.parts.at(-1)!
  if (last.state !== 'answered' || !last.served) return false
  const raw = await previous()
  if (!raw) return false
  const answer = AgentAnswer.parse(JSON.parse(raw))
  const calls = answer.toolCalls
  const index = messages.length - calls.length - 1
  const assistant = messages[index]
  if (
    !calls.length ||
    assistant?.role !== 'assistant' ||
    assistant.content !== answer.text ||
    JSON.stringify(assistant.toolCalls) !== JSON.stringify(calls) ||
    !calls.every(({ id }, i) => {
      const result = messages[index + i + 1]
      return result?.role === 'tool' && result.toolCallId === id
    })
  )
    return false
  const prior = { ...call, round: round - 1, messages: messages.slice(0, index) }
  return last.requestHash === digest(JSON.stringify([agentPath, prior]))
}

export async function agentLine(
  sale: Sale,
  call: Turn,
  catalog: PlatformCatalog | null,
  previous: () => Promise<string | null>,
) {
  const { eurPerUsd, agentHash, externalUsd } = sale.offer
  const model = agentModel(call.profile, catalog, eurPerUsd)
  if (!model || agentHash !== profileHash(call.profile) || !(await follows(sale, call, previous)))
    return null
  const request = agentRequest(call)
  const spent = sale.parts.reduce((sum, p) => sum + units(p.costUsd ?? p.maximumUsd), 0n)
  // Include wire framing and tool definitions, also for non-Latin input.
  const input =
    Buffer.byteLength(JSON.stringify(request)) +
    64 * (request.tools.length + request.messages.length + 1)
  let output = Math.min(loopLimits.outputTokens, model.contextTokens - input)
  const { price } = model
  function accept(result: ChatOutcome) {
    if (!result.ok || !result.usage?.costUsd) return null
    const { inputTokens, outputTokens, costUsd } = result.usage
    // Validate before truncation. All 30 rounds must fit the run's integer counters.
    if (
      invalid(result.text) ||
      result.toolCalls.some(
        ({ id, name, arguments: args }) => invalid(id) || invalid(name) || invalid(args),
      ) ||
      Math.max(inputTokens, outputTokens) > Math.floor(2_147_483_647 / 30)
    )
      return null
    const toolCalls = result.toolCalls.slice(0, loopLimits.toolCalls)
    const text = result.text.slice(0, 4000).toWellFormed()
    if (
      (!toolCalls.length && !text.trim()) ||
      new Set(toolCalls.map((c) => c.id)).size !== toolCalls.length ||
      toolCalls.some((c) => !request.tools.some((t) => t.name === c.name))
    )
      return null
    const total = decimal(spent + units(costUsd))
    const spentCents = Math.min(sale.maximumCents, channelCents('connect', total, eurPerUsd))
    const answer = { text, toolCalls, inputTokens, outputTokens, spentCents }
    return Buffer.byteLength(JSON.stringify(answer)) <= 900_000 ? answer : null
  }
  while (output >= loopLimits.minOutputTokens) {
    const maximumUsd = maximumRequestUsd(price, input, output)
    if (spent + units(maximumUsd) <= units(externalUsd))
      return {
        tags: [],
        maximumUsd,
        text: { price, request: { ...request, maxOutputTokens: output }, accept },
      }
    if (output === loopLimits.minOutputTokens) break
    output = Math.max(loopLimits.minOutputTokens, Math.floor(output / 2))
  }
  return 'budget' as const
}

export type AgentLine = Exclude<Awaited<ReturnType<typeof agentLine>>, null | 'budget'>['text']
