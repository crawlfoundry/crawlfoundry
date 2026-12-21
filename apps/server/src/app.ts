import { cloudBinding, type cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { accountRoutes } from './routes/account.ts'
import { googleRoutes } from './routes/google.ts'
import { websiteSources, googleAccounts } from '@crawlfoundry/core'
import { logged } from '@crawlfoundry/core/log'
import { adapters, type ProviderOptions } from '@crawlfoundry/core/providers'
import { collector } from './collector.ts'
import { sourceRoutes } from './routes/sources.ts'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { exportBytes } from '@crawlfoundry/contracts/audit'
import type { Database } from '@crawlfoundry/database'
import { addresses, admitMarketSeries, digest, Fault, needsSetup } from '@crawlfoundry/core'
import { bearer, readerGuard, type Sessions } from './auth.ts'
import { codeFor, problem, requestContext, respond } from './transport.ts'
import { MapProfile } from '@crawlfoundry/contracts/documents'
import { auditInsightsRoutes } from './routes/audit-insights.ts'
import { auditStatsRoutes } from './routes/audit-stats.ts'
import { auditExportRoutes } from './routes/audit-export.ts'
import { auditCrawlLogRoutes } from './routes/audit-crawl-log.ts'
import { auditImageRoutes } from './routes/audit-image.ts'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { auditPerformanceRoutes } from './routes/audit-performance.ts'
import { auditRoutes } from './routes/audit.ts'
import { sessionRoutes, type DemoLogin } from './routes/session.ts'
import type { Services } from './services.ts'
import { documentRoutes } from './routes/documents.ts'
import { visibilityJobs } from './visibility.ts'
import { marketReaderRoutes } from './routes/market-reader.ts'
import { measurementReaderRoutes } from './routes/measurement-reader.ts'
import { organizationRoutes } from './routes/organizations.ts'
import { accessRequestRoutes } from './routes/access-requests.ts'
import { sharedReportRoutes } from './routes/shared-reports.ts'
import { keywordRoutes } from './routes/keywords.ts'
import { keywordDiscoveryRoutes } from './routes/keyword-discovery.ts'
import { rankingRoutes } from './routes/rankings.ts'
import { competitorRoutes } from './routes/competitors.ts'
import { domainProfileRoutes } from './routes/domain-profile.ts'
import { agentRoutes } from './routes/agents.ts'
import { githubGrantRoutes, type GithubGrants } from './github-grant.ts'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import { repositoryRoutes } from './routes/repository.ts'
import { repositoryReadRoutes } from './routes/repository-read.ts'
import { taskRoutes } from './routes/tasks.ts'
import { backlinkRoutes } from './routes/backlinks.ts'
import { keywordDiscoveryService, type DiscoveryDeps } from '@crawlfoundry/core'
import { connectRoutes } from './routes/connect-test.ts'
import type { ConnectTest, LiveConnect } from '@crawlfoundry/core'
import { settingsRoutes } from './routes/settings.ts'
import { mailRoutes } from './routes/mail.ts'
import { supportRoutes } from './routes/support.ts'
import { automationRoutes } from './routes/automation.ts'
import { mailKey } from '@crawlfoundry/core/mail'
import { supportRecipient } from '@crawlfoundry/core/support'
import {
  installationMeter,
  installationVisibility,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { hostedProvider, providerRoutes } from './routes/providers.ts'
import { events } from './events.ts'
import { mcp } from './mcp.ts'
import { oauthEndpoints } from './oauth.ts'
import { oauthApiRoutes } from './routes/oauth.ts'
import { webFiles } from './static.ts'
import { addressRoutes } from './routes/addresses.ts'
import { publicReportRoutes } from './routes/public-reports.ts'

export type ServerOptions = {
  db: Database
  auth: Sessions
  origin: string
  webRoot?: string
  mapProfile?: MapProfile
  assetRoot?: string
  demo?: DemoLogin
  simulatePayments?: boolean
  // A simulated supplier only admits scheduled domain analyses when explicitly allowed.
  simulateMarketSeries?: boolean
  connectTest?: ConnectTest
  cloudCard?: ReturnType<typeof cloudCard>
  connect?: LiveConnect
  connectDisabled?: boolean
  github?: { integration: RepositoryIntegration; grants: GithubGrants; checks?: boolean }
  providers?: ProviderOptions
  connectionKey?: Buffer
  // The operator's address for problem reports. Without it reporting is off.
  supportAddress?: string
  events?: { interval?: number; listen?: boolean }
  // The crawler's fetch service for audit image previews. Without it previews are unavailable.
  imagePreview?: FetchPage
  // Keyword discovery: suggestion source and recorded transports for tests.
  // Tasks run in the worker (apps/worker/src/discovery.ts).
  discovery?: {
    autocomplete?: ReturnType<DiscoveryDeps['autocomplete']>
    send?: DiscoveryDeps['send']
  }
}
export const release = '0.0.2'
// Populated at build time from the explicitly tested web predecessors.
declare const CF_COMPATIBLE_WEB: string
const compatible = typeof CF_COMPATIBLE_WEB === 'string' ? CF_COMPATIBLE_WEB : ''

async function webBuild(webRoot?: string): Promise<string | undefined> {
  if (!webRoot) return undefined
  let html: string
  try {
    html = await readFile(join(webRoot, 'index.html'), 'utf8')
  } catch {
    return undefined
  }
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].filter(([, attrs]) =>
    /(?:^|\s)type\s*=\s*(?:"module"|'module'|module(?=\s|\/|$))/i.test(attrs ?? ''),
  )
  if (scripts.length !== 1) return undefined
  const src = /(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/i.exec(scripts[0]?.[1] ?? '')
  const target = src?.[1] ?? src?.[2] ?? src?.[3]
  return target ? /^\/assets\/(index-[\w-]+\.js)$/.exec(target)?.[1] : undefined
}

async function installationSources(options: ServerOptions) {
  const { db, origin } = options
  const sourceKey = options.connectionKey ?? randomBytes(32)
  // Providers saved by the installation operator replace the file profile while set.
  const hub = providerHub(db, sourceKey, {
    marketSupplier: options.providers?.marketSupplier,
    keywordRates: options.providers?.keywordRates,
    autocomplete: options.providers?.suggestionsEnabled === true,
  })
  if ((db.serviceMode ?? 'selfhost') !== 'selfhost') {
    await hub.refresh()
    if (hub.profile().dataforseo) throw new Error('Connect requires a dedicated account')
  } else await hub.refresh().catch(logged('provider_settings.refresh_failed'))
  const google = googleAccounts(db, origin, sourceKey, options.providers ?? {})
  const sources = websiteSources(db, {
    origin,
    key: sourceKey,
    ...adapters(options.providers ?? {}),
    authorize: google.authorize,
    dailyAccess: google.dailyAccess,
  })
  return { sourceKey, hub, google, sources }
}

function mapPolicy(map: MapProfile) {
  return map.provider === 'openfreemap'
    ? "; connect-src 'self' https://tiles.openfreemap.org"
    : map.provider === 'google'
      ? ' https://maps.googleapis.com'
      : ''
}

function checkSimulations(options: ServerOptions, allowed: URL) {
  const { demo } = options
  if (options.simulatePayments && (!demo || allowed.hostname !== '127.0.0.1'))
    throw new Error('Sample payments require the disposable loopback demo')
  if (options.simulateMarketSeries && (!demo || allowed.hostname !== '127.0.0.1'))
    throw new Error('Simulated domain schedules require the disposable loopback demo')
}

function serverConnect(options: ServerOptions, allowed: URL) {
  const { connect, connectTest, providers, demo } = options
  const mode = options.db.serviceMode ?? 'selfhost'
  if (
    (options.cloudCard && !cloudBinding(options.cloudCard, options.db, allowed.origin)) ||
    (options.connectDisabled
      ? connect || !mode.startsWith('connect-')
      : connect
        ? mode !== 'connect-' + connect.side
        : mode.startsWith('connect-')) ||
    (mode !== 'selfhost' &&
      (connectTest || demo || providers?.marketSupplier || providers?.keywordRates)) ||
    (mode === 'cloud' && (allowed.protocol !== 'https:' || providers?.marketLibrary))
  )
    throw new Error('Invalid market configuration for this installation')
  if (
    (connectTest &&
      (!connectTest.simulated ||
        !demo ||
        providers ||
        allowed.hostname !== '127.0.0.1' ||
        allowed.protocol !== 'http:')) ||
    providers?.keywordRates?.connectTest
  )
    throw new Error('Connect requires a separate disposable loopback test profile')
  if (
    connect &&
    (connect.simulated ||
      connectTest ||
      demo ||
      providers?.marketSupplier ||
      providers?.keywordRates ||
      allowed.protocol !== 'https:')
  )
    throw new Error('Invalid live Connect installation')
  return connect ?? connectTest
}

export async function createApp(options: ServerOptions) {
  const { db, auth, origin, webRoot, demo } = options
  const map = MapProfile.parse(options.mapProfile ?? { provider: 'off' })
  const mapSources = mapPolicy(map)
  const build = await webBuild(webRoot)
  const allowed = new URL(origin)
  const connect = serverConnect(options, allowed)
  const hosted = (db.serviceMode ?? 'selfhost') !== 'selfhost'
  if (allowed.origin !== origin) throw new Error('Expected an exact public origin')
  const guard = readerGuard(db)
  const services: Services = {
    db,
    actor: async (req) => {
      if (req.headers.has('authorization')) return guard(bearer(req, 'api', origin))
      const actor = await auth.actor(req.headers)
      const session = req.headers.get('X-Crawl-Session')
      const access = req.headers.get('X-Crawl-Access')
      if (session === null && access === null) return actor
      if (actor.kind !== 'session' || session !== digest(actor.sessionId)) throw new Fault('forbidden')
      return access === null ? actor : { ...actor, expectedAccess: access }
    },
  }
  const { sourceKey, hub, google, sources } = await installationSources(options)
  const updates = await events(services, options.events)
  let settling: Promise<void> | undefined
  const connectTimer =
    connect?.side === 'cloud'
      ? setInterval(() => {
          settling ??= connect
            .cleanup(db)
            .catch(logged('connect.cleanup_failed'))
            .finally(() => {
              settling = undefined
            })
        }, 60000)
      : undefined
  const protocol = mcp(services, origin, release, guard)
  const app = new Hono()
  app.use('*', requestContext)
  app.onError((error, c) => {
    if (c.req.path === '/mcp' && codeFor(error) === 'unauthorized') {
      const resourceMetadata = `${origin}/.well-known/oauth-protected-resource/mcp`
      const header = c.req.header('Authorization')
      c.header(
        'WWW-Authenticate',
        header
          ? `Bearer realm="crawl-foundry", resource_metadata="${resourceMetadata}", error="invalid_token"`
          : `Bearer realm="crawl-foundry", resource_metadata="${resourceMetadata}"`,
      )
    }
    return problem(c, error)
  })
  app.notFound((c) => problem(c, new Fault('not_found')))
  // A session renewed while answering this request extends the browser cookie too.
  app.use('*', async (c, next) => {
    await next()
    for (const cookie of auth.renewed(c.req.raw.headers))
      c.header('Set-Cookie', cookie, { append: true })
  })
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Crawl-Release', release)
    if (compatible) c.header('X-Crawl-Compatible', compatible)
    if (build) c.header('X-Crawl-Build', build)
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:" +
        mapSources,
    )
    if (c.req.header('Host') !== allowed.host) throw new Fault('forbidden')
    await next()
  })
  if (options.providers?.tracking)
    app.route(
      '/api/website-analytics',
      collector(options.providers, sources, sourceKey, allowed.protocol === 'http:'),
    )
  app.use('*', async (c, next) => {
    const from = c.req.header('Origin')
    if (from !== undefined && from !== origin) throw new Fault('forbidden')
    if (c.req.method === 'POST') {
      if (hosted && /^\/api\/v1\/operator\/providers(?:\/(?:remove|test))?$/.test(c.req.path))
        hostedProvider(c.req.raw)
      const publicOAuthPost =
        c.req.path === '/oauth/register' ||
        c.req.path === '/oauth/token' ||
        c.req.path === '/oauth/revoke'
      if (from !== origin && c.req.path !== '/mcp' && !publicOAuthPost && !c.req.header('Authorization'))
        throw new Fault('forbidden')
      const contentType = c.req.header('content-type')?.split(';')[0]?.trim()
      const allowForm = c.req.path === '/oauth/token' || c.req.path === '/oauth/revoke'
      if (
        c.req.path !== '/api/v1/logout' &&
        contentType !== 'application/json' &&
        !(allowForm && contentType === 'application/x-www-form-urlencoded')
      )
        throw new Fault('invalid_request')
    }
    await next()
  })
  const bounded = (maxSize: number) =>
    bodyLimit({ maxSize, onError: (c) => problem(c, new Fault('too_large')) })
  const normal = bounded(65536),
    documents = bounded(2097152),
    records = bounded(1048576),
    large = bounded(exportBytes)
  const limitBody: MiddlewareHandler = async (c, next) => {
    if (
      c.req.method === 'POST' &&
      /^\/api\/v1\/workspaces\/[a-f0-9-]{36}\/(?:imports|documents\/save|keywords\/(?:readings|import)|backlinks\/search-import)$/.test(
        c.req.path,
      )
    ) {
      const principal = await services.actor(c.req.raw)
      if (principal.kind !== 'session' || !principal.expectedAccess) throw new Fault('forbidden')
      if (c.req.path.endsWith('/documents/save')) return documents(c, next)
      return c.req.path.endsWith('/imports') ? large(c, next) : records(c, next)
    }
    return normal(c, next)
  }
  app.use('*', limitBody)
  if (connect) app.route('/', connectRoutes(services, connect))
  checkSimulations(options, allowed)
  app.route(
    '/',
    organizationRoutes(
      services,
      auth,
      sourceKey,
      options.simulatePayments ? randomBytes(32) : undefined,
    ),
  )
  app.route('/', accessRequestRoutes(services))
  app.route('/', sharedReportRoutes(services))
  app.route('/', publicReportRoutes(services, origin))
  app.route('/', addressRoutes(services))
  app.route('/', accountRoutes(services, Boolean(demo)))
  app.route('/', auditRoutes(services))
  app.route('/', auditInsightsRoutes(services))
  app.route('/', auditStatsRoutes(services))
  app.route('/', auditExportRoutes(services))
  app.route('/', auditCrawlLogRoutes(services))
  app.route('/', auditImageRoutes(services, options.imagePreview))
  app.route('/', auditPerformanceRoutes(services))
  app.route('/', settingsRoutes(services, origin))
  const rates =
    options.cloudCard ??
    (connect?.side === 'local'
      ? connect.rates
      : { profile: () => hub.keywordProfile(), rates: hub.rates })
  app.route(
    '/',
    keywordRoutes(
      services,
      options.providers?.suggestionsEnabled === true ? options.providers.suggestionSet : undefined,
      rates,
      options.providers?.suggestionDirect,
    ),
  )
  const visibility = visibilityJobs(db, options.providers?.visibility, undefined, sourceKey)
  const meter = installationMeter(db)
  const ai = hub.profile()
  if (Object.keys(ai.ai).length || ai.dataforseo?.settings.aiSearch)
    visibility.configure(installationVisibility(ai), meter)
  hub.subscribe((next) => visibility.configure(installationVisibility(next), meter))
  const discovery = keywordDiscoveryService(db, {
    profile: () => hub.profile(),
    autocomplete: () =>
      options.discovery?.autocomplete ??
      hub.profile().autocomplete ??
      (options.providers?.suggestionsEnabled === true && options.providers.suggestionDirect
        ? { direct: options.providers.suggestionDirect }
        : undefined),
    meter,
    // Discovery buys only on self-hosted installations until it has a wallet.
    channel: (scope) =>
      db.serviceMode === 'cloud'
        ? 'cloud'
        : (hub.rates(scope)?.channel ?? hub.keywordProfile()?.channel ?? 'selfhost'),
    send: options.discovery?.send,
  })
  app.route('/', keywordDiscoveryRoutes(services, discovery))
  app.route('/', rankingRoutes(services, rates))
  // The analysis reads the rankings measurement of the same keyword profile as rankings.
  app.route('/', competitorRoutes(services, hub.supplier, rates))
  app.route('/', backlinkRoutes(services, hub.supplier))
  app.route('/', domainProfileRoutes(services, hub.supplier))
  // Same channel as keyword discovery, for the installation account.
  app.route('/', agentRoutes(services, hub))
  app.route('/', taskRoutes(services, origin, options.github?.checks === true))
  if (options.github) {
    const { integration, grants } = options.github
    app.route('/', repositoryRoutes(services, integration))
    app.route('/', githubGrantRoutes(services, integration, grants))
    app.route('/', repositoryReadRoutes(services))
  }
  app.route(
    '/',
    documentRoutes(services, visibility, options.providers?.marketLibrary, hub.supplier, hub.rates),
  )
  app.route('/', marketReaderRoutes(services))
  app.route('/', measurementReaderRoutes(services))
  app.route('/', sourceRoutes(services, sources))
  app.route('/', googleRoutes(services, google))
  app.route('/', mailRoutes(services, mailKey(sourceKey)))
  app.route('/', supportRoutes(services, origin, supportRecipient(options.supportAddress), release))
  app.route('/', providerRoutes(services, providerSettingsService(db, sourceKey, hub), hosted))
  app.route(
    '/',
    automationRoutes(
      services,
      (s) => (connect?.side === 'local' ? connect.rates : hub.lookupRates(s)),
      visibility.schedulePrices,
    ),
  )
  app.get('/api/v1/google/callback', async (c) => {
    try {
      const args = new URL(c.req.url).searchParams
      if (
        c.req.method !== 'GET' ||
        c.req.header('Authorization') ||
        args.getAll('state').length !== 1 ||
        args.getAll('code').length + args.getAll('error').length !== 1 ||
        (args.has('iss') &&
          (args.getAll('iss').length !== 1 || args.get('iss') !== 'https://accounts.google.com'))
      )
        throw new Fault('invalid_request')
      const person = await auth.actor(c.req.raw.headers)
      const outcome = await google.finish(person, args.get('state') ?? '', args.get('code'))
      const view = outcome.provider === 'gsc' ? 'search' : 'visitors'
      const target = await addresses.workspacePath(
        db,
        person,
        outcome.site,
        '/overview/' + view + '?' + new URLSearchParams({ google: outcome.status }).toString(),
      )
      return c.redirect(target, 303)
    } catch (error) {
      if (c.req.header('sec-fetch-mode') === 'navigate') return c.redirect('/?google=failed', 303)
      throw error
    }
  })
  app.route('/', sessionRoutes(auth, demo, release, services))
  app.get('/api/v1/map-profile', async (c) => {
    await auth.actor(c.req.raw.headers)
    return respond(c, MapProfile, map, 200)
  })
  app.route('/', oauthEndpoints(services, origin))
  app.route('/', oauthApiRoutes(services))
  app.get('/api/v1/events', (c) => updates.stream(c))
  app.post('/mcp', async (c) => {
    let raw: unknown
    try {
      raw = await c.req.json<unknown>()
    } catch {
      throw new Fault('invalid_request')
    }
    return protocol.post(c.req.raw, raw)
  })
  app.all('/mcp', (c) => {
    c.header('Allow', 'POST')
    return c.body(null, 405)
  })
  // The app is private. Public report links must never be crawled either.
  app.get('/robots.txt', (c) => c.text('User-agent: *\nDisallow: /\n'))
  app.get('/health', async (c) => {
    await needsSetup(db)
    return c.body(null, 204)
  })
  if (webRoot) {
    const web = webFiles(webRoot, options.assetRoot)
    app.get('/assets/*', web.asset)
    // Registered last: every other GET outside the reserved paths opens the app.
    app.get('*', web.shell)
  }
  // Only this process holds the local encryption key and provider configuration.
  // The worker delivers opaque due IDs, never a user's credentials.
  const halt = new AbortController()
  let auditSlot: Promise<void> | undefined
  const auditTimer = options.connectionKey
    ? setInterval(() => {
        auditSlot ??= sources
          .runPublicSchedule(halt.signal)
          .catch(logged('schedule.audit_failed'))
          .finally(() => {
            auditSlot = undefined
          })
      }, 3000)
    : undefined
  let running: Promise<void> | undefined
  const dailyTimer =
    options.connectionKey &&
    options.providers &&
    (options.providers.tracking || options.providers.external)
      ? setInterval(() => {
          running ??= sources
            .runDaily(halt.signal)
            .catch(logged('schedule.reports_failed'))
            .finally(() => {
              running = undefined
            })
        }, 5000)
      : undefined
  // Settings saved in another process apply here within seconds.
  let reloading: Promise<unknown> | undefined
  const providerTimer = setInterval(() => {
    reloading ??= hub
      .refresh()
      .catch(logged('provider_settings.refresh_failed'))
      .finally(() => {
        reloading = undefined
      })
  }, 10000)
  async function suppliers() {
    if (!hub.installation()) {
      const supplier = options.providers?.marketSupplier
      return supplier?.domainSnapshot && (!supplier.simulated || options.simulateMarketSeries === true)
        ? [supplier]
        : []
    }
    return (await hub.scopes()).flatMap((scope) => {
      const found = hub.supplier(scope)
      return found?.domainSnapshot ? [found] : []
    })
  }
  async function admitSeries() {
    for (const c of await suppliers()) {
      for (let i = 0; i < 20 && !halt.signal.aborted; i++) {
        if (!(await admitMarketSeries(db, c))) break
      }
    }
  }
  let checkSeries: Promise<void> | undefined
  const seriesTimer = setInterval(() => {
    checkSeries ??= admitSeries()
      .catch(logged('schedule.series_failed'))
      .finally(() => {
        checkSeries = undefined
      })
  }, 5000)
  return {
    app,
    async close() {
      halt.abort()
      clearInterval(auditTimer)
      clearInterval(connectTimer)
      clearInterval(dailyTimer)
      clearInterval(seriesTimer)
      clearInterval(providerTimer)
      await Promise.all([
        reloading,
        checkSeries,
        updates.close(),
        protocol.close(),
        running,
        auditSlot,
        settling,
        visibility.close(),
      ])
    },
  }
}
