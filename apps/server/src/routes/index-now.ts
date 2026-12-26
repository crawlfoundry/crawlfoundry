import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { ChangeReports } from '@crawlfoundry/contracts/change-reports'
import { IndexPing, PingReport, PingSubmit } from '@crawlfoundry/contracts/index-ping'
import { changeReports, Fault, type PingService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const Site = z.strictObject({ workspaceId: WorkspaceId })
function session(header: (name: string) => string | undefined) {
  if (!header('X-Crawl-Session') || !header('X-Crawl-Access') || header('authorization'))
    throw new Fault('forbidden')
}
const nothing = validator('json', (raw) => input(z.strictObject({}), raw))
// Reporting changes to search engines and what became of them, for people.
export function indexNowRoutes({ actor, db }: Services, ping: PingService) {
  const place = '/api/v1/workspaces/:workspaceId/index-now'
  return new Hono()
    .get(place, async (c) => {
      session((name) => c.req.header(name))
      const { workspaceId } = input(Site, c.req.param())
      return respond(c, IndexPing, await ping.read(await actor(c.req.raw), workspaceId), 200)
    })
    .post(`${place}/check`, nothing, async (c) => {
      session((name) => c.req.header(name))
      const { workspaceId } = input(Site, c.req.param())
      return respond(c, IndexPing, await ping.check(await actor(c.req.raw), workspaceId), 200)
    })
    .get(`${place}/changes`, async (c) => {
      session((name) => c.req.header(name))
      const { workspaceId } = input(Site, c.req.param())
      return respond(c, ChangeReports, await changeReports(db, await actor(c.req.raw), workspaceId), 200)
    })
    .post(
      `${place}/submit`,
      validator('json', (raw) => input(PingSubmit, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const { paths } = c.req.valid('json')
        return respond(c, PingReport, await ping.submit(await actor(c.req.raw), workspaceId, paths), 200)
      },
    )
}
export type IndexNowApi = ApplyGlobalResponse<
  ReturnType<typeof indexNowRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
