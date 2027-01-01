import type { z } from 'zod'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type {
  ActorRef,
  AgentRun,
  TaskDetail,
  TaskResult,
  TaskStep,
  WorkBrief,
} from '@crawlfoundry/contracts/agents'
import type {
  AfterLive,
  Author,
  Run,
  Step,
  TaskBrief,
  TaskRow,
  TaskStatus,
  ResultList,
} from '@crawlfoundry/contracts/agent/actions'
import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import type { UnreportedChange } from '@crawlfoundry/contracts/index-ping'
import type { AnyTask, TaskItem, TaskReading } from '@crawlfoundry/contracts/task-work'
import { CreatePackage } from '@crawlfoundry/contracts/evidence'
import { addresses, Fault, unreportedChanges } from '../index.ts'
import { findTasks, readTask } from '../task-work.ts'
import type { Answer, Call, Reach } from './registry.ts'

// Tasks of the Action Center in the words of actions_list and actions_get.

export const time = (at: number | null | undefined) => (at ? instant(at) : null)
export const euro = (cents: number | null | undefined) =>
  typeof cents === 'number' ? { cents, currency: 'EUR' as const } : null
const short = (text: string, length: number) =>
  text.length > length ? text.slice(0, length - 1).trimEnd() + '…' : text

export async function taskOf({ db, actor, site }: Call, name: string) {
  const [task] = await findTasks(db, actor, site.id, [name])
  // findTasks answers every name or refuses.
  return task!
}
export async function idsOf({ db, actor, site }: Call, names: string[]): Promise<PackageId[]> {
  return (await findTasks(db, actor, site.id, names)).map(({ packageId }) => packageId)
}
// A finding of the Site Audit among the suggestions has no key of its own.
const findingMark = 'audit'
export const findingRef = ({ auditId, urlId, rule }: CreatePackage) =>
  [findingMark, auditId, urlId, rule].join('/')
export function findingIn(ref: string | undefined): CreatePackage | undefined {
  const [mark, auditId, urlId, rule] = ref?.split('/') ?? []
  if (mark !== findingMark) return undefined
  const found = CreatePackage.safeParse({ auditId, urlId, rule })
  if (!found.success) throw new Fault('not_found')
  return found.data
}
export const taskLink = (number: number) => addresses.sitePaths.task(number)

export function statusOf(item: TaskItem): TaskStatus {
  if (item.deferredUntil !== null) return 'deferred'
  if (item.state === 'declined') return 'removed'
  if (item.free) return 'free'
  if (item.resultWaiting) return 'approval'
  if (item.questionOpen) return 'question'
  if (item.running) return 'working'
  switch (item.state) {
    case 'fixed':
    case 'improved':
    case 'done':
      return 'done'
    case 'still_present':
    case 'unchanged':
      return 'unchanged'
    case 'not_checked':
    case 'not_comparable':
      return 'unclear'
    case 'worse':
    case 'waiting':
    case 'expired':
      return item.state
    default:
      return 'open'
  }
}
export function rowOf(item: TaskItem): TaskRow {
  const title = item.goal ?? item.title
  const group = item.source === 'audit' && item.pages.length > 1
  return {
    id: item.packageId,
    number: item.number,
    title: title && !group ? short(title, 160) : title,
    subject: item.subject && item.subject !== title ? short(item.subject, 160) : null,
    source: item.source,
    pages: item.pages.slice(0, group ? 5 : 3),
    by: item.requester.kind === 'user' ? 'person' : item.requester.kind,
    priority: item.priority,
    status: statusOf(item),
    ...(item.startReason && { startReason: item.startReason }),
    changedAt: instant(item.changedAt),
  }
}
// Purchased evidence that stays in the app, or evidence past its retention.
export function gapsOf(items: readonly TaskItem[], fields: string[]): Missing[] {
  const empty = items.filter((item) => item.subject === null && item.source !== 'free')
  const expired = empty.some((item) => item.state === 'expired')
  const withheld = empty.some((item) => item.state !== 'expired')
  return [
    ...(withheld ? [{ fields, reason: 'not_shared' as const }] : []),
    ...(expired ? [{ fields, reason: 'expired' as const }] : []),
  ]
}

