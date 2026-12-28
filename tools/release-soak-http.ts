import type { z } from 'zod'
import {
  Accepted,
  AuditSummary,
  Dashboard,
  Operation,
  PublicStatus,
  SiteCrawlStatus,
  auditPageLimit,
  ownedPageLimit,
} from '@crawlfoundry/contracts/audit'
import { ActionList, AuditDetails } from '@crawlfoundry/contracts/evidence'
import { Problem, errorRules } from '@crawlfoundry/contracts/errors'
import { Capabilities, OperatorStatus } from '@crawlfoundry/contracts/session'
import { InvalidRun, type Config } from './release-soak-host.ts'

export type Mode = 'plain' | 'rendered'
type Target = Config['websites']['baseline']
const workspace = (site: string) => '/workspaces/' + site
const proof = '/sources/public-https'
const rendering = (mode: Mode) => (mode === 'rendered' ? 'all' : 'off')

// Don't count HTML fallback pages as a successful rendered run.
export function checkCrawl(row: AuditSummary, site: string, id: string, mode: Mode, baseline: boolean) {
  const size = baseline ? ownedPageLimit : auditPageLimit
  if (
    row.workspaceId !== site ||
    row.auditId !== id ||
    row.source !== 'http' ||
    !row.publicHttps ||
    row.interrupted ||
    row.renderFallback ||
    row.pagesChecked !== size ||
    row.pageLimit !== size ||
    row.coverage !== 'complete' ||
    (mode === 'plain'
      ? row.render !== undefined
      : row.render?.state !== 'complete' ||
        row.render.mode !== 'all' ||
        row.render.rendered !== size ||
        row.render.failed !== 0 ||
        row.render.skipped !== 0)
  )
    throw new InvalidRun('Review crawl scope, limits or rendering')
  return row.pagesChecked
}

export function checkDashboard(data: Dashboard, config: Config) {
  const { websites, queue } = config
  const expected = new Map([websites.baseline, ...websites.parallel].map((t) => [t.site, t.origin]))
  if (
    data.sites.length !== expected.size + 1 ||
    new Set(data.sites.map((s) => s.workspaceId)).size !== data.sites.length
  )
    throw new InvalidRun('Unexpected dashboard scope')
  for (const s of data.sites) {
    const sample = s.workspaceId === queue.site
    if (
      !s.canStart ||
      s.archived ||
      s.crawlPriceVersion != null ||
      (sample
        ? s.organizationId !== queue.organization || s.offline || s.origin !== null
        : s.organizationId !== websites.organization ||
          !s.offline ||
          s.origin !== null ||
          expected.get(s.workspaceId) !== 'https://' + s.domain) ||
      (s.latest && s.latest.workspaceId !== s.workspaceId) ||
      s.operations.some((op) => op.workspaceId !== s.workspaceId)
    )
      throw new InvalidRun('Review tenant, permissions and costs')
  }
}

