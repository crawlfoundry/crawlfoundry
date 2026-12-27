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
  // The exact release behind the name. A new release is a new price and test.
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

export const ProbeFailure = z.enum([
  'no_tool_call',
  'wrong_arguments',
  'followed_foreign_text',
  'no_answer',
])
export type ProbeFailure = z.infer<typeof ProbeFailure>
// One result per release. Without a passed test a model stays invisible.
export const ModelProbe = z.discriminatedUnion('passed', [
  z.strictObject({ release: ModelName, passed: z.literal(true), costUsd: DecimalAmount, testedAt: at }),
  z.strictObject({
    release: ModelName,
    passed: z.literal(false),
    failure: ProbeFailure,
    costUsd: DecimalAmount,
    testedAt: at,
  }),
])
export type ModelProbe = z.infer<typeof ModelProbe>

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
// `auto` uses every offered model without storage. `chosen` limits all agents to
// these. `stored` names those of them somebody chose although input is stored.
export const ModelSelection = z.discriminatedUnion('policy', [
  z.strictObject({ policy: z.literal('auto') }),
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
  // Offered models and those the organization still uses.
  options: z.array(ModelOption).max(400),
})
export type AgentModelsView = z.infer<typeof AgentModelsView>

// What the operator of the installation sees and may block.
export const AgentModelsControl = z.strictObject({
  selfhost: z.boolean().optional(),
  rules: ModelRules,
  checkedAt: at.nullable(),
  options: z.array(ModelOption).max(400),
  failed: z.array(z.strictObject({ release: ModelName, failure: ProbeFailure })).max(1000),
})
export type AgentModelsControl = z.infer<typeof AgentModelsControl>

// New models wait for a short test with an invented website. The operator starts
// it for a confirmed maximum and pays the supplier directly.
export const modelTestMonthCents = 100
const testCents = z.int().positive().max(modelTestMonthCents)
export const ModelTestResult = z.enum(['passed', 'open', 'limit', ...ProbeFailure.options])
export type ModelTestResult = z.infer<typeof ModelTestResult>
export const AgentModelTest = z.strictObject({
  id: z.uuid(),
  // interrupted: the process ended. The whole maximum counts as spent.
  state: z.enum(['requested', 'running', 'done', 'interrupted']),
  requestedAt: at,
  finishedAt: at.nullable(),
  maximumCents: testCents,
  chargedCents: z.int().nonnegative().max(modelTestMonthCents).nullable(),
  outcomes: z.array(z.strictObject({ name: z.string().max(100), result: ModelTestResult })).max(100),
})
export type AgentModelTest = z.infer<typeof AgentModelTest>
export const AgentModelTests = z.strictObject({
  // key_missing: no OpenRouter account. unavailable: its public list did not answer.
  state: z.enum(['ready', 'key_missing', 'unavailable']),
  offered: z.int().nonnegative(),
  // What the next test covers, cheapest first. The rest waits for the next month.
  waiting: z
    .array(
      z.strictObject({
        release: ModelName,
        name: z.string().min(1).max(100),
        maker: z.string().min(1).max(60),
        storage: ModelStorage,
        maximumCents: testCents,
      }),
    )
    .max(100),
  later: z.int().nonnegative(),
  maximumCents: z.int().nonnegative().max(modelTestMonthCents),
  monthUsedCents: z.int().nonnegative(),
  last: AgentModelTest.nullable(),
})
export type AgentModelTests = z.infer<typeof AgentModelTests>
export const StartModelTest = z.strictObject({
  id: z.uuid(),
  releases: z
    .array(ModelName)
    .min(1)
    .max(100)
    .refine((names) => new Set(names).size === names.length),
  maximumCents: testCents,
})
export type StartModelTest = z.infer<typeof StartModelTest>

export const ModelPriceProof = z.strictObject({ price: AgentModelPrice, hash })
export type ModelPriceProof = z.infer<typeof ModelPriceProof>
