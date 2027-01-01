import { contentGate } from './content-gate.ts'
import { z } from 'zod'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentRunId,
  ProposalId,
  TaskLinkKind,
  type RemoveTask,
  type TaskDetail,
  type WorkBrief,
} from '@crawlfoundry/contracts/agents'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { findingTitle, ruleText, type RuleLocale } from '@crawlfoundry/contracts/audit-export'
import { isDeepStrictEqual } from 'node:util'
import { recommendations } from './action-evidence.ts'
import { keywordView } from './keyword-orders.ts'
import { WorkTeam } from '@crawlfoundry/contracts/evidence'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'
import {
  ActionEvent,
  AgentRunPage,
  AgentRunQuery,
  AgentRunReading,
  AskQuestion,
  BulkChanged,
  BulkTasks,
  ClaimNext,
  ClaimWork,
  CreateTask,
  LinkTask,
  ReleaseWork,
  ReportWork,
  ResultSubmitted,
  SubmitResult,
  TaskChanged,
  TaskChecked,
  TaskClaim,
  TaskCreated,
  TaskPage,
  TaskQuery,
  TaskPageInput,
  TaskPageMatches,
  TaskReading,
  UpdateTask,
  WorkClaimed,
  WorkNoted,
  WorkSummary,
  nextTask,
  priorityRank as rank,
  requesterOf,
  startable,
  taskLane,
  taskPages,
  taskSource,
  taskSubject,
  type AnyTask,
  type FreeTaskInput,
  type TaskItem,
} from '@crawlfoundry/contracts/task-work'
import {
  agents,
  evidence,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, digest } from './access.ts'
import { companyFacts } from './agent-company.ts'
import { briefPage, freeKey, plainPage } from './task-keys.ts'
import { uuidFrom } from './agent-tools.ts'
import { openSearchWork } from './evidence.ts'
import { selected } from './selected-work.ts'
import { findingWords, repairWords, type FindingReaders } from './finding-words.ts'
import { localeOf } from './market-access.ts'
import {
  suggestionGoal,
  suggestionTitle,
  suggestionWords,
  taskSuggestions,
  type SuggestionReaders,
} from './suggestion-words.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { auditPages, matchPages, taskTerms } from './page-matches.ts'
import { allowedFiles, plainFiles } from './repository-change.ts'
import { agentWork, readDetail, runPage } from './tasks.ts'

// Working on tasks with one's own agent (ADR 0012): list and read them, claim
// one, report, ask, hand in a result. The same services serve the app and
// connections. SQL decides who holds a task. Approving a result is not here.

const refusals = {
  invalid: 'invalid_request',
  not_found: 'not_found',
  // Reading the task again shows who works on it and what is new.
  claim_required: 'conflict',
  question_pending: 'conflict',
  busy: 'conflict',
  outdated: 'conflict',
  conflict: 'conflict',
  limit: 'limit_reached',
  limit_reached: 'limit_reached',
} as const satisfies Record<taskWork.Refused, string>
function accepted<T extends { status: string }>(result: T) {
  if (result.status === 'claim_required' || result.status === 'question_pending')
    throw new Fault('conflict', { reason: result.status })
  if (Object.hasOwn(refusals, result.status))
    throw new Fault(refusals[result.status as taskWork.Refused])
  return result as Exclude<T, { status: taskWork.Refused }>
}

// Reading ------------------------------------------------------------------------