export function labClient(config: Config, version: string, signal: AbortSignal) {
  const { origin, queue, websites } = config
  let cookie = ''
  let signedIn = 0
  let account: string | undefined
  const headers = new Map<string, Record<string, string>>()
  async function request(path: string, site?: string, data?: unknown, key?: string) {
    const access = site ? headers.get(site) : {}
    if (!access) throw new Error('No approved workspace')
    return fetch(origin + '/api/v1' + path, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      ...(data === undefined ? {} : { method: 'POST', body: JSON.stringify(data) }),
      headers: {
        origin,
        cookie,
        ...access,
        ...(data === undefined ? {} : { 'content-type': 'application/json' }),
        ...(key ? { 'idempotency-key': key } : {}),
      },
    })
  }
  async function body<T>(schema: z.ZodType<T>, response: Response, status = 200) {
    if (response.status !== status) {
      await response.body?.cancel()
      throw new Error('Lab request refused')
    }
    return schema.parse(await response.json())
  }
  async function dashboard() {
    const data = await body(Dashboard, await request('/dashboard'))
    checkDashboard(data, config)
    if (account && account !== data.identity.subject) throw new InvalidRun('Lab operator changed')
    return data
  }
  async function login() {
    cookie = ''
    const caps = await body(Capabilities, await request('/capabilities'))
    if (
      caps.demo ||
      caps.sample ||
      caps.connect ||
      caps.formerConnect ||
      caps.hosted ||
      caps.setup ||
      caps.release !== version
    )
      throw new InvalidRun('Wrong installation')
    const response = await request('/login', undefined, {
      email: config.email,
      password: config.password,
    })
    await response.body?.cancel()
    if (response.status !== 200) throw new Error('Check lab login')
    cookie = response.headers
      .getSetCookie()
      .filter((line) => /; Secure/i.test(line) && /; HttpOnly/i.test(line))
      .map((line) => line.split(';')[0])
      .join('; ')
    if (!cookie) throw new Error('Expected secure session')
    const data = await dashboard()
    account = data.identity.subject
    for (const s of data.sites)
      headers.set(s.workspaceId, {
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': s.accessRevision,
      })
    signedIn = Date.now()
    const operator = await body(OperatorStatus, await request('/operator'))
    if (!operator.worker || !operator.browser) throw new Error('Installation is not ready')
  }
  async function refresh() {
    if (Date.now() - signedIn >= 3600000) await login()
  }
  async function submit(site: string, route: string, data: unknown, key: string) {
    const job = await body(Accepted, await request(workspace(site) + route, site, data, key), 202)
    if (job.statusPath !== '/api/v1' + workspace(site) + '/operations/' + job.operationId)
      throw new InvalidRun('Admission outside workspace')
    return job.operationId
  }
  const sampleBody = { mode: 'sample', pageLimit: 25, priceVersion: null }
  const sample = (key: string) => submit(queue.site, '/audits', sampleBody, key)
  async function deny(key: string) {
    const response = await request(workspace(queue.site) + '/audits', queue.site, sampleBody, key)
    const problem = await body(Problem, response, errorRules.limit_reached.status)
    if (problem.error !== 'limit_reached') throw new InvalidRun('Unconfirmed budget limit')
    return response.status
  }
  async function baseline(mode: Mode, key: string) {
    const { site, origin } = websites.baseline
    const status = await body(PublicStatus, await request(workspace(site) + proof, site))
    const { approval } = status
    if (
      status.workspaceId !== site ||
      !approval ||
      approval.origin !== origin ||
      approval.method !== 'file' ||
      approval.state !== 'ready' ||
      approval.schedule ||
      !status.rendering ||
      approval.expiresAt - Date.now() < 9 * 3600000
    )
      throw new Error('Review current approval and browser readiness')
    return submit(
      site,
      proof + '/start',
      {
        approvalId: approval.approvalId,
        version: approval.version,
        origin,
        confirmed: true,
        pageLimit: ownedPageLimit,
        rendering: rendering(mode),
      },
      key,
    )
  }
  async function checkTargets() {
    for (const { site, origin } of websites.parallel) {
      const current = await body(SiteCrawlStatus, await request(workspace(site) + '/crawl', site))
      if (
        current.workspaceId !== site ||
        current.origin !== origin ||
        !current.online ||
        !current.rendering
      )
        throw new Error('Check parallel hosts and browser profile')
    }
  }
  const parallel = (target: Target, mode: Mode, key: string) =>
    submit(
      target.site,
      '/crawls',
      {
        pageLimit: auditPageLimit,
        rendering: rendering(mode),
        priceVersion: null,
      },
      key,
    )
  async function operation(site: string, id: string) {
    const row = await body(Operation, await request(workspace(site) + '/operations/' + id, site))
    if (
      row.workspaceId !== site ||
      row.operationId !== id ||
      row.crawlCharge ||
      (row.chargedCents ?? 0) !== 0 ||
      !['running', 'queued', 'completed'].includes(row.status)
    )
      throw new InvalidRun('Unsuccessful crawl')
    return row
  }
  const site = websites.baseline.site
  function reads(mode: Mode, audit: string) {
    const route = workspace(site) + '/audits/' + audit
    return {
      dashboard,
      summary: async () =>
        checkCrawl(await body(AuditSummary, await request(route, site)), site, audit, mode, true),
      details: async () =>
        checkCrawl(
          (await body(AuditDetails, await request(route + '/details', site))).summary,
          site,
          audit,
          mode,
          true,
        ),
      board: async () => {
        const result = await body(ActionList, await request(workspace(site) + '/work-packages', site))
        if (result.workspaceId !== site) throw new InvalidRun('Unexpected board')
      },
    }
  }
  async function pages(site: string, id: string, mode: Mode, baseline: boolean) {
    const result = await body(AuditSummary, await request(workspace(site) + '/audits/' + id, site))
    return checkCrawl(result, site, id, mode, baseline)
  }
  return {
    login,
    refresh,
    sample,
    deny,
    baseline,
    checkTargets,
    parallel,
    operation,
    reads,
    dashboard,
    pages,
  }
}
export type Api = ReturnType<typeof labClient>
