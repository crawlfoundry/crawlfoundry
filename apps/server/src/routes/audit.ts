import { cancellationReceipt, RunCancellation, RunId } from '@crawlfoundry/contracts/runs'
import { OrderPage, OrderQuery, StatesQuery, WebsiteStates } from '@crawlfoundry/contracts/orders'
import { AttentionQuery, OrderAttention } from '@crawlfoundry/contracts/order-attention'
import { dashboardStates, ordersAttention, ordersPage, runService } from '@crawlfoundry/core'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { OperationId, OrganizationId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  Accepted,
  CancelAudit,
  AuditInput,
  AuditSummary,
  Dashboard,
  JobQuery,
  JobPage,
  Operation,
  RequestKey,
  AuditStart,
  SiteCrawl,
  SiteCrawlStatus,
  SiteImport,
} from '@crawlfoundry/contracts/audit'
import {
  AuditDetails,
  ChangeExample,
  CreatePackage,
  DecidePackage,
  PackageTarget,
  ActionList,
  ActionPackage,
  WorkTeam,
  ManageWork,
  CreateSearchWork,
  SearchWorkPackage,
  WorkPackage,
  Updated,
  ChangeDataWork,
  CreateDataWork,
  DataWorkList,
  DataWorkPackage,
} from '@crawlfoundry/contracts/evidence'
import {
  WorkspaceBinding,
  WebsiteContext,
  FindingQuery,
  FindingsInput,
  FindingPage,
  CompareInput,
  Comparison,
  UrlInput,
  UrlQuery,
  UrlWindow,
  UrlWindowInput,
  UrlEvidence,
} from '@crawlfoundry/contracts/reader'
import {
  Fault,
  workspaceBinding,
  websiteContext,
  urlEvidence,
  auditUrls,
  auditFindings,
  compareAudits,
  createPackage,
  actionPackage,
  actionList,
  createSearchWork,
  dataWorkList,
  createDataWork,
  changeDataWork,
  workTeam,
  decidePackage,
  editSample,
  getAuditDetails,
  dashboard,
  jobsPage,
  getAuditSummary,
  getOperation,
  cancelAudit,
  startAudit,
  startSiteCrawl,
  siteCrawlStatus,
  importSite,
  auditExceptions,
  getAuditPreferences,
  removeAuditException,
  saveAuditExceptions,
  saveAuditPreferences,
} from '@crawlfoundry/core'
import {
  AuditExceptions,
  AuditPreferences,
  ExceptionId,
  SaveAuditPreferences,
  SavedExceptions,
  SaveExceptions,
} from '@crawlfoundry/contracts/audit-preferences'
import { input, respond, sessionOnly, type FailureStatus } from '../transport.ts'
import type { Services } from '../services.ts'

