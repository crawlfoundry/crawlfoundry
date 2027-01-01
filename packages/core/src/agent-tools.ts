import { z } from 'zod'
import { PackageId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentId,
  agentLimits,
  EvidenceKind,
  Instruction,
  ModelName,
  ModelProvider,
  WorkBrief,
  WorkType,
  type ActorRef,
  type Agent,
  type Assignment,
  type AvailableModel,
  type ProposalId,
  type StepKind,
  type StoredBrief,
  type TaskStep,
} from '@crawlfoundry/contracts/agents'
import type { agents } from '@crawlfoundry/database'
import { CompanyProposal, CompanyProposalId } from '@crawlfoundry/contracts/company'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  analysisTask,
  hasCompany,
  needsProfile,
  type SeenEvidence,
  type CompanyPort,
} from './agent-company.ts'
import {
  activeTasks,
  agentLabel,
  handbackLimit,
  makerFiles,
  roleSpecs,
  stepText,
  taskProgress,
  type ToolName,
} from './agent-roles.ts'
import { catalogTools, type ProjectScope } from './agent-catalog.ts'
import { digest } from './digest.ts'
import { taskKey } from './task-keys.ts'
import { SandboxProgram, type SandboxResult } from './agent-sandbox.ts'
import { modelLabel, platformProvider, type ToolCall, type ToolSpec } from './providers/agent-models.ts'

// Tools read stored evidence, use lease-bound SQL for platform writes or run
// one offline check. Only a separate, trusted adapter can fetch the exact
// approved sources. The model cannot choose remote targets or files, publish,
// open pull requests or spend money. Unknown tools and arguments are refused.

export type Agenda = agents.Agenda
export type AgendaTask = Agenda['tasks'][number]
export type TeamMember = Pick<Agent, 'agentId' | 'type' | 'role' | 'name' | 'state' | 'model'> & {
  workspaceId: Agent['workspaceId']
}
export type Effect = 'read' | 'platform'

// Stored evidence of the website, read through lease-bound functions.
export { EvidenceKind }
export type EvidenceQuery = { url?: string | undefined; query?: string | undefined; limit: number }
export type EvidenceReader = Partial<Record<EvidenceKind, (query: EvidenceQuery) => Promise<unknown>>>
// The SEO knowledge base (@crawlfoundry/knowledge), passed in by the worker.
export type KnowledgePort = {
  version: string
  search(query: string, limit: number): unknown
  rule(id: string): unknown
  chapter(topic: string, chapter: string): unknown
  topics(): unknown
  skill(skill: string, part: number): unknown
}

export type StepInput = { kind: StepKind; summary: string; result?: string; toActor?: ActorRef }
export type WakeOutcome = { status: 'ok' | 'invalid' | 'not_found'; created?: boolean | undefined }
// Platform writes of one run. All of them are bound to the run's lease.
export type Writes = {
  brief(
    task: PackageId,
    reason: 'assigned' | 'handed_back' | 'replanned',
    body: WorkBrief,
    expected: number,
  ): Promise<number | null>
  step(task: PackageId, step: StepInput): Promise<void>
  wake(
    task: PackageId | null,
    target: AgentId,
    reason: 'agent' | 'handback',
    note: string | null,
  ): Promise<WakeOutcome>
  propose(
    task: PackageId,
    proposal: ProposalId,
    summary: string,
    instruction: Instruction,
  ): Promise<string>
  createTask(input: NewTask): Promise<CreateTaskResult>
}
// A new task of a strategist or watcher (data.agent_create_task).
export type NewTask = {
  fingerprint: string
  prior?: { legacy: string; subject: string }
  origin: 'strategist' | 'watcher'
  title: string
  brief: Partial<WorkBrief>
}
export type CreateTaskResult = {
  status: 'created' | 'same' | 'dismissed' | 'limit' | 'invalid'
  packageId?: PackageId | null | undefined
  briefVersion?: number | undefined
  code?: string | undefined
  until?: number | null | undefined
}
type Step = Pick<TaskStep, 'seq' | 'kind' | 'actor' | 'summary' | 'result'>
export type TaskState = {
  task: AgendaTask
  brief: StoredBrief | null
  steps: Step[]
  progress: AgendaTask['progress']
}
export type ToolContext = {
  runId: string
  directTask: PackageId | null
  // The one task this run was started for, whoever pays for it.
  startedFor?: PackageId | null
  agent: Agent
  tasks: Map<PackageId, TaskState>
  team: readonly TeamMember[]
  models: readonly AvailableModel[]
  evidence: EvidenceReader
  knowledge: KnowledgePort | null
  // Confirmed company state and the reads and proposal bound to this run.
  company?: CompanyPort | undefined
  seen?: SeenEvidence | undefined
  sandbox?: ((program: string) => Promise<SandboxResult>) | undefined
  writes: Writes
  now: () => number
}

