import { randomUUID, randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto'
import { z } from 'zod'
import { AuditProfiles, CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  HttpsBinding,
  HttpsOrigin,
  PreviewOrigin,
  PublicHttpsBinding,
  PublicHttpsOrigin,
  type FetchPage,
  type Permit,
  hostConnections,
  includeExempt,
  withinCrawl,
} from '@crawlfoundry/contracts/fetch'
import {
  collect,
  failureStreakLimit,
  normalization,
  retryPauses,
  ruleVersion,
  summarize,
  type AuditSource,
  type AuditTarget,
} from '@crawlfoundry/core/worker'
import {
  type AuditJobInput,
  auditPageLimit,
  ownedPageLimit,
  renderPageLimit,
  unverifiedPageLimit,
} from '@crawlfoundry/contracts/audit'
import type { ExternalTargets } from '@crawlfoundry/contracts/external-links'
import type { Renderer } from '@crawlfoundry/contracts/render'
import { crawlPulseEvery, type CrawlPulse } from '@crawlfoundry/contracts/audit-crawl-log'
import { assetStatus } from './asset-status.ts'
import { externalStatus } from './external-links.ts'
import { httpStatus } from './http-probe.ts'
import { siteHostLimit, subdomainOf } from '@crawlfoundry/contracts/site-hosts'
import { sitemapDiscovery } from './sitemap.ts'
import { collectRendered } from './render-run.ts'
import { RenderDenied, renderCrawl } from './render-crawl.ts'
import { deviceCrawl } from './device-crawl.ts'
import type { RenderSummary } from '@crawlfoundry/contracts/evidence'
import type { DeviceSummary } from '@crawlfoundry/contracts/devices'
import { localRenderer } from './render-client.ts'
import { localFetch } from './fetch-client.ts'
import { capturePerformance, dropPerformance } from './lab-metrics.ts'

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
function samplePages(target: AuditTarget) {
  const title = target.sampleTitle ? '<title>' + escape(target.sampleTitle) + '</title>' : ''
  const description = target.sampleDescription
    ? '<meta name="description" content="' + escape(target.sampleDescription) + '">'
    : ''
  return new Map([
    [
      '/',
      '<html lang="en"><title>Home</title><meta name="description" content="Home"><h1>Home</h1><nav><a href="/garten/">Garden</a></nav><footer><a href="/kontakt/">Contact</a></footer>',
    ],
    [
      '/garten/',
      '<html lang="en">' +
        title +
        '<meta name="description" content="Garden"><h1>Garden</h1><a href="/">Home</a>',
    ],
    [
      '/kontakt/',
      '<html lang="en"><title>Contact</title>' + description + '<h1>Contact</h1><a href="/">Home</a>',
    ],
  ])
}
export type Cache = {
  get: (key: string) => Promise<string | null>
  put: (key: string, value: string) => Promise<void>
}
const Cached = z.strictObject({
  ok: z.literal(true),
  details: CrawlData,
  profiles: AuditProfiles,
  coverage: z.enum(['complete', 'partial']),
})
// A disposable per-worker key keeps cached excerpts private and prevents
// stale or substituted values from being accepted under another target.
function protectedCache(cache: Cache): Cache {
  const secret = randomBytes(32)
  return {
    async get(key) {
      const encoded = await cache.get(key)
      if (!encoded || encoded.length > 24000) return null
      const record = Buffer.from(encoded, 'base64')
      if (record.length <= 28) return null
      const decipher = createDecipheriv('aes-256-gcm', secret, record.subarray(0, 12))
      decipher.setAAD(Buffer.from(key))
      decipher.setAuthTag(record.subarray(12, 28))
      return Buffer.concat([decipher.update(record.subarray(28)), decipher.final()]).toString('utf8')
    },
    async put(key, value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', secret, iv)
      cipher.setAAD(Buffer.from(key))
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      await cache.put(key, Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64'))
    },
  }
}

// The bare name of a www host or the www name of a bare host, if public.
function twinName(origin: string) {
  const host = new URL(origin).hostname
  const twin = 'https://' + (host.startsWith('www.') ? host.slice(4) : 'www.' + host)
  return PublicHttpsOrigin.safeParse(twin).success ? twin : undefined
}

function movedToTwin(result: { ok: boolean }) {
  return (
    !result.ok &&
    'reason' in result &&
    result.reason === 'redirect' &&
    'redirectCause' in result &&
    result.redirectCause === 'twin'
  )
}

function isPublicHtml(input: AuditJobInput, own: boolean) {
  return own && !input.render && !input.packageId
}

// Enforce the public-run constraints before constructing any request.
function invalidSelection(input: AuditJobInput, approved: boolean) {
  return (
    !Number.isInteger(input.pageLimit) ||
    input.pageLimit < 1 ||
    input.pageLimit > (approved ? ownedPageLimit : unverifiedPageLimit) ||
    (input.pageLimit > auditPageLimit && (!input.rendering || input.assets || input.urls)) ||
    (input.render && (!approved || input.pageLimit > renderPageLimit)) ||
    (input.rendering && (!approved || input.render || !!input.packageId)) ||
    ((input.sitemap || input.scope) && (!approved || input.pageLimit < 2 || !!input.packageId)) ||
    // Sitemap mode and path lists belong only to a confirmed single HTML run.
    (input.crawl && (!approved || input.render || !!input.packageId || input.sitemap)) ||
    (input.crawl === 'list') !== !!input.urls ||
    // Resource checks belong only to an explicitly chosen public HTML audit.
    (input.assets && (!approved || input.render || !!input.packageId))
  )
}

function httpRequests(
  target: AuditTarget,
  input: AuditJobInput,
  canFetch: Permit | undefined,
  fetch: FetchPage,
) {
  const { origin, organizationId, workspaceId, approvalId, publicApprovalId } = target
  const approved = publicApprovalId != null
  const binding = approved
    ? PublicHttpsBinding.safeParse({
        kind: 'public',
        organizationId,
        workspaceId,
        approvalId: publicApprovalId,
      }).data
    : HttpsBinding.safeParse({ organizationId, workspaceId, approvalId }).data
  const site = approved ? PublicHttpsOrigin : HttpsOrigin
  if (
    !origin ||
    !canFetch ||
    invalidSelection(input, approved) ||
    (approved && approvalId != null) ||
    (approved || approvalId != null
      ? !binding || !site.safeParse(origin).success || origin !== 'https://' + target.domain
      : !PreviewOrigin.safeParse(origin).success)
  )
    return undefined
  // Plan 13a. Further https hosts below the workspace host, at most siteHostLimit
  // with the run's own host. Only a confirmed public HTML crawl of links includes
  // them, and the gateway still resolves each name to public addresses only.
  const subdomains =
    !!target.subdomains &&
    approved &&
    approvalId == null &&
    !input.render &&
    !input.packageId &&
    !input.crawl
  const included = new Set<string>()
  const includes = (host: string) => {
    if (!subdomains || !subdomainOf(host, target.domain)) return false
    if (included.has(host)) return true
    if (included.size >= siteHostLimit - 1) return false
    included.add(host)
    return true
  }
  // Every request names an origin of this website: the workspace host or its www
  // twin over https, an included subdomain, or the plain http twin of one of
  // them for the rule set 12 check.
  const bare = target.domain.replace(/^www\./, '')
  const ownHost = (host: string) => host === bare || host === 'www.' + bare
  const allowedOrigin = (value: string, resource?: string) => {
    if (!approved) return value === origin
    const url = URL.parse(value)
    if (!url || url.port || url.pathname !== '/') return false
    // A journal replay continues with hosts an earlier attempt found.
    const known = ownHost(url.hostname) || includes(url.hostname)
    return url.protocol === (resource === 'probe' ? 'http:' : 'https:') && known
  }
  // A series of network failures in a row means the host is gone. It also stops
  // optional resources and the remaining requests of a sitemap fallback. A
  // single slow page never does (the crawl retries and stores it as failed).
  let failures = 0
  const permitted: FetchPage = async (request, signal) => {
    if (!(await canFetch())) return { ok: false, reason: 'denied' }
    signal.throwIfAborted()
    if (!allowedOrigin(request.origin, request.resource)) return { ok: false, reason: 'denied' }
    if (failures >= failureStreakLimit * (retryPauses.length + 1))
      return { ok: false, reason: 'unreachable' }
    if (!withinCrawl(input.scope, request.path, includeExempt(request.resource)))
      return { ok: false, reason: 'unsupported' }
    const probe = request.resource === 'probe'
    const response = await fetch(
      binding ? { ...request, binding, ...(input.scope && !probe && { scope: input.scope }) } : request,
      signal,
      canFetch,
    )
    // A further host or an http probe never ends the run (crawl.ts drops a failing host).
    if (approved && (probe || !ownHost(new URL(request.origin).hostname))) return response
    failures =
      !response.ok &&
      (response.reason === 'unreachable' || response.reason === 'busy' || response.reason === 'dns')
        ? failures + 1
        : 0
    return response
  }
  // Rule set 10. External link targets carry the run's binding and never its
  // scope or failure streak: a foreign host says nothing about the site. The
  // gateway asks canFetch before DNS and every request of a target.
  const linkFetch: FetchPage = (request, signal) =>
    binding
      ? fetch({ ...request, binding }, signal, canFetch)
      : Promise.resolve({ ok: false, reason: 'denied' })
  return {
    origin,
    approved,
    own: approved && approvalId == null,
    subdomains,
    includes,
    permitted,
    linkFetch,
    canFetch,
    reuse:
      publicApprovalId && target.accessRevision
        ? {
            organizationId,
            workspaceId,
            approvalId: publicApprovalId,
            revision: target.accessRevision,
            authorize: canFetch,
            fresh: !!input.urls || !!input.scope || input.pageLimit === 1,
          }
        : undefined,
  }
}

async function exampleReport(
  cache: Cache | undefined,
  target: AuditTarget,
  input: AuditJobInput,
  effectId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const pages = samplePages(target)
  const key =
    'audit:' +
    createHash('sha256')
      .update(JSON.stringify([normalization, ruleVersion, target, input.pageLimit, [...pages]]))
      .digest('hex')
  let report: z.infer<typeof Cached> | undefined
  try {
    const cached = await cache?.get(key)
    if (cached && cached.length < 16384) report = Cached.parse(JSON.parse(cached))
  } catch {
    /* Recompute from the local example. */
  }
  if (!report) {
    const sample: FetchPage = ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        html: pages.get(path) ?? '',
        status: pages.has(path) ? 200 : 404,
        redirects: 0,
      })
    const result = await collect('https://' + target.domain, effectId, input.pageLimit, sample, signal)
    if (!result.ok) throw new Error('Local sample unavailable')
    // Only the report is cached. The crawl log is not part of a sample.
    report = { ok: true, details: result.details, profiles: result.profiles, coverage: result.coverage }
    await cache?.put(key, JSON.stringify(report)).catch(() => undefined)
  }
  return report
}

