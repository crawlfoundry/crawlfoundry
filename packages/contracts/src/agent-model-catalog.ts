import { z } from 'zod'
import { OrganizationId } from './access.ts'
import { AgentId, AgentRole, ModelName, ModelPolicy } from './agents.ts'
import { DecimalAmount } from './order-money.ts'

// Models an organization may choose for its agents. The installation keeps one
// list for everyone. Only the selection belongs to an organization.

const at = z.int().positive()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const tokens = z.int().positive().max(100_000_000)

export const ModelTier = z.enum(['strong', 'balanced', 'cheap'])
export type ModelTier = z.infer<typeof ModelTier>

// Per one million tokens, exact and in USD.
const Rates = z.strictObject({
  inputUsdPer1M: DecimalAmount,
  outputUsdPer1M: DecimalAmount,
  cacheReadUsdPer1M: DecimalAmount,
  cacheWriteUsdPer1M: DecimalAmount,
})
export type ModelRates = z.infer<typeof Rates>
// none: operators keep nothing. abuse: they may keep input only to prevent abuse.
// kept: they keep it for some days. None of them trains on it.
export const StorageKind = z.enum(['none', 'abuse', 'kept'])
export type StorageKind = z.infer<typeof StorageKind>
export const ModelStorage = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('abuse') }),
  z.strictObject({ kind: z.literal('kept'), days: z.int().positive().max(3650) }),
])
export type ModelStorage = z.infer<typeof ModelStorage>
// The operators a request may reach. Part of the order, like the price.
const Route = z.strictObject({
  storage: StorageKind,
  operators: z.array(z.string().min(1).max(100)).min(1).max(12),
})
// The price a run is ordered at. It is stored with the run and never looked up
// again. Steps apply to a whole request from that many input tokens on.
export const AgentModelPrice = Rates.extend({
  version: z.literal(1),
  model: ModelName,
  // The exact release behind the name is part of the price.
  release: ModelName,
  // Null only for the built-in models of an installation without a list.
  route: Route.nullable(),
  steps: z
    .array(Rates.extend({ fromTokens: tokens }))
    .max(10)
    .refine((steps) => steps.every((step, i) => !i || step.fromTokens > steps[i - 1]!.fromTokens)),
})
export type AgentModelPrice = z.infer<typeof AgentModelPrice>

export const ModelRegion = z.string().regex(/^[A-Z]{2}$/)
export const CatalogModel = z.strictObject({
  model: ModelName,
  release: ModelName,
  name: z.string().min(1).max(100),
  maker: z.string().min(1).max(60),
  series: z.string().min(1).max(120),
  tier: ModelTier,
  // Independent 0-100 index of the public list. It orders, it is never shown.
  score: z.number().min(0).max(100),
  contextTokens: tokens,
  createdAt: at,
  price: AgentModelPrice,
  storage: ModelStorage,
  // Operators behind that price, with the country of their seat.
  hosts: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(80),
        country: ModelRegion.nullable(),
        sites: z.array(ModelRegion).max(50),
      }),
    )
    .min(1)
    .max(100),
})
export type CatalogModel = z.infer<typeof CatalogModel>

// Why a model somebody may still use is no longer offered.
export const RetiredModel = z.strictObject({
  model: ModelName,
  name: z.string().min(1).max(100),
  maker: z.string().min(1).max(60),
  // Superseded models still run. Withdrawn ones cannot start again.
  state: z.enum(['superseded', 'withdrawn']),
  successor: ModelName.nullable(),
  // The last price. A superseded model stays orderable at it.
  entry: CatalogModel,
})
export type RetiredModel = z.infer<typeof RetiredModel>

// A sudden rise blocks new orders until the operator confirms it or it stays.
// `price` is the last accepted one.
export const HeldPrice = z.strictObject({ model: ModelName, price: AgentModelPrice, since: at })
export type HeldPrice = z.infer<typeof HeldPrice>

// A price that was on offer until the list changed. An order placed at it just
// before stays valid for a while.
export const EarlierPrice = z.strictObject({ price: AgentModelPrice, until: at })
export type EarlierPrice = z.infer<typeof EarlierPrice>

export const AgentModelCatalog = z.strictObject({
  version: z.literal(1),
  fetchedAt: at,
  models: z.array(CatalogModel).max(100),
  retired: z.array(RetiredModel).max(300),
  held: z.array(HeldPrice).max(100),
  earlier: z.array(EarlierPrice).max(1000),
})
export type AgentModelCatalog = z.infer<typeof AgentModelCatalog>

const familiar = new Set(['anthropic', 'openai', 'google', 'deepseek', 'mistralai'])
export const familiarModel = (model: string) => familiar.has(model.split('/')[0]!)

