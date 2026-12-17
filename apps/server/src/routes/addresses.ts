import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { OrganizationId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  RenamedOrganization,
  RenamedWorkspace,
  RenameSlug,
  Resolved,
  ResolveQuery,
  WorkspaceNumbers,
} from '@crawlfoundry/contracts/addresses'
import { addresses } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// Readable addresses (ADR 0010). Only session users translate them. APIs and MCP
// keep working with UUIDs and the same access helpers.
export function addressRoutes({ db, actor }: Services) {
  return new Hono()
    .get(
      '/api/v1/resolve',
      validator('query', (raw) => input(ResolveQuery, raw)),
      async (c) =>
        respond(
          c,
          Resolved,
          await addresses.resolveAddress(db, await actor(c.req.raw), c.req.valid('query')),
          200,
        ),
    )
    .get('/api/v1/workspaces/:workspaceId/numbers', async (c) =>
      respond(
        c,
        WorkspaceNumbers,
        await addresses.workspaceNumbers(
          db,
          await actor(c.req.raw),
          input(WorkspaceId, c.req.param('workspaceId')),
        ),
        200,
      ),
    )
    .post(
      '/api/v1/workspaces/:workspaceId/slug',
      validator('json', (raw) => input(RenameSlug, raw)),
      async (c) =>
        respond(
          c,
          RenamedWorkspace,
          await addresses.renameWorkspace(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/api/v1/organizations/:organizationId/slug',
      validator('json', (raw) => input(RenameSlug, raw)),
      async (c) =>
        respond(
          c,
          RenamedOrganization,
          await addresses.renameOrganization(
            db,
            await actor(c.req.raw),
            input(OrganizationId, c.req.param('organizationId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}
export type AddressApi = ApplyGlobalResponse<
  ReturnType<typeof addressRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