function millis(text: unknown) {
  if (typeof text !== 'string' || !/^\d+$/.test(text)) throw new Fault('invalid_request')
  return Number(text)
}
function noFilters(address: string) {
  if (new URL(address).search) throw new Fault('invalid_request')
}
function pageFilter({ limit, ...query }: FindingQuery) {
  return { ...query, ...(limit === undefined ? {} : { limit: Number(limit) }) }
}
export function auditRoutes(services: Services, supplier?: SupplierSource) {
  const { db, actor } = services
  const stop = async (request: Request, runId: string, place: { site: string } | { org: string }) => {
    const person = await sessionOnly(actor)(request)
    if (person.kind !== 'session' || !person.expectedAccess) throw new Fault('forbidden')
    const runs = runService(db)
    const id = input(RunId, runId)
    const run =
      'site' in place
        ? await runs.cancel(person, input(WorkspaceId, place.site), id)
        : await runs.organization.cancel(person, input(OrganizationId, place.org), id)
    return cancellationReceipt(run)
  }
  return new Hono()
    .basePath('/api/v1')
    .get('/dashboard', async (c) =>
      respond(c, Dashboard, await dashboard(db, await actor(c.req.raw), supplier), 200),
    )
    .get(
      '/dashboard/states',
      validator('query', ({ from, to, ...query }) =>
        input(StatesQuery, {
          ...query,
          ...(from !== undefined && { from: millis(from) }),
          ...(to !== undefined && { to: millis(to) }),
        }),
      ),
      async (c) =>
        respond(
          c,
          WebsiteStates,
          await dashboardStates(
            db,
            await sessionOnly(actor, 'validated')(c.req.raw),
            c.req.valid('query'),
          ),
          200,
        ),
    )
    .post(
      '/workspaces/:workspaceId/runs/:runId/cancel',
      validator('json', (raw) => input(CancelAudit, raw)),
      async (c) =>
        respond(
          c,
          RunCancellation,
          await stop(c.req.raw, c.req.param('runId'), { site: c.req.param('workspaceId') }),
          200,
        ),
    )
    .post(
      '/organizations/:organizationId/runs/:runId/cancel',
      validator('json', (raw) => input(CancelAudit, raw)),
      async (c) =>
        respond(
          c,
          RunCancellation,
          await stop(c.req.raw, c.req.param('runId'), { org: c.req.param('organizationId') }),
          200,
        ),
    )
    .post(
      '/dashboard/jobs',
      validator('json', (raw) => input(JobQuery, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session')) throw new Fault('forbidden')
        return respond(c, JobPage, await jobsPage(db, await actor(c.req.raw), c.req.valid('json')), 200)
      },
    )
    .post(
      '/dashboard/orders',
      validator('json', (raw) => input(OrderQuery, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session')) throw new Fault('forbidden')
        return respond(
          c,
          OrderPage,
          await ordersPage(db, await actor(c.req.raw), c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/dashboard/orders/attention',
      validator('json', (raw) => input(AttentionQuery, raw)),
      async (c) => {
        // Ordered data that is still missing, one entry per cause with its price.
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session')) throw new Fault('forbidden')
        return respond(
          c,
          OrderAttention,
          await ordersAttention(db, await actor(c.req.raw), c.req.valid('json'), supplier),
          200,
        )
      },
    )
    .get('/workspace-binding', async (c) => {
      noFilters(c.req.url)
      return respond(c, WorkspaceBinding, await workspaceBinding(db, await actor(c.req.raw)), 200)
    })
    .get('/workspaces/:workspaceId/context', async (c) => {
      noFilters(c.req.url)
      const workspaceId = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(
        c,
        WebsiteContext,
        await websiteContext(db, await actor(c.req.raw), workspaceId),
        200,
      )
    })
    .get(
      '/workspaces/:workspaceId/audits/:auditId/findings',
      validator('query', (raw) => input(FindingQuery, raw)),
      async (c) => {
        const target = input(FindingsInput, { ...c.req.param(), ...pageFilter(c.req.valid('query')) })
        return respond(c, FindingPage, await auditFindings(db, await actor(c.req.raw), target), 200)
      },
    )
    .get(
      '/workspaces/:workspaceId/audits/:auditId/urls',
      validator('query', (raw) => input(UrlQuery, raw)),
      async (c) => {
        const target = input(UrlWindowInput, { ...c.req.param(), ...c.req.valid('query') })
        return respond(c, UrlWindow, await auditUrls(db, await actor(c.req.raw), target), 200)
      },
    )
    .get('/workspaces/:workspaceId/audits/:auditId/urls/:urlId', async (c) => {
      noFilters(c.req.url)
      const target = input(UrlInput, c.req.param())
      return respond(c, UrlEvidence, await urlEvidence(db, await actor(c.req.raw), target), 200)
    })
    .get(
      '/workspaces/:workspaceId/audits/:beforeAuditId/compare/:afterAuditId',
      validator('query', (raw) => input(FindingQuery, raw)),
      async (c) => {
        const target = input(CompareInput, { ...c.req.param(), ...pageFilter(c.req.valid('query')) })
        return respond(c, Comparison, await compareAudits(db, await actor(c.req.raw), target), 200)
      },
    )
    .get('/workspaces/:workspaceId/audits/:auditId', async (c) => {
      const target = input(AuditInput, c.req.param())
      return respond(c, AuditSummary, await getAuditSummary(db, await actor(c.req.raw), target), 200)
    })
    .get('/workspaces/:workspaceId/audits/:auditId/details', async (c) => {
      const target = input(AuditInput, c.req.param())
      return respond(c, AuditDetails, await getAuditDetails(db, await actor(c.req.raw), target), 200)
    })
    .get('/workspaces/:workspaceId/work-packages', async (c) => {
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(c, ActionList, await actionList(db, await actor(c.req.raw), site), 200)
    })
    .get('/workspaces/:workspaceId/work-team', async (c) => {
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(c, WorkTeam, await workTeam(db, await actor(c.req.raw), site), 200)
    })
    .get('/workspaces/:workspaceId/work-packages/data', async (c) => {
      noFilters(c.req.url)
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(c, DataWorkList, await dataWorkList(db, await actor(c.req.raw), site), 200)
    })
    .post(
      '/workspaces/:workspaceId/work-packages/data',
      validator('json', (raw) => input(CreateDataWork, raw)),
      async (c) => {
        noFilters(c.req.url)
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(
          c,
          DataWorkList,
          await createDataWork(db, await actor(c.req.raw), site, c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/workspaces/:workspaceId/work-packages/:packageId/data',
      validator('json', (raw) => input(ChangeDataWork, raw)),
      async (c) => {
        noFilters(c.req.url)
        const target = input(PackageTarget, c.req.param())
        return respond(
          c,
          DataWorkPackage,
          await changeDataWork(db, await actor(c.req.raw), target, c.req.valid('json')),
          200,
        )
      },
    )
    .get('/workspaces/:workspaceId/work-packages/:packageId', async (c) => {
      const target = input(PackageTarget, c.req.param())
      return respond(c, ActionPackage, await actionPackage(db, await actor(c.req.raw), target), 200)
    })
    .post(
      '/workspaces/:workspaceId/work-packages/search',
      validator('json', (raw) => input(CreateSearchWork, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(
          c,
          SearchWorkPackage,
          await createSearchWork(db, await actor(c.req.raw), site, c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/workspaces/:workspaceId/work-packages',
      validator('json', (raw) => input(CreatePackage, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(
          c,
          WorkPackage,
          await createPackage(db, await actor(c.req.raw), site, c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/workspaces/:workspaceId/work-packages/:packageId/decision',
      validator('json', (raw) => input(DecidePackage.or(ManageWork), raw)),
      async (c) => {
        const target = input(PackageTarget, c.req.param())
        return respond(
          c,
          ActionPackage,
          await decidePackage(db, await actor(c.req.raw), target, c.req.valid('json')),
          200,
        )
      },
    )
    .post(
      '/workspaces/:workspaceId/sample',
      validator('json', (raw) => input(ChangeExample, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(
          c,
          Updated,
          await editSample(db, await actor(c.req.raw), site, c.req.valid('json')),
          200,
        )
      },
    )
    .get('/workspaces/:workspaceId/audit-preferences', async (c) => {
      noFilters(c.req.url)
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(
        c,
        AuditPreferences,
        await getAuditPreferences(db, await actor(c.req.raw), site),
        200,
      )
    })
    .post(
      '/workspaces/:workspaceId/audit-preferences',
      validator('json', (raw) => input(SaveAuditPreferences, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        return respond(
          c,
          AuditPreferences,
          await saveAuditPreferences(db, await actor(c.req.raw), site, c.req.valid('json')),
          200,
        )
      },
    )
    .get('/workspaces/:workspaceId/audit-exceptions', async (c) => {
      noFilters(c.req.url)
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(c, AuditExceptions, await auditExceptions(db, await actor(c.req.raw), site), 200)
    })
    .post(
      '/workspaces/:workspaceId/audit-exceptions',
      validator('json', (raw) => input(SaveExceptions, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const saved = await saveAuditExceptions(db, await actor(c.req.raw), site, c.req.valid('json'))
        return respond(c, SavedExceptions, saved, 200)
      },
    )
    .delete('/workspaces/:workspaceId/audit-exceptions/:exceptionId', async (c) => {
      noFilters(c.req.url)
      if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
        throw new Fault('forbidden')
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      const id = input(ExceptionId, c.req.param('exceptionId'))
      const removed = await removeAuditException(db, await actor(c.req.raw), site, id)
      return respond(c, SavedExceptions, removed, 200)
    })
    .get('/workspaces/:workspaceId/operations/:operationId', async (c) => {
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      const id = input(OperationId, c.req.param('operationId'))
      return respond(c, Operation, await getOperation(db, await actor(c.req.raw), site, id), 200)
    })
    .post(
      '/workspaces/:workspaceId/operations/:operationId/cancel',
      validator('json', (raw) => input(CancelAudit, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const id = input(OperationId, c.req.param('operationId'))
        const job = await cancelAudit(db, await actor(c.req.raw), site, id, c.req.valid('json'))
        return respond(c, Operation, job, 200)
      },
    )
    .post(
      '/workspaces/:workspaceId/imports',
      validator('json', (raw) => input(SiteImport, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const key = input(RequestKey, c.req.header('Idempotency-Key'))
        const result = await importSite(db, await actor(c.req.raw), site, key, c.req.valid('json'))
        c.header('Location', result.statusPath)
        return respond(c, Accepted, result, 202)
      },
    )
    .get('/workspaces/:workspaceId/crawl', async (c) => {
      noFilters(c.req.url)
      if (!c.req.header('X-Crawl-Session')) throw new Fault('forbidden')
      const site = input(WorkspaceId, c.req.param('workspaceId'))
      return respond(c, SiteCrawlStatus, await siteCrawlStatus(db, await actor(c.req.raw), site), 200)
    })
    .post(
      '/workspaces/:workspaceId/crawls',
      validator('json', (raw) => input(SiteCrawl, raw)),
      async (c) => {
        noFilters(c.req.url)
        if (!c.req.header('X-Crawl-Session') || !c.req.header('X-Crawl-Access'))
          throw new Fault('forbidden')
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const key = input(RequestKey, c.req.header('Idempotency-Key'))
        const result = await startSiteCrawl(db, await actor(c.req.raw), site, key, c.req.valid('json'))
        c.header('Location', result.statusPath)
        return respond(c, Accepted, result, 202)
      },
    )
    .post(
      '/workspaces/:workspaceId/audits',
      validator('json', (raw) => input(AuditStart, raw)),
      async (c) => {
        const site = input(WorkspaceId, c.req.param('workspaceId'))
        const key = input(RequestKey, c.req.header('Idempotency-Key'))
        const result = await startAudit(db, await actor(c.req.raw), site, key, c.req.valid('json'))
        c.header('Location', result.statusPath)
        return respond(c, Accepted, result, 202)
      },
    )
}
export type AuditApi = ApplyGlobalResponse<
  ReturnType<typeof auditRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
