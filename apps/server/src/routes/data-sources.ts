import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import { ChooseDataSource, DataSources } from '@crawlfoundry/contracts/data-suppliers'
import { dataSourceService } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'

// Which supplier of SEO data delivers first, for the installation and for one website.
// The database checks the operator and the managers of the website again.
export function dataSourceRoutes({ db, actor }: Services) {
  const service = dataSourceService(db)
  const session = sessionOnly(actor)
  const site = (raw: string) => input(WorkspaceId, raw)
  const choice = validator('json', (raw) => input(ChooseDataSource, raw))
  return new Hono()
    .basePath('/api/v1')
    .get('/operator/data-sources', async (c) =>
      respond(c, DataSources, await service.installation(await session(c.req.raw)), 200),
    )
    .post('/operator/data-sources', choice, async (c) =>
      respond(
        c,
        DataSources,
        await service.chooseForAll(await session(c.req.raw), c.req.valid('json')),
        200,
      ),
    )
    .get('/workspaces/:workspaceId/data-sources', async (c) =>
      respond(
        c,
        DataSources,
        await service.website(await session(c.req.raw), site(c.req.param('workspaceId'))),
        200,
      ),
    )
    .post('/workspaces/:workspaceId/data-sources', choice, async (c) =>
      respond(
        c,
        DataSources,
        await service.choose(
          await session(c.req.raw),
          site(c.req.param('workspaceId')),
          c.req.valid('json'),
        ),
        200,
      ),
    )
}
export type DataSourcesApi = ApplyGlobalResponse<
  ReturnType<typeof dataSourceRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
