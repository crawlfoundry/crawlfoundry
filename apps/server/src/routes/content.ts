import { Hono, type Context } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BriefFact,
  BriefFactSaved,
  BriefId,
  BriefRequest,
  BriefsQuery,
  CheckAddress,
  CheckText,
  ContentBrief,
  ContentBriefs,
  ContentCheck,
  ContentComparison,
  ContentDecided,
  ContentDecision,
  LinksQuery,
  LinkSuggestions,
  Opportunities,
  OpportunityInput,
  PageClicks,
  PageClicksInput,
  PageComparison,
  PageScore,
  ScoreInput,
  StepTask,
} from '@crawlfoundry/contracts/agent/content'
import {
  BriefOnly,
  CareTasksInput,
  TasksOpened,
  WritingPlan,
} from '@crawlfoundry/contracts/agent/content-api'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { TrashEntry } from '@crawlfoundry/contracts/trash'
import {
  addBriefFact,
  briefTask,
  careTasks,
  checkAddress,
  checkText,
  contentOpportunities,
  contentScore,
  createBrief,
  decideContent,
  linkSuggestions,
  listBriefs,
  pageClicks,
  readBrief,
  removeBriefTopic,
  stepTask,
  trashService,
  writingPlan,
  type WebsiteSources,
} from '@crawlfoundry/core'
import { knowledge } from '../seo-knowledge.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

const Deleted = z.strictObject({ items: z.array(TrashEntry) })
const PageInput = CheckAddress.pick({ url: true, keyword: true })

export function contentRoutes({ db, actor }: Services, sources: WebsiteSources) {
  const person = sessionOnly(actor)
  const trash = trashService(db)
  const site = (c: Context) => input(WorkspaceId, c.req.param('workspaceId'))
  const briefId = (c: Context) => input(BriefId, c.req.param('briefId'))
  const brief = validator('json', (raw) =>
    input(BriefRequest.extend({ briefId: BriefId.optional() }), raw),
  )
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/content')
    .post(
      '/checks',
      validator('json', (raw) => input(CheckAddress, raw)),
      async (c) => {
        const { paragraphs, ...check } = await checkAddress(
          db,
          await person(c.req.raw),
          site(c),
          c.req.valid('json'),
          knowledge.rulesForChecks,
        )
        void paragraphs
        return respond(c, ContentCheck, check, 200)
      },
    )
    .post(
      '/page-tasks',
      validator('json', (raw) => input(CareTasksInput, raw)),
      async (c) => {
        const writer = await person(c.req.raw)
        const tasks = await careTasks(db, { reader: writer, writer }, site(c), c.req.valid('json').pages)
        return respond(c, TasksOpened, { tasks }, 200)
      },
    )
    .post(
      '/check-text',
      validator('json', (raw) => input(CheckText, raw)),
      async (c) => {
        const reader = await person(c.req.raw)
        const result = await checkText(
          db,
          reader,
          site(c),
          c.req.valid('json'),
          knowledge.rulesForChecks,
        )
        return respond(c, ContentComparison, result, 200)
      },
    )
    .post(
      '/check-address',
      validator('json', (raw) => input(PageInput, raw)),
      async (c) => {
        const { paragraphs, ...check } = await checkAddress(
          db,
          await person(c.req.raw),
          site(c),
          c.req.valid('json'),
          knowledge.rulesForChecks,
        )
        return respond(c, PageComparison, { check, page: { ...check.address, paragraphs } }, 200)
      },
    )
    .post(
      '/opportunities',
      validator('json', (raw) => input(OpportunityInput, raw)),
      async (c) =>
        respond(
          c,
          Opportunities,
          await contentOpportunities(db, await person(c.req.raw), site(c), c.req.valid('json')),
          200,
        ),
    )
    .get('/scores/:pageId', async (c) => {
      const { pageId } = input(ScoreInput, { pageId: c.req.param('pageId') })
      return respond(c, PageScore, await contentScore(db, await person(c.req.raw), site(c), pageId), 200)
    })
    .post(
      '/clicks',
      validator('json', (raw) => input(PageClicksInput, raw)),
      async (c) => {
        const reader = await person(c.req.raw)
        return respond(
          c,
          PageClicks,
          await pageClicks(
            db,
            sources,
            { reader, searcher: reader, loader: reader },
            site(c),
            c.req.valid('json'),
          ),
          200,
        )
      },
    )
    .post(
      '/decisions',
      validator('json', (raw) => input(ContentDecision, raw)),
      async (c) =>
        respond(
          c,
          ContentDecided,
          await decideContent(db, await person(c.req.raw), site(c), c.req.valid('json')),
          200,
        ),
    )
    .post(
      '/step-tasks',
      validator('json', (raw) => input(StepTask, raw)),
      async (c) => {
        const writer = await person(c.req.raw)
        return respond(
          c,
          TaskCreated,
          await stepTask(db, { reader: writer, writer }, site(c), c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/links',
      validator('json', (raw) => input(LinksQuery, raw)),
      async (c) =>
        respond(
          c,
          LinkSuggestions,
          await linkSuggestions(db, await person(c.req.raw), site(c), c.req.valid('json')),
          200,
        ),
    )
    .post('/plan', brief, async (c) => {
      const { briefId, ...request } = c.req.valid('json')
      const plan = await writingPlan(db, await person(c.req.raw), site(c), request, briefId)
      return respond(c, WritingPlan, plan, 200)
    })
    .post('/briefs', brief, async (c) => {
      const { briefId, ...request } = c.req.valid('json')
      const saved = await createBrief(db, await person(c.req.raw), site(c), request, briefId)
      return respond(c, ContentBrief, saved, 200)
    })
    .post(
      '/briefs/list',
      validator('json', (raw) => input(BriefsQuery, raw)),
      async (c) =>
        respond(
          c,
          ContentBriefs,
          await listBriefs(db, await person(c.req.raw), site(c), c.req.valid('json')),
          200,
        ),
    )
    .get('/briefs/:briefId', async (c) =>
      respond(c, ContentBrief, await readBrief(db, await person(c.req.raw), site(c), briefId(c)), 200),
    )
    .delete(
      '/briefs/:briefId',
      validator('query', (raw) => input(z.strictObject({ topic: z.literal('all').optional() }), raw)),
      async (c) => {
        const writer = await sessionOnly(actor, 'validated')(c.req.raw)
        const id = briefId(c)
        const items = c.req.valid('query').topic
          ? await removeBriefTopic(db, writer, site(c), id)
          : await trash.put(writer, site(c), { kind: 'content.brief', items: [id] })
        return respond(c, Deleted, { items }, 200)
      },
    )
    .post(
      '/facts',
      validator('json', (raw) => input(BriefFact, raw)),
      async (c) => {
        const writer = await person(c.req.raw)
        return respond(
          c,
          BriefFactSaved,
          await addBriefFact(db, { reader: writer, writer }, site(c), c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/tasks',
      validator('json', (raw) => input(BriefOnly, raw)),
      async (c) => {
        const writer = await person(c.req.raw)
        return respond(
          c,
          TaskCreated,
          await briefTask(db, { reader: writer, writer }, site(c), c.req.valid('json').briefId),
          200,
        )
      },
    )
}
export type ContentApi = ApplyGlobalResponse<
  ReturnType<typeof contentRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
