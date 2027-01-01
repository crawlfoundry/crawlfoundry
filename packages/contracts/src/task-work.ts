import { AgentStartReason } from './agent-start-reasons.ts'
import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { PackageId, WorkspaceId } from './access.ts'
import { ContentGate } from './content-gate.ts'
import { Window } from './analytics.ts'
import type { Operation } from './audit.ts'
import {
  AgentId,
  AgentRun,
  AgentRunId,
  AgentRunState,
  AgentWork,
  CompanyFacts,
  ImpactConnection,
  ImpactMeasurement,
  Lane,
  ModelName,
  ModelProvider,
  ProposalId,
  RemoveTask,
  Requester,
  ResultBody,
  ResultKind,
  StatedEvidence,
  TaskDetail,
  TaskLinkKind,
  TaskPriority,
  WorkBrief,
  type OriginKind,
} from './agents.ts'
import {
  ActionPackage,
  CreatePackage,
  CreateSearchWork,
  DataSuggestion,
  DataWorkPackage,
  workListLimit,
  type DataSource,
} from './evidence.ts'
import { PublicPage } from './keywords.ts'
import { PeriodRequest } from './periods.ts'
import { fileLimit, RepositoryPath, RepositorySelection } from './repository-selection.ts'

// Tasks as a person's own agent works on them: list, claim, report, ask, hand in
// (ADR 0012). The board of the app reads the same columns from here.

const at = z.int().positive()
const key = z.uuid()
const text = (max: number) => z.string().trim().min(1).max(max)
const pages = z.array(z.url().max(1024)).max(50)

// A task somebody wrote down without stored evidence.
export const FreeTask = z.strictObject({
  packageId: PackageId,
  createdAt: at,
  decision: z.enum(['applied', 'declined']).nullable(),
  decidedAt: at.nullable(),
  goal: z.string().nullable(),
  rationale: z.string().nullable(),
  pages: z.array(z.string()),
  // waiting: reported as done, the next crawl of its pages confirms it.
  state: z.enum(['open', 'declined', 'waiting', 'done']),
  agentWork: AgentWork.optional(),
})
export type FreeTask = z.infer<typeof FreeTask>
export const TaskBoard = z.strictObject({
  more: z.boolean().optional(),
  workspaceId: WorkspaceId,
  tasks: z.array(AgentWork.extend({ packageId: PackageId })).max(5000),
  free: z.array(FreeTask).max(workListLimit).default([]),
})
export type TaskBoard = z.infer<typeof TaskBoard>
export type AnyTask = ActionPackage | DataWorkPackage | FreeTask

// The column of a task ---------------------------------------------------------

// When the evidence behind a task expires.
export function deadline(task: AnyTask) {
  if (!('workspaceId' in task)) return Infinity
  return Math.min(task.before.expiresAt, task.after?.expiresAt ?? Infinity)
}
// Expired evidence never hides a change on its way to the live website.
function ended(task: AnyTask) {
  return task.state === 'declined' || (task.state === 'expired' && task.agentWork?.lane !== 'live')
}
type Run = Pick<Operation, 'status'>
export const runLane = (run: Run): Lane =>
  run.status === 'running'
    ? 'working'
    : run.status === 'queued'
      ? 'planned'
      : run.status === 'completed'
        ? 'done'
        : 'review'
export function taskLane(task: AnyTask, run?: Run): Lane {
  if (ended(task) || task.state === 'done') return 'done'
  const work = task.agentWork
  // Reported by a connection and approved: only the next crawl decides.
  if (work?.implemented)
    return task.state === 'waiting'
      ? 'planned'
      : task.state === 'fixed' || task.state === 'improved'
        ? 'done'
        : 'review'
  if (!('workspaceId' in task) && task.state === 'waiting') return 'planned'
  // Agent work names its own column. A deferred task stays out of the plan.
  if (work) return work.lane
  if ('assignment' in task && task.state === 'open' && task.assignment?.approvedAt) return 'working'
  if (run && run.status !== 'completed') return runLane(run)
  if (task.state === 'fixed' || task.state === 'improved') return 'done'
  return task.state === 'waiting' ? 'planned' : 'review'
}
// An agent can start as long as nobody decided the task, nothing runs and no
// finished result or question waits. The server checks the same again.
export function startable(task: AnyTask) {
  const work = task.agentWork
  return (
    task.state === 'open' &&
    !work?.proposed &&
    !work?.asks &&
    (!work || work.lane === 'review' || work.lane === 'planned')
  )
}

// The most urgent first, then the oldest.
export const priorityRank = { high: 0, normal: 1, low: 2 } as const satisfies Record<
  TaskPriority,
  number
