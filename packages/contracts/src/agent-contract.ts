import { z } from 'zod'

// Models of our own agent, with the rate key of the shared price table.
// The first one is the default of the platform agent. They apply until a first model of
// the list passed its test, so none of them may store input. Opus 5.6 does for 30 days.
export const platformModels = [
  { model: 'anthropic/claude-opus-5.5', label: 'Opus 5.5', rate: 'claude-opus-5-5' },
  { model: 'anthropic/claude-sonnet-5.6', label: 'Sonnet 5.6', rate: 'claude-sonnet-5-6' },
  { model: 'anthropic/claude-haiku-5.5', label: 'Haiku 5.5', rate: 'claude-haiku-5-5' },
  // Named by settings, approvals and orders from before.
  { model: 'anthropic/claude-sonnet-5.5', label: 'Sonnet 5.5', rate: 'claude-sonnet-5-5' },
] as const

// The private operator command never carries the documents or a model credential.
const id = z.uuid().toLowerCase()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const tenant = { organization: id, workspace: id }
const operator = { email: z.email().max(254).toLowerCase(), confirmed: z.literal(true) }

export const AgentSellerScope = z.strictObject({
  id,
  epoch: id,
  ...tenant,
  approvalId: id,
  accountId: id,
  accountVersion: z.int().positive().max(2_147_483_647),
  maximumCents: z.int().positive().max(1_000_000),
  expiresAt: z.int().positive(),
  model: z.enum(platformModels.map(({ model }) => model)),
  channel: z.literal('cloud'),
  product: z.literal('maker_instruction'),
})

export const ApproveAgentSeller = z.strictObject({
  action: z.literal('approve-agent-seller'),
  ...operator,
  terms: AgentSellerScope.extend({
    sellerHash: hash,
    modelHash: hash,
    disclosureHash: hash,
  }).refine(
    ({ sellerHash, modelHash, disclosureHash }) =>
      new Set([sellerHash, modelHash, disclosureHash]).size === 3,
  ),
})

export const RevokeAgentSeller = z.strictObject({
  action: z.literal('revoke-agent-seller'),
  ...operator,
  ...tenant,
  id,
})

export const AgentSellerApproval = z.strictObject({ status: z.enum(['approved', 'same']) })
export const AgentSellerRevocation = z.strictObject({ revoked: z.boolean() })