type ReadTrace = {
  capability: string
  generation: number
  callId: string
  milliseconds: number
  outcome: string
}
// help goes to the model as foreign text, like data.
export type ToolOutput = (
  { ok: true; data: unknown; finish?: string } | { ok: false; error: string; help?: object | undefined }
) & {
  trace?: ReadTrace
}
export const defaultToolChars = 16_000
type Tool<S extends z.ZodType> = {
  description: string
  input: S
  effect: Effect
  // Results of these tools are foreign text and reach the model marked.
  untrusted?: boolean
  run(ctx: ToolContext, input: z.output<S>, maxChars: number): Promise<ToolOutput>
}
export type AgentTool<Name extends string = ToolName> = {
  name: Name
  description: string
  effect: Effect
  untrusted: boolean
  parameters: Record<string, unknown>
  run(ctx: ToolContext, raw: unknown, maxChars?: number): Promise<ToolOutput>
}
function tool<S extends z.ZodType>(name: ToolName, spec: Tool<S>): AgentTool {
  const parameters: Record<string, unknown> = { ...z.toJSONSchema(spec.input, { io: 'input' }) }
  delete parameters.$schema
  return {
    name,
    description: spec.description,
    effect: spec.effect,
    untrusted: spec.untrusted ?? false,
    parameters,
    async run(ctx, raw, maxChars = defaultToolChars) {
      const parsed = spec.input.safeParse(raw)
      if (!parsed.success) {
        // The model reads which field to correct. Names it made up are not repeated.
        const reasons = parsed.error.issues.map(({ code, message, path }) =>
          [path.join('.'), code === 'unrecognized_keys' ? 'unknown field' : message]
            .filter(Boolean)
            .join(': '),
        )
        return { ok: false, error: 'Invalid arguments: ' + reasons.join('; ').slice(0, 600) }
      }
      return spec.run(ctx, parsed.data, maxChars)
    },
  }
}
const fail = (error: string): ToolOutput => ({ ok: false, error })
const text = (max: number) => z.string().trim().min(1).max(max)
const me = (ctx: ToolContext): ActorRef => `agent:${ctx.agent.agentId}`

export function uuidFrom(hash: string) {
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-')
}

// Version 1 of a brief as data.brief_default() writes it.
export function emptyBrief(task: AgendaTask): WorkBrief {
  return emptyBriefAt(task.origin.kind, task.createdAt)
}
function emptyBriefAt(kind: AgendaTask['origin']['kind'], at: number): WorkBrief {
  return {
    goal: null,
    origin: { kind, at },
    assignee: null,
    assignment: null,
    evidence: [],
    rationale: null,
    affected: [],
    knowledge: [],
    constraints: [],
    acceptance: [],
    approval: { start: false, publish: true },
    budgetCapCents: null,
    verify: { method: 'none' },
    userInstructions: [],
    dismissals: [],
    wakes: [],
  }
}
function stateOf(ctx: ToolContext, packageId: PackageId) {
  if (ctx.directTask && ctx.directTask !== packageId) return null
  return ctx.tasks.get(packageId) ?? null
}
const strategistOf = (ctx: ToolContext) =>
  ctx.team
    .filter((m) => m.role === 'strategist' && m.state === 'active')
    .sort((a, b) => Number(b.workspaceId !== null) - Number(a.workspaceId !== null))[0] ?? null
const assignedToMe = (ctx: ToolContext, state: TaskState) =>
  state.brief?.body.assignee === ctx.agent.agentId

// Holds the current brief: version 1 exists after the first call when the
// package had none (data.ensure_brief), so the write is retried once.
async function writeBrief(
  ctx: ToolContext,
  state: TaskState,
  reason: 'assigned' | 'handed_back' | 'replanned',
  next: (current: WorkBrief, version: number) => WorkBrief,
) {
  let version = state.brief?.version ?? 0
  let current = state.brief?.body ?? emptyBrief(state.task)
  if (version === 0) {
    await ctx.writes.brief(state.task.packageId, reason, current, 0)
    version = 1
    current = emptyBrief(state.task)
  }
  const body = WorkBrief.safeParse(next(current, version + 1))
  if (!body.success) return null
  const written = await ctx.writes.brief(state.task.packageId, reason, body.data, version)
  if (written === null) return null
  state.brief = {
    packageId: state.task.packageId,
    version: written,
    reason,
    actor: me(ctx),
    agentId: body.data.assignee,
    requester: state.brief?.requester ?? state.task.origin.requester,
    createdAt: ctx.now(),
    body: body.data,
  }
  return state.brief
}
async function step(ctx: ToolContext, state: TaskState, input: StepInput) {
  await ctx.writes.step(state.task.packageId, input)
  const added = {
    seq: Math.max(0, ...state.steps.map((s) => s.seq)) + 1,
    kind: input.kind,
    actor: me(ctx),
    summary: input.summary,
    result: input.result ?? null,
  }
  state.steps.push(added)
  state.progress = taskProgress([added], state.progress)
}

