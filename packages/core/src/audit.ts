import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import { OperationId, Signal, WorkspaceId, Cents } from '@crawlfoundry/contracts/access'
import { HttpsOrigin, PreviewOrigin, PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import {
  Accepted,
  JobPage,
  JobQuery,
  jobsPerPage,
  AuditInput,
  AuditJobInput,
  AuditSummary,
  Dashboard,
  Operation,
  RequestKey,
  AuditStart,
  SiteImport,
  PublicApproval,
  PublicAudit,
  PublicStatus,
  SiteCrawl,
  SiteCrawlStatus,
  auditPageLimit,
  exportPageLimit,
  unverifiedPageLimit,
} from '@crawlfoundry/contracts/audit'
import {
  admissions,
  sessionScope,
  evidence,
  auditQueries,
  auditPerformance,
  bind,
  listScopes,
  marketReader,
  measurementReader,
  type Database,
  type Principal,
  type Scope,
} from '@crawlfoundry/database'
import { analyzeExport } from './import.ts'
import { crawlCents, labCents, renderablePages } from './crawl-price.ts'
import { selected } from './evidence.ts'
import { digest, Fault, resolveScope, workspaceCommand, workspaceQuery } from './access.ts'

export function getAuditSummary(db: Database, actor: Principal, target: AuditInput) {
  const input = AuditInput.parse(target)
  return workspaceQuery(db, actor, input.workspaceId, AuditSummary, (tx, s) =>
    auditQueries.summary(tx, s, input.auditId),
  )
}

export function getOperation(db: Database, actor: Principal, id: WorkspaceId, operationId: OperationId) {
  return workspaceQuery(
    db,
    actor,
    WorkspaceId.parse(id),
    Operation,
    async (tx, s) => (await auditQueries.recent(tx, s, OperationId.parse(operationId)))[0],
  )
}
export function currentView(scopes: Scope[]) {
  return digest(JSON.stringify(scopes.map((s) => [s.site, s.stamp, s.revision])))
}

export async function jobsPage(db: Database, actor: Principal, input: JobQuery) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const query = JobQuery.parse(input)
  const { cursor: position, ...filters } = query
  const tag = (edge: string) => digest(JSON.stringify([actor.sessionId, filters, edge]))
  if (position) {
    const edge = position.slice(0, -65)
    if (position !== edge + '.' + tag(edge)) throw new Fault('conflict')
  }
  const resultPage = await db.read(actor, async (tx) => {
    const scopes = await listScopes(tx)
    if (currentView(scopes) !== query.view) throw new Fault('conflict')
    const eligible = scopes.filter(
      (s) =>
        (!query.workspaceId || s.site === query.workspaceId) &&
        (!query.organizationId || s.org === query.organizationId),
    )
    if (!eligible.length && (query.organizationId || query.workspaceId)) throw new Fault('not_found')
    const gathered = []
    let total = 0
    for (const s of eligible) {
      await bind(tx, s, 'read')
      const result = await auditQueries.operationWindow(tx, s, query)
      total += result.total
      gathered.push(...result.rows)
    }
    const back = query.cursor?.startsWith('before.') ?? false
    gathered.sort(
      (a, b) =>
        (back ? -1 : 1) *
        (b.priority - a.priority ||
          b.operation.createdAt - a.operation.createdAt ||
          (b.operation.operationId === a.operation.operationId
            ? 0
            : b.operation.operationId > a.operation.operationId
              ? 1
              : -1)),
    )
    const more = gathered.length > jobsPerPage
    const page = gathered.slice(0, jobsPerPage)
    if (back) page.reverse()
    const cursor = (direction: 'before' | 'after', row: (typeof page)[number] | undefined) => {
      if (!row) return null
      const edge = [direction, row.priority, row.operation.createdAt, row.operation.operationId].join(
        '.',
      )
      return edge + '.' + tag(edge)
    }
    return JobPage.parse({
      total,
      rows: page.map((row) => row.operation),
      previous: (back ? more : !!query.cursor) ? cursor('before', page.at(0)) : null,
      next: (back ? !!query.cursor : more) ? cursor('after', page.at(-1)) : null,
    })
  })
  // A read may have waited for a table lock. Revalidate outside its snapshot.
  const current = await db.read(actor, async (tx) => currentView(await listScopes(tx)))
  if (current !== query.view) throw new Fault('conflict')
  return resultPage
}

