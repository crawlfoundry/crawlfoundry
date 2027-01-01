import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { PackageId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AddInstruction,
  AssignTask,
  ApproveTask,
  ChangeImpact,
  ImpactView,
  RemoveTask,
  ReviewTask,
  TaskReview,
  RunsView,
  SetSiteCap,
  SiteCap,
  StartTask,
  TaskAssigned,
  TaskAssignmentOptions,
  TaskDetail,
  TaskImpact,
} from '@crawlfoundry/contracts/agents'
import {
  AgentRunQuery,
  CreateTask,
  FinishTask,
  StopResult,
  TaskApproved,
  TaskChanged,
  TaskCreated,
  TaskPageInput,
  TaskPageMatches,
  ReviewArchive,
  ReviewChoice,
  ReviewCount,
  ReviewList,
  ReviewResult,
  UpdateTask,
} from '@crawlfoundry/contracts/task-work'
import {
  Fault,
  reviewSuggestions,
  suggestionCount,
  suggestionArchive,
  decideSuggestion,
} from '@crawlfoundry/core'
import { setSiteCap } from '@crawlfoundry/core/agents'
import { agentImpact, changeTaskImpact, taskImpact } from '@crawlfoundry/core/agent-impact'
import {
  IssueProposer,
  InstructionRequest,
  InstructionResult,
  cloudInstruction,
  InstructionAdded,
  ProposerGrants,
  ProposerIssued,
  ProposerRevoked,
  StartResult,
  TaskBoard,
  TaskRemoved,
  addInstruction,
  assignTask,
  agentRuns,
  approveTask,
  issueProposer,
  proposerGrants,
  removeTask,
  reviewTask,
  revokeProposer,
  startTask,
  stopTask,
  taskAssignmentOptions,
  taskBoard,
  taskDetail,
} from '@crawlfoundry/core/tasks'
import {
  createTask,
  finishTask,
  restoreTask,
  suggestTaskPages,
  updateTask,
} from '@crawlfoundry/core/task-work'
import type { Services } from '../services.ts'
import { z } from 'zod'
import { input, respond, type FailureStatus } from '../transport.ts'

// Tasks, runs and impact of the Action Center for one website (ADR 0012).
// Signed-in browser sessions only: approvals and paid starts never run for an
// API key, MCP or an agent. Commands carry their idempotency key in the body.
// Proposer keys let one external agent take tasks and hand in instructions
// over MCP (writer-tools.ts). Owners issue them, managers see and revoke them.

const RevokeProposer = z.strictObject({ grantId: z.uuid() })

