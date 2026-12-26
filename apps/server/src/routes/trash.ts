import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { OrganizationId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  TrashBack,
  type TrashQuery,
  TrashReturned,
  TrashRows,
  TrashSteps,
  TrashStepsQuery,
} from '@crawlfoundry/contracts/trash'
import { Fault, trashService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const site = (c: Context) => input(WorkspaceId, c.req.param('workspaceId'))
const org = (c: Context) => input(OrganizationId, c.req.param('organizationId'))
const step = (c: Context) => input(z.uuid(), c.req.param('step'))
// The size of a page stays with the server.
const Steps = TrashStepsQuery.omit({ limit: true })
const Entries = Steps.pick({ area: true, who: true, cursor: true })
const entriesOf = (id: string, { area, ...query }: z.infer<typeof Entries>): TrashQuery => ({
  ...query,
  ...(area && { kinds: [area] }),
  step: id,
  limit: 100,
})

// The trash of a website and the one of its organization. Areas put their things into it
// themselves, here people look at it and bring things back.
export function trashRoutes({ db, actor }: Services) {
  const trash = trashService(db)
  // Connected programs have tools of their own, with the rights of their connection.
  const person = async (c: Context) => {
    const who = await actor(c.req.raw)
    if (who.kind !== 'session') throw new Fault('forbidden')
    return who
  }
  const website = new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/trash')
    .get(
      '/',
      validator('query', (raw) => input(Steps, raw)),
      async (c) => {
        const page = trash.page(await person(c), site(c))
        return respond(c, TrashSteps, await page.steps(c.req.valid('query')), 200)
      },
    )
    .get(
      '/steps/:step',
      validator('query', (raw) => input(Entries, raw)),
      async (c) => {
        const page = trash.page(await person(c), site(c))
        return respond(c, TrashRows, await page.entries(entriesOf(step(c), c.req.valid('query'))), 200)
      },
    )
    .post(
      '/restore',
      validator('json', (raw) => input(TrashBack, raw)),
      async (c) => {
        const page = trash.page(await person(c), site(c))
        return respond(c, TrashReturned, await page.bring(c.req.valid('json')), 200)
      },
    )
  const team = new Hono()
    .basePath('/api/v1/organizations/:organizationId/trash')
    .get(
      '/',
      validator('query', (raw) => input(Steps, raw)),
      async (c) => {
        const page = trash.organization.page(await person(c), org(c))
        return respond(c, TrashSteps, await page.steps(c.req.valid('query')), 200)
      },
    )
    .get(
      '/steps/:step',
      validator('query', (raw) => input(Entries, raw)),
      async (c) => {
        const page = trash.organization.page(await person(c), org(c))
        return respond(c, TrashRows, await page.entries(entriesOf(step(c), c.req.valid('query'))), 200)
      },
    )
    .post(
      '/restore',
      validator('json', (raw) => input(TrashBack, raw)),
      async (c) => {
        const page = trash.organization.page(await person(c), org(c))
        return respond(c, TrashReturned, await page.bring(c.req.valid('json')), 200)
      },
    )
  return new Hono().route('/', website).route('/', team)
}
export type TrashApi = ApplyGlobalResponse<
  ReturnType<typeof trashRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
