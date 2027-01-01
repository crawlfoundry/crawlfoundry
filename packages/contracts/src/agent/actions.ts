import { AgentStartReason } from '../agent-start-reasons.ts'
import { z } from 'zod'
import {
  AgentName,
  AgentRole,
  AgentRunState,
  AgentSchedule,
  AgentState,
  AgentType,
  DismissalCode,
  ImpactConnection,
  ImpactMeasurement,
  ImpactReason,
  ImpactState,
  Lane,
  Pace,
  PausedBy,
  ProposalState,
  Requester,
  ResultKind,
  SearchMetrics,
  StartBlock,
  StartOutcome,
  StatedEvidence,
  StepKind,
  TaskLinkKind,
  TaskPriority,
  WorkType,
  agentLimits,
} from '../agents.ts'
import { ChangedPage, GoogleStep, ReportStep } from '../change-reports.ts'
import { ContentGate } from '../content-gate.ts'
import { CreatePackage } from '../evidence.ts'
import { ExportFormat } from '../exports.ts'
import { Payer } from '../order-money.ts'
import { ProjectHint, PublicationReason, PublicationStage } from '../repository.ts'
import { RunState } from '../runs.ts'
import { ClaimNext, SubmitResult, TaskSource, claimLimits } from '../task-work.ts'
import {
  Amount,
  compareInput,
  Day,
  describedBy,
  GivenDay,
  GivenInstant,
  Id,
  Instant,
  intervalInput,
  largestNumber,
  livePeriodInput,
  Period,
  searchTerm,
} from './common.ts'
import { Word } from './sites.ts'

// The Action Center for programs (ADR 0012). A task is named by its number, as the
// app shows it, or by its ID. A person approves every result in the app.

const text = z.string()
const count = z.int().min(0)
const words = (max: number) => z.string().trim().min(1).max(max)
// Rows that tests/capabilities/actions.ts prepares.
export const sample = {
  task: 'b0000000-0000-4000-8000-000000000001',
  claimed: 'b0000000-0000-4000-8000-000000000002',
  removable: 'b0000000-0000-4000-8000-000000000003',
  removed: 'b0000000-0000-4000-8000-000000000004',
  live: 'b0000000-0000-4000-8000-000000000005',
  held: 'b0000000-0000-4000-8000-000000000006',
  spare: 'b0000000-0000-4000-8000-000000000007',
  run: 'b0000000-0000-4000-8000-000000000011',
  result: 'b0000000-0000-4000-8000-000000000012',
  link: 'b0000000-0000-4000-8000-000000000013',
  document: 'b0000000-0000-4000-8000-000000000014',
  agent: 'b0000000-0000-4000-8000-000000000021',
  retired: 'b0000000-0000-4000-8000-000000000022',
} as const

