import { Hono, type Context } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  BriefFact,
  BriefFactSaved,
  BriefId,
  BriefRequest,
  BriefsQuery,
  ContentBrief,
  ContentBriefs,
  ContentDecided,
  ContentDecision,
  LinkSuggestions,
  LinksQuery,
  Opportunities,
  OpportunityInput,
  PageClicks,
  PageClicksInput,
  PageScore,
  ScoreInput,
  StepTask,
} from '@crawlfoundry/contracts/agent/content'
import { BriefOnly, WritingPlan } from '@crawlfoundry/contracts/agent/content-api'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { TrashEntry } from '@crawlfoundry/contracts/trash'
import {
  addBriefFact,
  briefTask,
  contentOpportunities,
  contentScore,
  createBrief,
  decideContent,
  linkSuggestions,
  listBriefs,
  pageClicks,
  readBrief,
  stepTask,
  trashService,
  writingPlan,
  type WebsiteSources,
} from '@crawlfoundry/core'
import { z } from 'zod'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

const Deleted = z.strictObject({ items: z.array(TrashEntry) })

export function contentRoutes({ db, actor }: Services, sources: WebsiteSources) {
  const person = sessionOnly(actor)
  const trash = trashService(db)
  const site = (c: Context) => input(WorkspaceId, c.req.param('workspaceId'))
  const briefId = (c: Context) => input(BriefId, c.req.param('briefId'))
  const brief = validator('json', (raw) => input(BriefRequest, raw))
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/content')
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
    .post('/plan', brief, async (c) =>
      respond(
        c,
        WritingPlan,
        await writingPlan(db, await person(c.req.raw), site(c), c.req.valid('json')),
        200,
      ),
    )
    .post('/briefs', brief, async (c) =>
      respond(
        c,
        ContentBrief,
        await createBrief(db, await person(c.req.raw), site(c), c.req.valid('json')),
        200,
      ),
    )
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
    .delete('/briefs/:briefId', async (c) =>
      respond(
        c,
        Deleted,
        {
          items: await trash.put(await person(c.req.raw), site(c), {
            kind: 'content.brief',
            items: [briefId(c)],
          }),
        },
        200,
      ),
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
