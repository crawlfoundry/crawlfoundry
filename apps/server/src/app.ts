import { cloudBinding, cloudMarket, rateScope, type cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { accountRoutes } from './routes/account.ts'
import { closureRoutes } from './routes/closures.ts'
import { googleRoutes } from './routes/google.ts'
import { indexMonitorRoutes } from './routes/index-monitor.ts'
import { indexSchedule } from './index-schedule.ts'
import { websiteSources, googleAccounts, googleFinder, indexMonitors } from '@crawlfoundry/core'
import { logged } from '@crawlfoundry/core/log'
import { adapters, type ProviderOptions } from '@crawlfoundry/core/providers'
import { collector } from './collector.ts'
import { sourceRoutes } from './routes/sources.ts'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { exportBytes } from '@crawlfoundry/contracts/audit'
import { connectAgentBytes } from '@crawlfoundry/contracts/connect'
import type { Database } from '@crawlfoundry/database'
import {
  addresses,
  admitMarketSeries,
  digest,
  Fault,
  needsSetup,
  signupService,
} from '@crawlfoundry/core'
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
import { signupRoutes } from './routes/signup.ts'
import { welcomeRoutes } from './routes/welcome.ts'
import { visitorAddress } from './visitor.ts'
import { humanCheck } from './human.ts'
import { documentRoutes } from './routes/documents.ts'
import { visibilityJobs } from './visibility.ts'
import { marketReaderRoutes } from './routes/market-reader.ts'
import { measurementReaderRoutes } from './routes/measurement-reader.ts'
import { organizationRoutes } from './routes/organizations.ts'
import { accessRequestRoutes } from './routes/access-requests.ts'
import { sharedReportRoutes } from './routes/shared-reports.ts'
import { keywordRoutes } from './routes/keywords.ts'
import { placeRoutes } from './routes/places.ts'
import { businessRoutes } from './routes/businesses.ts'
import { localVolumeRoutes } from './routes/local-volume.ts'
import { keywordDiscoveryRoutes } from './routes/keyword-discovery.ts'
import { rankingRoutes } from './routes/rankings.ts'
import { competitorRoutes } from './routes/competitors.ts'
import { domainProfileRoutes } from './routes/domain-profile.ts'
import { agentRoutes } from './routes/agents.ts'
import { computerPairPath, computerRoutes } from './routes/computer.ts'
import type { ComputerOptions } from '@crawlfoundry/core/computers'
import { githubGrantRoutes } from './github-grant.ts'
import { githubConnectRoutes } from './github-connect-routes.ts'
import type { GithubRuntime } from './github-runtime.ts'
import { departureDriver } from './closure-driver.ts'
import { githubDriver } from './github-driver.ts'
import { modelService, type ModelOptions } from './model-driver.ts'
import { repositoryRoutes } from './routes/repository.ts'
import { repositoryReadRoutes } from './routes/repository-read.ts'
import { taskRoutes } from './routes/tasks.ts'
import { companyRoutes } from './routes/company.ts'
import { backlinkRoutes } from './routes/backlinks.ts'
import { domainCheckRoutes } from './routes/domain-checks.ts'
import { keywordDiscoveryService, type DiscoveryDeps } from '@crawlfoundry/core'
import { connectRoutes } from './routes/connect-test.ts'
import { headerBalanceService } from '@crawlfoundry/core'
import type { ConnectTest, LiveConnect } from '@crawlfoundry/core'
import { settingsRoutes } from './routes/settings.ts'
import { mailRoutes } from './routes/mail.ts'
import { operatorUserRoutes } from './routes/operator-users.ts'
import { supportRoutes } from './routes/support.ts'
import { automationRoutes } from './routes/automation.ts'
import { companyBriefs } from '@crawlfoundry/core/company-brief'
import { invoiceService } from '@crawlfoundry/core/customer-invoices'
import { mailKey } from '@crawlfoundry/core/mail'
import {
  paymentKey,
  paymentProviders,
  paymentService,
  type PaymentProviders,
  type PolarSimulator,
} from '@crawlfoundry/core/payments'
import { paymentRoutes } from './routes/payments.ts'
import { invoiceRoutes } from './routes/invoices.ts'
import { paymentHooks } from './payment-hooks.ts'
import { paymentDemo } from './payment-demo.ts'
import { supportRecipient } from '@crawlfoundry/core/support'
import {
  installationMeter,
  installationVisibility,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import { hostedProvider, providerRoutes } from './routes/providers.ts'
import { connectCloudService, sellsConnect } from '@crawlfoundry/core/connect-cloud'
import { connectService } from '@crawlfoundry/core/connect-installation'
import { connectCloudRoutes, connectInstallationRoutes } from './routes/connect.ts'
import { events } from './events.ts'
import { mcp } from './mcp.ts'
import { oauthEndpoints } from './oauth.ts'
import { oauthApiRoutes } from './routes/oauth.ts'
import { webFiles } from './static.ts'
import { addressRoutes } from './routes/addresses.ts'
import { publicReportRoutes } from './routes/public-reports.ts'

export type ServerOptions = {
  // Own computers. By default from CF_COMPUTER_PACKAGE and CF_COMPUTER_SUBSCRIPTION,
  // without a package the browser part answers not_found.
  computer?: ComputerOptions
  db: Database
  auth: Sessions
  origin: string
  webRoot?: string
  mapProfile?: MapProfile
  assetRoot?: string
  demo?: DemoLogin
  simulatePayments?: boolean
  // Payment providers in memory, for tests and the disposable demo.
  payments?: { providers: PaymentProviders; page?: PolarSimulator }
  // A simulated supplier only admits scheduled domain analyses when explicitly allowed.
  simulateMarketSeries?: boolean
  connectTest?: ConnectTest
  cloudCard?: ReturnType<typeof cloudCard>
  connect?: LiveConnect
  connectDisabled?: boolean
  // Lasting link of a self-hosted installation. Tests replace the relay.
  connectLink?: Parameters<typeof connectService>[4]
  github?: Pick<GithubRuntime, 'integration' | 'grants' | 'connect'> & {
    reader?: GithubRuntime['reader']
    checks?: boolean
    // Carries approved changes on in the background.
    drive?: boolean
  }
  providers?: ProviderOptions
  connectionKey?: Buffer
  // The way to the public model list of OpenRouter. Without it nothing is asked
  // and nothing is tested. `chat` replaces the paid calls, for tests only.
  models?: ModelOptions
  // Our own proxy sits in front and names the visitor's address (CF_PROXY_ADDRESS=1).
  proxyAddress?: boolean
  // Recognizes an address that already had the welcome gift. Survives a restore.
  welcomeKey?: Buffer
  // The operator's address for problem reports. Without it reporting is off.
  supportAddress?: string
  events?: { interval?: number; listen?: boolean }
  // The crawler's fetch service for audit image previews. Without it they are unavailable.
  imagePreview?: FetchPage
  // Keyword discovery: suggestion source and recorded transports for tests.
  // Tasks run in the worker (apps/worker/src/discovery.ts).
  discovery?: {
    autocomplete?: ReturnType<DiscoveryDeps['autocomplete']>
    send?: DiscoveryDeps['send']
    // Whether a worker of this installation answers questions to AI models. The
    // market service holds no model key, so an offer there would never be served.
    models?: boolean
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
    ...(options.cloudCard && {
      hosted: { scope: rateScope(options.cloudCard), supplier: cloudMarket(options.cloudCard) },
    }),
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
  return { sourceKey, hub, google, sources, send: options.providers?.externalSend }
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
  if (options.payments && allowed.hostname !== '127.0.0.1')
    throw new Error('Simulated payment providers require a loopback installation')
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
    ...(options.github?.reader && { repository: options.github.reader }),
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
  const { sourceKey, hub, google, sources, send } = await installationSources(options)
  // Refuses a database without an installation epoch, so it comes before anything that keeps running.
  const installation = connectService(db, sourceKey, origin, hub.refresh, options.connectLink)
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
      // Only the page itself makes blob addresses. It shows a stored invoice in such a frame.
      "default-src 'self'; frame-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'" +
        // The prepared app is confirmed by posting its description to GitHub.
        (options.github?.connect ? ' https://github.com' : '') +
        "; img-src 'self' data:" +
        mapSources,
    )
    if (c.req.header('Host') !== allowed.host) throw new Fault('forbidden')
    await next()
  })
  const payments = paymentService(db, {
    origin,
    key: paymentKey(mailKey(sourceKey)),
    providers: options.payments?.providers ?? paymentProviders(),
  })
  if (options.payments?.page) app.route('/api/payments/demo', paymentDemo(options.payments.page))
  app.route('/api/payments', paymentHooks(payments))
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
      // Pairing carries a one-time code instead of a credential of a browser.
      const pairing = from === undefined && c.req.path === computerPairPath
      if (
        from !== origin &&
        c.req.path !== '/mcp' &&
        !publicOAuthPost &&
        !pairing &&
        !c.req.header('Authorization')
      )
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
    conversation = bounded(connectAgentBytes),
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
    // A conversation of the simulated relay. A live relay keeps the small limit.
    if (connect?.side === 'cloud' && connect.agents && c.req.path === '/api/v1/connect-test')
      return conversation(c, next)
    return normal(c, next)
  }
  app.use('*', limitBody)
  if (connect) app.route('/', connectRoutes(services, connect))
  checkSimulations(options, allowed)
  const signup = signupService(db, sourceKey, origin, options.proxyAddress)
  app.route(
    '/',
    organizationRoutes(
      services,
      auth,
      sourceKey,
      headerBalanceService(db, sourceKey, hub, {
        connect,
        send: options.discovery?.send?.dataforseo,
        live: !demo,
      }),
      options.simulatePayments ? randomBytes(32) : undefined,
      origin,
      signup.invitationWay,
    ),
  )
  app.route('/', paymentRoutes(services, payments))
  app.route('/', invoiceRoutes(services, invoiceService(db)))
  app.route('/', accessRequestRoutes(services))
  app.route('/', sharedReportRoutes(services))
  app.route('/', publicReportRoutes(services, origin))
  app.route('/', addressRoutes(services))
  app.route('/', welcomeRoutes(services, db, sourceKey, options))
  app.route('/', accountRoutes(services, Boolean(demo), origin))
  app.route('/', closureRoutes(services, sourceKey, Boolean(demo)))
  app.route('/', auditRoutes(services, hub.supplier))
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
    placeRoutes(services, () => !!hub.checkAccount()),
  )
  app.route('/', businessRoutes(services))
  app.route('/', localVolumeRoutes(services, hub.supplier))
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
  const answers = installationVisibility(hub.profile(), options.providers)
  if (Object.keys(answers).length) visibility.configure(answers, meter)
  hub.subscribe((next) => visibility.configure(installationVisibility(next, options.providers), meter))
  const discovery = keywordDiscoveryService(db, {
    profile: () => (options.discovery?.models ? hub.profile() : { ...hub.profile(), ai: {} }),
    autocomplete: () =>
      options.discovery?.autocomplete ??
      hub.suggestions(
        options.providers?.suggestionsEnabled === true && options.providers.suggestionDirect
          ? { direct: options.providers.suggestionDirect }
          : undefined,
      ),
    meter,
    hosted: hub.hosted,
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
  app.route('/', domainCheckRoutes(services, hub.checkAccount))
  app.route('/', domainProfileRoutes(services, hub.supplier))
  // Same channel as keyword discovery, for the installation account.
  const models = modelService(db, hub, options.models)
  app.route('/', agentRoutes(services, hub, models.tests))
  // The text about the company fills itself: once per website and audit, for at most
  // automaticBriefCents and only with a tested account and an own allowance.
  const briefs = companyBriefs(db, { hub, send, automatic: true })
  app.route('/', companyRoutes(services, briefs))
  app.route('/', computerRoutes(services, origin, options.computer))
  app.route('/', taskRoutes(services, origin, options.github?.checks === true))
  const github = options.github
  app.route('/', repositoryRoutes(services, github?.integration, github?.connect))
  if (github) {
    if (github.grants) app.route('/', githubGrantRoutes(services, github.integration, github.grants))
    if (github.connect) app.route('/', githubConnectRoutes(services, github.connect, origin))
    app.route('/', repositoryReadRoutes(services))
  }
  const departures = departureDriver(db, github)
  const driver = githubDriver(db, github)
  app.route(
    '/',
    documentRoutes(
      services,
      visibility,
      options.providers?.marketLibrary,
      hub.supplier,
      hub.rates,
      options.cloudCard,
    ),
  )
  app.route('/', marketReaderRoutes(services))
  app.route('/', measurementReaderRoutes(services))
  app.route('/', sourceRoutes(services, sources))
  app.route('/', googleRoutes(services, google, googleFinder(db, google, sources)))
  const watch = indexMonitors(db, google, options.providers)
  app.route('/', indexMonitorRoutes(services, watch))
  app.route('/', mailRoutes(services, mailKey(sourceKey)))
  app.route('/', operatorUserRoutes(services, origin))
  app.route('/', supportRoutes(services, origin, supportRecipient(options.supportAddress), release))
  app.route('/', providerRoutes(services, providerSettingsService(db, sourceKey, hub), hosted))
  // Refuses everyone where nothing is sold.
  app.route('/', connectCloudRoutes(services, connectCloudService(db)))
  app.route('/', connectInstallationRoutes(services, installation))
  app.route(
    '/',
    automationRoutes(
      services,
      (s) => options.cloudCard ?? (connect?.side === 'local' ? connect.rates : hub.lookupRates(s)),
      visibility.schedulePrices,
      hub.lookupMarket,
      visibility.scheduleTerms,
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
  const visitor = visitorAddress(options.proxyAddress === true)
  app.route('/', sessionRoutes(auth, demo, release, services, { signup, visitor }, sellsConnect(db)))
  app.route('/', signupRoutes(auth, services, { signup, visitor, ...humanCheck(sourceKey, signup) }))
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
            .then(() => sources.runImpact(halt.signal, options.providers?.now?.()))
            .then(() => undefined, logged('schedule.impact_failed'))
            .finally(() => {
              running = undefined
            })
        }, 5000)
      : undefined
  const indexLanes = indexSchedule(watch, options, halt.signal, logged('schedule.index_failed'))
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
        driver.close(),
        departures.close(),
        models.close(),
        running,
        indexLanes.close(),
        auditSlot,
        settling,
        visibility.close(),
      ])
    },
  }
}