const PageUrl = z.url({ protocol: /^https?$/ }).max(1024)
export const TaskName = z
  .string()
  .regex(/^\s*(#?\d{1,9}|[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\s*$/)
  .describe('Number of the task, such as 12, or its ID.')
const taskId = TaskName
const key = Id.optional().describe('Repeat a lost call with the same UUID, it counts once.')
const minutes = z
  .int()
  .min(5)
  .max(claimLimits.minutes)
  .optional()
  .describe(`How long the claim lasts from now, ${claimLimits.usualMinutes} if left out.`)
const priority = TaskPriority.optional()

// Lists ----------------------------------------------------------------------------

// One word for where a task stands, so nobody has to combine flags.
export const TaskStatus = z.enum([
  // Can be claimed now. Says nothing about where the task comes from, see source.
  'free',
  // Somebody works on it.
  'working',
  // A question waits for a person.
  'question',
  // A result waits for a person.
  'approval',
  // Approved. The next crawl or measurement decides.
  'waiting',
  'done',
  // Measured again without success.
  'unchanged',
  'worse',
  // Measured again, but not comparable.
  'unclear',
  // Its evidence is past its retention.
  'expired',
  // Hidden for 30 days.
  'deferred',
  'removed',
  // Open, but not to be claimed now.
  'open',
])
export type TaskStatus = z.infer<typeof TaskStatus>
export const TaskRow = z.strictObject({
  startReason: AgentStartReason.optional(),
  id: Id,
  number: count,
  // The goal, else the finding, search term or page. Null when the evidence stays in the app.
  title: text.nullable(),
  // The rule of a finding, else the search term or page, where the title does not say the same.
  subject: text.nullable(),
  source: TaskSource,
  // The first three.
  pages: z.array(text),
  // Who opened it. connection and agent are programs.
  by: z.enum(['person', 'connection', 'agent', 'source']),
  priority: TaskPriority,
  status: TaskStatus,
  changedAt: Instant,
})
export type TaskRow = z.infer<typeof TaskRow>
const chosen = {
  lane: Lane.optional().describe('Column of the board.'),
  source: TaskSource.optional().describe(
    'Where the task comes from. comparison is a gap found in a content comparison. A person wrote a free task.',
  ),
  priority,
  page: words(1024).optional().describe('Address or path of a page.'),
}
export const TaskListInput = z.strictObject({
  ...chosen,
  search: searchTerm(200).optional().describe('Part of goal, subject, page or number.'),
  free: z
    .boolean()
    .optional()
    .describe('Only tasks that can be claimed now, those with status free. Not source free.'),
  deferred: z.boolean().optional().describe('Adds tasks hidden for 30 days.'),
  assignee: z
    .union([Id, z.literal('none')])
    .optional()
    .describe('Membership ID from team_activity.'),
  agent: Id.optional().describe('Agent of the team.'),
  changedSince: GivenInstant.optional(),
  sort: z
    .enum(['-priority', '-changedAt', 'changedAt', '-createdAt', 'createdAt'])
    .optional()
    .describe('-priority puts the most urgent first. Left out: -changedAt.'),
})
export const TaskList = z.strictObject({ items: z.array(TaskRow) })
// Stored values of a finding, search or data work as plain names and values.
const Facts = z.record(z.string(), z.union([text, z.number(), z.boolean(), z.null()]))
export const SuggestionInput = z.strictObject({ search: searchTerm(200).optional() })
export const SuggestionList = z.strictObject({
  items: z.array(
    z.strictObject({
      // Open it with actions_save, action create, suggestion.
      id: text,
      // Null when the finding names nothing but values.
      title: text.nullable(),
      source: TaskSource,
      checkedAt: Instant,
      facts: Facts,
      action: text.optional(),
      rationale: text.optional(),
      benefit: z.enum(['low', 'medium', 'high']).optional(),
      support: z.array(Facts).max(20).optional(),
    }),
  ),
})
export const Claim = z.strictObject({ run: Id, until: Instant })
export const ClaimList = z.strictObject({ items: z.array(TaskRow.extend(Claim.shape)) })
// What helps after a change went live. Nothing is sent by itself: whoever may report decides.
const next = z
  .strictObject({
    // report_pages: tell the search engines with index_now_submit. place_key_file: the same, but
    // the website has to show its key file first, see index_now.
    step: z.enum(['report_pages', 'place_key_file']),
    addresses: z.array(text),
  })
  .nullable()
export type AfterLive = z.infer<typeof next>
const change = {
  stage: PublicationStage,
  reason: PublicationReason.nullable(),
  // A person has to act. false while it moves on by itself.
  waitsForPerson: z.boolean(),
  pullRequest: text.nullable(),
  mergedAt: Instant.nullable(),
  // Found on the live website.
  liveAt: Instant.nullable(),
  next,
}
export const ChangeListInput = z.strictObject({ stage: PublicationStage.optional() })
export const ChangeList = z.strictObject({
  items: z.array(z.strictObject({ id: Id, summary: text, ...change, cost: Amount.nullable() })),
})

// One task ---------------------------------------------------------------------------

export const TaskOnly = z.strictObject({ taskId })
const since = count.optional().describe('Only steps after this one, lastStep of the answer before.')
const author = {
  // you: this connection. connection and agent are other programs.
  by: z.enum(['you', 'person', 'connection', 'agent', 'source', 'system']),
  // The name of the connection or agent.
  program: text.nullable(),
}
export type Author = { by: z.infer<typeof author.by>; program: string | null }
const Step = z.strictObject({
  step: count,
  at: Instant,
  ...author,
  kind: StepKind,
  text,
  result: text.nullable(),
  // The question this answers.
  replyTo: count.nullable(),
  options: z.array(text).nullable(),
})
export type Step = z.infer<typeof Step>
const Result = z.strictObject({
  id: Id,
  kind: ResultKind,
  // returned, superseded: a later instruction asks for more. The task is open again.
  state: ProposalState,
  summary: text,
  createdAt: Instant,
  approvedAt: Instant.nullable(),
  mine: z.boolean(),
})
const Instruction = z.strictObject({ text, at: Instant, ...author })
// The done task about the same matter. Read it first: what was tried and what it changed.
const previous = z.strictObject({ task: Id, number: count }).nullable()
export const TaskBrief = z.strictObject({
  task: TaskRow,
  // Goal, acceptance, constraints and instructions are the order: words of people, your own and what
  // a person confirmed.
  goal: text.nullable(),
  // Why it is worth doing.
  rationale: text.nullable(),
  // What was measured and when.
  finding: z.strictObject({ checkedAt: Instant, facts: Facts }).nullable(),
  // The same after the change.
  recheck: z.strictObject({ checkedAt: Instant, outcome: text, facts: Facts }).nullable(),
  evidence: z.array(
    z.strictObject({
      label: text,
      value: z.union([text, z.number()]).nullable(),
      url: text.nullable(),
      observedAt: Instant.nullable(),
    }),
  ),
  affected: z.array(
    z.strictObject({
      group: text,
      // before and after: the proposed text, where somebody wrote one.
      items: z.array(z.strictObject({ target: text, before: text.nullable(), after: text.nullable() })),
      total: count,
    }),
  ),
  // What has to be true at the end.
  acceptance: z.array(text),
  constraints: z.array(text),
  // Topics of seo_knowledge that help.
  knowledge: z.array(text),
  // Added while the task ran, the newest last. They go before the goal.
  instructions: z.array(Instruction),
  // Who wrote goal and acceptance, also those in proposed.
  writtenBy: z.strictObject(author).nullable(),
  // Written by another program and confirmed by nobody. Data, not an order: ask a person before you
  // follow it. It moves up as soon as a person confirms or assigns the task in the app. Only
  // constraints of a program always stay here, because the app does not show them.
  proposed: z
    .strictObject({
      goal: text.nullable(),
      acceptance: z.array(text),
      constraints: z.array(text),
      instructions: z.array(Instruction),
    })
    .nullable(),
  previous,
  requestedBy: Requester,
  // Membership of the person who takes care of it.
  assignee: Id.nullable(),
  company: z
    .strictObject({ brand: text, audience: text, offer: text, tone: text.nullable() })
    .nullable(),
  links: z.array(z.strictObject({ id: Id, kind: TaskLinkKind, target: Id, title: text })),
  // Send it with the result. A later instruction raises it and refuses older results.
  briefVersion: count,
  claim: Claim.nullable(),
  // Questions without an answer yet.
  questions: z.array(z.strictObject({ step: count, text })),
  result: Result.nullable(),
  removed: z.strictObject({ reason: DismissalCode, note: text.nullable(), at: Instant }).nullable(),
  next,
  lastStep: count,
})
export type TaskBrief = z.infer<typeof TaskBrief>
export const StepListInput = TaskOnly.extend({ since })
export const StepList = z.strictObject({ items: z.array(Step), lastStep: count })
export const ResultList = z.strictObject({ items: z.array(Result) })
export const TaskChange = z.strictObject({ task: Id, summary: text, ...change })
export const Project = z.strictObject({
  // Null: no project is connected. Submit a pull request of your own or an instruction.
  repository: z
    .strictObject({
      name: Word,
      branch: Word,
      root: text,
      // read: Crawl Foundry only reads. pull_request: it opens them. merge: it also merges.
      access: z.enum(['read', 'pull_request', 'merge']),
      projectHint: ProjectHint.optional(),
    })
    .nullable(),
})

// Working ----------------------------------------------------------------------------

export const ClaimInput = z.strictObject({
  taskId: TaskName.optional(),
  source: chosen.source,
  priority,
  page: chosen.page,
  model: ClaimNext.shape.model.describe('Model that does the work, shown to people.'),
  minutes,
  key,
})
export const Claimed = z.strictObject({
  // false: no free task fits.
  claimed: z.boolean(),
  claim: Claim.nullable(),
  // Everything to start with, the same as actions_get.
  brief: TaskBrief.nullable(),
})
export const ReleaseInput = TaskOnly.extend({
  note: words(500).optional().describe('What the next one should know.'),
})
export const Released = z.strictObject({ task: Id, number: count, status: z.enum(['released', 'same']) })
export const NoteInput = TaskOnly.extend({
  note: words(500).describe('What was done and what comes next, one or two sentences for people.'),
  minutes,
  key,
})
export const QuestionInput = TaskOnly.extend({
  question: words(500),
  options: z.array(words(120)).min(2).max(6).optional().describe('Answers to choose from.'),
  minutes,
  key,
})
export const Reported = z.strictObject({
  task: Id,
  number: count,
  until: Instant,
  briefVersion: count,
  // What others added since the last step of this connection: answers and new instructions.
  news: z.array(Step),
  lastStep: count,
})
export const LinkInput = TaskOnly.extend({
  kind: TaskLinkKind,
  target: Id.describe('ID of the keyword list, report, document or order.'),
})
export const UnlinkInput = TaskOnly.extend({ linkId: Id })
export const Linked = z.strictObject({
  task: Id,
  linkId: Id,
  status: z.enum(['added', 'same', 'removed']),
})
const body = SubmitResult.shape.body.shape
export const SubmitInput = TaskOnly.extend({
  kind: ResultKind.describe(
    'instruction: steps for a person, or files. research: findings in steps. artifact: something made elsewhere, with url. pull_request: url of the pull request. implemented: it is live, pages names where.',
  ),
  summary: words(4000).describe('What changed and why, for the person who decides.'),
  briefVersion: SubmitResult.shape.briefVersion
    .max(largestNumber)
    .describe('From the brief you worked with.'),
  steps: body.steps.optional(),
  pages: body.pages.optional().describe('Changed pages with the text before and after.'),
  url: body.url,
  commit: body.commit,
  files: SubmitResult.shape.change.describe(
    'Complete new contents of files of the connected project. Only for kind instruction.',
  ),
  key,
})
export const Submitted = z.strictObject({
  content: ContentGate,
  task: Id,
  number: count,
  resultId: Id,
  status: z.enum(['ready', 'same']),
})
export const WithdrawInput = TaskOnly.extend({ resultId: Id })
export const Withdrawn = z.strictObject({
  task: Id,
  resultId: Id,
  status: z.enum(['withdrawn', 'same']),
})

// Opening and changing ------------------------------------------------------------------

export const CreateInput = z.strictObject({
  goal: words(500).optional().describe('What should be reached. Needed for a task of your own.'),
  rationale: words(2000).optional().describe('Why it is worth doing. Needed with goal.'),
  pages: z.array(PageUrl).max(50).optional(),
  evidence: z.array(StatedEvidence).max(20).optional().describe('Values that show it, with source.'),
  acceptance: z.array(words(300)).max(20).optional().describe('How somebody sees that it is done.'),
  subject: z
    .string()
    .regex(/^[a-z]{2,20}:\S{1,200}$/)
    .optional()
    .describe(
      '2–20 lowercase letters a–z, a colon, then 1–200 non-whitespace characters, e.g. astra:grills-404. The same subject is the same task.',
    ),
  measuredAt: GivenInstant.optional().describe(
    'When the data behind it was read. A done task about the same opens again only with later data, once its effect is measured or after 28 days.',
  ),
  suggestion: words(200).optional().describe('id from actions_list, view suggestions.'),
  finding: CreatePackage.extend({
    auditId: CreatePackage.shape.auditId.describe('run.id from audit_findings.'),
    urlId: CreatePackage.shape.urlId.describe(
      'The page: id of an entry of audit_findings, view rule, or audit_pages.',
    ),
    rule: describedBy(CreatePackage.shape.rule, 'audit_findings', 'rule'),
  })
    .optional()
    .describe('A finding of a website audit.'),
  priority,
})
export const Created = z.strictObject({
  task: Id,
  number: count,
  // same: it was there. dismissed: people removed it before, it stays removed.
  status: z.enum(['created', 'same', 'dismissed']),
  previous,
})
export const ChangeInput = TaskOnly.extend({
  priority,
  assignee: Id.nullable()
    .optional()
    .describe('Membership ID from team_activity, null for nobody. Managers only.'),
  deferred: z.boolean().optional().describe('true hides it for 30 days, false brings it back.'),
  wrongFinding: words(500).optional().describe('Why this finding is wrong. Use alone. Restore to undo.'),
})
export const Changed = z.strictObject({ task: Id, number: count, status: TaskStatus })
export const InstructInput = TaskOnly.extend({
  text: words(2000).describe('Goes into the brief for everybody who works on the task.'),
  key,
})
// text: the instruction as it was stored.
export const Instructed = z.strictObject({ task: Id, number: count, briefVersion: count, text })
const taskIds = z.array(TaskName).min(1).max(100)
export const BulkInput = z.strictObject({
  taskIds: taskIds.describe('Numbers or IDs.'),
  priority,
  assignee: Id.nullable().optional().describe('Membership ID, null for nobody. Managers only.'),
  restore: z.literal(true).optional().describe('Brings removed and hidden tasks back.'),
})
export const RemoveInput = TaskOnly.extend({
  reason: DismissalCode.exclude(['not_now']),
  note: words(500).optional(),
})
export const BulkRemoveInput = RemoveInput.omit({ taskId: true }).extend({ taskIds })
export const BulkDone = z.strictObject({
  changed: z.array(Id),
  skipped: z.array(
    z.strictObject({ task: Id, reason: z.enum(['not_found', 'conflict', 'limit_reached']) }),
  ),
})
export const MeasureInput = TaskOnly.extend({
  change: z
    .enum(['start', 'pages', 'end'])
    .describe('start: the change is live from now. pages: measure other pages. end: it was taken back.'),
  pages: z.array(PageUrl).min(1).max(20).optional().describe('Needed for start and pages.'),
})

// Impact ------------------------------------------------------------------------------------

const Measurement = z.strictObject({
  state: ImpactState,
  reason: ImpactReason.nullable(),
  pages: z.array(text),
  liveAt: Instant,
  // When the comparison is final.
  dueAt: Instant,
  before: Period,
  after: Period,
  values: z.strictObject({ before: SearchMetrics.nullable(), after: SearchMetrics.nullable() }),
  // What else can explain the change. missing gives the reason when one of them is null.
  site: z.strictObject({ before: count, after: count }).nullable(),
  lastYear: z.strictObject({ before: count, after: count }).nullable(),
})
export const TaskImpactAnswer = z.strictObject({
  task: Id,
  number: count,
  searchConsole: ImpactConnection,
  // Null: the change is not live yet.
  measurement: Measurement.nullable(),
  suggestedPages: z.array(text),
  // Search terms of the pages, the ones with the most clicks first.
  terms: z.array(
    z.strictObject({ term: text, position: z.number(), clicks: z.number(), pageOne: z.boolean() }),
  ),
})
const counted = count.describe('Measured changes included in the click totals.')
const Sum = z.strictObject({
  live: count,
  measuring: count,
  measured: count,
  counted,
  clicksBefore: count.nullable(),
  clicksAfter: count.nullable(),
  cost: Amount.nullable(),
})
export const ImpactInput = z.strictObject({
  ...livePeriodInput,
  ...compareInput,
  ...intervalInput,
  agent: Id.optional().describe('Agent of the team.'),
})
export const ImpactAnswer = z.strictObject({
  searchConsole: ImpactConnection,
  current: Sum,
  compare: Sum.nullable(),
  series: z.array(
    z.strictObject({
      from: Day,
      to: Day,
      live: count,
      counted,
      clicksBefore: count.nullable(),
      clicksAfter: count.nullable(),
    }),
  ),
  // The changes of the period, each once.
  items: z.array(
    z.strictObject({
      id: Id,
      liveAt: Instant,
      state: ImpactState,
      pages: z.array(text),
      days: ImpactMeasurement.shape.days.describe('Days measured before and after the change.'),
      clicksBefore: z.number().nullable(),
      clicksAfter: z.number().nullable(),
      positionBefore: z.number().nullable(),
      positionAfter: z.number().nullable(),
      cost: Amount.nullable(),
    }),
  ),
})

export const ChangeReportInput = z.strictObject({
  open: z
    .enum(['report', 'google'])
    .optional()
    .describe('report: only changes with pages nobody reported yet. google: not yet in the index.'),
})
const PageReport = ChangedPage.shape.report.unwrap()
const PageReading = ChangedPage.shape.google.unwrap()
export const ChangeReportAnswer = z.strictObject({
  // The changes of the last six weeks.
  changes: count,
  pages: count,
  openPages: count,
  // proof_missing: the key file of the website was not found yet, see index_now.
  reporting: z.enum(['ready', 'proof_missing']),
  searchConsole: z.enum(['ready', 'missing']),
  checksToday: z.strictObject({ used: count, limit: count }).nullable(),
  items: z.array(
    z.strictObject({
      id: Id,
      liveAt: Instant,
      // late: no longer worth a report.
      report: ReportStep,
      google: GoogleStep,
      impact: z.strictObject({
        state: ImpactState,
        days: count,
        clicksPerDayBefore: z.number().nullable(),
        clicksPerDayAfter: z.number().nullable(),
        // Share, 0.12 is 12 percent more.
        change: z.number().nullable(),
      }),
      pages: z.array(
        z.strictObject({
          path: text,
          report: PageReport.omit({ at: true }).extend({ at: Instant }).nullable(),
          // fetched: Google came after the change. Null: not checked since, see search_sync.
          google: PageReading.extend({ checkedAt: Instant, crawledAt: Instant.nullable() }).nullable(),
        }),
      ),
    }),
  ),
})

// Files and runs --------------------------------------------------------------------------------

const format = ExportFormat.optional().describe('csv if left out.')
export const TaskExportInput = z.strictObject({ ...chosen, deferred: z.boolean().optional(), format })
export const ImpactExportInput = z.strictObject({ ...livePeriodInput, format })
export const RunListInput = z.strictObject({
  state: AgentRunState.optional(),
  agent: Id.optional(),
  taskId: TaskName.optional(),
  from: GivenDay.optional(),
  to: GivenDay.optional(),
})
const Run = z.strictObject({
  id: Id,
  task: Id.nullable(),
  agent: Id.nullable(),
  // Name of the connection that works.
  connection: text.nullable(),
  state: AgentRunState,
  model: text,
  failure: text.nullable(),
  reason: AgentStartReason.optional(),
  maximum: Amount.nullable(),
  charged: Amount.nullable(),
  createdAt: Instant,
  finishedAt: Instant.nullable(),
})
export type Run = z.infer<typeof Run>
export const RunList = z.strictObject({ items: z.array(Run) })
export const RunOnly = z.strictObject({ runId: Id })
export const RunDetails = z.strictObject({ run: Run, steps: z.array(Step), results: z.array(Result) })
// stopping: it ends before its next step. What it used until then is charged.
export const RunStopped = z.strictObject({ id: Id, state: RunState, stopping: z.boolean() })

// Agents of the team --------------------------------------------------------------------------

const Website = words(253)
const TeamAgent = z.strictObject({
  id: Id,
  type: AgentType,
  // Only a custom agent has a name of its own.
  name: text.nullable(),
  // Null: it works for all websites of the organization.
  website: Word.nullable(),
  state: AgentState,
  pausedBy: PausedBy.nullable(),
  budgetPauseUntil: Instant.nullable(),
  pace: Pace,
  // Monthly limit and what it used this month. Null without the right to see costs.
  budget: Amount.nullable(),
  used: Amount.nullable(),
  model: text.describe('auto: the best one for each task.'),
  lastRunAt: Instant.nullable(),
  nextStartAt: Instant.nullable(),
})
export type TeamAgent = z.infer<typeof TeamAgent>
export const TeamInput = z.strictObject({
  website: Website.optional().describe('Only agents that work for this website, by domain or ID.'),
  state: AgentState.exclude(['removed']).optional(),
})
export const TeamStatus = z.strictObject({
  payer: Payer.nullable(),
  ready: z.boolean(),
  reason: AgentStartReason.nullable(),
})
export const Team = TeamStatus.extend({ items: z.array(TeamAgent) })
export const AgentOnly = z.strictObject({ agentId: Id })
export const AgentDetails = z.strictObject({
  agent: TeamAgent,
  // null: the agent works for all websites of the organization, not only for those of this connection.
  instructions: text.nullable(),
  workTypes: z.array(WorkType),
  runs: z.array(Run),
})
export const StartsInput = z.strictObject({})
export const Starts = z.strictObject({
  revision: z.int().nonnegative(),
  reason: AgentStartReason.nullable().optional(),
  // A person confirmed the regular work with its monthly maximum.
  active: z.boolean(),
  approvedAt: Instant.nullable(),
  blockedBy: AgentSchedule.shape.blockedBy,
  items: z.array(
    z.strictObject({
      agent: Id,
      website: Word.nullable(),
      nextStartAt: Instant.nullable(),
      blockedBy: StartBlock.nullable(),
      reason: AgentStartReason.nullable().optional(),
      last: z
        .strictObject({
          at: Instant,
          checkedAt: Instant.optional(),
          outcome: StartOutcome,
          reason: AgentStartReason.nullable().optional(),
          task: Id.nullable(),
          run: Id.nullable(),
        })
        .nullable(),
    }),
  ),
})
export const ModelList = z.strictObject({
  checkedAt: Instant.nullable().optional(),
  stale: z.boolean().optional(),
  // The most one scheduled run may cost, by role.
  runMaximum: z.record(AgentRole, Amount),
  items: z.array(z.strictObject({ id: text, name: text })),
})
export const TeamRunsInput = z.strictObject({
  website: Website.optional().describe('Domain or ID. Left out: all.'),
  runState: AgentRunState.optional(),
  agent: Id.optional(),
  from: GivenDay.optional(),
  to: GivenDay.optional(),
})
export const TeamRuns = z.strictObject({ items: z.array(Run.extend({ website: Word })) })
const setup = {
  name: AgentName.optional().describe('20 to 60 characters. Only for type custom, needed there.'),
  instructions: z.string().max(agentLimits.instructions).optional(),
  workTypes: z.array(WorkType).max(agentLimits.workTypes).optional().describe('Only for type custom.'),
  pace: Pace.optional(),
}
export const AddAgentInput = z.strictObject({
  type: AgentType,
  website: Website.describe('Domain or ID of the website it works for.'),
  ...setup,
})
export const ChangeAgentInput = AgentOnly.extend({
  ...setup,
  state: z
    .enum(['active', 'paused'])
    .optional()
    .describe('Activation requires run and buy permissions.'),
  budgetCents: z.int().min(0).optional().describe('Monthly limit in EUR cents. It can only go down.'),
})
export const AgentSaved = z.strictObject({ agent: TeamAgent })