const noTasksYet =
  'No confirmed company profile yet. New tasks start after a person confirmed it. Report the finding in your summary.'
const profileFirst =
  'No confirmed company profile yet. Read the website and call propose_company_profile. Planning starts after a person confirmed it.'

const evidenceInput = z.strictObject({
  url: z.string().max(1024).optional().describe('Limit to one page URL'),
  query: z.string().max(200).optional().describe('Search term, keyword or finding code'),
  limit: z.int().min(1).max(50).default(20),
})
function evidenceTool(kind: EvidenceKind, description: string) {
  return tool(kind, {
    description,
    input: evidenceInput,
    effect: 'read',
    untrusted: true,
    async run(ctx, input) {
      const read = ctx.evidence[kind]
      if (!read) return fail('This data is not available.')
      return { ok: true, data: await read(input) }
    },
  })
}

const KnowledgeInput = z.strictObject({
  action: z.enum(['search', 'rule', 'chapter', 'topics', 'skill']),
  query: z.string().max(200).optional().describe('Words to search, for action search'),
  id: z.string().max(40).optional().describe('Rule ID such as CAN-001, for action rule'),
  topic: z.string().max(100).optional().describe('Topic name, for action chapter'),
  chapter: z.string().max(100).optional().describe('Chapter ID from topics, for action chapter'),
  skill: z
    .string()
    .max(100)
    .optional()
    .describe('Skill name such as seo-titles-snippets, for action skill'),
  part: z.int().min(1).max(20).default(1),
})

export { taskFingerprint } from './task-keys.ts'

const createInput = z.strictObject({
  workType: WorkType,
  subject: text(1000).describe('The page URL or search term the task is about'),
  title: text(500).describe('What should change, in one sentence'),
  rationale: text(2000).describe('Why, with the numbers that prove it'),
  evidence: WorkBrief.shape.evidence.optional(),
  acceptance: z.array(text(300)).max(20).optional(),
  knowledge: WorkBrief.shape.knowledge.optional(),
})

const planInput = z.strictObject({
  packageId: PackageId,
  goal: text(500).describe('The outcome in one sentence'),
  rationale: text(2000).describe('Why now, with the numbers that prove it'),
  assignee: AgentId.describe('Agent of the team that does the work'),
  model: z
    .strictObject({ provider: ModelProvider, model: ModelName })
    .optional()
    .describe('One of the available models'),
  reason: text(500).describe('Why this agent and model'),
  acceptance: z.array(text(300)).min(1).max(20),
  constraints: z.array(text(300)).max(20).optional(),
  knowledge: z.array(z.strictObject({ topic: text(100), ruleId: text(40).optional() })).max(20),
  affected: WorkBrief.shape.affected.optional(),
  verify: WorkBrief.shape.verify,
})

