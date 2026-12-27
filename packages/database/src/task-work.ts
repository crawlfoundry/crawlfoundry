import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { PackageId } from '@crawlfoundry/contracts/access'
import {
  AgentRun,
  AgentRunId,
  ProposalId,
  type ModelProvider,
  type TaskLinkKind,
  type TaskPriority,
  type WorkBrief,
} from '@crawlfoundry/contracts/agents'
import { RepositoryConnection } from '@crawlfoundry/contracts/repository'
import type { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import {
  ActionEvent,
  FreeTask,
  TaskClaim,
  TaskCreated,
  TaskSuggestion,
  type AgentRunQuery,
  type SubmitResult,
  type UpdateTask,
} from '@crawlfoundry/contracts/task-work'
import { value } from './agent-value.ts'
import { CompanyCard } from './company.ts'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Working on tasks through a connection or in the browser (task_work.sql). The
// database decides who holds a task. No function here approves anything.

const refused = [
  'invalid',
  'not_found',
  'conflict',
  'busy',
  'limit',
  'limit_reached',
  'outdated',
] as const
// Every refusal is one state without further fields.
const answer = <T extends z.ZodRawShape>(shape: T) =>
  z.union([z.strictObject(shape), z.strictObject({ status: z.enum(refused) })])
export type Refused = (typeof refused)[number]
const at = z.int().positive()

// Tasks named by their number, their ID or one of their runs.
export function find(tx: Tx, s: Scope, names: string[]) {
  return value(
    tx,
    z.array(z.strictObject({ name: z.string(), packageId: PackageId, number: at })),
    sql`data.find_work(${s.site},${sql.param(names)}::text[])`,
  )
}
export function claim(
  tx: Tx,
  s: Scope,
  task: PackageId,
  o: {
    provider?: ModelProvider | undefined
    model?: string | undefined
    minutes: number
    key: string
  },
) {
  return value(
    tx,
    answer({ status: z.enum(['claimed', 'same']), runId: AgentRunId, leaseUntil: at }),
    sql`data.task_claim(${s.site},${task},${o.provider ?? null},${o.model ?? null},${o.minutes}::integer,${o.key}::uuid)`,
  )
}
export function claims(tx: Tx, s: Scope) {
  return value(tx, z.array(TaskClaim), sql`data.task_claims(${s.site})`)
}
export function note(
  tx: Tx,
  s: Scope,
  ref: string,
  o: {
    kind: 'noted' | 'asked'
    text: string
    options?: string[] | undefined
    minutes: number
    key: string
  },
) {
  return value(
    tx,
    answer({
      status: z.enum(['added', 'same']),
      seq: z.int().positive().optional(),
      leaseUntil: at,
    }),
    sql`data.task_note(${s.site},${ref}::uuid,${o.kind},${o.text},${o.options ? JSON.stringify(o.options) : null}::jsonb,${o.minutes}::integer,${o.key}::uuid)`,
  )
}
export function release(tx: Tx, s: Scope, ref: string, words: string | null) {
  return value(
    tx,
    answer({ status: z.enum(['released', 'same']) }),
    sql`data.task_release(${s.site},${ref}::uuid,${words})`,
  )
}
export const SiteProject = RepositoryConnection.pick({
  owner: true,
  repo: true,
  baseBranch: true,
  root: true,
  access: true,
}).nullable()
export function siteProject(tx: Tx, s: Scope) {
  return value(tx, SiteProject, sql`data.site_project(${s.site})`)
}
// The connected project of a task this connection holds.
export function project(tx: Tx, s: Scope, ref: string) {
  return value(
    tx,
    answer({
      status: z.literal('ready'),
      packageId: PackageId,
      connection: RepositoryConnection,
    }),
    sql`data.task_project(${s.site},${ref}::uuid)`,
  )
}
export function submit(
  tx: Tx,
  s: Scope,
  ref: string,
  o: Omit<SubmitResult, 'change'>,
  change?: { base: string; files: RepositoryFiles },
) {
  return value(
    tx,
    answer({
      status: z.enum(['ready', 'same']),
      proposalId: ProposalId,
      connection: RepositoryConnection.optional(),
    }),
    sql`data.task_submit(${s.site},${ref}::uuid,${o.kind},${o.summary},${JSON.stringify(o.body)}::jsonb,
      ${change ? JSON.stringify(change) : null}::jsonb,${o.briefVersion}::integer,${o.key}::uuid)`,
  )
}
export function withdraw(tx: Tx, s: Scope, task: PackageId, proposal: ProposalId) {
  return value(
    tx,
    answer({ status: z.enum(['withdrawn', 'same']) }),
    sql`data.task_withdraw(${s.site},${task},${proposal}::uuid)`,
  )
}
export function link(tx: Tx, s: Scope, task: PackageId, kind: TaskLinkKind, target: string) {
  return value(
    tx,
    answer({ status: z.enum(['added', 'same']), linkId: z.uuid() }),
    sql`data.task_connect(${s.site},${task},${kind},${target}::uuid)`,
  )
}
export function unlink(tx: Tx, s: Scope, task: PackageId, id: string) {
  return value(
    tx,
    answer({ status: z.literal('removed') }),
    sql`data.task_disconnect(${s.site},${task},${id}::uuid)`,
  )
}
export function freePage(tx: Tx, s: Scope, offset: number) {
  return value(
    tx,
    z.array(FreeTask).max(301),
    sql`data.free_work_page(${s.site},NULL,${offset}::integer)`,
  )
}
export function free(tx: Tx, s: Scope, task?: PackageId) {
  return value(tx, z.array(FreeTask), sql`data.free_work(${s.site},${task ?? null}::uuid)`)
}
const Opened = answer(TaskCreated.shape)
export function create(
  tx: Tx,
  s: Scope,
  fingerprint: string,
  body: Partial<WorkBrief>,
  priority: TaskPriority,
  measuredAt: number | null,
) {
  return value(
    tx,
    Opened,
    sql`data.task_create(${s.site},${fingerprint},${JSON.stringify(body)}::jsonb,${priority},${measuredAt}::bigint)`,
  )
}
// The words of the audit for a task from stored evidence. A task somebody already described keeps his.
export type TaskWords = Pick<WorkBrief, 'rationale' | 'evidence' | 'acceptance'>
// A task from stored evidence, by its ID or by the suggestion it comes from.
type Named = { task: PackageId } | { ref: string }
const named = (by: Named) => ('task' in by ? ([by.task, null] as const) : ([null, by.ref] as const))
export function describe(tx: Tx, s: Scope, by: Named, body: TaskWords) {
  const [task, ref] = named(by)
  return value(
    tx,
    z.boolean(),
    sql`data.describe_task(${s.site},${task}::uuid,${ref}::text,${JSON.stringify(body)}::jsonb)`,
  )
}
// Whether the task is new.
export function opened(tx: Tx, s: Scope, by: Named, priority: TaskPriority) {
  const [task, ref] = named(by)
  return value(tx, Opened, sql`data.task_opened(${s.site},${task}::uuid,${ref}::text,${priority})`)
}
export function change(tx: Tx, s: Scope, task: PackageId, input: UpdateTask) {
  return value(
    tx,
    z.enum(['changed', 'not_found', 'conflict']),
    sql`data.task_change(${s.site},${task},${JSON.stringify(input)}::jsonb)`,
  )
}
export function restore(tx: Tx, s: Scope, task: PackageId) {
  return value(
    tx,
    z.enum(['restored', 'same', 'not_found', 'conflict', 'limit_reached']),
    sql`data.task_restore(${s.site},${task})`,
  )
}
export function finish(tx: Tx, s: Scope, task: PackageId, done: boolean) {
  return value(
    tx,
    z.enum(['changed', 'same', 'not_found', 'conflict']),
    sql`data.free_decide(${s.site},${task},${done})`,
  )
}
export function check(tx: Tx, s: Scope, task: PackageId) {
  return value(
    tx,
    z.enum(['fixed', 'still_present', 'waiting', 'not_found']),
    sql`data.task_check(${s.site},${task})`,
  )
}
export function runs(tx: Tx, s: Scope, wanted: z.output<typeof AgentRunQuery> & { run?: AgentRunId }) {
  const [beforeAt, beforeId] = wanted.cursor?.split('.') ?? []
  // One more than asked for tells whether there is a next page.
  const query = { ...wanted, limit: wanted.limit + 1, beforeAt, beforeId }
  return value(
    tx,
    z.strictObject({ costs: z.boolean(), runs: z.array(AgentRun) }),
    sql`jobs.find_agent_runs(${s.site},${JSON.stringify(query)}::jsonb)`,
  )
}
// The confirmed profile of the business. Null without one.
export function company(tx: Tx, s: Scope) {
  return value(tx, CompanyCard.nullable(), sql`data.task_company(${s.site})`)
}
export function suggestions(tx: Tx, s: Scope) {
  return value(tx, z.array(TaskSuggestion), sql`data.task_suggestions(${s.site})`)
}
export function events(tx: Tx, s: Scope, since: number, limit: number) {
  return value(
    tx,
    z.array(ActionEvent),
    sql`data.read_action_events(${s.site},${since}::bigint,${limit}::integer)`,
  )
}
