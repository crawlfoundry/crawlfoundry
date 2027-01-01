import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { OrganizationId, Revision, WorkspaceId } from './access.ts'

// Who the agents of the Action Center are and how a team sets them up.

export const AgentId = z.uuid().toLowerCase().brand<'Agent'>()
export type AgentId = z.infer<typeof AgentId>
export const AgentRunId = z.uuid().toLowerCase().brand<'AgentRun'>()
export type AgentRunId = z.infer<typeof AgentRunId>
export const WakeId = z.uuid().toLowerCase().brand<'TaskWake'>()
export type WakeId = z.infer<typeof WakeId>
export const ProposalId = z.uuid().toLowerCase().brand<'ChangeProposal'>()
export type ProposalId = z.infer<typeof ProposalId>
const at = z.int().positive()
const cents = z.int().min(0).max(1_000_000)

export const agentLimits = {
  budgetCents: 1_000_000,
  siteCapCents: 10_000_000,
  instructions: 4000,
  nameMin: 20,
  nameMax: 60,
  workTypes: 20,
  briefBytes: 65_536,
  steps: 200,
  stepSummary: 500,
  stepResult: 300,
  wakeNote: 200,
  dismissalNote: 500,
  instruction: 2000,
  runEvents: 500,
  impactPages: 50,
  impactTerms: 100,
  // Tasks one strategist or watcher run may create.
  createdTasksPerRun: 10,
  // Tasks one MCP proposer grant may hold at once.
  proposerClaims: 3,
  // Rows of one evidence read.
  evidenceRows: 50,
  handbacks: 3,
} as const

