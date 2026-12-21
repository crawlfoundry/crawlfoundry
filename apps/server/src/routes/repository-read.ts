import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { RepositoryReadChange, RepositoryReadResult } from '@crawlfoundry/contracts/repository-source'
import { changeRepositoryRead } from '@crawlfoundry/core/repository-read'
import type { Services } from '../services.ts'
import { input, respond } from '../transport.ts'
import { repositorySession } from './repository.ts'

export function repositoryReadRoutes({ db, actor }: Services) {
  return new Hono().post(
    '/api/v1/workspaces/:workspaceId/tasks/:packageId/repository-read',
    validator('json', (raw) => input(RepositoryReadChange, raw)),
    async (c) => {
      const result = await changeRepositoryRead(
        db,
        await repositorySession(actor, c.req.raw),
        input(WorkspaceId, c.req.param('workspaceId')),
        input(PackageId, c.req.param('packageId')),
        c.req.valid('json'),
      )
      return respond(c, RepositoryReadResult, result, 200)
    },
  )
}