export function orgVersions({ directory, appearance }: Awaited<ReturnType<typeof sessionScope>>) {
  return {
    orgAccess: digest(
      JSON.stringify([
        directory.operator,
        directory.canCreate,
        directory.tools,
        directory.moduleStamp,
        directory.organizations.map((o) => o.accessRevision),
      ]),
    ),
    orgRevision: digest(
      JSON.stringify([
        appearance?.version,
        directory.organizations.map((o) => [o.organizationId, o.revision, o.name, o.solo]),
      ]),
    ),
  }
}
export async function dashboard(db: Database, actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const result = await db.read(actor, async (tx) => {
    const sites = []
    const snapshot = await sessionScope(tx)
    const { directory, scopes, appearance } = snapshot
    for (const scope of scopes) {
      await bind(tx, scope, 'read')
      sites.push(await auditQueries.overview(tx, scope))
    }
    return Dashboard.parse({
      identity: { subject: actor.subject, name: actor.name, session: digest(actor.sessionId) },
      sites,
      directory,
      ...(appearance && { appearance }),
      ...orgVersions(snapshot),
      view: currentView(scopes),
    })
  })
  // A slow read may have waited while access was revoked. Recheck outside
  // the snapshot. A newer result is delivered by the revision channel.
  const current = await db.read(actor, sessionScope)
  if (
    orgVersions(current).orgAccess !== result.orgAccess ||
    current.scopes.length !== result.sites.length ||
    current.scopes.some(
      (s, i) => s.site !== result.sites[i]?.workspaceId || s.stamp !== result.sites[i]?.accessRevision,
    )
  )
    throw new Fault('conflict')
  return result
}
export function signal(db: Database, actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return db.read(actor, async (tx) => {
    const snapshot = await sessionScope(tx)
    const { scopes } = snapshot
    const versions = scopes.map((s) => ({
      workspaceId: s.site,
      revision: s.revision,
      accessRevision: s.stamp,
    }))
    return Signal.parse({
      type: 'revision',
      session: digest(actor.sessionId),
      versions,
      ...orgVersions(snapshot),
    })
  })
}
export function readerAccess(db: Database, actor: Principal) {
  if (actor.kind !== 'mcp' && actor.kind !== 'api') throw new Fault('forbidden')
  return db.read(actor, async (tx) => {
    const [target] = await listScopes(tx)
    if (!target) throw new Fault('forbidden')
    await bind(tx, target, 'read')
    return {
      workspaceId: target.site,
      market: (await marketReader.kinds(tx, target)).length > 0,
      measurements: await measurementReader.features(tx, target),
    }
  })
}
export async function requireGrant(db: Database, actor: Principal) {
  return (await readerAccess(db, actor)).workspaceId
}

const Consent = z.strictObject({ maximum: Cents, priceVersion: z.int().positive() })
type Consent = z.input<typeof Consent>
function accepted(workspaceId: WorkspaceId, operationId: OperationId): Accepted {
  return Accepted.parse({
    operationId,
    statusPath: '/api/v1/workspaces/' + workspaceId + '/operations/' + operationId,
  })
}

const renderingEnabled = () => process.env.CF_RENDER_ENABLED === '1'

function fingerprint(workspaceId: WorkspaceId, input: AuditJobInput, consent: Consent, files?: string) {
  return digest(JSON.stringify({ workspaceId, input, consent, files }))
}
function validateOrigin(
  input: AuditJobInput,
  { origin, httpReady, offline }: Awaited<ReturnType<typeof evidence.origin>>,
  domain: string,
  price: number,
  approved: boolean,
) {
  if (
    input.mode !== (approved ? 'http' : offline ? 'export' : origin ? 'http' : 'sample') ||
    (approved && (!offline || origin)) ||
    // A confirmed owner check allows large crawls. Exports keep their file bound.
    input.pageLimit > (approved ? auditPageLimit : offline ? exportPageLimit : unverifiedPageLimit) ||
    ((origin || offline) && price !== 0)
  )
    throw new Fault('invalid_request')
  if (origin) {
    const schema = origin.startsWith('https://') ? HttpsOrigin : PreviewOrigin
    if (!httpReady || !schema.safeParse(origin).success || new URL(origin).hostname !== domain)
      throw new Fault('unavailable')
  }
}

