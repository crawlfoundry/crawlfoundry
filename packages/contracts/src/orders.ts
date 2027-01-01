import { OrderConnection, OrderOrigin, RunKind, RunState, Work } from './runs.ts'
import { z } from 'zod'
import { DataSupplier } from './supplier-names.ts'
import { AuditId, OperationId, OrganizationId, PackageId, Site, WorkspaceId } from './access.ts'
import { JobQuery, Operation, OperationState, jobsPerPage } from './audit.ts'
import { KeywordId, Phrase } from './keywords.ts'
import { BudgetUsage, Payer } from './order-money.ts'
import { KeywordFailure, Measurement, OrderState } from './keyword-orders.ts'
import { DocumentId, SnapshotInfo } from './documents.ts'
import { OrderBundle } from './market-orders.ts'
import { MarketReport } from './market-reports.ts'
import { MarketFailure } from './backlinks.ts'
import { LocalVolumeFailure } from './local-volume.ts'
import { reasonEnum } from './errors.ts'
import { runProviderLimit, VisibilityTerms } from './visibility.ts'
import { VisibilityRunLine, VisibilityRunStatus } from './visibility-schedule.ts'

// Reasons of a visibility run with their family (visibility_providers.sql).
export const visibilityFailureFamily = {
  balance: 'operator',
  access: 'operator',
  // The limit the operator set at the provider, or a quota it does not explain.
  provider_limit: 'operator',
  busy: 'transient',
  unavailable: 'transient',
  invalid: 'internal',
  interrupted: 'transient',
  revoked: 'user',
  unresolved: 'transient',
  // An app was paid and returned no text. Asking again is a new purchase.
  empty: 'transient',
} as const
export const VisibilityFailure = reasonEnum(visibilityFailureFamily)
export type VisibilityFailure = z.infer<typeof VisibilityFailure>
export { OrderConnection, OrderOrigin, RunKind as OrderKind }
export const orderServices = {
  audit: 'audit',
  metrics: 'rankings',
  serp: 'rankings',
  tracking: 'rankings',
  localVolume: 'rankings',
  discovery: 'rankings',
  area: 'rankings',
  marketLinks: 'backlinks',
  linkCheck: 'backlinks',
  visibility: 'visibility',
  companyBrief: 'content',
  reviewAnswer: 'content',
  websiteAnalysis: 'content',
  answerLab: 'visibility',
  studyWording: 'reports',
  contentComparison: 'content',
  domainSnapshot: 'reports',
  domainCheck: 'reports',
  agent: 'agents',
} as const satisfies Record<RunKind, string>
export const OrderService = z.enum([...new Set(Object.values(orderServices))])
export type OrderService = z.infer<typeof OrderService>
export const OpenState = RunState.exclude(['completed', 'cancelled'])
export const OrderStatus = z.enum([...OperationState.options, 'partial', 'waiting', 'checking'])
export type OrderStatus = z.infer<typeof OrderStatus>
const count = z.int().nonnegative()
const instant = z.int().nonnegative()
const cents = count.nullable()
const usd = z
  .string()
  .regex(/^\d+(?:\.\d+)?$/)
  .nullable()
