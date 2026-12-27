import { z } from 'zod'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentId, ModelName, WakeId } from '@crawlfoundry/contracts/agents'
import { agentModels, agents, type Database, type Principal } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { moduleCommand } from './modules.ts'
import { platformOrder, publishCatalog } from './platform-catalog.ts'
import { platformPrice } from './providers/agent-models.ts'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const acceptance = z.strictObject({
  proof: hash,
  modelHash: hash,
  disclosureHash: hash,
  expiresAt: z.int().positive(),
  maximumCents: z.int().positive().max(500),
})
export const InstructionRequest = z.union([
  z.strictObject({ quote: z.literal(true) }),
  acceptance.extend({ key: z.uuid(), confirmed: z.literal(true), allowModelTransfer: z.literal(true) }),
])
export const InstructionResult = z.union([
  acceptance.extend({
    status: z.literal('quoted'),
    product: z.literal('maker_instruction'),
    channel: z.literal('cloud'),
    payer: OrganizationId,
    workspaceId: WorkspaceId,
    packageId: PackageId,
    agentId: AgentId,
    briefVersion: z.int().positive(),
    model: ModelName,
    priceVersion: z.int().positive(),
    tariff: hash.optional(),
    fetchedAt: z.int().positive().optional(),
    currency: z.literal('EUR'),
    availableCents: z.int().positive(),
    freeReuse: z.literal(0),
    markupPercent: z.literal(50),
    eurPerUsd: z.string(),
    inputUsdPer1M: z.string(),
    outputUsdPer1M: z.string(),
    fields: z.tuple([z.literal('goal'), z.literal('acceptance')]),
    rounds: z.literal(1),
    outputTokens: z.literal(1024),
  }),
  z.strictObject({ status: z.enum(['requested', 'same']), wakeId: WakeId }),
])

// No free-form content in this API. A user accepts one frozen task, rate,
// transfer disclosure and payer. Only the original mandate reaches the queue.
export async function cloudInstruction(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  request: z.infer<typeof InstructionRequest>,
) {
  if (db.serviceMode !== 'cloud' || actor.kind !== 'session') throw new Fault('forbidden')
  const parsed = InstructionRequest.parse(request)
  return moduleCommand('agents', db, actor, site, async (tx, s) => {
    const terms = await agents.instructionOffer(tx, s, task)
    if (!terms || terms.organization !== s.org || terms.workspace !== s.site || terms.task !== task)
      throw new Fault('conflict')
    const desk = await agentModels.view(tx, s.org)
    const offer = desk && publishCatalog(desk.catalog, terms.eurPerUsd, 'cloud', desk.rules)
    const kept =
      desk &&
      offer &&
      platformOrder(desk, offer, 'cloud', {
        agentId: terms.agentId,
        role: 'maker',
        policy: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model: terms.model } },
        assignment: null,
      })
    const price = desk ? kept?.price : platformPrice(terms.model)
    if (!price) throw new Fault('conflict')
    const rates = { inputUsdPer1M: price.inputUsdPer1M, outputUsdPer1M: price.outputUsdPer1M }
    const now = Date.now()
    const expiresAt = 'quote' in parsed ? Math.min(now + 300000, terms.validUntil) : parsed.expiresAt
    const { availableCents, ...binding } = terms
    const approved = { ...binding, expiresAt, ...rates, ...(kept && { price: kept }) }
    const proof = digest(JSON.stringify(['maker_instruction/v1', actor.subject, approved]))
    const { maximumCents, modelHash, disclosureHash, agentId, model, priceVersion, eurPerUsd } = terms
    if ('quote' in parsed)
      return InstructionResult.parse({
        status: 'quoted',
        product: 'maker_instruction',
        channel: 'cloud',
        payer: s.org,
        workspaceId: s.site,
        packageId: task,
        agentId,
        briefVersion: terms.brief,
        model,
        priceVersion,
        ...(kept && offer && { tariff: kept.tariff, fetchedAt: offer.fetchedAt }),
        eurPerUsd,
        ...rates,
        currency: 'EUR',
        availableCents,
        freeReuse: 0,
        markupPercent: 50,
        fields: ['goal', 'acceptance'],
        rounds: 1,
        outputTokens: 1024,
        maximumCents,
        modelHash,
        disclosureHash,
        expiresAt,
        proof,
      })
    if (
      expiresAt <= now ||
      expiresAt > now + 300000 ||
      parsed.proof !== proof ||
      parsed.maximumCents !== maximumCents ||
      parsed.modelHash !== modelHash ||
      parsed.disclosureHash !== disclosureHash
    )
      throw new Fault('conflict')
    const result = await agents.orderInstruction(tx, s, task, parsed.key, approved)
    if ((result.status !== 'requested' && result.status !== 'same') || !result.wakeId)
      throw new Fault('conflict')
    return InstructionResult.parse({ status: result.status, wakeId: result.wakeId })
  })
}
