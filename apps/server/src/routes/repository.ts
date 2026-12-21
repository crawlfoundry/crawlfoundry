import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  RepositoryAction,
  RepositoryChange,
  RepositoryResult,
  RepositorySettings,
} from '@crawlfoundry/contracts/repository'
import { Fault } from '@crawlfoundry/core'
import { repositoryService, type RepositoryIntegration } from '@crawlfoundry/core/repository'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly } from '../transport.ts'

export async function repositorySession(actor: Services['actor'], req: Request) {
  if (!req.headers.get('X-Crawl-Access')) throw new Fault('forbidden')
  const principal = await sessionOnly(actor)(req)
  if (principal.kind !== 'session') throw new Fault('forbidden')
  return principal
}
export function repositoryRoutes({ db, actor }: Services, integration: RepositoryIntegration) {
  const repository = repositoryService(db, integration)
  const session = (req: Request) => repositorySession(actor, req)
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId')
    .get('/repository', async (c) =>
      respond(
        c,
        RepositorySettings,
        await repository.settings(
          await session(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .post(
      '/repository',
      validator('json', (raw) => input(RepositoryChange, raw)),
      async (c) =>
        respond(
          c,
          RepositorySettings,
          await repository.change(
            await session(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/tasks/:packageId/repository',
      validator('json', (raw) => input(RepositoryAction, raw)),
      async (c) =>
        respond(
          c,
          RepositoryResult,
          await repository.act(
            await session(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            input(PackageId, c.req.param('packageId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}