const maxNoteOffset = 2_147_483_647
const tools: AgentTool[] = [
  tool('read_task', {
    description: 'Read one open task: its current brief, latest steps and handbacks.',
    input: z.strictObject({ packageId: PackageId }),
    effect: 'read',
    untrusted: true,
    run(ctx, input) {
      const state = stateOf(ctx, input.packageId)
      if (!state) return Promise.resolve(fail('Unknown or closed task.'))
      return Promise.resolve({
        ok: true,
        data: {
          packageId: state.task.packageId,
          origin: state.task.origin,
          briefVersion: state.brief?.version ?? 0,
          brief: state.brief?.body ?? null,
          ...state.progress,
          steps: state.steps.slice(-20),
        },
      })
    },
  }),
  evidenceTool('site_audit', 'Findings and page facts of the latest site audit.'),
  evidenceTool('rankings', 'Tracked keyword positions with the previous period.'),
  evidenceTool(
    'search_console',
    'Clicks, impressions, click rate and position per page or query, last 28 days and before.',
  ),
  evidenceTool('competitors', 'Competitors of the website and where they rank instead of it.'),
  evidenceTool(
    'domain_profile',
    'Profile of the website: market, language, topics, strength and backlinks.',
  ),
  tool('company_profile', {
    description:
      'Without arguments: confirmed profile with word choices, goals and reviewed notes, rules first. For long lists pass nextWordOffset as wordOffset until null. Use query to search notes. When notesTruncated, pass nextOffset (even 0) as offset for notes only. Pass id to read one note in full, part by part. Notes marked competitor or industry are not about the company.',
    input: z.strictObject({
      id: DocumentId.optional().describe('Note ID from the list'),
      query: z.string().trim().min(1).max(200).optional(),
      offset: z.int().min(0).max(maxNoteOffset).optional(),
      wordOffset: z.int().min(0).max(100).optional(),
      part: z.int().min(1).max(20).default(1),
    }),
    effect: 'read',
    untrusted: true,
    async run(ctx, input, maxChars) {
      if (!ctx.company?.state.available) return fail('This data is not available.')
      if (input.id) {
        const note = await ctx.company.note(input.id, input.part)
        return note ? { ok: true, data: note } : fail('Unknown note or part.')
      }
      const { profile, goals } = ctx.company.state
      const choices = profile?.words ?? []
      if (input.wordOffset !== undefined) {
        const start = input.wordOffset
        const end = start + 10
        return {
          ok: true,
          data: { words: choices.slice(start, end), nextWordOffset: end < choices.length ? end : null },
        }
      }
      const offset = input.offset ?? 0
      const paging = input.query !== undefined || input.offset !== undefined
      const page = paging ? await ctx.company.notes?.(input.query, offset) : ctx.company.state
      if (!page) return fail('This data is not available.')
      const header = { ...(!paging && { profile, goals }), noteTotal: page.noteTotal }
      const split = !paging && choices.length > 0 && untrustedJson(header).length + 200 > maxChars
      const top = split
        ? { ...header, profile: { ...profile, words: undefined }, nextWordOffset: 0 }
        : header
      // Reserve the entire envelope and advance only past complete notes.
      const empty = { ...top, nextOffset: maxNoteOffset, notesTruncated: false, notes: [] }
      let remaining = maxChars - untrusted('company_profile', empty).length
      const notes: typeof page.notes = []
      for (const note of page.notes) {
        remaining -= untrustedJson(note).length + (notes.length ? 1 : 0)
        if (remaining < 0) break
        notes.push(note)
      }
      const end = offset + notes.length
      const nextOffset = end < page.noteTotal ? end : null
      return { ok: true, data: { ...top, nextOffset, notesTruncated: nextOffset !== null, notes } }
    },
  }),
  tool('site_pages', {
    description:
      'Pages of the website from the latest site audit with title and description, important pages first. Pass query to filter. The text of a page is not stored.',
    input: z.strictObject({
      query: z.string().max(200).optional(),
      limit: z.int().min(1).max(50).default(40),
    }),
    effect: 'read',
    untrusted: true,
    async run(ctx, input) {
      if (!ctx.company) return fail('This data is not available.')
      return { ok: true, data: await ctx.company.pages(input.query, input.limit) }
    },
  }),
  tool('propose_company_profile', {
    description:
      'Strategist only. Propose the company profile. Every statement and word list needs a source this run has read: tool, ref (address, search term, host or note ID exactly as returned) and quote (words or a number of the same entry). Everything without proof belongs in questions. A person confirms or edits it.',
    input: z.strictObject(CompanyProposal.shape),
    effect: 'platform',
    async run(ctx, input) {
      const { company } = ctx
      if (ctx.agent.role !== 'strategist' || !company?.state.available)
        return fail('The company profile is not available.')
      if (ctx.directTask && !analysisTask(ctx.tasks.get(ctx.directTask)?.task.fingerprint ?? ''))
        return fail('This run is for another task.')
      const body = CompanyProposal.safeParse(input)
      if (!body.success) return fail('Propose at least one statement or question.')
      const claims = [...body.data.statements, ...(body.data.wordList ? [body.data.wordList] : [])]
      const missing = claims.flatMap((statement, index) =>
        statement.sources.every((source) => ctx.seen?.proves(source)) ? [] : [index + 1],
      )
      if (missing.length)
        return fail(
          `No proof in this run for statement ${missing.join(', ')}. Read the source first and quote it exactly, or ask it as a question.`,
        )
      const id = CompanyProposalId.parse(
        uuidFrom(digest(JSON.stringify(['cf/company-proposal/v1', ctx.runId, body.data]))),
      )
      const outcome = await company.propose(id, body.data)
      if (outcome !== 'open' && outcome !== 'same')
        return fail('The proposal was not accepted: ' + outcome)
      const { statements, questions } = body.data
      return {
        ok: true,
        data: 'Proposed. A person decides.',
        finish: `Proposed the company profile with ${statements.length} proven statements and ${questions.length} open questions`,
      }
    },
  }),
  evidenceTool(
    'impact',
    'What implemented tasks brought: clicks, impressions and position of their pages 28 days before and after. Only state done is a result. It never proves the cause.',
  ),
  tool('seo_knowledge', {
    description:
      'The SEO knowledge base with evidence-graded rules. Actions: topics, search (query), rule (id), chapter (topic, chapter), skill (skill, part).',
    input: KnowledgeInput,
    effect: 'read',
    run(ctx, input) {
      const k = ctx.knowledge
      if (!k) return Promise.resolve(fail('The knowledge base is not available.'))
      const found =
        input.action === 'topics'
          ? k.topics()
          : input.action === 'search'
            ? input.query && k.search(input.query, 10)
            : input.action === 'rule'
              ? input.id && k.rule(input.id)
              : input.action === 'chapter'
                ? input.topic && input.chapter && k.chapter(input.topic, input.chapter)
                : input.skill && k.skill(input.skill, input.part)
      return Promise.resolve(
        found ? { ok: true, data: found } : fail('Nothing found. Check the arguments.'),
      )
    },
  }),
  tool('create_task', {
    description:
      'Strategist and watcher only. Open a new task for one finding with evidence. Removed tasks cannot be opened again.',
    input: createInput,
    effect: 'platform',
    async run(ctx, input) {
      // New tasks wait for the profile, whichever agent finds them.
      if (needsProfile(ctx.company))
        return fail(ctx.agent.role === 'strategist' ? profileFirst : noTasksYet)
      const key = taskKey(input.workType, input.subject)
      const { fingerprint } = key
      const brief: Partial<WorkBrief> = {
        goal: input.title,
        rationale: input.rationale,
        ...(input.evidence && { evidence: input.evidence }),
        ...(input.acceptance && { acceptance: input.acceptance }),
        ...(input.knowledge && { knowledge: input.knowledge }),
      }
      const origin = ctx.agent.role === 'watcher' ? 'watcher' : 'strategist'
      const result = await ctx.writes.createTask({ ...key, origin, title: input.title, brief })
      if (result.status === 'dismissed')
        return fail(
          'People removed this task before (' + (result.code ?? 'removed') + '). Do not open it again.',
        )
      if (result.status === 'limit') return fail('At most 10 new tasks per run.')
      if (result.status === 'invalid' || !result.packageId) return fail('The task was not accepted.')
      if (result.status === 'created' && !ctx.tasks.has(result.packageId)) {
        const at = ctx.now()
        const body = { ...emptyBriefAt(origin, at), ...brief }
        const progress = taskProgress([])
        ctx.tasks.set(result.packageId, {
          progress,
          task: {
            packageId: result.packageId,
            createdAt: at,
            fingerprint,
            origin: { kind: origin, requester: me(ctx) },
            progress,
            brief: null,
            steps: [],
          },
          brief: {
            packageId: result.packageId,
            version: result.briefVersion ?? 1,
            reason: 'created',
            actor: me(ctx),
            agentId: null,
            requester: me(ctx),
            createdAt: at,
            body,
          },
          steps: [{ seq: 1, kind: 'created', actor: me(ctx), summary: input.title, result: null }],
        })
      }
      return { ok: true, data: { packageId: result.packageId, status: result.status } }
    },
  }),
  tool('plan_task', {
    description:
      'Strategist only. Write the next brief version of one task with goal, assignee and model. The assignee starts when approved.',
    input: planInput,
    effect: 'platform',
    async run(ctx, input) {
      const state = stateOf(ctx, input.packageId)
      if (!state) return fail('Unknown, closed or removed task. Removed tasks are never replaced.')
      if (analysisTask(state.task.fingerprint))
        return fail('This task is yours. Finish it with propose_company_profile.')
      // A run for one task may plan that task without a profile. Regular work
      // on all tasks waits until a person confirmed one.
      if ((ctx.directTask ?? ctx.startedFor) !== input.packageId && needsProfile(ctx.company))
        return fail(profileFirst)
      if (state.progress.waitingForUser) return fail('This task waits for a person. Do not plan it now.')
      if (state.progress.handbacks >= handbackLimit) {
        await step(ctx, state, { kind: 'waitingForUser', ...stepText.waiting })
        return fail('Handed back too often. The person decides how to continue.')
      }
      const member = ctx.team.find((m) => m.agentId === input.assignee && m.state === 'active')
      if (!member || member.role === 'strategist')
        return fail('Choose an active agent of the team other than you.')
      const active = [...ctx.tasks.values()].filter(
        (t) => t.task.packageId !== input.packageId && t.brief?.body.assignee,
      ).length
      if (!state.brief?.body.assignee && active >= activeTasks[ctx.agent.pace])
        return fail(
          `At most ${activeTasks[ctx.agent.pace]} active tasks at this pace. Finish or replan others first.`,
        )
      const at = ctx.now()
      const fixed = member.model.policy === 'fixed' ? member.model.fixedModel : null
      const asked = input.model
      const choice = fixed
        ? {
            provider: fixed.provider,
            model: fixed.model,
            chosenBy: 'fixed' as const,
            reason: 'Fixed model of the agent',
          }
        : asked &&
            ctx.models.some(
              (m) => m.available && m.provider === asked.provider && m.model === asked.model,
            )
          ? { ...asked, chosenBy: 'strategist' as const, reason: input.reason }
          : (() => {
              const base = ctx.models.find((m) => m.available && m.provider === platformProvider)
              return (
                base && {
                  provider: base.provider,
                  model: base.model,
                  chosenBy: 'strategist' as const,
                  reason: input.reason,
                }
              )
            })()
      if (!choice) return fail('No model is available.')
      const replanned = !!state.brief?.body.assignment
      // A direct approval covers one task, one brief version and one agent.
      const wake = !ctx.directTask && !state.brief?.body.approval.start
      const brief = await writeBrief(
        ctx,
        state,
        replanned ? 'replanned' : 'assigned',
        (current, version) => {
          const assignment: Assignment = {
            agent: member.agentId,
            ...choice,
            decidedAt: at,
            briefVersion: version,
          }
          return {
            ...current,
            goal: input.goal,
            rationale: input.rationale,
            assignee: member.agentId,
            assignment,
            acceptance: input.acceptance,
            constraints: input.constraints ?? current.constraints,
            knowledge: input.knowledge,
            affected: input.affected ?? current.affected,
            verify: input.verify,
            wakes: wake
              ? [
                  ...current.wakes,
                  { by: me(ctx), target: member.agentId, reason: 'agent' as const, at },
                ].slice(-50)
              : current.wakes,
          }
        },
      )
      if (!brief) return fail('The brief changed meanwhile or is invalid. Read the task again.')
      const decision = stepText.planned(agentLabel(member), modelLabel(choice.model), replanned)
      await step(ctx, state, {
        kind: 'decided',
        ...decision,
        toActor: `agent:${member.agentId}`,
      })
      const woke = wake
        ? await ctx.writes.wake(
            state.task.packageId,
            member.agentId,
            'agent',
            input.goal.slice(0, agentLimits.wakeNote),
          )
        : null
      return {
        ok: true,
        ...(ctx.directTask && { finish: decision.summary }),
        data: {
          briefVersion: brief.version,
          assignment: brief.body.assignment,
          ...(asked && choice.chosenBy !== 'strategist' && { note: 'The agent keeps its fixed model.' }),
          started: woke?.status === 'ok',
          waitsForApproval: !wake,
        },
      }
    },
  }),
  tool('ask_user', {
    description:
      'Strategist only. Ask the person a question about one task. The task waits for the answer.',
    input: z.strictObject({ packageId: PackageId, question: text(agentLimits.stepSummary) }),
    effect: 'platform',
    async run(ctx, input) {
      const state = stateOf(ctx, input.packageId)
      if (!state) return fail('Unknown or closed task.')
      if (state.progress.waitingForUser) return { ok: true, data: 'Already waiting for the person.' }
      await step(ctx, state, { kind: 'waitingForUser', summary: input.question, result: stepText.asked })
      return { ok: true, data: 'Asked.' }
    },
  }),
  tool('sandbox_python', {
    description:
      'Run one check in a fresh offline Python 3 VM. If /source exists, it contains only approved read-only repository text. Then print only pass or fail. Otherwise print a calculation result. No network or credentials. Never include secrets.',
    input: z.strictObject({ program: SandboxProgram }),
    effect: 'platform',
    untrusted: true,
    async run(ctx, { program }) {
      if (!ctx.sandbox || ctx.agent.role !== 'maker') return fail('Offline check unavailable.')
      const result = await ctx.sandbox(program)
      return result.status === 'ok'
        ? { ok: true, data: result.output }
        : fail('Offline check: ' + result.status)
    },
  }),
  tool('propose_instruction', {
    description:
      'Maker only. Submit the instruction for your task: summary, numbered steps and affected pages with before and after.',
    input: z.strictObject({
      packageId: PackageId,
      summary: text(4000),
      steps: Instruction.shape.steps,
      pages: Instruction.shape.pages,
    }),
    effect: 'platform',
    async run(ctx, input) {
      const state = stateOf(ctx, input.packageId)
      if (!state) return fail('Unknown or closed task.')
      if (!assignedToMe(ctx, state)) return fail('This task is not assigned to you.')
      if (state.progress.waitingForUser) return fail('This task waits for a person.')
      const count = state.steps.length
      const proposal = uuidFrom(
        digest(JSON.stringify(['cf/agent-proposal/v1', ctx.runId, input.packageId, count])),
      ) as ProposalId
      const outcome = await ctx.writes.propose(input.packageId, proposal, input.summary, {
        steps: input.steps,
        pages: input.pages,
      })
      if (outcome !== 'ready' && outcome !== 'same')
        return fail('The instruction was not accepted: ' + outcome)
      await step(ctx, state, {
        kind: 'worked',
        summary: input.summary.slice(0, agentLimits.stepSummary),
        result: stepText.instruction(input.steps.length),
      })
      return { ok: true, data: 'Instruction ready for approval.' }
    },
  }),
  tool('hand_back', {
    description: 'Give your task back to the strategist with what you did and one concrete reason.',
    input: z.strictObject({
      packageId: PackageId,
      summary: text(agentLimits.stepSummary).describe('What you did'),
      reason: text(250).describe('Why the task cannot succeed as planned'),
    }),
    effect: 'platform',
    async run(ctx, input) {
      const state = stateOf(ctx, input.packageId)
      if (!state?.brief) return fail('Unknown or unplanned task.')
      if (!assignedToMe(ctx, state)) return fail('This task is not assigned to you.')
      if (state.progress.waitingForUser) return fail('This task waits for a person.')
      const brief = await writeBrief(ctx, state, 'handed_back', (current) =>
        ctx.directTask ? { ...current, assignee: null, assignment: null } : current,
      )
      if (!brief) return fail('The brief changed meanwhile. Read the task again.')
      const strategistAgent = strategistOf(ctx)
      await step(ctx, state, {
        kind: 'handedBack',
        summary: input.summary,
        result: stepText.handedBack(input.reason).slice(0, agentLimits.stepResult),
        ...(strategistAgent && { toActor: `agent:${strategistAgent.agentId}` as const }),
      })
      const waiting = state.progress.handbacks >= handbackLimit
      if (waiting) await step(ctx, state, { kind: 'waitingForUser', ...stepText.waiting })
      if (ctx.directTask) return { ok: true, data: 'Handed back.', finish: input.summary }
      if (waiting) return { ok: true, data: 'Handed back. The person decides how to continue.' }
      if (strategistAgent)
        await ctx.writes.wake(
          state.task.packageId,
          strategistAgent.agentId,
          'handback',
          input.reason.slice(0, agentLimits.wakeNote),
        )
      return { ok: true, data: 'Handed back to the strategist.' }
    },
  }),
  tool('record_check', {
    description: 'Record what you checked on one task and the result.',
    input: z.strictObject({
      packageId: PackageId,
      summary: text(agentLimits.stepSummary),
      result: text(agentLimits.stepResult),
    }),
    effect: 'platform',
    async run(ctx, input) {
      const state = stateOf(ctx, input.packageId)
      if (!state) return fail('Unknown or closed task.')
      await step(ctx, state, { kind: 'checked', summary: input.summary, result: input.result })
      return { ok: true, data: 'Recorded.' }
    },
  }),
  tool('wake_agent', {
    description: 'Wake another agent of the team, optionally for one task, with a short note.',
    input: z.strictObject({
      agentId: AgentId,
      packageId: PackageId.optional(),
      note: text(agentLimits.wakeNote),
    }),
    effect: 'platform',
    async run(ctx, input) {
      const member = ctx.team.find((m) => m.agentId === input.agentId && m.state === 'active')
      if (!member || member.agentId === ctx.agent.agentId)
        return fail('Choose another active agent of the team.')
      const state = input.packageId ? stateOf(ctx, input.packageId) : null
      if (input.packageId && !state) return fail('Unknown or closed task.')
      // A direct wake must respect the same human decisions as plan_task.
      if (
        state &&
        (state.brief?.body.approval.start ||
          state.progress.waitingForUser ||
          state.progress.handbacks >= handbackLimit)
      )
        return fail('This task needs a decision from a person before it can start.')
      const outcome = await ctx.writes.wake(input.packageId ?? null, member.agentId, 'agent', input.note)
      if (outcome.status !== 'ok') return fail('The wake was not accepted.')
      if (state && outcome.created)
        await step(ctx, state, {
          kind: 'woken',
          summary: stepText.woke(agentLabel(member)),
          result: input.note.slice(0, agentLimits.stepResult),
          toActor: `agent:${member.agentId}`,
        })
      return { ok: true, data: outcome.created ? 'Woken.' : 'Already waiting to start.' }
    },
  }),
  tool('finish', {
    description: 'End this run with a one-sentence summary of what you did.',
    input: z.strictObject({ summary: text(1000) }),
    effect: 'platform',
    run: (_ctx, input) => Promise.resolve({ ok: true, data: 'Done.', finish: input.summary }),
  }),
]
const companyTools: ReadonlySet<ToolName> = new Set([
  'company_profile',
  'site_pages',
  'propose_company_profile',
])
export const agentTools: ReadonlyMap<ToolName, AgentTool> = new Map(tools.map((t) => [t.name, t]))
const names = new Set<string>([...agentTools.keys(), ...makerFiles, ...Object.values(catalogTools)])
export const eventTool = (name: string) => (names.has(name) ? name : 'unknown')

