import { ModelTextReason } from './reason-enum.ts'
import { z } from 'zod'
import { PlatformCatalog } from './agent-model-catalog.ts'
import { Market, Phrase, Statistics, normalize } from './keywords.ts'
import { OrderId } from './keyword-orders.ts'
import { DecimalAmount } from './order-money.ts'
import {
  AgentName,
  AgentRole,
  AgentType,
  EvidenceKind,
  ModelName,
  WorkType,
  agentLimits,
} from './agents.ts'

const id = z.uuid().toLowerCase()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const instant = z.int().positive()
const cents = z.int().min(1).max(500)

const version = z.int().positive().max(2147483647)
// Price version 1 belongs exclusively to the disposable test profile.
export const Challenge = z.strictObject({
  id,
  installation: id,
  keyHash: hash,
  issuedAt: instant,
  expiresAt: instant,
  service: z.enum(['keyword-metrics-test', 'keyword-metrics']),
  priceVersion: version,
})
export type Challenge = z.infer<typeof Challenge>
export const Consent = Challenge.extend({ dailyLimit: cents })
export type Consent = z.infer<typeof Consent>
const confirmed = z.literal(true)
export const ConnectAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('overview'),
    id: id.optional(),
    refreshBalance: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('begin') }),
  z.strictObject({ action: z.literal('approve'), terms: Consent, confirmed }),
  z.strictObject({ action: z.literal('activate'), terms: Consent, confirmed }),
  z.strictObject({ action: z.literal('allocate'), id, dailyLimit: cents, confirmed }),
  z.strictObject({ action: z.literal('unassign'), id, confirmed }),
  z.strictObject({ action: z.literal('rotate'), id, confirmed }),
  z.strictObject({ action: z.literal('revoke'), id, confirmed }),
  z.strictObject({ action: z.literal('balance'), id }),
])
export type ConnectAction = z.infer<typeof ConnectAction>

export const MetricsRequest = Market.pick({ language: true, market: true }).extend({
  action: z.literal('metrics'),
  operation: OrderId,
  maximumCents: cents,
  priceVersion: version,
  phrases: z
    .array(Phrase)
    .min(1)
    .max(100)
    .refine((xs) => new Set(xs.map(normalize)).size === xs.length),
})
export type MetricsRequest = z.infer<typeof MetricsRequest>

// One agent run is one order. The relay owns the system prompt and the tool
// list. A caller names a catalogue agent and sends the conversation, never a
// provider, a tool definition or a system message. This is no model API.
export const ConnectAgentProfile = z.strictObject({
  model: ModelName,
  // Names the price this run was ordered at. The relay never takes a price from
  // here, it only checks that it sells at the same one.
  priceHash: hash,
  tariff: hash.optional(),
  playbookVersion: z.string().min(1).max(100),
  role: AgentRole,
  type: AgentType,
  name: AgentName.nullable(),
  instructions: z.string().max(agentLimits.instructions),
  workTypes: z.array(WorkType).max(agentLimits.workTypes),
  evidence: z.array(EvidenceKind).max(EvidenceKind.options.length),
  knowledge: z.boolean(),
  // Company knowledge of the website. Only names tools the relay already has.
  company: z.boolean(),
  files: z.literal(true).optional(),
})
export type ConnectAgentProfile = z.infer<typeof ConnectAgentProfile>
const toolCalls = z
  .array(
    z.strictObject({
      id: z.string().min(1).max(200),
      name: z.string().max(200),
      arguments: z.string().max(200_000),
    }),
  )
  .max(32)
const content = z.string().max(200_000)
export const connectAgentBytes = 2_097_152
const AgentMessage = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('user'), content }),
  z.strictObject({ role: z.literal('assistant'), content, toolCalls }),
  z.strictObject({ role: z.literal('tool'), toolCallId: z.string().min(1).max(200), content }),
])
const agentRound = z.int().min(1).max(30)
export const ConnectAgentCall = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('agent-open'),
    operation: id,
    maximumCents: cents,
    priceVersion: version,
    profile: ConnectAgentProfile,
  }),
  z.strictObject({
    action: z.literal('agent-turn'),
    operation: id,
    round: agentRound,
    profile: ConnectAgentProfile,
    messages: z
      .array(AgentMessage)
      .min(1)
      .max(400)
      .refine((list) => list[0]?.role === 'user' && list.every((m, i) => i === 0 || m.role !== 'user')),
  }),
  z.strictObject({ action: z.literal('agent-status'), operation: id, round: agentRound }),
  z.strictObject({ action: z.literal('agent-close'), operation: id }),
])
export type ConnectAgentCall = z.infer<typeof ConnectAgentCall>
export const ConnectCall = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('redeem'), terms: Consent }),
  z.strictObject({ action: z.literal('rotate'), next: hash }),
  z.strictObject({ action: z.literal('revoke') }),
  z.strictObject({ action: z.literal('balance') }),
  z.strictObject({ action: z.literal('balance-status') }),
  z.strictObject({ action: z.literal('keyword-access') }),
  z.strictObject({ action: z.literal('agent-models') }),
  z.strictObject({ action: z.literal('status'), operation: OrderId }),
  MetricsRequest,
  ...ConnectAgentCall.options,
])
export type ConnectCall = z.infer<typeof ConnectCall>
export const RelayRequest = z.strictObject({
  grant: id,
  installation: id,
  nonce: id,
  at: instant,
  call: ConnectCall,
})
export type RelayRequest = z.infer<typeof RelayRequest>