export const OrderAgentFilter = z.union([
  z.literal('person'),
  z.literal('connection'),
  z.uuid(),
  z.templateLiteral(['agent:', z.uuid()]).refine((value) => z.uuid().safeParse(value.slice(6)).success),
])
export type OrderAgentFilter = z.infer<typeof OrderAgentFilter>
export const OrderTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['discovery', 'domainCheck']), id: z.int().positive() }),
  z.strictObject({
    kind: z.enum([...RunKind.exclude(['discovery', 'domainCheck']).options, 'bundle', 'run']),
    id: z.uuid(),
  }),
])
export type OrderTarget = z.infer<typeof OrderTarget>
const base = {
  state: RunState.optional(),
  target: OrderTarget.optional(),
  cancellable: z.boolean().optional(),
  operationId: OperationId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId.optional(),
  createdAt: instant,
  mine: z.boolean(),
  origin: OrderOrigin,
  agent: OrderConnection.optional(),
}
const purchase = {
  simulated: z.boolean(),
  priceVersion: count,
  maximumCents: count,
  chargedCents: cents,
  finishedAt: instant.nullable(),
  sentAt: instant.nullable(),
  nextCheckAt: instant.nullable(),
}
const MarketEntry = z
  .strictObject({
    ...base,
    kind: z.enum(['domainSnapshot', 'marketLinks']),
    status: z.enum(['queued', 'checking', 'completed', 'failed', 'unresolved', 'cancelled']),
    detail: z.strictObject({
      ...purchase,
      channel: z.literal('market'),
      payer: Payer.optional(),
      externalUsd: usd.unwrap().optional(),
      actualUsd: usd.optional(),
      budget: BudgetUsage.optional(),
      domain: SnapshotInfo.shape.domain,
      market: SnapshotInfo.shape.market,
      from: z.iso.date(),
      to: z.iso.date(),
      rows: count,
      refresh: z.boolean(),
      documentId: DocumentId.nullable(),
      // Why it failed. Null on older failures from before the reason was stored.
      failure: MarketFailure.nullable(),
      supplier: DataSupplier.optional(),
      // The paid answer could not be read. It is kept and read again for free.
      kept: z.boolean(),
      report: MarketReport.optional(),
      seriesId: z.uuid().optional(),
      // A check of the backlinks belongs to a schedule of the planner instead.
      scheduleId: z.uuid().optional(),
      scheduledAt: instant.optional(),
    }),
  })
  // A scheduled query always carries its series or schedule and the UTC slot as one pair.
  // A manual order carries neither.
  .refine(({ origin, detail }) => {
    const planned = (detail.seriesId ?? detail.scheduleId) !== undefined
    return planned === (detail.scheduledAt !== undefined) && planned === (origin === 'schedule')
  })
