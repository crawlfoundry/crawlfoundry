import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  IndexCheck,
  IndexCheckResult,
  IndexCommand,
  IndexExport,
  IndexExportQuery,
  IndexPageDetail,
  IndexPageList,
  IndexPageQuery,
  IndexPageRequest,
  IndexSource,
  IndexState,
} from '@crawlfoundry/contracts/index-monitor'
import { Fault } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

type Actor = Awaited<ReturnType<Services['actor']>>
type Read<I, O> = (actor: Actor, workspaceId: WorkspaceId, input: I) => Promise<O>
// Each function checks the membership and the property itself.
export type IndexMonitor = {
  state: Read<IndexSource, IndexState>
  pages: Read<IndexPageQuery, IndexPageList>
  page: Read<IndexPageRequest, IndexPageDetail>
  rows: Read<IndexExportQuery, IndexExport>
  command: Read<IndexCommand, IndexState>
  check: Read<IndexCheck, IndexCheckResult>
}

export function indexMonitorRoutes({ actor }: Services, monitor: IndexMonitor) {
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/google-index')
    .use('*', async (c, next) => {
      if (new URL(c.req.url).search) throw new Fault('invalid_request')
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      await next()
    })
    .post(
      '/state',
      validator('json', (raw) => input(IndexSource, raw)),
      async (c) => {
        const id = input(WorkspaceId, c.req.param('workspaceId'))
        const value = await monitor.state(await actor(c.req.raw), id, c.req.valid('json'))
        return respond(c, IndexState, value, 200)
      },
    )
    .post(
      '/pages',
      validator('json', (raw) => input(IndexPageQuery, raw)),
      async (c) => {
        const id = input(WorkspaceId, c.req.param('workspaceId'))
        const value = await monitor.pages(await actor(c.req.raw), id, c.req.valid('json'))
        return respond(c, IndexPageList, value, 200)
      },
    )
    .post(
      '/page',
      validator('json', (raw) => input(IndexPageRequest, raw)),
      async (c) => {
        const id = input(WorkspaceId, c.req.param('workspaceId'))
        const value = await monitor.page(await actor(c.req.raw), id, c.req.valid('json'))
        return respond(c, IndexPageDetail, value, 200)
      },
    )
    .post(
      '/rows',
      validator('json', (raw) => input(IndexExportQuery, raw)),
      async (c) => {
        const id = input(WorkspaceId, c.req.param('workspaceId'))
        const value = await monitor.rows(await actor(c.req.raw), id, c.req.valid('json'))
        return respond(c, IndexExport, value, 200)
      },
    )
    .post(
      '/command',
      validator('json', (raw) => input(IndexCommand, raw)),
      async (c) => {
        const id = input(WorkspaceId, c.req.param('workspaceId'))
        const value = await monitor.command(await actor(c.req.raw), id, c.req.valid('json'))
        return respond(c, IndexState, value, 200)
      },
    )
    .post(
      '/check',
      validator('json', (raw) => input(IndexCheck, raw)),
      async (c) => {
        const id = input(WorkspaceId, c.req.param('workspaceId'))
        const value = await monitor.check(await actor(c.req.raw), id, c.req.valid('json'))
        return respond(c, IndexCheckResult, value, 200)
      },
    )
}
export type IndexMonitorApi = ApplyGlobalResponse<
  ReturnType<typeof indexMonitorRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
