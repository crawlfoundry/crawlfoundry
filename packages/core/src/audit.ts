import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
import { OperationId, Signal, WorkspaceId, Cents } from '@crawlfoundry/contracts/access'
import { WorkspaceBinding } from '@crawlfoundry/contracts/reader'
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
  ownedPageLimit,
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
  type Tx,
} from '@crawlfoundry/database'
import { displayRate, type SupplierSource } from './providers/market-supplier.ts'
import { analyzeExport } from './import.ts'
import { confirmedOffer, priceCrawl, type CrawlConfirmation } from './crawl-price.ts'
import { selected } from './selected-work.ts'
import { digest, Fault, resolveScope, workspaceCommand, workspaceQuery } from './access.ts'
import { noCrawler } from './fault.ts'
import { reservedHost } from './page-address.ts'
import { personOrGrant } from './person-or-grant.ts'
import { limitCode } from './spending.ts'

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

export function orgVersions({
  directory,
  appearance,
  balanceHidden,
  aiHidden,
}: Awaited<ReturnType<typeof sessionScope>>) {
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
        balanceHidden,
        aiHidden,
        directory.organizations.map((o) => [o.organizationId, o.revision, o.name, o.solo]),
      ]),
    ),
  }
}
export async function dashboard(db: Database, actor: Principal, supplier?: SupplierSource) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const result = await db.read(actor, async (tx) => {
    const snapshot = await sessionScope(tx)
    const { directory, scopes, appearance, balanceHidden, aiHidden, archived } = snapshot
    const rates = new Map(
      scopes.flatMap((s) => {
        if (!s.writable || archived?.has(s.site)) return []
        const rate = displayRate(supplier, s)
        return rate ? [[s.site, rate] as const] : []
      }),
    )
    const sites = (await auditQueries.overviews(tx, scopes)).map((view) => ({
      ...view,
      ...(view.canStart && rates.has(view.workspaceId) && { eurPerUsd: rates.get(view.workspaceId) }),
      ...(view.crawlPriceVersion && renderingEnabled() && { crawlRendering: true }),
      ...(archived?.has(view.workspaceId) && { archived: true }),
    }))
    return Dashboard.parse({
      identity: { subject: actor.subject, name: actor.name, session: digest(actor.sessionId) },
      sites,
      directory,
      ...(appearance && { appearance }),
      ...(balanceHidden && { balanceHidden }),
      ...(aiHidden && { aiHidden }),
      ...orgVersions(snapshot),
      view: currentView(scopes),
    })
  })
  // A slow read may have waited while access was revoked. Recheck outside
  // the snapshot. A newer result is delivered by the revision channel.
  const current = await db.read(actor, (tx) => sessionScope(tx, 'revisions'))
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
    const snapshot = await sessionScope(tx, 'revisions')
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

// A reader grant identifies exactly one site, even when its owner manages several.
function readGrant<T>(db: Database, actor: Principal, read: (tx: Tx, site: Scope) => T | Promise<T>) {
  if (actor.kind !== 'mcp' && actor.kind !== 'api') throw new Fault('forbidden')
  return db.read(actor, async (tx) => {
    const [target, ...others] = await listScopes(tx)
    if (!target || others.length || !target.binding.startsWith('grant:')) throw new Fault('forbidden')
    await bind(tx, target, 'read')
    return read(tx, target)
  })
}

export function workspaceBinding(db: Database, actor: Principal) {
  return readGrant(db, actor, (_, scope) =>
    WorkspaceBinding.parse({ workspaceId: scope.site, domain: scope.domain }),
  )
}