export const ConnectProof = z.strictObject({
  saleId: id,
  grantId: id,
  operation: OrderId,
  fingerprint: hash,
  settledAt: instant,
  chargedCents: z.int().min(0).max(500),
  state: z.enum(['completed', 'denied', 'failed', 'unresolved']),
  costUsd: DecimalAmount.nullable(),
  delivered: z.int().min(0).max(100).optional(),
  supplierTask: z.guid().optional(),
})
export type ConnectProof = z.infer<typeof ConnectProof>
// A run that ends without proven model cost is not charged.
export const ConnectAgentReceipt = ConnectProof.extend({
  rounds: z.int().min(0).max(30),
  inputTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
})
export type ConnectAgentReceipt = z.infer<typeof ConnectAgentReceipt>
export const ConnectAgentReply = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('agent-unknown') }),
  z.strictObject({ kind: z.literal('agent-closed'), receipt: ConnectAgentReceipt }),
  z.strictObject({
    kind: z.literal('agent-open'),
    operation: id,
    maximumCents: cents,
    spentCents: z.int().min(0).max(500),
    spentUsd: DecimalAmount,
    closesAt: instant,
    rounds: z.int().min(0).max(30),
    turn: z
      .strictObject({
        round: agentRound,
        state: z.enum(['sent', 'ready', 'failed', 'lost', 'budget']),
        reason: ModelTextReason.optional(),
        reply: z
          .strictObject({
            text: z.string(),
            toolCalls,
            inputTokens: z.int().nonnegative(),
            outputTokens: z.int().nonnegative(),
          })
          .nullable(),
      })
      .nullable(),
  }),
])
export type ConnectAgentReply = z.infer<typeof ConnectAgentReply>
export const Values = z
  .array(Statistics.extend({ observedAt: instant.optional() }).nullable())
  .min(1)
  .max(100)
const balance = z.strictObject({ kind: z.literal('balance'), availableCents: z.int().nonnegative() })
const confirmedBalance = z.strictObject({
  checkedAt: instant,
  availableCents: z.int().nonnegative().nullable(),
})
export const ConnectReply = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('keyword-access'),
    checkedAt: instant,
    validUntil: instant.nullable(),
    offlineUntil: instant.nullable(),
  }),
  z.strictObject({ kind: z.literal('approved'), terms: Consent }),
  balance,
  confirmedBalance.extend({ kind: z.literal('balance-status') }),
  z.strictObject({ kind: z.literal('revoked') }),
  z.strictObject({ kind: z.literal('pending') }),
  z.strictObject({ kind: z.literal('settled'), receipt: ConnectProof, values: Values.nullable() }),
  z.strictObject({ kind: z.literal('agent-models'), catalog: PlatformCatalog.nullable() }),
  ...ConnectAgentReply.options,
])
export type ConnectReply = z.infer<typeof ConnectReply>
export const ConnectEnvelope = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9_-]{59}$/),
  request: RelayRequest,
})
export const SignedReply = z.strictObject({
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  reply: ConnectReply,
})
// No owner names, supplier credentials, payer identifiers from another installation
// or relay URLs. The service and data flow are fixed for this one product.
export const ConnectOverview = z.strictObject({
  kind: z.literal('overview'),
  scope: z.enum(['operator', 'allocation', 'cloud']),
  organizationId: id,
  installation: id.nullable(),
  id: id.nullable(),
  priceVersion: version.min(2),
  checkedAt: instant,
  expiresAt: instant.nullable(),
  redeemUntil: instant.nullable(),
  state: z.enum(['unselected', 'unpaired', 'issued', 'approved', 'active', 'blocked']),
  blockedBy: z
    .enum([
      'expired',
      'revoked',
      'approval',
      'window',
      'agreement',
      'allocation',
      'license',
      'daily_limit',
    ])
    .nullable(),
  steps: z.array(z.enum(['begin', 'approve', 'activate', 'allocate', 'unassign', 'balance', 'revoke'])),
  localDailyLimitCents: cents.nullable(),
  localRemainingCents: z.int().min(0).max(500).nullable(),
  cloudDailyLimitCents: cents.nullable(),
  cloudBalance: confirmedBalance.nullable(),
  service: z.literal('keyword-metrics'),
  disclosure: z.strictObject({
    recipient: z.literal('crawl-foundry-cloud'),
    supplier: z.literal('dataforseo'),
    purpose: z.literal('national-keyword-metrics'),
    supplierInputs: z.tuple([
      z.literal('phrases'),
      z.literal('market'),
      z.literal('language'),
      z.literal('taskTag'),
    ]),
    relayInputs: z.tuple([
      z.literal('pairing'),
      z.literal('operation'),
      z.literal('priceVersion'),
      z.literal('maximumCents'),
    ]),
    relayCleanupAfterHours: z.literal(24),
    financialRecords: z.literal('retained'),
    supplierTerms: z.literal('operator-review-required'),
  }),
})
export type ConnectOverview = z.infer<typeof ConnectOverview>
export const ConnectResult = z.union([
  ConnectOverview,
  Challenge,
  Consent,
  z.strictObject({ id, organizationId: id, dailyLimit: cents.nullable() }),
  z.strictObject({ revoked: z.literal(true), cloudConfirmed: z.boolean() }),
  balance,
])
export type ConnectResult = z.infer<typeof ConnectResult>