>

const dataOrigin = {
  ranking: 'rankings',
  answer_lab: 'answer_lab',
  comparison: 'comparison',
  gap: 'competitors',
  study: 'competitors',
  market: 'market',
  link: 'backlinks',
  spam: 'backlinks',
} as const satisfies Record<DataSource, OriginKind>
export const TaskSource = z.enum([
  'audit',
  'search',
  'ranking',
  'gap',
  'link',
  'market',
  'spam',
  'answer_lab',
  'comparison',
  'study',
  'free',
])
export type TaskSource = z.infer<typeof TaskSource>
export function taskSource(task: AnyTask): TaskSource {
  if (!('workspaceId' in task)) return 'free'
  if (task.kind === 'data') return task.source
  return task.kind === 'search' ? 'search' : 'audit'
}
// Who asked for the work. Agent work carries it, older packages name their source.
export function requesterOf(task: AnyTask): Requester {
  if (task.agentWork) return task.agentWork.requester
  if (!('workspaceId' in task)) return { kind: 'user', mine: false }
  if (task.kind === 'data') return { kind: 'source', source: dataOrigin[task.source] }
  return { kind: 'source', source: task.kind === 'search' ? 'search_console' : 'site_audit' }
}
// Pages and subject of a task: the rule, the search term, the competitor or the goal.
export function taskPages(task: AnyTask, origin: string): string[] {
  if (!('workspaceId' in task)) return task.pages
  if (task.before.state !== 'retained' || !task.before.snapshot) return []
  if ('group' in task.before && task.before.group)
    return task.before.group.pages.map((path) => (path.startsWith('/') ? origin + path : path))
  const found = task.before.snapshot
  if (task.kind === 'data' && task.source === 'gap') return task.targetPage ? [task.targetPage] : []
  if ('path' in found) return [origin + found.path]
  return 'url' in found && found.url ? [found.url] : []
}
type Snapshot = NonNullable<
  Extract<Exclude<AnyTask, FreeTask>['before'], { state: 'retained' }>['snapshot']
>
export function taskSubject(task: AnyTask): string | null {
  if (!('workspaceId' in task)) return task.goal
  if (task.before.state !== 'retained' || !task.before.snapshot) return null
  return findingSubject(task.before.snapshot)
}
export function findingSubject(found: Snapshot): string | null {
  if ('rule' in found) return found.rule
  if ('question' in found) return found.question
  if ('keyword' in found) return found.keyword
  if ('query' in found) return found.query ?? found.url
  if (found.source === 'study') return found.rival
  return found.source === 'spam' ? found.domain : found.url
}

// List and reading ---------------------------------------------------------------

export const TaskItem = z.strictObject({
  startReason: AgentStartReason.optional(),
  packageId: PackageId,
  // The number in the address of the app.
  number: z.int().positive(),
  source: TaskSource,
  // What a person reads: a finding with its page or an idea in the language of the website, else the
  // subject.
  title: z.string().nullable(),
  // The rule, search term, competitor or page. The rule is a code.
  subject: z.string().nullable(),
  goal: z.string().nullable(),
  pages: z.array(z.string()),
  priority: TaskPriority,
  lane: Lane,
  state: z.string().max(40),
  requester: Requester,
  assigneeId: z.uuid().nullable(),
  agentId: AgentId.nullable(),
  // Somebody works on it now.
  running: z.boolean(),
  // A result waits for its approval, or a question for its answer.
  resultWaiting: z.boolean(),
  questionOpen: z.boolean(),
  // Somebody can start on it now.
  free: z.boolean(),
  createdAt: at,
  changedAt: at,
  deferredUntil: at.nullable(),
})
export type TaskItem = z.infer<typeof TaskItem>
export const TaskQuery = z.strictObject({
  lane: Lane.optional(),
  source: TaskSource.optional(),
  priority: TaskPriority.optional(),
  // A membership, or none for tasks without a responsible person.
  assignee: z.union([z.uuid(), z.literal('none')]).optional(),
  agent: AgentId.optional(),
  page: z.string().trim().min(1).max(1024).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  updatedSince: at.optional(),
  // Deferred tasks stay out unless asked for.
  deferred: z.boolean().default(false),
  // Only what somebody can start on now.
  free: z.boolean().default(false),
  sort: z
    .enum(['changedAt', '-changedAt', 'createdAt', '-createdAt', '-priority'])
    .default('-changedAt'),
  limit: z.int().min(1).max(500).default(50),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
})
export type TaskQuery = z.input<typeof TaskQuery>
export const TaskPage = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(TaskItem),
  total: z.int().nonnegative(),
  nextCursor: z.string().nullable(),
})
export type TaskPage = z.infer<typeof TaskPage>