// The tools of one role. Evidence without a reader and the knowledge base
// without a port are left out, so the model never sees a dead tool.
export function toolsFor(
  role: Agent['role'],
  available: {
    evidence: EvidenceReader
    knowledge: boolean
    company?: boolean
    sandbox?: boolean
    direct?: boolean
  },
) {
  return roleSpecs[role].tools.flatMap((name) => {
    const found = agentTools.get(name)
    if (!found) return []
    if (EvidenceKind.safeParse(name).success && !available.evidence[name as EvidenceKind]) return []
    if (name === 'seo_knowledge' && !available.knowledge) return []
    if (companyTools.has(name) && !available.company) return []
    if (name === 'sandbox_python' && !available.sandbox) return []
    if (available.direct && (name === 'wake_agent' || name === 'create_task')) return []
    return [found]
  })
}
export type CatalogReads = (
  lease: agents.Lease,
  project?: ProjectScope,
  filesOnly?: boolean,
) => Promise<AgentTool<string>[] | null>
export async function platformTools(
  ctx: ToolContext,
  info: agents.RunInfo,
  lease: agents.Lease,
  workspaceId: WorkspaceId,
  catalog?: CatalogReads,
  options?: { filesOnly?: boolean; files?: () => Promise<boolean> },
) {
  const offered: AgentTool<string>[] = toolsFor(ctx.agent.role, {
    evidence: ctx.evidence,
    knowledge: !!ctx.knowledge,
    company: hasCompany(ctx.company),
    sandbox: !!ctx.sandbox,
    direct: !!ctx.directTask,
  })
  const { packageId } = info
  const task = packageId && stateOf(ctx, packageId)
  const project =
    ctx.agent.role === 'maker' &&
    packageId &&
    task &&
    assignedToMe(ctx, task) &&
    !task.progress.waitingForUser
      ? { organizationId: ctx.agent.organizationId, workspaceId, packageId }
      : undefined
  const filesOnly = !!info.connect || !!options?.filesOnly
  const extra =
    info.cloud || (filesOnly && !project) ? undefined : await catalog?.(lease, project, filesOnly)
  for (const name of Object.values(catalogTools)) {
    const tool = extra?.find((entry) => entry.name === name)
    if (!filesOnly && tool?.effect === 'read' && tool.untrusted) offered.push(tool)
  }
  const pair = makerFiles.map((name) => extra?.find((entry) => entry.name === name && entry.untrusted))
  const files =
    !!project &&
    pair[0]?.effect === 'read' &&
    pair[1]?.effect === 'platform' &&
    (!info.connect || !!(await options?.files?.()))
  if (files) offered.push(pair[0]!, pair[1]!)
  const notice = !info.connect && extra === null ? '\nCatalog: unavailable' : ''
  return { offered, files, notice }
}