const TaskFound = z.strictObject({ packageId: PackageId, number: z.int().positive() })
type Entry = { item: TaskItem; task: AnyTask }
function findingOf(task: AnyTask) {
  const found = 'workspaceId' in task && task.before.state === 'retained' && task.before.snapshot
  return found && 'rule' in found ? found : null
}
function groupWords(task: AnyTask, locale: RuleLocale) {
  if (!('workspaceId' in task) || task.before.state !== 'retained' || !('group' in task.before)) return
  const { group, snapshot } = task.before
  return group && snapshot
    ? repairWords(group, locale, ruleText(snapshot.rule, locale).title, snapshot.rule)
    : undefined
}
function taskTitle(task: AnyTask, locale: RuleLocale) {
  const found = findingOf(task)
  if (found) return groupWords(task, locale)?.title ?? findingTitle(found, locale)
  const measured = 'workspaceId' in task && task.kind === 'data' && task.before
  return measured && measured.state === 'retained'
    ? suggestionTitle(measured.snapshot, locale)
    : taskSubject(task)
}
// Every task of the website with its column. The three kinds of evidence keep
// their own storage, tasks without evidence come from their brief.
async function entries(tx: Tx, s: Scope, actor: Principal, only?: PackageId): Promise<Entry[]> {
  const { stored, work } = await agentWork(tx, s, actor, Date.now())
  const { packages: checked } = await evidence.actions(tx, s, only)
  const { packages: measured } = await evidence.dataWork(tx, s, only)
  const free = await taskWork.free(tx, s, only)
  const state = new Map(stored.map((t) => [t.packageId, t]))
  const locale = await localeOf(tx, s)
  return [...checked, ...measured, ...free].flatMap((found) => {
    const t = state.get(found.packageId)
    if (!t) return []
    const own = work.get(found.packageId)
    const task = own ? { ...found, agentWork: own } : found
    const resultWaiting = t.proposal === 'ready'
    const running = t.running || t.wake
    return {
      task,
      item: {
        packageId: t.packageId,
        number: t.number,
        source: taskSource(task),
        title: taskTitle(task, locale),
        subject: taskSubject(task),
        goal: 'goal' in task ? task.goal : null,
        pages: taskPages(task, 'https://' + s.domain),
        priority: t.priority,
        lane: taskLane(task),
        state: task.state,
        requester: requesterOf(task),
        assigneeId: t.assigneeId,
        agentId: t.assignment?.agent ?? t.agentId,
        running,
        ...(t.startReason && { startReason: t.startReason }),
        resultWaiting,
        questionOpen: t.waitingForUser && !resultWaiting,
        free: startable(task) && !running && !t.waitingForUser && t.deferredUntil === null,
        createdAt: found.createdAt,
        changedAt: t.changedAt,
        deferredUntil: t.deferredUntil,
      },
    }
  })
}

type Choice = Pick<z.output<typeof TaskQuery>, 'source' | 'priority' | 'page'>
function chosen(item: TaskItem, by: Choice, domain: string) {
  const page = by.page && plainPage(by.page.startsWith('/') ? domain + by.page : by.page)
  return (
    (!by.source || item.source === by.source) &&
    (!by.priority || item.priority === by.priority) &&
    (page === undefined || item.pages.some((url) => plainPage(url) === page))
  )
}
export function listTasks(db: Database, actor: Principal, site: WorkspaceId, raw: TaskQuery) {
  const query = TaskQuery.parse(raw)
  const { sort, limit, q = '', lane, assignee, agent, updatedSince = 0 } = query
  const words = q.toLowerCase()
  const order: Record<typeof sort, (a: TaskItem, b: TaskItem) => number> = {
    changedAt: (a, b) => a.changedAt - b.changedAt,
    '-changedAt': (a, b) => b.changedAt - a.changedAt,
    createdAt: (a, b) => a.createdAt - b.createdAt,
    '-createdAt': (a, b) => b.createdAt - a.createdAt,
    '-priority': (a, b) => rank[a.priority] - rank[b.priority] || a.createdAt - b.createdAt,
  }
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskPage, async (tx, s) => {
    const items = (await entries(tx, s, actor))
      .map((entry) => entry.item)
      .filter(
        (item) =>
          chosen(item, query, s.domain) &&
          (!lane || item.lane === lane) &&
          (!assignee || (item.assigneeId ?? 'none') === assignee) &&
          (!agent || item.agentId === agent) &&
          item.changedAt >= updatedSince &&
          (query.deferred || item.deferredUntil === null) &&
          (!query.free || item.free) &&
          [item.title, item.subject, item.goal, '#' + String(item.number), ...item.pages].some((part) =>
            part?.toLowerCase().includes(words),
          ),
      )
      .sort((a, b) => order[sort](a, b) || a.packageId.localeCompare(b.packageId))
    const start = Number(query.cursor ?? 0)
    const next = start + limit
    return {
      workspaceId: s.site,
      items: items.slice(start, next),
      total: items.length,
      nextCursor: next < items.length ? String(next) : null,
    }
  })
}