export function taskRoutes(
  { db, actor, agentCatalog }: Services,
  origin: string,
  repositoryChecks = false,
) {
  async function session(req: Request, allowed: string[] = [], reason?: 'start_forbidden') {
    const query = new URL(req.url).searchParams
    if ([...query.keys()].some((key) => !allowed.includes(key) || query.getAll(key).length !== 1))
      throw new Fault('invalid_request')
    if (
      req.headers.has('authorization') ||
      !req.headers.get('X-Crawl-Session') ||
      !req.headers.get('X-Crawl-Access')
    )
      throw new Fault('forbidden', reason ? { reason } : {})
    const principal = await actor(req)
    if (principal.kind !== 'session') throw new Fault('forbidden', reason ? { reason } : {})
    return principal
  }
  // A key in the header must match the one in the body.
  function key<T extends { key: string }>(req: Request, body: T) {
    const header = req.headers.get('Idempotency-Key')
    if (header !== null && header !== body.key) throw new Fault('invalid_request')
    return body
  }
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  const task = (raw: string | undefined) => input(PackageId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId')
      .get('/suggestions', async (c) =>
        respond(
          c,
          ReviewList,
          await reviewSuggestions(db, await session(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .get('/suggestions/count', async (c) =>
        respond(
          c,
          ReviewCount,
          await suggestionCount(db, await session(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .get('/suggestions/archive', async (c) =>
        respond(
          c,
          ReviewArchive,
          await suggestionArchive(
            db,
            await session(c.req.raw, ['offset', 'limit']),
            site(c.req.param('workspaceId')),
            input(z.coerce.number().int().min(0).max(2147483647), c.req.query('offset') ?? '0'),
            input(z.coerce.number().int().min(1).max(100), c.req.query('limit') ?? '25'),
          ),
          200,
        ),
      )
      .post(
        '/suggestions/decision',
        validator('json', (raw) => input(ReviewChoice, raw)),
        async (c) =>
          respond(
            c,
            ReviewResult,
            await decideSuggestion(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/tasks', async (c) =>
        respond(
          c,
          TaskBoard,
          await taskBoard(
            db,
            await session(c.req.raw, ['offset']),
            site(c.req.param('workspaceId')),
            input(z.coerce.number().int().min(0).max(2147483647), c.req.query('offset') ?? '0'),
          ),
          200,
        ),
      )
      .post(
        '/tasks/page-suggestions',
        validator('json', (raw) => input(TaskPageInput, raw)),
        async (c) =>
          respond(
            c,
            TaskPageMatches,
            await suggestTaskPages(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // A task from a finding of another area. The same matter opens it only once.
      .post(
        '/tasks',
        validator('json', (raw) => input(CreateTask, raw)),
        async (c) =>
          respond(
            c,
            TaskCreated,
            await createTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/tasks/:packageId', async (c) =>
        respond(
          c,
          TaskDetail,
          await taskDetail(
            db,
            await session(c.req.raw),
            site(c.req.param('workspaceId')),
            task(c.req.param('packageId')),
          ),
          200,
        ),
      )
      .post(
        '/tasks/:packageId/cloud-instruction',
        validator('json', (raw) => input(InstructionRequest, raw)),
        async (c) => {
          const body = c.req.valid('json')
          return respond(
            c,
            InstructionResult,
            await cloudInstruction(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              'key' in body ? key(c.req.raw, body) : body,
            ),
            200,
          )
        },
      )
      // Stops the agent before its next model call. Used work is paid.
      .post('/tasks/:packageId/stop', async (c) =>
        respond(
          c,
          StopResult,
          await stopTask(
            db,
            await session(c.req.raw),
            site(c.req.param('workspaceId')),
            task(c.req.param('packageId')),
          ),
          200,
        ),
      )
      // The priority and, for managers, the responsible person.
      .patch(
        '/tasks/:packageId',
        validator('json', (raw) => input(UpdateTask, raw)),
        async (c) =>
          respond(
            c,
            TaskChanged,
            await updateTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Brings a removed or deferred task back.
      .post('/tasks/:packageId/restore', async (c) =>
        respond(
          c,
          TaskChanged,
          await restoreTask(
            db,
            await session(c.req.raw),
            site(c.req.param('workspaceId')),
            task(c.req.param('packageId')),
          ),
          200,
        ),
      )
      // Marks a task without evidence as done or opens it again.
      .post(
        '/tasks/:packageId/finish',
        validator('json', (raw) => input(FinishTask, raw)),
        async (c) =>
          respond(
            c,
            TaskChanged,
            await finishTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              c.req.valid('json').done,
            ),
            200,
          ),
      )
      // The session confirms the quoted cap and the proof for its payer.
      .post(
        '/tasks/:packageId/start',
        validator('json', (raw) => input(StartTask, raw)),
        async (c) => {
          const body = c.req.valid('json')
          const principal = await session(c.req.raw, [], 'start_forbidden')
          if (body.repositoryCheck && !repositoryChecks) throw new Fault('conflict')
          return respond(
            c,
            StartResult,
            await startTask(
              db,
              principal,
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              'key' in body ? key(c.req.raw, body) : body,
              agentCatalog,
            ),
            200,
          )
        },
      )
      .get('/tasks/:packageId/assignment', async (c) =>
        respond(
          c,
          TaskAssignmentOptions,
          await taskAssignmentOptions(
            db,
            await session(c.req.raw),
            site(c.req.param('workspaceId')),
            task(c.req.param('packageId')),
          ),
          200,
        ),
      )
      .post(
        '/tasks/:packageId/assignment',
        validator('json', (raw) => input(AssignTask, raw)),
        async (c) =>
          respond(
            c,
            TaskAssigned,
            await assignTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              key(c.req.raw, c.req.valid('json')),
            ),
            200,
          ),
      )
      .post(
        '/tasks/:packageId/instructions',
        validator('json', (raw) => input(AddInstruction, raw)),
        async (c) =>
          respond(
            c,
            InstructionAdded,
            await addInstruction(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              key(c.req.raw, c.req.valid('json')),
            ),
            200,
          ),
      )
      .post(
        '/tasks/:packageId/remove',
        validator('json', (raw) => input(RemoveTask, raw)),
        async (c) =>
          respond(
            c,
            TaskRemoved,
            await removeTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              key(c.req.raw, c.req.valid('json')),
            ),
            200,
          ),
      )
      .post(
        '/tasks/:packageId/review',
        validator('json', (raw) => input(ReviewTask, raw)),
        async (c) =>
          respond(
            c,
            TaskReview,
            await reviewTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/tasks/:packageId/approve',
        validator('json', (raw) => input(ApproveTask, raw)),
        async (c) =>
          respond(
            c,
            TaskApproved,
            await approveTask(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              key(c.req.raw, c.req.valid('json')),
            ),
            200,
          ),
      )
      .get('/runs', async (c) =>
        respond(
          c,
          RunsView,
          await agentRuns(
            db,
            await session(c.req.raw, ['cursor', 'limit']),
            site(c.req.param('workspaceId')),
            {
              cursor: input(AgentRunQuery.shape.cursor, c.req.query('cursor')),
              limit: input(z.coerce.number().int().min(1).max(200), c.req.query('limit') ?? '200'),
            },
          ),
          200,
        ),
      )
      .get('/impact', async (c) =>
        respond(
          c,
          ImpactView,
          await agentImpact(db, await session(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      // What one task brought. PUT confirms its pages, takes the change back or
      // reports it live again. Repeating a request changes nothing.
      .get('/tasks/:packageId/impact', async (c) =>
        respond(
          c,
          TaskImpact,
          await taskImpact(
            db,
            await session(c.req.raw),
            site(c.req.param('workspaceId')),
            task(c.req.param('packageId')),
          ),
          200,
        ),
      )
      .put(
        '/tasks/:packageId/impact',
        validator('json', (raw) => input(ChangeImpact, raw)),
        async (c) =>
          respond(
            c,
            TaskImpact,
            await changeTaskImpact(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              task(c.req.param('packageId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // Monthly agent cap of the website. Null removes it. Managers only.
      .put(
        '/agent-cap',
        validator('json', (raw) => input(SetSiteCap, raw)),
        async (c) =>
          respond(
            c,
            SiteCap,
            await setSiteCap(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/proposers', async (c) =>
        respond(
          c,
          ProposerGrants,
          await proposerGrants(db, await session(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      // The token is shown once. The grant ends after one hour.
      .post(
        '/proposers',
        validator('json', (raw) => input(IssueProposer, raw)),
        async (c) =>
          respond(
            c,
            ProposerIssued,
            await issueProposer(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
              origin,
            ),
            200,
          ),
      )
      .post(
        '/proposers/revoke',
        validator('json', (raw) => input(RevokeProposer, raw)),
        async (c) =>
          respond(
            c,
            ProposerRevoked,
            await revokeProposer(
              db,
              await session(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json').grantId,
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof taskRoutes>
export type TaskApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