// The four base roles of the earlier product. Specialists filter a base role.
export const AgentRole = z.enum(['strategist', 'watcher', 'maker', 'reviewer'])
export type AgentRole = z.infer<typeof AgentRole>
// Shared ceiling for scheduled and manual starts.
export const runMaximumCents = {
  strategist: 500,
  watcher: 300,
  maker: 500,
  reviewer: 500,
} as const satisfies Record<AgentRole, number>
export const WorkType = z.enum([
  'content',
  'content.meta',
  'content.title',
  'content.snippet',
  'content.optimize',
  'content.refresh',
  'content.decay',
  'content.new',
  'content.trend',
  'content.translation',
  'technical',
  'technical.hreflang',
  'site_audit',
  'links.internal',
  'links.external',
  'authority',
  'local',
  'ai_visibility',
  'keywords',
  'research',
  'measurement',
  'tracking',
  'reporting',
])
export type WorkType = z.infer<typeof WorkType>
export const AgentType = z.enum([
  'strategist',
  'watcher',
  'content_maker',
  'technical_maker',
  'reviewer',
  'link_builder',
  'internal_linker',
  'snippet_specialist',
  'content_refresher',
  'topics_writer',
  'local_seo',
  'ai_visibility',
  'keyword_researcher',
  'competitor_watcher',
  'international',
  'relaunch_guard',
  'measurement_engineer',
  'reporter',
  'custom',
])
export type AgentType = z.infer<typeof AgentType>
type CatalogEntry = {
  role: AgentRole
  standard: boolean
  workTypes: readonly WorkType[]
  skills: readonly string[]
}
// Catalog of the earlier product (catalog.support.ts). Five standard agents,
// thirteen specialists and custom. A custom agent is always a maker.
export const agentCatalog = {
  strategist: {
    role: 'strategist',
    standard: true,
    workTypes: [],
    skills: ['seo-strategy', 'seo-opportunity-sizing', 'seo-experiment'],
  },
  watcher: {
    role: 'watcher',
    standard: true,
    workTypes: [],
    skills: ['seo-traffic-drop', 'seo-site-audit'],
  },
  content_maker: {
    role: 'maker',
    standard: true,
    workTypes: ['content'],
    skills: ['seo-content-refresh', 'seo-content-qa', 'seo-titles-snippets'],
  },
  technical_maker: {
    role: 'maker',
    standard: true,
    workTypes: ['technical', 'site_audit', 'links.internal'],
    skills: ['seo-site-audit', 'seo-page-speed', 'seo-structured-data'],
  },
  reviewer: {
    role: 'reviewer',
    standard: true,
    workTypes: [],
    skills: ['seo-review', 'seo-risk-check'],
  },
  link_builder: {
    role: 'maker',
    standard: false,
    workTypes: ['authority', 'links.external'],
    skills: ['seo-link-building', 'seo-risk-check'],
  },
  internal_linker: {
    role: 'maker',
    standard: false,
    workTypes: ['links.internal'],
    skills: ['seo-internal-linking'],
  },
  snippet_specialist: {
    role: 'maker',
    standard: false,
    workTypes: ['content.meta', 'content.title', 'content.snippet'],
    skills: ['seo-titles-snippets'],
  },
  content_refresher: {
    role: 'maker',
    standard: false,
    workTypes: ['content.optimize', 'content.refresh', 'content.decay'],
    skills: ['seo-content-refresh', 'seo-cannibalization'],
  },
  topics_writer: {
    role: 'maker',
    standard: false,
    workTypes: ['content.new', 'content.trend'],
    skills: ['seo-content-plan', 'seo-content-qa'],
  },
  local_seo: { role: 'maker', standard: false, workTypes: ['local'], skills: ['seo-local'] },
  ai_visibility: {
    role: 'maker',
    standard: false,
    workTypes: ['ai_visibility'],
    skills: ['seo-ai-search'],
  },
  keyword_researcher: {
    role: 'maker',
    standard: false,
    workTypes: ['keywords', 'research'],
    skills: ['seo-keyword-research', 'seo-cannibalization'],
  },
  competitor_watcher: {
    role: 'watcher',
    standard: false,
    workTypes: [],
    skills: ['seo-strategy', 'seo-risk-check'],
  },
  international: {
    role: 'maker',
    standard: false,
    workTypes: ['technical.hreflang', 'content.translation'],
    skills: ['seo-international'],
  },
  relaunch_guard: {
    role: 'watcher',
    standard: false,
    workTypes: [],
    skills: ['seo-site-migration', 'seo-traffic-drop'],
  },
  measurement_engineer: {
    role: 'maker',
    standard: false,
    workTypes: ['measurement', 'tracking'],
    skills: ['seo-measurement-setup'],
  },
  reporter: { role: 'maker', standard: false, workTypes: ['reporting'], skills: ['seo-reporting'] },
  custom: { role: 'maker', standard: false, workTypes: [], skills: [] },
} as const satisfies Record<AgentType, CatalogEntry>

// Pace replaces the earlier modes. Hours are local to the organization.
export const Pace = z.enum(['twice_daily', 'daily', 'every_2_days', 'weekly'])
export type Pace = z.infer<typeof Pace>
export const paceTimes = {
  twice_daily: { hours: [8, 13], everyDays: 1 },
  daily: { hours: [8], everyDays: 1 },
  every_2_days: { hours: [8], everyDays: 2 },
  weekly: { hours: [8], everyDays: 7 },
} as const satisfies Record<Pace, { hours: readonly number[]; everyDays: number }>

export const AgentState = z.enum(['active', 'paused', 'removed'])
export type AgentState = z.infer<typeof AgentState>
export const PausedBy = z.enum(['user', 'budget'])
export type PausedBy = z.infer<typeof PausedBy>