// Numbers of the open tasks on the same page, by page or for every task beside itself.
export function samePageTasks(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  by: { pages: readonly string[] } | { tasks: readonly string[] },
) {
  const Numbers = z.array(z.tuple([z.string(), z.array(z.int())]))
  return moduleQuery('agents', db, actor, site, Numbers, async (tx, s) => {
    const items = (await entries(tx, s, actor)).map(({ item }) => ({
      ...item,
      pages: item.pages.map(plainPage),
    }))
    const open = items.filter((item) => item.lane !== 'done' && item.deferredUntil === null)
    const on = (pages: string[], own?: string) =>
      open
        .filter(
          ({ packageId, pages: all }) => packageId !== own && all.some((url) => pages.includes(url)),
        )
        .map(({ number }) => number)
        .sort((a, b) => a - b)
    return 'pages' in by
      ? by.pages.map((url): [string, number[]] => [url, on([plainPage(url)])])
      : by.tasks.map((id): [string, number[]] => [
          id,
          on(items.find((item) => item.packageId === id)?.pages ?? [], id),
        ])
  })
}

// The figures of the website overview: what waits now, what came in and went live.
export function workSummary(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { period, compare }: { period: Window; compare: Window | null },
) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), WorkSummary, async (tx, s) => {
    const items = (await entries(tx, s, actor)).map((entry) => entry.item)
    const open = items.filter((item) => item.lane !== 'done' && item.deferredUntil === null)
    // A change that was taken back is not live.
    const live = (await agents.impact(tx, s)).filter((r) => r.state !== 'ended')
    const per = (times: readonly number[]) => {
      const within = ({ from, to }: Window) =>
        times.filter((time) => calendarDay(time) >= from && calendarDay(time) <= to).length
      return { value: within(period), previous: compare && within(compare) }
    }
    return {
      workspaceId: s.site,
      open: open.length,
      results: open.filter((item) => item.resultWaiting).length,
      questions: open.filter((item) => item.questionOpen).length,
      running: open.filter((item) => item.running).length,
      created: per(items.map((item) => item.createdAt)),
      live: per(live.map((r) => r.liveAt)),
      next: nextTask(open),
      changedAt: items.length ? Math.max(...items.map((item) => item.changedAt)) : null,
    }
  })
}

// Tasks by number, ID or run, in the order asked. One unknown name refuses all.
export function findTasks(db: Database, actor: Principal, site: WorkspaceId, names: string[]) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), z.array(TaskFound), async (tx, s) => {
    const wanted = names.map((name) => name.trim().replace(/^#/, '').toLowerCase())
    const found = new Map((await taskWork.find(tx, s, wanted)).map(({ name, ...t }) => [name, t]))
    return wanted.map((name) => {
      const task = found.get(name)
      if (!task) throw new Fault('not_found')
      return task
    })
  })
}
// One task in full. since is the lastStep of the reading before.
export function readTask(db: Database, actor: Principal, site: WorkspaceId, task: PackageId, since = 0) {
  const id = PackageId.parse(task)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), TaskReading, async (tx, s) => {
    const record = await agents.taskRecord(tx, s, id)
    const [entry] = await entries(tx, s, actor, id)
    if (!record || !entry) return undefined
    const profile = await taskWork.company(tx, s)
    const detail: TaskDetail = await readDetail(tx, s, actor, record, Date.now())
    const found = findingOf(entry.task)
    const language = await localeOf(tx, s)
    const group = groupWords(entry.task, language)
    const measured = 'kind' in entry.task && entry.task.kind === 'data' ? entry.task : null
    // The words of the task repeat its evidence. A program reads them only as long as the evidence.
    if (measured?.source === 'study' && measured.before.state !== 'retained')
      throw new Fault('not_found')
    const closed = measured && actor.kind !== 'session' && measured.before.state !== 'retained'
    return {
      item: entry.item,
      detail: { ...detail, steps: detail.steps.filter((step) => step.seq > since) },
      evidence: closed ? [] : (record.brief?.body.evidence ?? []),
      constraints: record.brief?.body.constraints ?? [],
      finding: entry.task,
      fix: found
        ? [group?.goal, ruleText(found.rule, language).fix].filter(Boolean).join(' ')
        : measured && suggestionGoal(measured.source, language, measured.targetPage),
      company: profile && companyFacts(profile),
      claim: (await taskWork.claims(tx, s)).find((held) => held.packageId === id) ?? null,
      lastStep: record.steps.at(-1)?.seq ?? 0,
    }
  })
}
// Who can be responsible, by membership and name.
export function taskPeople(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), WorkTeam, evidence.team)
}
export function myClaims(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), z.array(TaskClaim), taskWork.claims)
}
export function actionEvents(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  since: number,
  limit = 100,
) {
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), z.array(ActionEvent), (tx, s) =>
    taskWork.events(tx, s, since, limit),
  )
}