// The work of a website at a glance, with the one thing to do next.
const counted = z.strictObject({
  value: z.int().nonnegative(),
  // The same in the period compared with.
  previous: z.int().nonnegative().nullable(),
})
export const nextWork = ['approve', 'answer', 'start'] as const
export const WorkSummary = z.strictObject({
  workspaceId: WorkspaceId,
  // Now: not finished and not deferred, and what of it waits for a person or is worked on.
  open: z.int().nonnegative(),
  results: z.int().nonnegative(),
  questions: z.int().nonnegative(),
  running: z.int().nonnegative(),
  // In the period.
  created: counted,
  live: counted,
  next: TaskItem.pick({ packageId: true, number: true, subject: true, goal: true })
    .extend({ step: z.enum(nextWork) })
    .nullable(),
  changedAt: at.nullable(),
})
export type WorkSummary = z.infer<typeof WorkSummary>
// Results first, then questions, each the longest waiting one. Otherwise the most
// important task nobody works on.
export function nextTask(items: readonly TaskItem[]): WorkSummary['next'] {
  const waiting = items.toSorted((a, b) => a.changedAt - b.changedAt)
  const [start] = items
    .filter((item) => item.free)
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.createdAt - b.createdAt)
  const found = {
    approve: waiting.find((item) => item.resultWaiting),
    answer: waiting.find((item) => item.questionOpen),
    start,
  }
  const step = nextWork.find((name) => found[name])
  const item = step && found[step]
  if (!item) return null
  const { packageId, number, subject, goal } = item
  return { packageId, number, subject, goal, step }
}

export const TaskClaim = z.strictObject({
  packageId: PackageId,
  runId: AgentRunId,
  leaseUntil: at,
  claimedAt: at,
})
export type TaskClaim = z.infer<typeof TaskClaim>
// Everything somebody needs to work on one task. With `since` the history holds
// only later steps: instructions, answers, decisions, notes.
export const TaskReading = z.strictObject({
  item: TaskItem,
  detail: TaskDetail,
  evidence: WorkBrief.shape.evidence,
  constraints: WorkBrief.shape.constraints,
  finding: z.union([ActionPackage, DataWorkPackage, FreeTask]).nullable(),
  // How the audit rule or the suggestion is worked off: the goal until somebody writes one. The brief keeps none of its own,
  // because agents may take a task that has a goal.
  fix: z.string().nullable(),
  company: CompanyFacts.nullable(),
  // The own claim, when there is one.
  claim: TaskClaim.nullable(),
  // The number of the last step, for the next `since`.
  lastStep: z.int().nonnegative(),
})
export type TaskReading = z.infer<typeof TaskReading>

// Working on a task ---------------------------------------------------------------

export const claimLimits = { minutes: 240, usualMinutes: 60, open: 10, created: 10 } as const
const minutes = z.int().min(5).max(claimLimits.minutes).default(claimLimits.usualMinutes)
const who = { provider: ModelProvider.optional(), model: ModelName.optional() }
export const ClaimWork = z.strictObject({ ...who, minutes, key })
export type ClaimWork = z.input<typeof ClaimWork>
// The next task in the order of priority and age.
export const ClaimNext = ClaimWork.extend({
  source: TaskSource.optional(),
  priority: TaskPriority.optional(),
  page: TaskQuery.shape.page,
})
export type ClaimNext = z.input<typeof ClaimNext>
export const WorkClaimed = z.strictObject({
  packageId: PackageId,
  status: z.enum(['claimed', 'same']),
  runId: AgentRunId,
  leaseUntil: at,
})
export type WorkClaimed = z.infer<typeof WorkClaimed>
// The claim is named by its run or its task.
export const ReportWork = z.strictObject({ note: text(500), minutes, key })
export type ReportWork = z.input<typeof ReportWork>
export const AskQuestion = z.strictObject({
  question: text(500),
  options: z.array(text(120)).min(2).max(6).optional(),
  minutes,
  key,
})
export type AskQuestion = z.input<typeof AskQuestion>
export const WorkNoted = z.strictObject({
  status: z.enum(['added', 'same']),
  seq: z.int().positive().nullable(),
  leaseUntil: at,
})
export type WorkNoted = z.infer<typeof WorkNoted>
export const ReleaseWork = z.strictObject({ note: text(500).optional() })
export type ReleaseWork = z.infer<typeof ReleaseWork>
// Complete new contents of up to 16 files of the connected project, based on the
// version that was read. A person approves them together with the instruction.
export const TaskFiles = z.strictObject({
  base: RepositorySelection.shape.commit,
  files: z
    .array(z.strictObject({ path: RepositoryPath, content: z.string().max(fileLimit('.json')) }))
    .min(1)
    .max(16),
})
export type TaskFiles = z.infer<typeof TaskFiles>
export const SubmitResult = z
  .strictObject({
    kind: ResultKind,
    summary: text(4000),
    // The brief the work is based on. A later instruction refuses the result.
    briefVersion: z.int().positive(),
    body: ResultBody,
    change: TaskFiles.optional(),
    key,
  })
  .refine(({ kind, body }) => !['instruction', 'research'].includes(kind) || body.steps.length > 0, {
    path: ['body', 'steps'],
  })
  .refine(({ kind, body }) => kind !== 'pull_request' || body.url, { path: ['body', 'url'] })
  .refine(({ kind, change }) => !change || kind === 'instruction', { path: ['change'] })
