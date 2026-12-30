import { cloudBinding, cloudMarket, rateScope, type cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { accountRoutes } from './routes/account.ts'
import { closureRoutes } from './routes/closures.ts'
import { trashRoutes } from './routes/trash.ts'
import { googleRoutes } from './routes/google.ts'
import { indexMonitorRoutes } from './routes/index-monitor.ts'
import { indexSchedule, webmasterSchedule } from './index-schedule.ts'
import {
  googleAccounts,
  googleFinder,
  indexMonitors,
  offerMeasurement,
  websiteSources,
} from '@crawlfoundry/core'
import { bingService, chromeSpeedService, indexPingService, offerWebmasters } from '@crawlfoundry/core'
import { logged } from '@crawlfoundry/core/log'
import { offerProjects } from '@crawlfoundry/core/repository-change'
import { adapters, type ProviderOptions } from '@crawlfoundry/core/providers'
import { collector } from './collector.ts'
import { sourceRoutes } from './routes/sources.ts'
import { agentRequestBytes } from '@crawlfoundry/contracts/agent/common'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { exportBytes } from '@crawlfoundry/contracts/audit'
import { connectAgentBytes } from '@crawlfoundry/contracts/connect'
import { searchRows, type Database } from '@crawlfoundry/database'
import {
  addresses,
  admitMarketSeries,
  areaScheduleService,
  digest,
  Fault,
  requireOperator,
  keywordOrderService,
  purchaseService,
  type RateLookup,
  marketSeriesService,
  offerExamples,
  offerSchedules,
  guidedSetup,
  needsSetup,
  signupService,
} from '@crawlfoundry/core'
import { bearer, readerGuard, resolveMcpActor, type Sessions } from './auth.ts'
import { openCaller } from './execute.ts'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { downloadRoutes } from './downloads.ts'
import { capabilityRoutes } from './rest.ts'
import { codeFor, problem, requestContext, respond, sessionOnly } from './transport.ts'
import { MapProfile } from '@crawlfoundry/contracts/documents'
import { auditInsightsRoutes } from './routes/audit-insights.ts'
import { auditStatsRoutes } from './routes/audit-stats.ts'
import { auditExportRoutes } from './routes/audit-export.ts'
import { auditCrawlLogRoutes } from './routes/audit-crawl-log.ts'
import { auditImageRoutes } from './routes/audit-image.ts'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { auditPerformanceRoutes } from './routes/audit-performance.ts'
import { bingCallback } from './bing-callback.ts'
import { bingRoutes } from './routes/bing.ts'
import { chromeSpeedRoutes } from './routes/chrome-speed.ts'
import { indexNowRoutes } from './routes/index-now.ts'
import { auditRoutes } from './routes/audit.ts'
import { guidedSetupRoutes } from './routes/guided-setup.ts'
import { sessionRoutes, type DemoLogin } from './routes/session.ts'
import type { Services } from './services.ts'
import { signupRoutes } from './routes/signup.ts'
import { welcomeRoutes } from './routes/welcome.ts'
import { visitorAddress } from './visitor.ts'
import { humanCheck } from './human.ts'
import { documentRoutes } from './routes/documents.ts'
import { visibilityJobs } from './visibility.ts'
import { marketReaderRoutes } from './routes/market-reader.ts'
import { contentRoutes } from './routes/content.ts'
import { measurementReaderRoutes } from './routes/measurement-reader.ts'
import { visitorGoalRoutes } from './routes/visitor-goals.ts'
import { organizationRoutes } from './routes/organizations.ts'
import { accessRequestRoutes } from './routes/access-requests.ts'
import { sharedReportRoutes } from './routes/shared-reports.ts'
import { keywordRoutes } from './routes/keywords.ts'
import { placeRoutes } from './routes/places.ts'
import { businessRoutes } from './routes/businesses.ts'
import { localVolumeRoutes } from './routes/local-volume.ts'
import { resultPageRoutes } from './routes/result-pages.ts'
import { keywordDiscoveryRoutes } from './routes/keyword-discovery.ts'
import { evaluationRoutes } from './routes/evaluations.ts'
import { evaluationService } from '@crawlfoundry/core/evaluations'
import { reviewAnswers } from '@crawlfoundry/core/review-answers'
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
import { connectCatalog } from '@crawlfoundry/core/agent-loop'
import { offerAgentCatalog } from '@crawlfoundry/core/agents'
import { modelService, type ModelOptions } from './model-driver.ts'
import { repositoryRoutes } from './routes/repository.ts'
import { repositoryReadRoutes } from './routes/repository-read.ts'
import { taskRoutes } from './routes/tasks.ts'
import { companyRoutes } from './routes/company.ts'
import { backlinkRoutes } from './routes/backlinks.ts'
import { domainCheckRoutes } from './routes/domain-checks.ts'
import {
  keywordDiscoveryService,
  offerResearch,
  offerVisibility,
  type DiscoveryDeps,
} from '@crawlfoundry/core'
import { connectRoutes } from './routes/connect-test.ts'
import { headerBalanceService } from '@crawlfoundry/core'
import type { ConnectTest, LiveConnect } from '@crawlfoundry/core'
import { settingsRoutes } from './routes/settings.ts'
import { mailRoutes } from './routes/mail.ts'
import { operatorUserRoutes } from './routes/operator-users.ts'
import { supportRoutes } from './routes/support.ts'
import { automationRoutes } from './routes/automation.ts'
import { analysisService, processKnowledge } from '@crawlfoundry/core/website-knowledge'
import { companyBriefs } from '@crawlfoundry/core/company-brief'
import { invoiceService } from '@crawlfoundry/core/customer-invoices'
import { mailKey, type SmtpOptions } from '@crawlfoundry/core/mail'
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
import { dataSourceRoutes } from './routes/data-sources.ts'
import { supplierDomainRoutes } from './routes/supplier-domains.ts'
import { supplierLinkRoutes } from './routes/supplier-links.ts'
import { connectCloudService, sellsConnect } from '@crawlfoundry/core/connect-cloud'
import { connectService } from '@crawlfoundry/core/connect-installation'
import { connectCloudRoutes, connectInstallationRoutes } from './routes/connect.ts'
import { loadDisplays } from './displays.ts'
import { events } from './events.ts'
import { mcp } from './mcp.ts'
import { connectionRoutes } from './routes/connections.ts'
import { purchaseRoutes } from './routes/purchases.ts'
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
  // Payment providers in memory, for tests and the disposable demo. `origin` stands for the
  // public address their messages go to, which such an installation lacks.
  payments?: { providers: PaymentProviders; page?: PolarSimulator; origin?: string }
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
  mail?: SmtpOptions | undefined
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
export const release = '0.0.6'
const mcpPath = /^\/mcp(?:\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/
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
  // Cloud Google uses the operator's stored OAuth client. It grants no generic network access.
  const cloudGoogle =
    db.serviceMode === 'cloud' &&
    !!options.connectionKey &&
    !!(options.providers?.cloudGoogle || options.providers?.linkedUmami?.length)
  const hub = providerHub(db, sourceKey, {
    origin,
    cloudGoogle,
    google: options.providers?.google,
    localGoogle: options.providers?.localGoogle,
    external: options.providers?.external === true,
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
  const providers = {
    ...options.providers,
    cloudGoogle,
    get google() {
      return hub.profile().google
    },
  }
  const google = googleAccounts(db, origin, sourceKey, providers, searchRows)
  const runtime = adapters(providers, google.network)
  hub.subscribe(({ google }) => {
    if (!hub.googleEnabled) return
    const index = runtime.providers.indexOf('gsc')
    if (google && index < 0) runtime.providers.push('gsc', 'ga4')
    if (!google && index >= 0) runtime.providers.splice(index, 2)
  })
  const installation = connectService(db, sourceKey, origin, hub.refresh, options.connectLink)
  const dailyReports = Boolean(
    options.connectionKey &&
    (installation.tracking || providers.tracking || hub.googleEnabled || providers.linkedUmami?.length),
  )
  const sources = websiteSources(db, {
    origin,
    key: sourceKey,
    ...(installation.tracking && { tracking: installation.tracking }),
    ...runtime,
    authorize: google.authorize,
    dailyAccess: google.dailyAccess,
  })
  return {
    sourceKey,
    hub,
    google,
    sources,
    installation,
    dailyReports,
    send: providers.externalSend,
    liveProviders: providers,
  }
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
  const { sourceKey, hub, google, sources, installation, dailyReports, send, liveProviders } =
    await installationSources(options)
  services.agentCatalog = (grant) =>
    connect?.side === 'local' && grant === connect.id
      ? connectCatalog(connect)(grant)
      : installation.agentModels(grant)
  const updates = await events(services, options.events)
  const halt = new AbortController()
  const applyPause = installation.applyTrackingPause
  if (applyPause) services.applyTrackingPause = () => applyPause().catch(logged('connect.pause_pending'))
  let settling: Promise<void> | undefined
  const maintenance =
    connect?.side === 'cloud' ? () => connect.cleanup(db) : installation.maintainTracking
  const connectTimer = maintenance
    ? setInterval(() => {
        settling ??= maintenance(halt.signal)
          .catch(logged('connect.cleanup_failed'))
          .finally(() => {
            settling = undefined
          })
      }, 60000)
    : undefined
  const rates =
    options.cloudCard ??
    (connect?.side === 'local'
      ? connect.rates
      : { profile: () => hub.keywordProfile(), rates: hub.rates })
  // Programs read keywords like the app, bound to the supplier whose terms allow it.
  const shared = keywordOrderService(db, rates).db
  const meter = installationMeter(db)
  const research: DiscoveryDeps = {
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
  }
  const getRates: RateLookup = (s) =>
    options.cloudCard ?? (connect?.side === 'local' ? connect.rates : hub.lookupRates(s))
  const purchases = purchaseService(
    db,
    {
      keywordRates: rates,
      knowledgeHub: hub,
      research,
      supplier: hub.supplier,
      schedules: {
        getRates,
        getMarket: hub.lookupMarket,
        getVisibility: (...asked) => visibility.scheduleTerms(...asked),
      },
      questions: () => visibility,
      marketSupplier: hub.supplier,
      checkAccounts: hub.checkAccount,
    },
    origin,
  )
  offerProjects(shared, services.repository)
  offerAgentCatalog(shared, services.agentCatalog)
  offerExamples(db, hub.onlyExamples)
  offerExamples(shared, hub.onlyExamples)
  const bound = { db: shared, purchases }
  const protocol = mcp(services, bound, origin, release, guard, await loadDisplays(webRoot))
  const app = new Hono()
  app.use('*', requestContext)
  app.onError((error, c) => {
    if (mcpPath.test(c.req.path) && codeFor(error) === 'unauthorized') {
      const resourceMetadata = `${origin}/.well-known/oauth-protected-resource${c.req.path}`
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
    providers: paymentProviders(),
    ...options.payments,
  })
  if (options.payments?.page) app.route('/api/payments/demo', paymentDemo(options.payments.page))
  app.route('/api/payments', paymentHooks(payments))
  if (options.providers?.tracking)
    app.route(
      '/api/website-analytics',
      collector(
        options.providers,
        sources,
        sourceKey,
        allowed.protocol === 'http:',
        db.serviceMode === 'cloud',
      ),
    )
  app.use('*', async (c, next) => {
    const from = c.req.header('Origin')
    if (from !== undefined && from !== origin) throw new Fault('forbidden')
    if (c.req.method === 'POST') {
      if (
        hosted &&
        /^\/api\/v1\/operator\/providers(?:\/(?:remove|test|preview|models))?$/.test(c.req.path)
      )
        hostedProvider(c.req.raw)
      const publicOAuthPost =
        c.req.path === '/oauth/register' ||
        c.req.path === '/oauth/token' ||
        c.req.path === '/oauth/revoke'
      // Pairing carries a one-time code instead of a credential of a browser.
      const pairing = from === undefined && c.req.path === computerPairPath
      if (
        from !== origin &&
        !mcpPath.test(c.req.path) &&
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
    bodyLimit({
      maxSize,
      onError: async (c) => {
        // A proxy still forwarding an import can turn an early close into a 502. Discard
        // modest overruns without buffering. Never wait for an unbounded or stalled upload.
        const body = c.req.raw.body
        if (
          maxSize === exportBytes &&
          body &&
          !body.locked &&
          Number(c.req.header('Content-Length') ?? Infinity) <= 2 * exportBytes
        )
          await body
            .pipeTo(new WritableStream(), { signal: AbortSignal.timeout(5000), preventCancel: true })
            .catch(() => undefined)
        c.header('Connection', 'close')
        return problem(c, new Fault('too_large'))
      },
    })
  const normal = bounded(65536),
    documents = bounded(2097152),
    records = bounded(agentRequestBytes),
    conversation = bounded(connectAgentBytes),
    large = bounded(exportBytes)
  // A text for a website may come from a program. Only the key of a connection opens the
  // larger limit, and nothing of the body is read before the key is known.
  async function sendsText({ req }: Context) {
    const talks = mcpPath.test(req.path)
    if (!talks && !/^\/api\/v1\/sites\//.test(req.path)) return false
    if (req.method === 'GET' || !req.header('Authorization')) return false
    if (Number(req.header('Content-Length') ?? Infinity) <= 65536) return false
    const actor = talks ? await resolveMcpActor(db, req.raw, origin) : bearer(req.raw, 'api', origin)
    return (await openCaller(bound, actor, origin)) !== undefined
  }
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
    return ((await sendsText(c)) ? records : normal)(c, next)
  }
  app.use('*', limitBody)
  // Authorize before route-specific validation.
  const operatorSession = sessionOnly(services.actor)
  app.use('/api/v1/operator/*', async (c, next) => {
    // The status route already checks operatorStatus and conceals itself with a 404.
    if (c.req.path !== '/api/v1/operator') await requireOperator(db, await operatorSession(c.req.raw))
    await next()
  })
  // Before every other route: a connection may share a path with the browser.
  app.route('/', capabilityRoutes(services, bound, origin, capabilities))
  app.route('/', downloadRoutes(services, bound, origin))
  if (connect) app.route('/', connectRoutes(services, connect))
  checkSimulations(options, allowed)
  const visitor = visitorAddress(options.proxyAddress === true)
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
      visitor,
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
  app.route('/', trashRoutes(services))
  app.route('/', closureRoutes(services, sourceKey, Boolean(demo)))
  app.route('/', auditRoutes(services, hub.supplier))
  app.route('/', auditInsightsRoutes(services))
  app.route('/', auditStatsRoutes(services))
  app.route('/', auditExportRoutes(services))
  app.route('/', auditCrawlLogRoutes(services))
  app.route('/', auditImageRoutes(services, options.imagePreview))
  app.route('/', auditPerformanceRoutes(services))
  const speed = chromeSpeedService(db, { key: () => hub.profile().chrome?.key, send })
  app.route('/', chromeSpeedRoutes(services, speed))
  const ping = indexPingService(db, { send })
  app.route('/', indexNowRoutes(services, ping))
  const bing = bingService(db, origin, sourceKey, { app: () => hub.profile().bing, send })
  app.route('/', bingRoutes(services, bing))
  app.route(
    '/',
    bingCallback(services, (headers) => auth.actor(headers), bing),
  )
  offerWebmasters(shared, { speed, ping, bing })
  app.route('/', settingsRoutes(services, origin))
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
  // AI visibility names its assistants and their prices to its capabilities.
  offerVisibility(shared, visibility)
  const localRates = hub.rates
  offerSchedules(shared, {
    getRates: (s) =>
      options.cloudCard ?? (connect?.side === 'local' ? connect.rates : hub.lookupRates(s)),
    operatorPrices: visibility.schedulePrices,
    getMarket: hub.lookupMarket,
    getVisibility: visibility.scheduleTerms,
    areas: areaScheduleService(
      shared,
      (scope) => (typeof localRates === 'function' ? localRates(scope) : localRates),
      options.cloudCard,
    ),
    series: marketSeriesService(shared, hub.supplier),
  })
  const answers = installationVisibility(hub.profile(), options.providers)
  if (Object.keys(answers).length) visibility.configure(answers, meter)
  hub.subscribe((next) => visibility.configure(installationVisibility(next, options.providers), meter))
  // The capabilities of research reach the same service through the database of their call.
  offerResearch(shared, research)
  app.route('/', keywordDiscoveryRoutes(services, keywordDiscoveryService(db, research)))
  const replies = reviewAnswers(db, { hub, send, connect: installation })
  app.route('/', evaluationRoutes(services, evaluationService(db, research), replies))
  app.route('/', resultPageRoutes(services, research))
  app.route('/', rankingRoutes(services, rates))
  // The analysis reads the rankings measurement of the same keyword profile as rankings.
  app.route('/', competitorRoutes(services, hub.supplier, rates))
  app.route('/', backlinkRoutes(services, purchases, hub.supplier))
  app.route('/', domainCheckRoutes(services, hub.checkAccount))
  app.route('/', domainProfileRoutes(services, hub.supplier))
  // Same channel as keyword discovery, for the installation account.
  const models = modelService(db, hub, options.models)
  app.route('/', agentRoutes(services, hub))
  // The text about the company fills itself: once per website and audit, for at most
  // automaticBriefCents and only with a tested account and an own allowance.
  const briefs = companyBriefs(db, { hub, send, connect: installation, automatic: true })
  app.route('/', companyRoutes(services, briefs, analysisService(db, hub, installation)))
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
  app.route('/', contentRoutes(services, sources))
  app.route('/', visitorGoalRoutes(services))
  app.route('/', sourceRoutes(services, sources))
  const finder = googleFinder(db, google, sources)
  app.route('/', googleRoutes(services, google, finder))
  const watch = indexMonitors(db, google, options.providers)
  offerMeasurement(shared, { finder, sources, watch })
  app.route('/', indexMonitorRoutes(services, watch))
  app.route('/', mailRoutes(services, mailKey(sourceKey), options.mail))
  app.route('/', operatorUserRoutes(services, origin))
  app.route('/', supportRoutes(services, origin, supportRecipient(options.supportAddress), release))
  const settingsService = providerSettingsService(db, sourceKey, hub, send, send)
  const githubStatus = async () => {
    if (github?.connect) return github.connect.service()
    return github?.grants ? ('file' as const) : ('off' as const)
  }
  app.route('/', providerRoutes(services, settingsService, hosted, models.refresh, githubStatus))
  app.route('/', dataSourceRoutes(services))
  app.route('/', supplierDomainRoutes(services))
  app.route('/', supplierLinkRoutes(services))
  // Refuses everyone where nothing is sold.
  app.route('/', connectCloudRoutes(services, connectCloudService(db)))
  app.route('/', connectInstallationRoutes(services, installation))
  app.route(
    '/',
    automationRoutes(
      services,
      getRates,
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
      const outcome = await google.finish(
        person,
        args.get('state') ?? '',
        args.get('code'),
        args.get('error'),
        args.get('error_subtype') ?? args.get('error_description'),
      )
      const { sitePaths, signInReturn } = addresses
      const view = outcome.provider === 'gsc' ? sitePaths.search : sitePaths.visitors
      const target = await addresses.workspacePath(
        db,
        person,
        outcome.site,
        signInReturn(
          view,
          'google',
          outcome.status,
          'reason' in outcome ? outcome.reason : outcome.missing[0],
        ),
      )
      return c.redirect(target, 303)
    } catch (error) {
      if (c.req.header('sec-fetch-mode') === 'navigate')
        return c.redirect(
          addresses.signInReturn(addresses.appPaths.dashboard(), 'google', 'failed'),
          303,
        )
      throw error
    }
  })
  app.route('/', guidedSetupRoutes(services, guidedSetup(db, hub, installation)))
  app.route('/', sessionRoutes(auth, demo, release, services, { signup, visitor }, sellsConnect(db)))
  app.route('/', signupRoutes(auth, services, { signup, visitor, ...humanCheck(sourceKey, signup) }))
  app.get('/api/v1/map-profile', async (c) => {
    await auth.actor(c.req.raw.headers)
    return respond(c, MapProfile, map, 200)
  })
  app.route(
    '/',
    oauthEndpoints(services, origin, { visitor, named: options.proxyAddress === true, key: sourceKey }),
  )
  app.route('/', oauthApiRoutes(services))
  app.route('/', connectionRoutes(services, origin))
  app.route('/', purchaseRoutes(services, purchases))
  app.get('/api/v1/events', (c) => updates.stream(c))
  // /mcp/<customer> serves connections of this one customer.
  const talk = async (c: Context) => {
    if (!mcpPath.test(c.req.path)) throw new Fault('not_found')
    let raw: unknown
    try {
      raw = await c.req.json<unknown>()
    } catch {
      throw new Fault('invalid_request')
    }
    return protocol.post(c.req.raw, raw)
  }
  const postOnly = (c: Context) => {
    if (!mcpPath.test(c.req.path)) throw new Fault('not_found')
    c.header('Allow', 'POST')
    return c.body(null, 405)
  }
  app.post('/mcp', talk).post('/mcp/:customer', talk)
  app.all('/mcp', postOnly).all('/mcp/:customer', postOnly)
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
    app.get('*', (c) => {
      // Polar can append a portal token. Drop it before loading the app or saving the address.
      if (c.req.query('customer_session_token') !== undefined) {
        const url = new URL(c.req.url)
        url.searchParams.delete('customer_session_token')
        return c.redirect(addresses.appUrl(origin, url.pathname + url.search), 303)
      }
      return web.shell(c)
    })
  }
  // Only this process holds the local encryption key and provider configuration.
  // The worker delivers opaque due IDs, never a user's credentials.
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
  const dailyTimer = dailyReports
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
  const indexLanes = indexSchedule(
    watch,
    { ...options, providers: liveProviders },
    halt.signal,
    logged('schedule.index_failed'),
  )
  const webmasterLanes = webmasterSchedule(
    ...([
      { bing, speed, release: google.release },
      options,
      halt.signal,
      logged('schedule.webmasters_failed'),
    ] as const),
  )
  // Settings saved in another process apply here within seconds.
  let reloading: Promise<unknown> | undefined
  let nextModels = 0
  let listing: Promise<void> | undefined
  const providerTimer = setInterval(() => {
    if (!listing && Date.now() >= nextModels) {
      nextModels = Date.now() + 60000
      listing = settingsService
        .dueModels()
        .catch(logged('provider_settings.refresh_failed'))
        .finally(() => {
          listing = undefined
        })
    }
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
  // Each works on one group of pages, so a slow website holds up no other.
  const analyses = new Set<Promise<void>>()
  const knowledgeTimer = setInterval(() => {
    if (analyses.size >= 4) return
    const analysis = processKnowledge(db, { hub, send, connect: installation }, halt.signal)
      .catch(logged('knowledge.analysis_failed'))
      .finally(() => analyses.delete(analysis))
    analyses.add(analysis)
  }, 2000)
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
      clearInterval(knowledgeTimer)
      await Promise.all([
        reloading,
        listing,
        ...analyses,
        checkSeries,
        updates.close(),
        protocol.close(),
        driver.close(),
        departures.close(),
        models.close(),
        running,
        indexLanes.close(),
        webmasterLanes.close(),
        auditSlot,
        settling,
        visibility.close(),
      ])
    },
  }
}