export function findAgentRuns(db: Database, actor: Principal, site: WorkspaceId, raw: AgentRunQuery) {
  const query = AgentRunQuery.parse(raw)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), AgentRunPage, (tx, s) =>
    runPage(tx, s, query),
  )
}
export function readAgentRun(db: Database, actor: Principal, site: WorkspaceId, id: AgentRunId) {
  const runId = AgentRunId.parse(id)
  return moduleQuery('agents', db, actor, WorkspaceId.parse(site), AgentRunReading, async (tx, s) => {
    const [run] = (await taskWork.runs(tx, s, { limit: 1, run: runId })).runs
    if (!run) return undefined
    const task = run.packageId && (await agents.taskRecord(tx, s, run.packageId))
    return {
      run,
      steps: task ? task.steps.filter((step) => step.runId === runId) : [],
      results: task ? task.results.filter((result) => result.runId === runId) : [],
    }
  })
}

// Working --------------------------------------------------------------------------

export function claimWork(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: ClaimWork,
) {
  const input = ClaimWork.parse(raw)
  const packageId = PackageId.parse(task)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    WorkClaimed.parse({ packageId, ...accepted(await taskWork.claim(tx, s, packageId, input)) }),
  )
}
// The next open task by priority and age, or null when none fits. A repeated key
// returns the task it claimed before.
export function claimNext(db: Database, actor: Principal, site: WorkspaceId, raw: ClaimNext) {
  const input = ClaimNext.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const open = (await entries(tx, s, actor))
      .filter(({ item }) => item.free && chosen(item, input, s.domain))
      .map((entry) => entry.item)
      .sort((a, b) => rank[a.priority] - rank[b.priority] || a.createdAt - b.createdAt)
    const result = await taskWork.claimNext(
      tx,
      s,
      input,
      open.map((item) => item.packageId),
    )
    return result && accepted(result)
  })
}
// held is the run or the task of the own claim.
export function reportWork(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  held: string,
  raw: ReportWork,
) {
  const { note: text, ...input } = ReportWork.parse(raw)
  return noted(db, actor, site, held, { ...input, kind: 'noted', text })
}
// The person answers on the task page. The answer is a step of the task.
export function askQuestion(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  held: string,
  raw: AskQuestion,
) {
  const { question: text, ...input } = AskQuestion.parse(raw)
  return noted(db, actor, site, held, { ...input, kind: 'asked', text })
}
function noted(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  held: string,
  input: Parameters<typeof taskWork.note>[3],
) {
  const ref = z.uuid().parse(held)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = accepted(await taskWork.note(tx, s, ref, input))
    return WorkNoted.parse({ ...result, seq: result.seq ?? null })
  })
}
export function releaseWork(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  held: string,
  raw: ReleaseWork = {},
) {
  const ref = z.uuid().parse(held)
  const { note = null } = ReleaseWork.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    accepted(await taskWork.release(tx, s, ref, note)),
  )
}
export async function submitResult(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  held: string,
  raw: SubmitResult,
) {
  const ref = z.uuid().parse(held)
  const { change, ...input } = SubmitResult.parse(raw)
  const files = change && plainFiles(change.files)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const { connection, ...result } = accepted(
      await taskWork.submit(tx, s, ref, input, change && files && { base: change.base, files }),
    )
    // A file outside the connection takes the whole result back.
    if (connection && files) allowedFiles(connection, files)
    const { content } = await contentGate(tx, s, input.body.pages, files)
    return ResultSubmitted.parse({ ...result, content })
  })
}
export function withdrawResult(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  proposal: ProposalId,
) {
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    accepted(await taskWork.withdraw(tx, s, PackageId.parse(task), ProposalId.parse(proposal))),
  )
}
export function linkTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: LinkTask,
) {
  const { kind, target } = LinkTask.parse(raw)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    accepted(await taskWork.link(tx, s, PackageId.parse(task), TaskLinkKind.parse(kind), target)),
  )
}
export function unlinkTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  link: string,
) {
  const id = z.uuid().parse(link)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    accepted(await taskWork.unlink(tx, s, PackageId.parse(task), id)),
  )
}