export const Purchase = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('audit'),
    status: OperationState,
    detail: z.strictObject({
      channel: z.literal('audit'),
      auditId: AuditId.nullable(),
      // The schedule that started it.
      scheduleId: z.uuid().nullable().optional(),
      packageId: PackageId.nullable(),
      reason: Operation.shape.reason,
      cancelRequested: z.boolean(),
      currentAccess: z.boolean().optional(),
      startedAt: instant.nullable(),
      finishedAt: instant.nullable(),
      priceVersion: count.nullable(),
      maximumCents: cents,
      chargedCents: cents,
      releasedCents: cents,
    }),
  }),
  z.strictObject({
    ...base,
    kind: Measurement,
    status: OrderState,
    detail: z.strictObject({
      ...purchase,
      targets: z
        .array(
          z.strictObject({
            id: KeywordId,
            phrase: Phrase,
            market: z.string().length(2),
            language: z.string().length(2),
            device: z.enum(['desktop', 'mobile']),
          }),
        )
        .max(100)
        .nullable(),
      channel: z.enum(['cloud', 'selfhost', 'connect']),
      depth: count.nullable(),
      requested: count,
      cached: count,
      delivered: count,
      // Why it ended before it was sent. Null otherwise and on older orders.
      failure: KeywordFailure.nullable(),
      supplier: DataSupplier.optional(),
      externalUsd: usd,
      actualUsd: usd,
      budget: BudgetUsage.optional(),
      // A rank tracking campaign or an automation schedule started the order.
      campaignId: z.uuid().nullable(),
      scheduleId: z.uuid().nullable(),
      scheduledAt: instant.nullable(),
    }),
  }),
  MarketEntry,
  z.strictObject({
    ...base,
    kind: z.literal('visibility'),
    status: VisibilityRunStatus,
    detail: z.discriminatedUnion('channel', [
      z.strictObject({
        channel: z.literal('visibility'),
        answerId: z.uuid().nullable(),
        promptId: z.uuid().nullable(),
        model: z.string().max(100),
        failure: VisibilityFailure.nullable(),
        finishedAt: instant.nullable(),
        maximumCents: z.literal(0),
        chargedCents: z.literal(0),
        priceVersion: z.null(),
      }),
      // One run of many questions. It is one purchase, whatever the number of answers.
      z.strictObject({
        channel: z.literal('visibilityRun'),
        sent: count.optional(),
        scheduleId: z.uuid().nullable().optional(),
        lines: z.array(VisibilityRunLine).max(runProviderLimit),
        payer: VisibilityTerms.shape.payer,
        finishedAt: instant.nullable(),
        maximumCents: cents,
        chargedCents: cents,
        // Still reserved for answers without a receipt, at most 24 hours.
        restCents: cents,
        priceVersion: count.nullable(),
      }),
    ]),
  }),
  // The text about the company, written for the setup of the agents. With a price
  // version the balance paid, otherwise the provider account of the installation.
  // review: the answer of the company to a review of Google Maps.
  // analysis: statements about the company, read from the pages of its website.
  // study: the words of the strategies from the deep analysis of a competitor.
  z.strictObject({
    ...base,
    kind: z.enum([
      'companyBrief',
      'reviewAnswer',
      'websiteAnalysis',
      'answerLab',
      'studyWording',
      'contentComparison',
    ]),
    status: z.enum(['running', 'completed', 'failed', 'unresolved']),
    detail: z.strictObject({
      channel: z.literal('brief'),
      stopping: z.boolean().optional(),
      sent: count.optional(),
      source: z.enum([
        'stored',
        'address',
        'document',
        'review',
        'analysis',
        'answer_lab',
        'study',
        'comparison',
      ]),
      result: z.enum(['ready', 'little', 'failed', 'model_price']).nullable(),
      maximumCents: count,
      chargedCents: cents,
      finishedAt: instant.nullable(),
      priceVersion: z.int().positive().nullable(),
    }),
  }),
  // Search volume of one town or region.
  z.strictObject({
    ...base,
    kind: z.literal('localVolume'),
    status: z.enum(['queued', 'checking', 'completed', 'failed', 'unresolved', 'cancelled']),
    detail: z.strictObject({
      ...purchase,
      channel: z.literal('localVolume'),
      payer: Payer.optional(),
      externalUsd: usd,
      actualUsd: usd,
      place: z.string().min(1).max(200),
      market: z.string().length(2),
      language: z.string().length(2),
      requested: count,
      delivered: count,
      failure: LocalVolumeFailure.nullable(),
      // The supplier billed an answer that never arrived or could not be read.
      lost: z.boolean(),
      // It could not be read. It is kept and read again for free.
      kept: z.boolean(),
      // The receipt is still looked for.
      searching: z.boolean(),
    }),
  }),
  // Everything one click ordered. Each part is its newest order, so one that was
  // ordered again counts once. Amounts include the attempts before.
  z.strictObject({
    ...base,
    kind: z.literal('bundle'),
    status: OrderStatus,
    detail: z.strictObject({
      channel: z.literal('bundle'),
      name: OrderBundle.shape.kind,
      // Null when it covers several domains.
      domain: SnapshotInfo.shape.domain.nullable(),
      simulated: z.boolean(),
      maximumCents: count,
      chargedCents: cents,
      externalUsd: usd,
      actualUsd: usd,
      finishedAt: instant.nullable(),
      priceVersion: z.null(),
      ordered: count,
      delivered: count,
      parts: z.array(MarketEntry).min(1).max(200),
    }),
  }),
])
export const Order = z.discriminatedUnion('kind', [
  ...Purchase.options,
  Work.extend({
    ...base,
    workspaceId: WorkspaceId.nullable(),
    organizationId: OrganizationId,
    status: RunState,
    detail: Work.shape.detail.extend({ channel: z.literal('work') }),
  }).refine((row) => row.workspaceId !== null || row.kind === 'domainCheck'),
])
export type Order = z.infer<typeof Order>
export type BundleOrder = Extract<Order, { kind: 'bundle' }>
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
export const OrderCursor = z
  .string()
  .regex(
    new RegExp(
      '^(?:before|after)[.][01][.][0-9]{1,15}[.]' +
        uuid +
        '[.](?:' +
        [...RunKind.options, 'bundle'].join('|') +
        ')[.]' +
        uuid +
        '[.][a-f0-9]{64}$',
    ),
  )