export type SubmitResult = z.infer<typeof SubmitResult>
export const ResultSubmitted = z.strictObject({
  content: ContentGate,
  status: z.enum(['ready', 'same']),
  proposalId: ProposalId,
})
export type ResultSubmitted = z.infer<typeof ResultSubmitted>
export const LinkTask = z.strictObject({ kind: TaskLinkKind, target: z.uuid() })
export type LinkTask = z.infer<typeof LinkTask>
export const TaskLinked = z.strictObject({ status: z.enum(['added', 'same']), linkId: z.uuid() })

// Opening and changing tasks --------------------------------------------------------

export const TaskSuggestion = DataSuggestion
export type TaskSuggestion = z.infer<typeof TaskSuggestion>
export const TaskPageInput = z.strictObject({ text: text(2500) })
export const TaskPageMatches = z.strictObject({ pages: z.array(PublicPage).max(3) })
export const FreeTaskInput = z.strictObject({
  gone: z
    .strictObject({
      by: z.enum(['page', 'query']),
      name: text(1024).refine((value) => value.isWellFormed()),
    })
    .optional(),
  // What the task is about, such as "link:example.org". The same subject is the same
  // task, whatever its wording and language. Without one goal and pages decide.
  subject: z
    .string()
    .regex(/^[a-z]{2,20}:\S{1,200}$/)
    .optional(),
  goal: text(500).refine(visibleText, visibleIssue),
  rationale: text(2000),
  pages: pages.default([]),
  evidence: z.array(StatedEvidence).max(20).default([]),
  acceptance: z.array(text(300)).max(20).default([]),
  // When the data behind it was read. If the last task about this is done, only later data opens
  // the next one, once the effect of the change is measured or 28 days are over.
  measuredAt: at.optional(),
})
export const CreateTask = z.discriminatedUnion('from', [
  z.strictObject({
    from: z.literal('free'),
    task: FreeTaskInput,
    priority: TaskPriority.default('normal'),
  }),
  z.strictObject({
    from: z.literal('finding'),
    finding: CreatePackage,
    priority: TaskPriority.default('normal'),
  }),
  z.strictObject({
    from: z.literal('search'),
    search: CreateSearchWork,
    priority: TaskPriority.default('normal'),
  }),
  // One entry of the suggestions.
  z.strictObject({
    from: z.literal('suggestion'),
    ref: z.string().min(1).max(200),
    priority: TaskPriority.default('normal'),
  }),
])
export type CreateTask = z.input<typeof CreateTask>
// dismissed: people removed this task before. It is not opened again.
export const TaskCreated = z.strictObject({
  status: z.enum(['created', 'same', 'dismissed']),
  packageId: PackageId,
  // The done task about the same matter that this one follows.
  previousId: PackageId.optional(),
})
export type TaskCreated = z.infer<typeof TaskCreated>
export const UpdateTask = z
  .strictObject({
    priority: TaskPriority.optional(),
    // The membership of the responsible person, null for nobody. Managers only.
    assignee: z.uuid().nullable().optional(),
    // A person stands behind the words of programs in this version of the brief.
    confirm: z.int().positive().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined))