// Opening and changing ---------------------------------------------------------------

export { suggestionTitle, taskSuggestions }
// A domain that links to rivals and not to this website, as a task.
export function linkGapTask(
  gap: Pick<z.input<typeof FreeTaskInput>, 'evidence' | 'measuredAt'> & {
    domain: string
    reason: string
  },
  language: 'de' | 'en',
): CreateTask {
  const { domain, reason, evidence, measuredAt } = gap
  const goal = language === 'de' ? `Link von ${domain} gewinnen` : `Win a link from ${domain}`
  return {
    from: 'free',
    task: { subject: 'link:' + domain.toLowerCase(), goal, rationale: reason, evidence, measuredAt },
  }
}
export async function findTaskPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: z.input<typeof TaskPageInput>,
) {
  const terms = taskTerms(TaskPageInput.parse(input).text)
  await moduleQuery('agents', db, actor, site, z.null(), () => Promise.resolve(null))
  const pages = await auditPages(db, actor, site, terms)
  if (pages === 'no_right') return 'no_right' as const
  return TaskPageMatches.parse({ pages: matchPages(terms, pages) })
}

export async function suggestTaskPages(...args: Parameters<typeof findTaskPages>) {
  const found = await findTaskPages(...args)
  return found === 'no_right' ? { pages: [] } : found
}

// The same subject, or the same goal for the same pages, is the same task.
function freeTask(input: z.output<typeof FreeTaskInput>) {
  const { fingerprint, ...lookup } = freeKey(input)
  const body: Partial<WorkBrief> = {
    goal: input.goal,
    rationale: input.rationale,
    affected: input.pages.length
      ? [
          {
            group: 'Pages',
            items: [...new Set(input.pages.map(briefPage))].map((target) => ({ target })),
          },
        ]
      : [],
    evidence: input.evidence.map(({ label, value, url }, i) => ({
      source: 'stated',
      ref: String(i + 1),
      label,
      ...(value !== undefined && { value }),
      ...(url && { url }),
    })),
    acceptance: input.acceptance,
  }
  return { fingerprint, body: { ...body, ...lookup } }
}
// Inside the transaction of another area, which opens the module "agents" itself. Say when the data
// was read (measuredAt), or a matter that comes back after its task was done stays closed.
export async function openTask(
  tx: Tx,
  s: Scope,
  raw: CreateTask,
  words?: taskWork.TaskWords,
  findingKey?: string,
) {
  const input = CreateTask.parse(raw)
  const opened = async () => {
    switch (input.from) {
      case 'free': {
        const { fingerprint, body } = freeTask(input.task)
        const { measuredAt = null } = input.task
        return taskWork.create(tx, s, fingerprint, { ...body, findingKey }, input.priority, measuredAt)
      }
      case 'finding': {
        const task = selected(await evidence.create(tx, s, input.finding))
        if (words) await taskWork.describe(tx, s, { task }, words)
        return taskWork.opened(tx, s, { task }, input.priority)
      }
      case 'search': {
        const task = await openSearchWork(tx, s, input.search)
        return taskWork.opened(tx, s, { task }, input.priority)
      }
      case 'suggestion':
        if (!/^[a-f0-9]{64}$/.test(input.ref)) throw new Fault('not_found')
        if (!words || !(await recommendations(tx, s)).some((row) => row.ref === input.ref))
          return taskWork.opened(tx, s, { ref: input.ref }, input.priority)
        await evidence.deriveData(tx, s, [input.ref])
        if (words) await taskWork.describe(tx, s, { ref: input.ref }, words)
        return taskWork.opened(tx, s, { ref: input.ref }, input.priority)
    }
  }
  return TaskCreated.parse(accepted(await opened()))
}
// What a task from stored evidence tells. A suggestion that is a task already has its words.
async function wordsOf(
  db: Database,
  actor: Principal,
  readers: Readers,
  site: WorkspaceId,
  input: z.output<typeof CreateTask>,
) {
  if (input.from === 'finding')
    return { words: await findingWords(db, actor, readers, site, input.finding), expected: undefined }
  if (input.from !== 'suggestion') return undefined
  const found = (await taskSuggestions(db, actor, site)).find(({ ref }) => ref === input.ref)
  if (!found) return undefined
  return {
    words: await suggestionWords(db, actor, readers, site, found),
    expected: found,
  }
}