// Historical provider IDs also occur on external proposals.
export const ModelProvider = z.enum(['crawlfoundry', 'anthropic', 'openai', 'google'])
export type ModelProvider = z.infer<typeof ModelProvider>
export const ModelName = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
export const AgentRates = z.strictObject({
  eurPerUsd: z.string(),
  inputUsdPer1M: z.string(),
  outputUsdPer1M: z.string(),
})
export const AgentConnectQuote = z.strictObject({
  model: ModelName,
  markupPercent: z.int().nonnegative(),
  rates: AgentRates.extend({
    tariff: z.string().regex(/^[0-9a-f]{64}$/),
    fetchedAt: at,
  }).optional(),
})
export const FixedModel = z.strictObject({
  provider: ModelProvider,
  model: ModelName,
  connectionId: z.uuid().optional(),
})
export type FixedModel = z.infer<typeof FixedModel>
export const ModelPolicy = z.discriminatedUnion('policy', [
  z.strictObject({ policy: z.literal('auto') }),
  z.strictObject({ policy: z.literal('fixed'), fixedModel: FixedModel }),
])
export type ModelPolicy = z.infer<typeof ModelPolicy>
export const ChosenBy = z.enum(['strategist', 'user', 'fixed', 'fallback'])
export type ChosenBy = z.infer<typeof ChosenBy>

// One working environment per organization. Without a row Crawl Foundry applies.
export const Environment = z.enum(['crawlfoundry', 'own_computer', 'own_server'])
export type Environment = z.infer<typeof Environment>
export const AgentEnvironment = z.strictObject({
  organizationId: OrganizationId,
  kind: Environment,
  revision: Revision,
  changedAt: at.nullable(),
})
export type AgentEnvironment = z.infer<typeof AgentEnvironment>
export const SetEnvironment = z.strictObject({ kind: Environment, revision: Revision })
export type SetEnvironment = z.infer<typeof SetEnvironment>

export const AgentName = z
  .string()
  .min(agentLimits.nameMin)
  .max(agentLimits.nameMax)
  .refine((value) => value === value.trim() && !/[\p{Cc}]/u.test(value))
export const Agent = z.strictObject({
  agentId: AgentId,
  organizationId: OrganizationId,
  // Null means all websites of the organization.
  workspaceId: WorkspaceId.nullable(),
  type: AgentType,
  role: AgentRole,
  name: AgentName.nullable(),
  instructions: z.string().max(agentLimits.instructions),
  workTypes: z.array(WorkType).max(agentLimits.workTypes),
  pace: Pace,
  state: AgentState,
  pausedBy: PausedBy.nullable(),
  budgetPauseUntil: at.nullable().optional(),
  budgetCents: cents,
  model: ModelPolicy,
  revision: z.int().positive(),
  createdAt: at,
  removedAt: at.nullable(),
})
export type Agent = z.infer<typeof Agent>
export const AgentResult = z.strictObject({
  status: z.enum(['created', 'changed', 'same', 'removed']),
  agent: Agent,
})
export type AgentResult = z.infer<typeof AgentResult>
// Create (no revision) or change (current revision). The server rejects a
// second strategist in the same scope.
export const ConfigureAgent = z
  .strictObject({
    agentId: AgentId,
    type: AgentType,
    workspaceId: WorkspaceId.nullable(),
    name: AgentName.refine(visibleText, visibleIssue).nullable(),
    instructions: z.string().max(agentLimits.instructions),
    workTypes: z.array(WorkType).max(agentLimits.workTypes),
    pace: Pace,
    state: z.enum(['active', 'paused']),
    budgetCents: cents,
    model: ModelPolicy,
    revision: z.int().positive().optional(),
  })
  .refine((a) => (a.type === 'custom') === (a.name !== null), { path: ['name'] })
  .refine((a) => a.type === 'custom' || a.workTypes.length === 0, { path: ['workTypes'] })
export type ConfigureAgent = z.infer<typeof ConfigureAgent>
export const RemoveAgent = z.strictObject({ revision: z.int().positive() })
export type RemoveAgent = z.infer<typeof RemoveAgent>
export const SiteCap = z.strictObject({
  workspaceId: WorkspaceId,
  monthlyCents: z.int().min(0).max(agentLimits.siteCapCents).nullable(),
})
export type SiteCap = z.infer<typeof SiteCap>
export const SetSiteCap = SiteCap.omit({ workspaceId: true })
export type SetSiteCap = z.infer<typeof SetSiteCap>