async function admit(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  key: string,
  input: AuditJobInput,
  consent: Consent,
  clock: () => number,
  imported?: {
    hash: string
    domain: string
    access: string
    result: Awaited<ReturnType<typeof analyzeExport>>
  },
  publicProof?: { lease: string; hash: string; access: string; subdomains?: true },
  // Absent accepts the current version. Null confirms a free crawl only.
  seenVersion?: number | null,
) {
  if ((input.mode === 'export') !== !!imported) throw new Fault('invalid_request')
  const hash = fingerprint(id, input, consent, imported?.hash ?? publicProof?.hash)
  function recheckAccess(scope: Scope, current: Scope) {
    if (current.org !== scope.org || current.binding !== scope.binding || current.stamp !== scope.stamp)
      throw new Fault('forbidden')
    if (imported && (current.stamp !== imported.access || current.domain !== imported.domain))
      throw new Fault('forbidden')
    if (publicProof && current.stamp !== publicProof.access) throw new Fault('forbidden')
  }

  const operationId = await workspaceCommand(db, actor, id, async (tx, scope, queue) => {
    const existing = await admissions.lockRequest(tx, scope, key, hash)
    const current = await resolveScope(tx, id, 'start')
    recheckAccess(scope, current)
    if (existing.conflict) throw new Fault('conflict')
    if (existing.operationId) return existing.operationId
    if (existing.rejected) return null
    if ((input.sitemap || input.scope || input.assets) && !publicProof) throw new Fault('unavailable')
    if (input.render && (!publicProof || !renderingEnabled())) throw new Fault('unavailable')
    const state = await admissions.lockResources(tx, current, clock)
    validateOrigin(input, await evidence.origin(tx, current), current.domain, state.price, !!publicProof)
    if (input.packageId) selected(await evidence.eligible(tx, current, input.packageId))
    if (state.priceVersion !== consent.priceVersion || state.price > consent.maximum)
      throw new Fault('conflict')
    // A crawl of our own computing reserves its binding maximum (compute_price.sql).
    const compute =
      state.compute && input.mode === 'http'
        ? {
            version: state.compute.version,
            maximumCents: crawlCents(
              state.compute,
              input.pageLimit,
              renderablePages(input, renderingEnabled()),
            ),
            // The Lighthouse sample is measured after publication and reserved
            // then. It is part of the confirmed maximum and of the balance check.
            labCents: labCents(
              state.compute,
              Math.min(input.pageLimit, await auditPerformance.labPages(tx, current)),
            ),
          }
        : undefined
    if (seenVersion !== undefined && seenVersion !== (compute?.version ?? null))
      throw new Fault('conflict')
    const now = clock()
    if (Math.floor(now / 86400000) !== state.day) throw new Fault('unavailable')
    const total = state.price + (compute?.maximumCents ?? 0)
    const needed = { cents: total, jobs: 1, pages: input.pageLimit }
    if (
      state.available < total + (compute?.labCents ?? 0) ||
      state.limits.some((l) => l.remaining < needed[l.unit])
    ) {
      await admissions.decline(tx, current, key)
      return null
    }
    if (publicProof) {
      if (!(await admissions.pendingPublic(tx, current, publicProof.lease))) throw new Fault('forbidden')
      await admissions.pinPublic(tx, publicProof.lease)
    }
    const operationId = await admissions.record(tx, queue, current, key, input, now, state, compute)
    if (imported) await admissions.stage(tx, current, operationId, imported.result)
    // Plan 13a. The database checks the job again before it records the choice.
    if (publicProof?.subdomains) await admissions.includeSubdomains(tx, operationId)
    return operationId
  })
  if (!operationId) throw new Fault('limit_reached')
  return accepted(id, operationId)
}

