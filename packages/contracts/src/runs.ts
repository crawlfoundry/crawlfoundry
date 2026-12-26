import { z } from 'zod'
import { AuditId, WorkspaceId } from './access.ts'
import { AgentArea } from './agent/common.ts'
import { OrderConnection, OrderKind, OrderOrigin } from './orders.ts'

// Everything that runs or ran, in one shape: crawls, purchases, measurements, AI questions,
// agents, domain checks and free link checks (runs.sql). `area` is one measurement of a local
// grid.
export const RunKind = z.enum([
  ...OrderKind.options,
  'area',
  'discovery',
  'agent',
  'domainCheck',
  'linkCheck',
])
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
  // EUR cents of the balance. Null without the right to see costs.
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

export const RunQuery = z.strictObject({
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