// Set by the operator of the installation.
export const ModelRules = z.strictObject({
  byRole: z.partialRecord(AgentRole, ModelName).optional(),
  revision: z.int().nonnegative(),
  blocked: z.array(ModelName).max(200),
  // Whether organizations may choose models whose operators store input.
  allowStorage: z.boolean(),
  // Highest customer price of a typical run. Null means no ceiling.
  maximumRunCents: z.int().positive().max(100_000).nullable(),
})
export type ModelRules = z.infer<typeof ModelRules>
export const SetModelRules = ModelRules
export type SetModelRules = z.infer<typeof SetModelRules>

export const selectionLimit = 20
const picks = z
  .array(ModelName)
  .min(1)
  .max(selectionLimit)
  .refine((models) => new Set(models).size === models.length)
// Automatic uses familiar makers without storage. A selection narrows them down.
// `stored` names the models somebody chose although their operators store input. An agent
// needs one of them as its fixed model, because automatic never takes any.
export const ModelSelection = z.discriminatedUnion('policy', [
  z.strictObject({ policy: z.literal('auto'), stored: picks.optional() }),
  z.strictObject({ policy: z.literal('chosen'), models: picks, stored: picks.optional() }),
])
export type ModelSelection = z.infer<typeof ModelSelection>
export const SetModelSelection = z.strictObject({
  selection: ModelSelection,
  revision: z.int().nonnegative(),
  // Agents that change together with the selection, at their current revision.
  agents: z
    .array(z.strictObject({ agentId: AgentId, revision: z.int().positive(), model: ModelPolicy }))
    .max(200)
    .default([]),
})
export type SetModelSelection = z.infer<typeof SetModelSelection>

// superseded: works, a better one is proposed. The others cannot start a run.
// storage_changed: it was chosen without storage and now stores input.
export const ModelState = z.enum([
  'offered',
  'superseded',
  'price_changed',
  'storage_changed',
  'blocked',
  'too_expensive',
  'withdrawn',
])
export type ModelState = z.infer<typeof ModelState>
export const orderable = (state: ModelState) => state === 'offered' || state === 'superseded'

export const ModelOption = z.strictObject({
  model: ModelName,
  name: z.string().min(1).max(100),
  maker: z.string().min(1).max(60),
  tier: ModelTier,
  state: ModelState,
  successor: ModelName.nullable(),
  storage: ModelStorage,
  operators: z.array(z.string().min(1).max(80)).max(100).optional(),
  // Estimated customer price of a typical run, in thousandths of a cent, so
  // very cheap models do not all look the same. Never a binding maximum.
  typicalRunMilliCents: z.int().nonnegative(),
  // Where requests are processed when every operator says so, otherwise only
  // the countries the operators are based in. Unknown ones leave a gap.
  place: z.strictObject({
    kind: z.enum(['processing', 'seat']),
    countries: z.array(ModelRegion).max(100),
    complete: z.boolean(),
  }),
})
export type ModelOption = z.infer<typeof ModelOption>
export const AgentModelsView = z.strictObject({
  organizationId: OrganizationId,
  canManage: z.boolean(),
  revision: z.int().nonnegative(),
  selection: ModelSelection,
  checkedAt: at.nullable(),
  stale: z.boolean().optional(),
  tariff: hash.optional(),
  defaultModel: ModelName.nullable().optional(),
  // What a strategist on automatic starts with now. Null when nothing can start.
  strategistModel: ModelName.nullable().optional(),
  storageBlocked: z.boolean().optional(),
  // Offered models and those the organization still uses.
  options: z.array(ModelOption).max(400),
})
export type AgentModelsView = z.infer<typeof AgentModelsView>

// What the operator of the installation sees and may block.
export const AgentModelsControl = z.strictObject({
  selfhost: z.boolean().optional(),
  rules: ModelRules,
  checkedAt: at.nullable(),
  stale: z.boolean().optional(),
  options: z.array(ModelOption).max(400),
})
export type AgentModelsControl = z.infer<typeof AgentModelsControl>

// Public offer only. No selection, exclusions, history or account identifiers.
export const PlatformCatalog = z.strictObject({
  fetchedAt: at,
  tariff: hash,
  eurPerUsd: DecimalAmount,
  defaultModel: ModelName.nullable(),
  models: z.array(CatalogModel).max(100),
})
export type PlatformCatalog = z.infer<typeof PlatformCatalog>
export type ReadPlatformCatalog = (grantId: string) => Promise<PlatformCatalog | null>

export const ModelPriceProof = z.strictObject({
  price: AgentModelPrice,
  hash,
  tariff: hash.optional(),
  eurPerUsd: DecimalAmount.optional(),
})
export type ModelPriceProof = z.infer<typeof ModelPriceProof>
