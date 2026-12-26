import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  ChromeSpeed,
  SpeedBatch,
  SpeedCompareQuery,
  SpeedFetched,
  SpeedPages,
  SpeedPagesQuery,
  SpeedTarget,
  SpeedTasks,
  SpeedTasksInput,
} from '@crawlfoundry/contracts/chrome-speed'
import { SiteComparison } from '@crawlfoundry/contracts/site-comparison'
import {
  Fault,
  siteComparison,
  speedTasks,
  startSiteComparison,
  type SpeedService,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const Site = z.strictObject({ workspaceId: WorkspaceId })
const nothing = validator('json', (raw) => input(z.strictObject({}), raw))
function session(header: (name: string) => string | undefined) {
  if (!header('X-Crawl-Session') || !header('X-Crawl-Access') || header('authorization'))
    throw new Fault('forbidden')
}
// Loading times of Chrome users beside the lab values of the audit, and pages of competitors beside
// the own ones, for people.
export function chromeSpeedRoutes({ actor, db }: Services, speed: SpeedService) {
  const place = '/api/v1/workspaces/:workspaceId/chrome-speed'
  const comparison = '/api/v1/workspaces/:workspaceId/site-comparison'
  return new Hono()
    .get(comparison, async (c) => {
      session((name) => c.req.header(name))
      const { workspaceId } = input(Site, c.req.param())
      const found = await siteComparison(db, await actor(c.req.raw), workspaceId)
      return respond(c, SiteComparison, found, 200)
    })
    .post(comparison, nothing, async (c) => {
      session((name) => c.req.header(name))
      const { workspaceId } = input(Site, c.req.param())
      const found = await startSiteComparison(db, await actor(c.req.raw), workspaceId)
      return respond(c, SiteComparison, found, 202)
    })
    .get(
      place,
      validator('query', (raw) => input(SpeedTarget, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const { host, ...found } = await speed.read(
          await actor(c.req.raw),
          workspaceId,
          c.req.valid('query'),
        )
        return respond(c, ChromeSpeed, { workspaceId, ...found, hosts: [host] }, 200)
      },
    )
    .get(
      `${place}/compare`,
      validator('query', (raw) => input(SpeedCompareQuery, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const { weeks } = c.req.valid('query')
        const found = await speed.compare(await actor(c.req.raw), workspaceId, weeks)
        return respond(c, ChromeSpeed, found, 200)
      },
    )
    .get(
      `${place}/pages`,
      validator('query', (raw) => input(SpeedPagesQuery, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const { page, size, ...filter } = c.req.valid('query')
        const window = { limit: size, offset: (page - 1) * size }
        const found = await speed.pages(await actor(c.req.raw), workspaceId, filter, window)
        return respond(c, SpeedPages, { workspaceId, ...found }, 200)
      },
    )
    .post(
      `${place}/batch`,
      validator('json', (raw) => input(SpeedBatch, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const found = await speed.refreshAll(await actor(c.req.raw), workspaceId, c.req.valid('json'))
        return respond(c, SpeedFetched, { workspaceId, ...found }, 200)
      },
    )
    .post(
      `${place}/tasks`,
      validator('json', (raw) => input(SpeedTasksInput, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const person = await actor(c.req.raw)
        const hands = { reader: person, writer: person }
        const opened = await speedTasks(db, hands, workspaceId, c.req.valid('json'))
        return respond(c, SpeedTasks, { workspaceId, ...opened }, 200)
      },
    )
    .post(
      `${place}/refresh`,
      validator('json', (raw) => input(SpeedTarget, raw)),
      async (c) => {
        session((name) => c.req.header(name))
        const { workspaceId } = input(Site, c.req.param())
        const { host, ...found } = await speed.refresh(
          await actor(c.req.raw),
          workspaceId,
          c.req.valid('json'),
        )
        return respond(c, ChromeSpeed, { workspaceId, ...found, hosts: [host] }, 200)
      },
    )
}
export type ChromeSpeedApi = ApplyGlobalResponse<
  ReturnType<typeof chromeSpeedRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
