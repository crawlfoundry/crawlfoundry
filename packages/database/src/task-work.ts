import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { workListLimit, type CreatePackage, type DataSnapshot } from '@crawlfoundry/contracts/evidence'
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
import { ProjectHint, RepositoryConnection } from '@crawlfoundry/contracts/repository'
import type { RepositoryFiles } from '@crawlfoundry/contracts/repository-source'
import {
  ActionEvent,
  FreeTask,
  TaskClaim,
  TaskCreated,
  TaskSuggestion,
  ReviewArchive,
  ReviewChart,
  ReviewCount,
  ReviewEntry,
  ReviewReason,
  ReviewResult,
  ReviewStatus,
  WorkClaimed,
  type AgentRunQuery,
  type ClaimNext,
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
  'claim_required',
  'question_pending',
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
export function claimNext(tx: Tx, s: Scope, input: z.output<typeof ClaimNext>, candidates: PackageId[]) {
  const { key, ...options } = input
  return value(
    tx,
    answer(WorkClaimed.shape).nullable(),
    sql`data.claim_next(${s.site},${key}::uuid,${JSON.stringify(options)}::jsonb,${sql.param(candidates)}::uuid[])`,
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
})
  .extend({ projectHint: ProjectHint.nullish() })
  .nullable()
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
    z.array(FreeTask).max(workListLimit + 1),
    sql`data.free_work_page(${s.site},NULL,${offset}::integer)`,
  )
}
export async function free(tx: Tx, s: Scope, task?: PackageId) {
  if (!task) {
    const tasks: FreeTask[] = []
    for (let offset = 0; ; offset += workListLimit) {
      const page = await freePage(tx, s, offset)
      tasks.push(...page.slice(0, workListLimit))
      if (page.length <= workListLimit) return tasks
    }
  }
  return value(tx, z.array(FreeTask), sql`data.free_work(${s.site},${task}::uuid)`)
}
const Opened = answer(TaskCreated.shape)
export function create(
  tx: Tx,
  s: Scope,
  fingerprint: string,
  body: Partial<WorkBrief> & {
    findingKey?: string | undefined
    legacy?: string
    gone?: { by: 'page' | 'query'; name: string }
  },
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
    z.enum(['changed', 'same', 'not_found', 'conflict', 'limit_reached']),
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
export function changedFindings(tx: Tx, s: Scope, audit: string) {
  return value(tx, z.array(PackageId), sql`data.changed_findings(${s.site},${audit}::uuid)`)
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

export function reviewHolds(
  tx: Tx,
  s: Scope,
  rows: { ref: string; finding: CreatePackage | DataSnapshot; cluster?: string | undefined }[],
) {
  const items = rows.map(({ ref, finding, cluster }) => ({ ref, finding, cluster }))
  return value(
    tx,
    z.record(z.string(), ReviewReason.or(z.literal('known'))),
    sql`data.review_holds(${s.site},${JSON.stringify(items)}::jsonb)`,
  )
}

export function reviewPlanned(tx: Tx, s: Scope) {
  return value(tx, z.array(PackageId), sql`data.review_planned(${s.site})`)
}

export function reviewSources(tx: Tx, s: Scope) {
  const count = z.int().nonnegative()
  return value(
    tx,
    z.strictObject({
      sources: z.array(ReviewStatus),
      held: z.strictObject({ unconfirmed: count, unverified: count, stale: count }),
    }),
    sql`data.review_sources(${s.site})`,
  )
}

export function reviewWeeks(tx: Tx, s: Scope, refs: string[]) {
  return value(
    tx,
    z.record(z.string(), ReviewChart.shape.weeks.unwrap()),
    sql`data.review_weeks(${s.site},${sql.param(refs)}::text[])`,
  )
}

export function reviewPageWeeks(tx: Tx, s: Scope, urls: string[]) {
  return value(
    tx,
    z.record(z.string(), ReviewChart.shape.pageWeeks.unwrap()),
    sql`data.review_page_weeks(${s.site},${sql.param(urls)}::text[])`,
  )
}

export function reviewWebsites(tx: Tx, s: Scope, urls: string[]) {
  return value(
    tx,
    z.record(z.string(), ReviewChart.shape.websites.unwrap()),
    sql`data.review_websites(${s.site},${sql.param(urls)}::text[])`,
  )
}

export type ReviewSelection = {
  ref: string
  action: string
  finding: CreatePackage | DataSnapshot
  original?: string
  checkedAt?: number
  support?: TaskSuggestion['support']
  cluster?: string
  related?: string[]
}
export function reviewObserve(tx: Tx, s: Scope, revision: number, items: ReviewSelection[]) {
  return value(
    tx,
    z.boolean(),
    sql`data.review_observe(${s.site},${revision}::bigint,${JSON.stringify(items)}::jsonb)`,
  )
}

export function reviewCount(tx: Tx, s: Scope) {
  return value(tx, ReviewCount, sql`data.review_count(${s.site})`)
}

export function reviewExport(tx: Tx, s: Scope, start: number) {
  return value(tx, z.array(ReviewEntry), sql`data.review_export(${s.site},${start}::int)`)
}

export function reviewArchive(tx: Tx, s: Scope, start: number, size: number) {
  return value(tx, ReviewArchive, sql`data.review_archive(${s.site},${start}::int,${size}::int)`)
}

export function reviewLock(tx: Tx, s: Scope) {
  return value(
    tx,
    z.strictObject({ revision: z.int(), open: z.int() }),
    sql`data.review_lock(${s.site})`,
  )
}

export function reviewCurrent(tx: Tx, s: Scope, refs: string[]) {
  return value(tx, z.array(ReviewEntry), sql`data.review_current(${s.site},${sql.param(refs)}::text[])`)
}

export function reviewDecide(
  tx: Tx,
  s: Scope,
  item: ReviewSelection,
  reason: z.infer<typeof ReviewReason> | 'planned',
  task: PackageId | null,
) {
  return value(
    tx,
    ReviewEntry.nullable(),
    sql`data.review_decide(${s.site},${JSON.stringify(item)}::jsonb,${reason},${task}::uuid)`,
  )
}

export function reviewUndo(tx: Tx, s: Scope, id: string) {
  return value(tx, ReviewResult, sql`data.review_undo(${s.site},${id}::uuid)`)
}