const period = { from: instant.optional(), to: instant.optional() }
const places = z.strictObject({
  view: Site.shape.accessRevision,
  // Null selects only checks without a website. Omission includes every place.
  workspaceId: JobQuery.shape.workspaceId.nullable(),
  organizationId: JobQuery.shape.organizationId,
  ...period,
  owned: z.literal('yes').optional(),
})
export const StatesQuery = places.extend({
  figures: z.literal('1').optional(),
  currentAgents: z.literal('yes').optional(),
  after: WorkspaceId.optional(),
})
export type StatesQuery = z.infer<typeof StatesQuery>
const ServiceFigure = z.union([
  z.strictObject({
    value: count,
    previous: count.nullable(),
    asOf: instant.nullable(),
    partial: z.boolean().optional(),
  }),
  z.strictObject({ missing: z.enum(['not_measured', 'no_right', 'module_off', 'empty', 'failed']) }),
])
export const ServiceRow = z.strictObject({
  workspaceId: WorkspaceId,
  services: z.strictObject({
    audit: ServiceFigure,
    rankings: ServiceFigure,
    visibility: ServiceFigure,
    content: ServiceFigure,
    backlinks: ServiceFigure,
    reports: ServiceFigure,
  }),
  agents: z.strictObject({ costCents: count }).optional(),
})
export type ServiceRow = z.infer<typeof ServiceRow>
export const WebsiteState = z.strictObject({
  organizationId: OrganizationId,
  workspaceId: WorkspaceId.nullable(),
  service: OrderService,
  state: OpenState,
  count,
})
export type WebsiteState = z.infer<typeof WebsiteState>
export const AgentCounts = z.strictObject({ running: count, waiting: count, completed: count })
export const WebsiteStates = z.strictObject({
  states: z.array(WebsiteState),
  agents: AgentCounts,
  items: z.array(ServiceRow).max(200).optional(),
  next: WorkspaceId.nullable().optional(),
})
export type WebsiteStates = z.infer<typeof WebsiteStates>
export const OrderQuery = places.extend({
  term: JobQuery.shape.term,
  receipt: OperationId.optional(),
  status: OrderStatus.optional(),
  kind: RunKind.optional(),
  service: OrderService.optional(),
  state: RunState.optional(),
  agentState: AgentCounts.keyof().optional(),
  origin: OrderOrigin.optional(),
  agent: OrderAgentFilter.optional(),
  mine: z.boolean().optional(),
  cursor: OrderCursor.optional(),
})
export type OrderQuery = z.infer<typeof OrderQuery>
export const OrderCounts = z.partialRecord(OrderStatus, count)
export type OrderCounts = z.infer<typeof OrderCounts>
export const OwnAgent = z.strictObject({ id: z.uuid(), name: z.string().nullable() })
export const OrderPage = z.strictObject({
  total: count,
  counts: OrderCounts,
  rows: z.array(Order).max(jobsPerPage),
  agents: z.array(OrderConnection).optional(),
  ownAgents: z.array(OwnAgent).optional(),
  previous: OrderCursor.nullable(),
  next: OrderCursor.nullable(),
})
export type OrderPage = z.infer<typeof OrderPage>