export function readerAccess(db: Database, actor: Principal) {
  return readGrant(db, actor, async (tx, target) => ({
    workspaceId: target.site,
    market: (await marketReader.kinds(tx, target)).length > 0,
    measurements: await measurementReader.features(tx, target),
  }))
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

export const renderingEnabled = () => process.env.CF_RENDER_ENABLED === '1'

function fingerprint(
  workspaceId: WorkspaceId,
  input: AuditJobInput,
  consent: Consent,
  files?: string,
  seen: CrawlConfirmation = {},
) {
  return digest(JSON.stringify({ workspaceId, input, consent, files, offer: confirmedOffer(seen) }))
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
    input.pageLimit > (approved ? ownedPageLimit : offline ? exportPageLimit : unverifiedPageLimit) ||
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
  seen: CrawlConfirmation = {},
) {
  if ((input.mode === 'export') !== !!imported) throw new Fault('invalid_request')
  const hash = fingerprint(id, input, consent, imported?.hash ?? publicProof?.hash, seen)
  function recheckAccess(scope: Scope, current: Scope) {
    if (current.org !== scope.org || current.binding !== scope.binding || current.stamp !== scope.stamp)
      throw new Fault('forbidden')
    if (imported && (current.stamp !== imported.access || current.domain !== imported.domain))
      throw new Fault('forbidden')
    if (publicProof && current.stamp !== publicProof.access) throw new Fault('forbidden')
  }

  let refusal: Awaited<ReturnType<typeof limitCode>> = 'limit_reached'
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
    if (input.pageLimit > auditPageLimit && (db.serviceMode !== 'selfhost' || state.compute))
      throw new Fault('forbidden')
    validateOrigin(input, await evidence.origin(tx, current), current.domain, state.price, !!publicProof)
    if (input.packageId) selected(await evidence.eligible(tx, current, input.packageId))
    if (state.priceVersion !== consent.priceVersion || state.price > consent.maximum)
      throw new Fault('conflict')
    // The free first audit (welcome_live.sql). Only for a start that was shown as free.
    const free = seen.priceVersion === null && input.pageLimit <= (state.freePages ?? 0)
    const rates = input.mode === 'http' && !free ? state.compute : null
    if (seen.priceVersion === null && state.price > 0) throw new Fault('conflict')
    const compute = priceCrawl(
      rates,
      input,
      renderingEnabled(),
      rates ? await auditPerformance.labPages(tx, current) : 0,
      seen,
      actor.kind !== 'session',
    )
    const now = clock()
    if (Math.floor(now / 86400000) !== state.day) throw new Fault('unavailable')
    const total = state.price + (compute?.maximumCents ?? 0)
    const needed = { cents: total, jobs: 1, pages: input.pageLimit }
    if (state.available < total || state.limits.some((l) => l.remaining < needed[l.unit])) {
      refusal = await limitCode(tx, total)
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
  if (!operationId) throw new Fault(refusal)
  return accepted(id, operationId)
}

export function publicAccess(actor: Principal, right: 'run' | 'read') {
  if (
    actor.kind !== 'session' &&
    (actor.kind === 'own_agent' || actor.area !== 'audit' || actor.right !== right)
  )
    throw new Fault('forbidden')
}
export function publicStatus(db: Database, actor: Principal, site: WorkspaceId) {
  publicAccess(actor, 'read')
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
  // The old endpoint ignored rendering and included it in the fingerprint.
  // Never enable extra rendering or change the price for a previously valid request.
  const extended = pageLimit > auditPageLimit
  const input = AuditJobInput.parse({
    mode: 'http',
    pageLimit,
    ...(packageId && { packageId }),
    ...(render && { render }),
    ...(extended && { rendering: approval.rendering }),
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
    if (extended && db.serviceMode !== 'selfhost') throw new Fault('forbidden')
    if ((render || input.rendering === 'all') && !renderingEnabled()) throw new Fault('unavailable')
    if (approval.origin !== 'https://' + s.domain) throw new Fault('invalid_request')
    if (packageId) {
      selected(await evidence.eligible(tx, s, packageId))
      if (!(await admissions.publicRecheckMatches(tx, s, packageId, !!render)))
        throw new Fault('conflict')
    }
    const claim = await admissions.claimPublic(tx, s, approval, request)
    if (claim === 'limit') throw new Fault('limit_reached')
    if (!claim) throw new Fault('conflict')
    if (extended && (!claim.extended || claim.sourceId)) throw new Fault('forbidden')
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
    return await admit(db, actor, site, request, input, consent, Date.now, undefined, proof, {
      priceVersion: null,
    })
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
  personOrGrant(actor)
  return workspaceQuery(db, actor, WorkspaceId.parse(site), SiteCrawlStatus, (tx, s) =>
    admissions
      .siteCrawlStatus(tx, s)
      .then((status) => (renderingEnabled() ? { ...status, rendering: true as const } : status)),
  )
}
export function requireCrawlDomain(domain: string) {
  if (!PublicHttpsOrigin.safeParse('https://' + domain).success)
    throw new Fault('invalid_request', { fields: [{ path: 'domain', issue: reservedHost }] })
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
  personOrGrant(actor)
  const id = WorkspaceId.parse(site)
  const request = RequestKey.parse(key)
  const {
    pageLimit,
    scope,
    crawl,
    urls,
    rendering,
    subdomains,
    assets = true,
    ...seen
  } = SiteCrawl.parse(body)
  // Rule set 11. Samples per template unless the member chose every page or none.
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
    ...(assets && { assets: true }),
  })
  const consent = { maximum: 0, priceVersion: 1 }
  // Plan 13a. The choice of subdomains lives beside the job (crawl_hosts.sql), so it
  // joins the fingerprint: a retry with another choice is a conflict.
  const hash = digest(subdomains ? 'site-crawl:subdomains' : 'site-crawl')
  const proof = await workspaceCommand(db, actor, id, async (tx, s) => {
    const prior = await admissions.replayImport(
      tx,
      s,
      request,
      fingerprint(id, input, consent, hash, seen),
    )
    if (prior?.conflict) throw new Fault('conflict')
    if (prior?.rejected) throw new Fault('limit_reached')
    if (prior?.operationId) return { prior: prior.operationId }
    requireCrawlDomain(s.domain)
    if (rendering === 'all' && !renderingEnabled()) throw new Fault('unavailable')
    const claim = await admissions.claimSiteCrawl(tx, s, request)
    if (claim === 'limit') throw new Fault('limit_reached')
    if (claim === 'busy') throw new Fault('conflict')
    if (claim === 'offline' && (await admissions.siteCrawlRefusal(tx, s)) === 'not_configured')
      throw noCrawler()
    if (typeof claim === 'string') throw new Fault('unavailable')
    return { lease: claim.lease, hash, access: s.stamp, ...(subdomains && { subdomains }) }
  })
  if ('prior' in proof) return accepted(id, proof.prior)
  // An unused lease expires after one minute and the next start replaces it.
  return admit(db, actor, id, request, input, consent, Date.now, undefined, proof, seen)
}

export async function importSite(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  key: string,
  body: SiteImport,
) {
  personOrGrant(actor)
  const siteId = WorkspaceId.parse(id)
  const request = RequestKey.parse(key)
  const input = SiteImport.parse(body)
  const { files, subset, ...audit } = input
  // Keep the original fingerprint for full exports. The same files chosen
  // from a larger folder have a different coverage claim.
  const hash = digest(JSON.stringify(subset ? { files, subset } : files))
  const consent = { maximum: 0, priceVersion: 1 }
  const target = await workspaceCommand(db, actor, siteId, async (tx, s) => {
    if (!(await evidence.origin(tx, s)).offline)
      throw new Fault('invalid_request', { fields: [{ path: 'siteId', issue: 'offline_required' }] })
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
    return {
      domain: s.domain,
      access: s.stamp,
      prior: existing?.operationId,
      org: s.org,
      actor: s.actor,
    }
  })
  if (target.prior) return accepted(siteId, target.prior)
  return admit(db, actor, siteId, request, audit, consent, Date.now, {
    ...target,
    hash,
    result: await analyzeExport(target.domain, input, target),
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
  const { priceVersion, maximumCents, lighthouseUrls, ...start } = AuditStart.parse(input)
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
    { priceVersion, maximumCents, lighthouseUrls },
  )
}