export type UpdateTask = z.infer<typeof UpdateTask>
export const TaskApproved = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  status: z.enum(['approved', 'same']),
  target: z.enum(['start', 'result']),
})
export const StopResult = z.strictObject({
  workspaceId: WorkspaceId,
  packageId: PackageId,
  // stopping: ends before its next model call and pays what it used.
  status: z.enum(['stopping', 'stopped', 'idle']),
})
export type StopResult = z.infer<typeof StopResult>
export const TaskChanged = z.strictObject({
  packageId: PackageId,
  status: z.enum(['changed', 'same', 'restored']),
})
export type TaskChanged = z.infer<typeof TaskChanged>
export const BulkTasks = z.strictObject({
  packageIds: z.array(PackageId).min(1).max(100),
  change: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('priority'), priority: TaskPriority }),
    z.strictObject({ action: z.literal('assign'), assignee: z.uuid().nullable() }),
    RemoveTask.extend({ action: z.literal('remove') }),
    z.strictObject({ action: z.literal('restore') }),
  ]),
})
export type BulkTasks = z.infer<typeof BulkTasks>
export const BulkChanged = z.strictObject({
  changed: z.array(PackageId),
  skipped: z.array(
    z.strictObject({
      packageId: PackageId,
      reason: z.enum(['not_found', 'conflict', 'limit_reached']),
    }),
  ),
})
export type BulkChanged = z.infer<typeof BulkChanged>
export const FinishTask = z.strictObject({ done: z.boolean() })
// waiting: no crawl or measurement after the change could answer it yet.
export const TaskChecked = z.strictObject({ packageId: PackageId, state: z.string().max(40) })
export type TaskChecked = z.infer<typeof TaskChecked>

// Runs of agents and connections ----------------------------------------------------

export const AgentRunQuery = z.strictObject({
  states: z.array(AgentRunState).min(1).max(AgentRunState.options.length).optional(),
  agent: AgentId.optional(),
  packageId: PackageId.optional(),
  // Start of the run, both ends included.
  from: at.optional(),
  to: at.optional(),
  limit: z.int().min(1).max(200).default(50),
  // The last run of the page before.
  cursor: z
    .string()
    .regex(/^\d{13}\.[0-9a-f-]{36}$/)
    .optional(),
})
export type AgentRunQuery = z.input<typeof AgentRunQuery>
export const AgentRunPage = z.strictObject({
  workspaceId: WorkspaceId,
  // Whether this person may see costs. Without it every amount is null.
  costs: z.boolean(),
  items: z.array(AgentRun),
  nextCursor: z.string().nullable(),
})
export type AgentRunPage = z.infer<typeof AgentRunPage>
// One run with what it did in its task and what it handed in.
export const AgentRunReading = z.strictObject({
  run: AgentRun,
  steps: TaskDetail.shape.steps,
  results: TaskDetail.shape.results,
})
export type AgentRunReading = z.infer<typeof AgentRunReading>

// What the work brought over a free period -------------------------------------------

// A change belongs to the day it went live. Clicks compare the 28 days before with
// the 28 days after of measurements that are finished, no page counts twice.
const ImpactSum = z.strictObject({
  live: z.int().nonnegative(),
  measuring: z.int().nonnegative(),
  measured: z.int().nonnegative(),
  counted: z.int().nonnegative().describe('Measured changes included in the click totals.'),
  clicksBefore: z.int().nonnegative().nullable(),
  clicksAfter: z.int().nonnegative().nullable(),
  // Null without the right to see costs.
  cents: z.int().nonnegative().nullable(),
  // Of the changes an agent was paid for.
  centsPerChange: z.int().nonnegative().nullable(),
})
export type ImpactSum = z.infer<typeof ImpactSum>
export const ImpactQuery = PeriodRequest.extend({
  agent: AgentId.optional(),
  limit: z.int().min(1).max(200).default(50),
  cursor: TaskQuery.shape.cursor,
})
export type ImpactQuery = z.input<typeof ImpactQuery>
export const WorkImpact = z.strictObject({
  workspaceId: WorkspaceId,
  connection: ImpactConnection,
  current: ImpactSum,
  compare: ImpactSum.nullable(),
  series: z.array(Window.extend({ sum: ImpactSum })).nullable(),
  // Null: people and connections without an agent of the team.
  agents: z.array(z.strictObject({ agentId: AgentId.nullable(), sum: ImpactSum })),
  items: z.array(
    ImpactMeasurement.extend({ agentId: AgentId.nullable(), chargedCents: ImpactSum.shape.cents }),
  ),
  total: z.int().nonnegative(),
  nextCursor: z.string().nullable(),
})
export type WorkImpact = z.infer<typeof WorkImpact>

// What asks for a person or went wrong. Notification rules choose from these.
export const ActionEventKind = z.enum(['result_waiting', 'question_open', 'run_failed', 'not_live'])
export type ActionEventKind = z.infer<typeof ActionEventKind>
export const ActionEvent = z.strictObject({
  kind: ActionEventKind,
  at,
  packageId: PackageId,
  number: z.int().positive(),
  // Stable per event, so nobody is told twice.
  reference: z.string().max(80),
})
export type ActionEvent = z.infer<typeof ActionEvent>
export * from './suggestion-review.ts'