export function samples(
  storage?: Cache,
  fetch: FetchPage = localFetch(),
  renderer?: Renderer,
): AuditSource {
  const cache = storage ? protectedCache(storage) : undefined
  const resolveRenderer = () =>
    renderer ?? (process.env.CF_RENDER_ENABLED === '1' ? localRenderer() : undefined)
  return {
    async run(effectId, input, signal, target, authorize, save, crawl) {
      const id = randomUUID()
      if (input.mode !== 'http') {
        const report = await exampleReport(cache, target, input, effectId, signal)
        return {
          id,
          effectId,
          charge: 0,
          metrics: summarize(report.details, report.coverage),
          details: report.details,
          profiles: report.profiles,
        }
      }

      const access = httpRequests(target, input, authorize, fetch)
      if (!access) return { id, effectId, failure: 'denied' }
      const { origin, approved, own, subdomains, includes, permitted, linkFetch, canFetch } = access
      const publicHtml = isPublicHtml(input, own)
      // The last live state of the page crawl. The external link phase repeats it
      // with its own progress, so the live view shows the finished crawl and the phase.
      let lastPulse: CrawlPulse | undefined
      const sendPulse = crawl?.pulse
      const pulse =
        sendPulse &&
        ((state: CrawlPulse) => {
          lastPulse = state
          return sendPulse(state)
        })
      // Rule set 11. A confirmed public HTML crawl also renders: samples per template,
      // every page or none (input.rendering). Only with a local renderer.
      const crawlRenderer = resolveRenderer()
      let rendering: ReturnType<typeof renderCrawl> | undefined
      // Rule set 13. Every confirmed public HTML crawl fetches its pages as mobile and
      // the desktop version where it can differ (device-crawl.ts).
      let devices: ReturnType<typeof deviceCrawl> | undefined
      const crawlSite = (site: string) => {
        devices = publicHtml
          ? deviceCrawl({
              origin: site,
              run: effectId,
              fetch: permitted,
              signal,
              scope: input.scope,
              stopAt: crawl?.stopAt,
            })
          : undefined
        const pageFetch = devices?.page ?? permitted
        rendering =
          publicHtml && input.rendering !== 'off' && crawlRenderer
            ? renderCrawl({
                origin: site,
                run: effectId,
                mode: input.rendering === 'all' ? 'all' : 'auto',
                pageLimit: input.pageLimit,
                renderer: crawlRenderer,
                fetch: pageFetch,
                signal,
                scope: input.scope,
                stopAt: crawl?.stopAt,
              })
            : undefined
        // One sitemap read per run serves the sitemap option, sitemap mode and the
        // fallback of a rate limited links run. Only a confirmed public run reads it.
        const sitemaps = approved
          ? sitemapDiscovery(site, effectId, input.pageLimit, permitted, signal, input.scope)
          : undefined
        const discovery = {
          scope: input.scope,
          sitemap: input.sitemap || input.crawl === 'sitemap' ? sitemaps : undefined,
          // Resource counts per page, stored after publication (audit_performance.sql).
          // The journal keeps them for a continued run.
          ...(approved && capturePerformance(effectId, site)),
        }
        return input.render
          ? collectRendered(
              site,
              effectId,
              input.pageLimit,
              permitted,
              signal,
              canFetch,
              resolveRenderer(),
              discovery,
            )
          : collect(site, effectId, input.pageLimit, rendering?.page ?? pageFetch, signal, {
              ...discovery,
              // Interim reports and the crawl journal exist only for confirmed public HTML audits.
              ...(own &&
                !input.packageId && {
                  progress: save,
                  journal: crawl?.journal,
                  stopAt: crawl?.stopAt,
                  pulse,
                }),
              ...(subdomains && { hosts: includes }),
              // A confirmed public host gets parallel requests within the gateway pool.
              ...(approved && {
                parallel: hostConnections(process.env.CF_CRAWL_CONNECTIONS),
                mode: input.crawl,
                urls: input.urls,
                fallback: input.crawl ? undefined : sitemaps,
              }),
            })
      }
      // A public website that redirects between its bare and www name is crawled on
      // the name it redirects to. Only the site crawl service reports such a redirect,
      // and only a fresh run switches, so a journal never mixes both names.
      const resumed = own && !!crawl?.journal?.replay.length
      let crawlOrigin = origin
      let result = await crawlSite(crawlOrigin)
      if (own && !resumed && movedToTwin(result)) {
        const twin = twinName(origin)
        if (twin) {
          crawlOrigin = twin
          result = await crawlSite(twin)
        }
      }
      if (!result.ok) {
        dropPerformance(effectId)
        return { id, effectId, failure: result.reason }
      }
      let details = result.details
      // Rule set 11. Renders the pages of templates that need it and stores the raw
      // against rendered differences. A stop keeps the HTML result as a checkpoint.
      let render: RenderSummary | undefined
      if (rendering) {
        await save?.(details)
        try {
          const rendered = await rendering.finish(details)
          details = rendered.details
          render = rendered.summary
        } catch (error) {
          if (error instanceof RenderDenied) return { id, effectId, failure: 'denied' }
          throw error
        }
      }
      // Rule set 13. Desktop versions of templates decided late, and the differing
      // desktop values on the pages.
      let device: DeviceSummary | undefined
      if (devices) {
        const compared = await devices.finish(details)
        details = compared.details
        device = compared.summary
      }
      if (input.assets) {
        // A stop during the optional checks keeps the complete HTML result as a checkpoint.
        await save?.(details)
        const checked = await assetStatus(
          crawlOrigin,
          effectId,
          details,
          permitted,
          signal,
          input.scope,
          crawl?.stopAt,
        )
        if (!checked) return { id, effectId, failure: 'denied' }
        details = checked
      }
      // Rule set 12. The plain http addresses of the crawled hosts, once per run.
      if (publicHtml && 'http' in result && result.http) {
        details = await httpStatus(
          effectId,
          crawlOrigin,
          details,
          result.http,
          permitted,
          signal,
          crawl?.stopAt,
        )
      }
      // Rule set 10. Every confirmed public HTML crawl checks its external links once.
      let external: ExternalTargets | undefined
      if (publicHtml && 'external' in result && result.external) {
        // A stop during the checks keeps the HTML result as a checkpoint.
        if (!input.assets) await save?.(details)
        // Live progress of the phase, written in order and at most every crawlPulseEvery.
        let writing: Promise<unknown> = Promise.resolve()
        let shown = 0
        const phase = (checked: number, total: number) => {
          const now = Date.now()
          if (!lastPulse || !sendPulse || (checked && checked < total && now - shown < crawlPulseEvery))
            return
          shown = now
          const state: CrawlPulse = {
            ...lastPulse,
            at: now,
            active: [],
            concurrency: { ...lastPulse.concurrency, current: 0, limited: null },
            external: { checked, total },
          }
          writing = writing.then(() => sendPulse(state)).catch(() => undefined)
        }
        const checked = await externalStatus(
          effectId,
          details,
          result.external,
          linkFetch,
          signal,
          crawl?.stopAt,
          phase,
          access.reuse,
        )
        await writing
        details = checked.details
        external = checked.external
      }
      return {
        id,
        effectId,
        charge: 0,
        metrics: summarize(details, result.coverage),
        details,
        ...('profiles' in result && { profiles: result.profiles }),
        ...('crawl' in result && result.crawl && { crawl: result.crawl }),
        ...(render && { render }),
        ...(device && { device }),
        ...(external && { external }),
      }
    },
    lookup() {
      return Promise.resolve(null)
    },
  }
}
export const sampleSource = samples()