type Facts = Record<string, string | number | boolean | null>
// Stored evidence as names and plain values, such as previous.values.clicks.
export function factsOf(found: object, path = ''): Facts {
  return Object.fromEntries(
    Object.entries(found).flatMap(([name, value]: [string, unknown]) => {
      if (value === null || typeof value === 'string') return [[path + name, value]]
      if (typeof value === 'number' || typeof value === 'boolean') return [[path + name, value]]
      if (typeof value !== 'object') return []
      if (Array.isArray(value))
        return [[path + name, value.map((part) => factText(part)).join(', ')]] satisfies [
          string,
          string,
        ][]
      return Object.entries(factsOf(value, path + name + '.'))
    }),
  )
}
const factText = (part: unknown) => (typeof part === 'string' ? part : JSON.stringify(part))
function evidenceOf(task: AnyTask | null) {
  if (!task || !('workspaceId' in task)) return { finding: null, recheck: null }
  const { before, after } = task
  const group = before.state === 'retained' && 'group' in before ? before.group : undefined
  return {
    finding:
      before.state === 'retained' && before.snapshot
        ? {
            checkedAt: instant(before.checkedAt),
            facts: {
              ...factsOf(before.snapshot),
              ...(group && { pageCount: group.pageCount }),
            },
          }
        : null,
    recheck:
      after?.state === 'retained'
        ? {
            checkedAt: instant(after.checkedAt),
            outcome: after.outcome,
            facts: {
              ...(after.snapshot && factsOf(after.snapshot)),
              ...(group?.remaining !== undefined && { remaining: group.remaining }),
            },
          }
        : null,
  }
}

const actedBy = (actor: ActorRef, own: string | undefined): Author['by'] => {
  if (own && actor === `proposer:${own}`) return 'you'
  const [kind] = actor.split(':')
  switch (kind) {
    case undefined:
    case 'user':
      return 'person'
    case 'proposer':
      return 'connection'
    case 'agent':
    case 'source':
      return kind
    default:
      return 'system'
  }
}
type Names = ReadonlyMap<string, string>
const namesOf = ({ order, connections }: TaskDetail): Names =>
  new Map([
    ...Object.entries(order?.names ?? {}),
    ...connections.map(({ id, name }) => [`proposer:${id}`, name] as const),
  ])
const authorOf = (actor: ActorRef, own: string | undefined, names: Names): Author => ({
  by: actedBy(actor, own),
  program: names.get(actor) ?? null,
})
export const stepsOf = (
  steps: readonly TaskStep[],
  own: string | undefined,
  names: Names = new Map(),
): Step[] =>
  steps.map((step) => ({
    step: step.seq,
    at: instant(step.at),
    ...authorOf(step.actor, own, names),
    kind: step.kind,
    text: step.summary,
    result: step.result,
    replyTo: step.replyTo ?? null,
    options: step.options ?? null,
  }))
export const historyOf = (detail: TaskDetail, own: string | undefined) =>
  stepsOf(detail.steps, own, namesOf(detail))
type Result = z.infer<typeof ResultList>['items'][number]
export const resultOf = (result: TaskResult, own: string | undefined): Result => ({
  id: result.proposalId,
  kind: result.source,
  state: result.state,
  summary: result.summary,
  createdAt: instant(result.createdAt),
  approvedAt: time(result.approvedAt),
  mine: result.actor === `proposer:${own}`,
})
export const runOf = (run: AgentRun, payer: boolean): Run => ({
  id: run.runId,
  task: run.packageId,
  agent: run.agentId,
  connection: run.client ?? null,
  state: run.state,
  model: run.model,
  failure: run.failure,
  ...(run.reason && { reason: run.reason }),
  maximum: payer ? euro(run.maximumCents) : null,
  charged: payer ? euro(run.chargedCents) : null,
  createdAt: instant(run.createdAt),
  finishedAt: time(run.finishedAt),
})

