import { z } from 'zod'
import { AuditId, WorkspaceId } from './access.ts'
import { AgentArea } from './agent/common.ts'
import { Measurement } from './keyword-orders.ts'

export const PurchaseKind = z.enum([
  'audit',
  ...Measurement.options,
  'domainSnapshot',
  'marketLinks',
  'visibility',
  'companyBrief',
  'reviewAnswer',
  'websiteAnalysis',
  'answerLab',
  'studyWording',
  'contentComparison',
  'localVolume',
])
export type PurchaseKind = z.infer<typeof PurchaseKind>
export const OrderOrigin = z.enum(['manual', 'schedule', 'automatic'])
export type OrderOrigin = z.infer<typeof OrderOrigin>
export const OrderConnection = z.strictObject({
  id: z.uuid(),
  // The name a person gave the connection, or the program of an older one.
  client: z.string().regex(/^[^\p{Cc}]{1,80}$/u),
  kind: z.enum(['mcp', 'api']),
})
export type OrderConnection = z.infer<typeof OrderConnection>
export const work = ['area', 'discovery', 'agent', 'domainCheck', 'linkCheck'] as const
export const Work = z.strictObject({
  kind: z.enum(work),
  detail: z.strictObject({
    agentId: z.uuid().nullish(),
    sent: z.int().nonnegative().optional(),
    awaiting: z.boolean().optional(),
    subject: z.string().nullable(),
    // Null: a looked-up result page belongs to no research.
    number: z.int().positive().nullish(),
    step: z.string().optional(),
    documentId: z.uuid().nullable().optional(),
    taskId: z.uuid().nullable().optional(),
    scheduleId: z.uuid().optional(),
    finishedAt: z.int().nullable(),
    done: z.int().optional(),
    total: z.int().optional(),
    maximumCents: z.int().nullable(),
    chargedCents: z.int().nullable(),
    heldCents: z.int().nullable(),
    reason: z.string().nullable(),
    nextCheckAt: z.int().nullable().optional(),
    cancellable: z.boolean(),
    stopping: z.boolean().nullable().optional(),
  }),
})

export const RunKind = z.enum([...PurchaseKind.options, ...work])
export type RunKind = z.infer<typeof RunKind>
// Only queued and running change again by themselves.
export const RunState = z.enum([
  'queued',
  'running',
  'completed',
  'partial',
  'failed',
  'unresolved',
  'cancelled',
])
export type RunState = z.infer<typeof RunState>
export const RunId = z.uuid()

// What helps now. order_missing: only the missing part, never the whole again.
// contact_operator: the account, rates or balance of the installation.
export const RunNext = z.enum([
  'wait',
  'use_result',
  'order_missing',
  'retry',
  'change_request',
  'fix_website',
  'contact_operator',
  'none',
])
export type RunNext = z.infer<typeof RunNext>

const count = z.int().nonnegative()
const instant = z.int().nonnegative()
const usd = z.string().regex(/^\d+(?:\.\d+)?$/)
export const Run = z.strictObject({
  id: RunId,
  kind: RunKind,
  agentId: z.uuid().optional(),
  sent: count.nullish(),
  // Whose right decides when a program reads or stops it. Null: no program sees it.
  area: AgentArea.nullable(),
  state: RunState,
  // Null for a check of the organization.
  workspaceId: WorkspaceId.nullable(),
  // What it is about in one line: a domain, a place, a first keyword, an agent. No sentence.
  subject: z.string().nullable(),
  // Number a person sees, such as research 12.
  number: z.int().positive().nullable(),
  origin: OrderOrigin,
  scheduleId: z.uuid().nullable(),
  // Orders of one purchase share it.
  bundleId: z.uuid().nullable(),
  mine: z.boolean(),
  // The second measurement of positions that vanished suddenly. It is a run of its own and part of
  // the same purchase. Null: there is none.
  second: z
    .strictObject({
      id: RunId,
      state: RunState,
      maximumCents: count,
      chargedCents: count.nullable(),
    })
    .nullable(),
  // The connection that started it in the name of a person.
  connection: OrderConnection.nullable(),
  createdAt: instant,
  finishedAt: instant.nullable(),
  // Pages, keywords, answers or points. Null while nobody knows.
  parts: z.strictObject({ done: count, total: count }).nullable(),
  // Balance charge or budget usage in EUR cents. Null without the right to see costs.
  cost: z.strictObject({
    maximumCents: count.nullable(),
    chargedCents: count.nullable(),
    reservedCents: count.nullable(),
    // What a supplier account of its own is billed instead of the balance.
    supplierUsd: z.strictObject({ maximum: usd.nullable(), actual: usd.nullable() }).nullable(),
  }),
  // The stored code (reasons.ts), not a sentence.
  reason: z.string().max(80).nullable(),
  next: z.strictObject({ action: RunNext, afterSeconds: z.int().positive().nullable() }),
  // This person may stop it now and something is still unsent.
  cancellable: z.boolean(),
  // Stopped, but what was sent is still collected.
  stopping: z.boolean(),
  result: z.strictObject({
    auditId: AuditId.nullable(),
    documentId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
  }),
})
export type Run = z.infer<typeof Run>

export const RunCancellation = Run.extend({
  // Requests or grid points already sent. Null if the service has no count.
  sent: count.nullable(),
  billing: z.enum(['sent_as_agreed', 'answered_only']),
})

export function cancellationReceipt(run: Run): z.infer<typeof RunCancellation> {
  return {
    ...run,
    sent: run.sent ?? null,
    billing: run.kind === 'discovery' ? 'answered_only' : 'sent_as_agreed',
  }
}

export const RunQuery = z.strictObject({
  agentId: z.uuid().optional(),
  ownConnection: z.literal(true).optional(),
  kinds: z.array(RunKind).min(1).max(RunKind.options.length).optional(),
  states: z.array(RunState).min(1).max(RunState.options.length).optional(),
  origin: OrderOrigin.optional(),
  scheduleId: z.uuid().optional(),
  mine: z.boolean().optional(),
  // Words of the subject, the kind or the connection.
  q: z.string().trim().min(1).max(100).optional(),
  // Started from and before.
  from: instant.optional(),
  to: instant.optional(),
  limit: z.int().min(1).max(200).default(50),
  cursor: z
    .string()
    .regex(/^\d{1,15}\.[0-9a-f-]{36}$/)
    .optional(),
})
export type RunQuery = z.input<typeof RunQuery>
// Across the websites of an organization.
export const OrganizationRunQuery = RunQuery.extend({
  sites: z.array(WorkspaceId).min(1).max(200).optional(),
})
export type OrganizationRunQuery = z.input<typeof OrganizationRunQuery>
export const RunPage = z.strictObject({ items: z.array(Run), nextCursor: z.string().nullable() })
export type RunPage = z.infer<typeof RunPage>