export function publicStatus(db: Database, actor: Principal, site: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, site, PublicStatus, async (tx, s) => {
    const status = await admissions.publicStatus(tx, s)
    return renderingEnabled() ? { ...status, rendering: true as const } : status
  })
}
export function revokePublic(db: Database, actor: Principal, site: WorkspaceId, input: PublicApproval) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const approval = PublicApproval.parse(input)
  return workspaceCommand(db, actor, site, async (tx, s) => {
    if (!(await admissions.revokePublic(tx, s, approval))) throw new Fault('conflict')
    return admissions.publicStatus(tx, s)
  })
}
export async function startPublicAudit(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  key: string,
  body: PublicAudit,
  check: (
    source: string,
    pending: () => Promise<boolean>,
  ) => Promise<'google' | 'permission' | 'unavailable'>,
  signal?: AbortSignal,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const request = RequestKey.parse(key)
  const { pageLimit, packageId, confirmed, render, sitemap, scope, assets, crawl, urls, ...approval } =
    PublicAudit.parse(body)
  // Unchanged requests keep their earlier input and request fingerprint.
  const input = AuditJobInput.parse({
    mode: 'http',
    pageLimit,
    ...(packageId && { packageId }),
    ...(render && { render }),
    ...(sitemap && { sitemap }),
    ...(scope && { scope }),
    ...(assets && { assets }),
    ...(crawl && { crawl }),
    ...(urls && { urls }),
  })
  const consent = { maximum: 0, priceVersion: 1 }
  const hash = digest(JSON.stringify({ approval, confirmed }))
  const proof = await workspaceCommand(db, actor, site, async (tx, s) => {
    const prior = await admissions.replayImport(tx, s, request, fingerprint(site, input, consent, hash))
    if (prior?.conflict) throw new Fault('conflict')
    if (prior?.rejected) throw new Fault('limit_reached')
    if (prior?.operationId) return { prior: prior.operationId }
    if (render && !renderingEnabled()) throw new Fault('unavailable')
    if (approval.origin !== 'https://' + s.domain) throw new Fault('invalid_request')
    if (packageId) {
      selected(await evidence.eligible(tx, s, packageId))
      if (!(await admissions.publicRecheckMatches(tx, s, packageId, !!render)))
        throw new Fault('conflict')
    }
    const claim = await admissions.claimPublic(tx, s, approval, request)
    if (claim === 'limit') throw new Fault('limit_reached')
    if (!claim) throw new Fault('conflict')
    return { ...claim, hash, access: s.stamp }
  })
  if ('prior' in proof) return accepted(site, proof.prior)
  const pending = () =>
    workspaceCommand(db, actor, site, (tx, s) => admissions.pendingPublic(tx, s, proof.lease))
  try {
    if (proof.sourceId) {
      const result = await check(proof.sourceId, pending)
      if (result === 'permission') {
        await revokePublic(db, actor, site, approval)
        throw new Fault('forbidden')
      }
      if (result !== 'google') throw new Fault('unavailable')
    } else {
      // The isolated worker takes this challenge on its next poll. No database
      // connection is held while waiting for the fixed resource or the worker.
      const deadline = Date.now() + 22000
      for (;;) {
        await delay(350, undefined, { signal })
        const state = await workspaceCommand(db, actor, site, (tx, s) =>
          admissions.fileResult(tx, s, proof.lease),
        )
        if (!state) throw new Fault('forbidden')
        if (state === 'verified') break
        if (state === 'unavailable' || Date.now() >= deadline) throw new Fault('unavailable')
      }
    }
    signal?.throwIfAborted()
    // The verified HTTPS dialog confirms no charge, even if a rate was
    // activated while the ownership proof was in flight.
    return await admit(db, actor, site, request, input, consent, Date.now, undefined, proof, null)
  } catch (error) {
    // A stale or closed session cannot change state. Unused challenges expire in one minute.
    await workspaceCommand(db, actor, site, (tx, s) =>
      admissions.releasePublic(tx, s, proof.lease),
    ).catch(() => {})
    throw error
  }
}