function openQuestions({ steps }: TaskDetail) {
  const answered = new Set(steps.map((step) => step.replyTo))
  return steps
    .filter((step) => step.kind === 'asked' && !answered.has(step.seq))
    .map((step) => ({ step: step.seq, text: step.summary }))
}
// Everything to work on one task. The history stays behind the view events.
// Pages of a live change that nobody reported to the search engines yet.
export const afterLive = (open: readonly UnreportedChange[], id: string): AfterLive => {
  const change = open.find((row) => row.id === id)
  return change
    ? { step: change.proven ? 'report_pages' : 'place_key_file', addresses: change.paths }
    : null
}
export function briefOf(reading: TaskReading, own: string | undefined, next: AfterLive): TaskBrief {
  const { item, detail, company, claim } = reading
  const { summary, dismissal, order } = detail
  const examples = reading.evidence
    .filter(({ source, ref }) => source === 'site_audit' && ref.startsWith('review:'))
    .map(({ value }) => value)
    .join(', ')
  const [result] = detail.results
  const names = namesOf(detail)
  const said = (list: WorkBrief['userInstructions']) =>
    list.map(({ text, by, at }) => ({ text, at: instant(at), ...authorOf(by, own, names) }))
  return {
    task: rowOf(item),
    goal: summary?.goal ?? reading.fix,
    rationale: examples
      ? [summary?.rationale, examples].filter(Boolean).join(' ')
      : (summary?.rationale ?? null),
    ...evidenceOf(reading.finding),
    evidence: reading.evidence.map(({ label, value, url, observedAt }) => ({
      label,
      value: value ?? null,
      url: url ?? null,
      observedAt: time(observedAt),
    })),
    affected: (summary?.affected ?? []).map(({ group, items }) => ({
      group,
      items: items
        .slice(0, 20)
        .map(({ target, before = null, after = null }) => ({ target, before, after })),
      total: items.length,
    })),
    acceptance: summary?.acceptance ?? [],
    constraints: reading.constraints,
    knowledge: summary?.knowledge ?? [],
    instructions: said(summary?.userInstructions ?? []),
    writtenBy: order?.writer ? authorOf(order.writer, own, names) : null,
    proposed: order?.proposed
      ? {
          goal: order.proposed.goal,
          acceptance: order.proposed.acceptance,
          constraints: order.proposed.constraints,
          instructions: said(order.proposed.userInstructions),
        }
      : null,
    previous: detail.previous && { task: detail.previous.packageId, number: detail.previous.number },
    requestedBy: detail.requester,
    assignee: item.assigneeId,
    company: company && {
      brand: company.brand,
      audience: company.audience,
      offer: company.offer,
      tone: company.tone,
    },
    links: detail.links.map(({ linkId, kind, target, title }) => ({ id: linkId, kind, target, title })),
    briefVersion: detail.briefVersion,
    claim: claim && { run: claim.runId, until: instant(claim.leaseUntil) },
    questions: openQuestions(detail),
    result: result ? resultOf(result, own) : null,
    removed: dismissal && {
      reason: dismissal.code,
      note: dismissal.note,
      at: instant(dismissal.at),
    },
    next,
    lastStep: reading.lastStep,
  }
}
export async function briefFor(
  { db, actor, site, connection }: Call,
  task: PackageId,
): Promise<{ brief: TaskBrief; answer: Omit<Answer<never>, 'data'> }> {
  const reading = await readTask(db, actor, site.id, task)
  const { item } = reading
  const open = await unreportedChanges(db, actor, site.id, task)
  return {
    brief: briefOf(reading, connection.id, afterLive(open, task)),
    answer: {
      asOf: item.changedAt,
      source: 'mixed',
      missing: gapsOf([item], ['finding', 'task.title', 'task.pages']),
      link: taskLink(item.number),
    },
  }
}
export const owner = ({ connection }: Pick<Call<Reach>, 'connection'>) => connection.id