// readers name who may read what a task from stored evidence tells. For a person all are the same.
type Readers = FindingReaders & SuggestionReaders
export async function createTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  raw: CreateTask,
  readers: Readers = { audit: actor, search: actor, rankings: actor },
) {
  const input = CreateTask.parse(raw)
  const view = input.from === 'suggestion' ? keywordView(db) : db
  const prepared = await wordsOf(view, actor, readers, WorkspaceId.parse(site), input)
  return moduleCommand('agents', view, actor, WorkspaceId.parse(site), async (tx, s) => {
    if (input.from === 'suggestion' && prepared?.expected) {
      const match = (await recommendations(tx, s)).find((candidate) => candidate.ref === input.ref)
      if (!match)
        return TaskCreated.parse(
          accepted(await taskWork.opened(tx, s, { ref: input.ref }, input.priority)),
        )
      if (!isDeepStrictEqual(match, prepared.expected)) throw new Fault('conflict')
      if (match.finding.source === 'study' && new URL(match.finding.url).hostname !== s.domain)
        throw new Fault('conflict')
    }
    return openTask(tx, s, input, prepared?.words)
  })
}
const changed = (packageId: PackageId, status: string) =>
  TaskChanged.parse({ packageId, ...accepted({ status }) })
export function updateTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  raw: UpdateTask,
) {
  const input = UpdateTask.parse(raw)
  const packageId = PackageId.parse(task)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    changed(packageId, await taskWork.change(tx, s, packageId, input)),
  )
}
export function restoreTask(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  const packageId = PackageId.parse(task)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    changed(packageId, await taskWork.restore(tx, s, packageId)),
  )
}
// One change for up to 100 tasks. A task that does not fit is named, the others change.
export function bulkTasks(db: Database, actor: Principal, site: WorkspaceId, raw: BulkTasks) {
  const { packageIds, change } = BulkTasks.parse(raw)
  function apply(tx: Tx, s: Scope, id: PackageId) {
    switch (change.action) {
      case 'priority':
        return taskWork.change(tx, s, id, { priority: change.priority })
      case 'assign':
        return taskWork.change(tx, s, id, { assignee: change.assignee })
      case 'restore':
        return taskWork.restore(tx, s, id)
      case 'remove':
        return remove(tx, s, id, change)
    }
  }
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result: BulkChanged = { changed: [], skipped: [] }
    for (const packageId of new Set(packageIds)) {
      const status = await apply(tx, s, packageId)
      if (status === 'not_found' || status === 'conflict' || status === 'limit_reached')
        result.skipped.push({ packageId, reason: status })
      else result.changed.push(packageId)
    }
    return BulkChanged.parse(result)
  })
}
async function remove(tx: Tx, s: Scope, id: PackageId, input: RemoveTask) {
  const key = uuidFrom(digest(JSON.stringify(['cf/remove-tasks/v1', input.key, id])))
  const { status } = await agents.removeTask(tx, s, id, input.code, input.note?.trim() || null, key)
  if (status === 'invalid') throw new Fault('invalid_request')
  return status
}
// Marks a task without evidence as done or opens it again. Its pages wait for the next crawl.
export function finishTask(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  task: PackageId,
  done: boolean,
) {
  const packageId = PackageId.parse(task)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) =>
    changed(packageId, await taskWork.finish(tx, s, packageId, done)),
  )
}
// Compares the change with what is already stored. Reads no page and buys nothing.
export function checkTask(db: Database, actor: Principal, site: WorkspaceId, task: PackageId) {
  const packageId = PackageId.parse(task)
  return moduleCommand('agents', db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const [before] = await entries(tx, s, actor, packageId)
    if (!before) throw new Fault('not_found')
    const { source, state } = before.item
    if (source === 'audit') await taskWork.check(tx, s, packageId)
    else if (source !== 'free' && state !== 'open' && state !== 'declined') {
      const measure = { action: 'measure' as const, revision: s.revision }
      // A conflict means there is nothing newer to compare with.
      const answer =
        source === 'search'
          ? await evidence.changeWork(tx, s, packageId, measure)
          : await evidence.changeData(tx, s, packageId, measure)
      if (answer !== 'conflict') selected(answer)
    }
    const [after] = await entries(tx, s, actor, packageId)
    return TaskChecked.parse({ packageId, state: after?.item.state ?? state })
  })
}