// The status of the workspace website for every member who can read it.
export function siteCrawlStatus(db: Database, actor: Principal, site: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(site), SiteCrawlStatus, (tx, s) =>
    admissions
      .siteCrawlStatus(tx, s)
      .then((status) => (renderingEnabled() ? { ...status, rendering: true as const } : status)),
  )
}
// One click crawl of the website stored in the workspace (ADR 0008). A member with
// write access needs no owner proof, operator step or per-run confirmation. The
// database derives the origin, checks write authority, one active run per origin
// and the daily host limit. The worker checks the job before every request and the
// isolated fetch service keeps SSRF, IP pinning, robots.txt and the host pool.
export async function startSiteCrawl(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  key: string,
  body: SiteCrawl,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const id = WorkspaceId.parse(site)
  const request = RequestKey.parse(key)
  const { pageLimit, scope, crawl, urls, rendering, subdomains, priceVersion } = SiteCrawl.parse(body)
  // Rule set 11. Samples per template unless the member chose every page or none.
  if (rendering === 'all' && !renderingEnabled()) throw new Fault('unavailable')
  const input = AuditJobInput.parse({
    mode: 'http',
    pageLimit,
    // A links crawl also reads the sitemaps. Pages found by links come first, listed
    // pages without a link follow, so orphan and sitemap counts become measurable.
    ...(!crawl && pageLimit > 1 && { sitemap: true }),
    ...(scope && { scope }),
    ...(crawl && { crawl }),
    ...(urls && { urls }),
    ...(rendering && rendering !== 'auto' && { rendering }),
  })
  const consent = { maximum: 0, priceVersion: 1 }
  // Plan 13a. The choice of subdomains lives beside the job (crawl_hosts.sql), so it
  // joins the fingerprint: a retry with another choice is a conflict.
  const hash = digest(subdomains ? 'site-crawl:subdomains' : 'site-crawl')
  const proof = await workspaceCommand(db, actor, id, async (tx, s) => {
    const prior = await admissions.replayImport(tx, s, request, fingerprint(id, input, consent, hash))
    if (prior?.conflict) throw new Fault('conflict')
    if (prior?.rejected) throw new Fault('limit_reached')
    if (prior?.operationId) return { prior: prior.operationId }
    if (!PublicHttpsOrigin.safeParse('https://' + s.domain).success) throw new Fault('unavailable')
    const claim = await admissions.claimSiteCrawl(tx, s, request)
    if (claim === 'limit') throw new Fault('limit_reached')
    if (claim === 'busy') throw new Fault('conflict')
    if (typeof claim === 'string') throw new Fault('unavailable')
    return { lease: claim.lease, hash, access: s.stamp, ...(subdomains && { subdomains }) }
  })
  if ('prior' in proof) return accepted(id, proof.prior)
  // An unused lease expires after one minute and the next start replaces it.
  return admit(db, actor, id, request, input, consent, Date.now, undefined, proof, priceVersion)
}

export async function importSite(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  key: string,
  body: SiteImport,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const siteId = WorkspaceId.parse(id)
  const request = RequestKey.parse(key)
  const input = SiteImport.parse(body)
  const { files, subset, ...audit } = input
  // Keep the original fingerprint for full exports. The same files chosen
  // from a larger folder have a different coverage claim.
  const hash = digest(JSON.stringify(subset ? { files, subset } : files))
  const consent = { maximum: 0, priceVersion: 1 }
  const target = await workspaceCommand(db, actor, siteId, async (tx, s) => {
    if (!(await evidence.origin(tx, s)).offline) throw new Fault('invalid_request')
    const existing = await admissions.replayImport(
      tx,
      s,
      request,
      fingerprint(siteId, audit, consent, hash),
    )
    if (existing) {
      const live = await resolveScope(tx, siteId, 'start')
      if (live.binding !== s.binding || live.stamp !== s.stamp || live.org !== s.org)
        throw new Fault('forbidden')
    }
    if (existing?.conflict) throw new Fault('conflict')
    if (existing?.rejected) throw new Fault('limit_reached')
    return { domain: s.domain, access: s.stamp, prior: existing?.operationId }
  })
  if (target.prior) return accepted(siteId, target.prior)
  return admit(db, actor, siteId, request, audit, consent, Date.now, {
    ...target,
    hash,
    result: await analyzeExport(target.domain, input),
  })
}

export async function startAudit(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  key: string,
  input: AuditStart,
  consent: Consent = { maximum: 0, priceVersion: 1 },
  clock: () => number = Date.now,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const { priceVersion, ...start } = AuditStart.parse(input)
  return admit(
    db,
    actor,
    WorkspaceId.parse(id),
    RequestKey.parse(key),
    start,
    Consent.parse(consent),
    clock,
    undefined,
    undefined,
    priceVersion,
  )
}
