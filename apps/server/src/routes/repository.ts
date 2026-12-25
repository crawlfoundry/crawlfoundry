import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { OrganizationId, PackageId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  GithubAccounts,
  RepositoryAction,
  RepositoryChange,
  RepositoryProbe,
  RepositoryPublications,
  RepositoryResult,
  RepositorySettings,
  RepositoryView,
} from '@crawlfoundry/contracts/repository'
import { Fault, operatorStatus } from '@crawlfoundry/core'
import { readAccounts } from '@crawlfoundry/core/github-accounts'
import {
  repositoryPublications,
  repositoryService,
  repositorySettings,
  type RepositoryIntegration,
} from '@crawlfoundry/core/repository'
import type { GithubConnect } from '../github-connect.ts'
import type { Services } from '../services.ts'
import { input, respond, sessionOnly } from '../transport.ts'

export async function repositorySession(actor: Services['actor'], req: Request) {
  if (!req.headers.get('X-Crawl-Access')) throw new Fault('forbidden')
  const principal = await sessionOnly(actor)(req)
  if (principal.kind !== 'session') throw new Fault('forbidden')
  return principal
}
type Session = Awaited<ReturnType<typeof repositorySession>>

export async function isOperator(db: Services['db'], session: Session) {
  return operatorStatus(db, session).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Fault && error.code === 'not_found') return false
      throw error
    },
  )
}

// Always mounted. Without an integration the page can still say that this
// installation does not offer changes through GitHub.
export function repositoryRoutes(
  { db, actor }: Services,
  integration?: RepositoryIntegration,
  connect?: GithubConnect,
) {
  const session = (req: Request) => repositorySession(actor, req)
  const active = () => {
    if (!integration) throw new Fault('unavailable')
    return repositoryService(db, integration)
  }
  // ready: people can connect. setup: the operator registers the app once.
  // off: the operator starts the service on the server first.
  async function state(principal: Session) {
    const service = connect ? await connect.service() : integration ? 'ready' : 'off'
    return { service, canSetUp: service !== 'ready' && (await isOperator(db, principal)) } as const
  }
  // What the service last saw, by website and project. Without it the page only
  // says nothing about previews.
  async function previews(organizationId: OrganizationId) {
    const rows = await integration?.previews?.(organizationId).catch(() => [])
    return new Map(
      rows?.map(({ workspaceId, repositoryId, ...row }) => [workspaceId + ' ' + repositoryId, row]),
    )
  }
  const organization = new Hono().get('/api/v1/organizations/:organizationId/github', async (c) => {
    const principal = await session(c.req.raw)
    const id = input(OrganizationId, c.req.param('organizationId'))
    const view = await readAccounts(db, principal, id)
    const service = await state(principal)
    const ready = view.accounts.filter((row) => row.state === 'ready')
    const ids = ready.map((row) => row.installationId)
    const lost = (await connect?.missing(id, ids)) ?? []
    const seen = await previews(id)
    const accounts = view.accounts.map((row) => ({
      ...row,
      ...(row.state === 'ready' && lost.includes(row.installationId) && { state: 'lost' as const }),
      sites: row.sites.map((site) => {
        const preview = site.access === 'merge' && seen.get(site.workspaceId + ' ' + site.repositoryId)
        return preview ? { ...site, preview } : site
      }),
    }))
    return respond(c, GithubAccounts, { ...view, accounts, ...service }, 200)
  })
  return (
    new Hono()
      .route('/', organization)
      .basePath('/api/v1/workspaces/:workspaceId')
      .get('/repository', async (c) => {
        const principal = await session(c.req.raw)
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const settings = await repositorySettings(db, principal, site)
        const service = await state(principal)
        const { connection } = settings
        // The database outlives the keys of the GitHub service, for example in a restore.
        const lost = connection && (await connect?.lost(connection))
        const seen =
          connection?.access === 'merge' ? await previews(connection.organizationId) : undefined
        const preview = seen?.get(connection?.workspaceId + ' ' + connection?.repositoryId)
        const view = {
          ...settings,
          ...service,
          ...(lost && { lost: true as const }),
          ...(preview && { preview }),
        }
        return respond(c, RepositoryView, view, 200)
      })
      .post(
        '/repository',
        validator('json', (raw) => input(RepositoryChange, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const result = await active().change(principal, site, c.req.valid('json'))
          return respond(c, RepositorySettings, result, 200)
        },
      )
      // Stored progress only. Works without the GitHub service, so nothing disappears.
      .get('/publications', async (c) => {
        const principal = await session(c.req.raw)
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(c, RepositoryPublications, await repositoryPublications(db, principal, site), 200)
      })
      .post('/repository/check', async (c) => {
        const principal = await session(c.req.raw)
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(c, RepositoryProbe, await active().probe(principal, site), 200)
      })
      .post(
        '/tasks/:packageId/repository',
        validator('json', (raw) => input(RepositoryAction, raw)),
        async (c) => {
          const principal = await session(c.req.raw)
          const site = input(WorkspaceId, c.req.param('workspaceId'))
          const task = input(PackageId, c.req.param('packageId'))
          const result = await active().act(principal, site, task, c.req.valid('json'))
          return respond(c, RepositoryResult, result, 200)
        },
      )
  )
}