export function toolSpecs(list: readonly AgentTool<string>[]): ToolSpec[] {
  return list.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }))
}

// Foreign text reaches the model only inside a marked block. Angle brackets
// are escaped so the text cannot close the block.
function untrustedJson(data: unknown) {
  return JSON.stringify(data ?? null)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
}
export function untrusted(source: string, data: unknown, max = 200_000) {
  const json = untrustedJson(data)
  return `<untrusted source="${source}">\n${bounded(json, max)}\n</untrusted>`
}
// Bounds a result for the model. A cut result says so.
export function bounded(content: string, max: number) {
  return content.length <= max ? content : content.slice(0, max) + '\n[cut: result too long]'
}

export type ToolRun = {
  content: string
  finish?: string | undefined
  event: { name: string; ok: boolean; error?: string; chars: number } & Partial<ReadTrace>
  policy?: string
}
// Runs one tool call of the model. Unknown tools and calls outside the role
// are refused and reported as a policy event.
export async function runToolCall(
  ctx: ToolContext,
  offered: readonly AgentTool<string>[],
  call: ToolCall,
  maxChars: number,
): Promise<ToolRun> {
  const found = offered.find((t) => t.name === call.name)
  const name = found?.name ?? 'unknown'
  if (!found) {
    const error = 'Unknown tool. Use only the tools of this run.'
    return {
      content: JSON.stringify({ error }),
      event: { name, ok: false, error: 'unknown_tool', chars: 0 },
      policy: 'unknown_tool',
    }
  }
  let raw: unknown
  try {
    if (call.arguments.length > 32_768) throw new Error('long')
    raw = call.arguments.trim() ? JSON.parse(call.arguments) : {}
  } catch {
    return {
      content: JSON.stringify({ error: 'Arguments must be a JSON object under 32 KB.' }),
      event: { name, ok: false, error: 'arguments', chars: 0 },
    }
  }
  const out = await found.run(ctx, raw, maxChars)
  if (!out.ok) {
    const { error, help } = out
    const content = help
      ? untrusted(found.name, { error, ...help }, maxChars)
      : JSON.stringify({ error })
    return {
      content,
      event: {
        ...out.trace,
        name,
        ok: false,
        error: out.trace?.outcome ?? 'refused',
        chars: content.length,
      },
    }
  }
  if (found.effect === 'read') ctx.seen?.add(found.name, out.data)
  if (found.name === 'propose_change' && out.finish && ctx.startedFor)
    await ctx.writes.step(ctx.startedFor, {
      kind: 'worked',
      summary: out.finish.trim().slice(0, agentLimits.stepSummary),
      result: 'File change not tested',
    })
  const content = found.untrusted
    ? untrusted(found.name, out.data, maxChars)
    : bounded(JSON.stringify(out.data ?? null), maxChars)
  return { content, finish: out.finish, event: { ...out.trace, name, ok: true, chars: content.length } }
}
