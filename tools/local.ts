import type { DomainSnapshot, MarketLinks } from '@crawlfoundry/contracts/documents'
import type { SmtpOptions } from '@crawlfoundry/core/mail'
import { developerGoogle, LocalGoogleFiles } from './developer-google.ts'
import { readLinkedUmami } from './developer-link.ts'
import { localGithub } from './github-local.ts'
import { createHmac, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { readFile, stat } from 'node:fs/promises'
import {
  GoogleConfig,
  AutocompleteConfig,
  LocalVisibility,
  providerHttp,
} from '@crawlfoundry/core/providers'
import { startWorker } from './local-worker.ts'
export { startWorker } from './local-worker.ts'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { serve } from '@hono/node-server'
import { testDatabase } from './test-database.ts'
import { openDatabase } from '@crawlfoundry/database'
import { seed } from '@crawlfoundry/database/testing'
import { trackingLogin } from './monitoring.ts'
import { policy, connectionKey, createMarketLibrary, type MarketLibrary } from '@crawlfoundry/core'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { migrate, type Connections } from '@crawlfoundry/database/migrate'
import { createApp, type ServerOptions } from '@crawlfoundry/server/app'
import { sessions, hashPassword } from '@crawlfoundry/server/auth'
import { developerPostgres, root, secret } from './postgres.ts'
import { sharedPostgres } from './shared-postgres.ts'

const LocalCrawl = z.strictObject({ contact: z.email().max(254).optional() })
// Serves site crawls on a private socket of this process. The gateway keeps SSRF
// checks, IP pinning, robots.txt, same-origin redirects and the host pool. Only the
// isolation check of the separate service is skipped on the developer machine.
async function siteCrawlService(
  options: NonNullable<StartOptions['siteCrawl']>,
  resources: AsyncDisposableStack,
) {
  const { serveBridge } = await import('@crawlfoundry/worker/bridge')
  const { siteGateway } = await import('@crawlfoundry/worker/gateway')
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\crawlfoundry-site-' + randomUUID()
      : join(tmpdir(), 'crawlfoundry-site-' + randomUUID() + '.sock')
  const gateway = siteGateway(
    { ...(options.contact !== undefined && { contact: options.contact }) },
    { isolated: () => {} },
  )
  const server = await serveBridge(socket, gateway)
  resources.defer(async () => {
    const closed = once(server, 'close')
    server.close()
    await closed
  })
  return socket
}

type LocalOptions = {
  simulatePayments?: boolean
  // Payment providers in memory (@crawlfoundry/core/payments).
  payments?: ServerOptions['payments']
  autocomplete?: AutocompleteConfig
  providers?: ServerOptions['providers']
  port?: number
  worker?: boolean
  web?: boolean
  mapProfile?: ServerOptions['mapProfile']
  events?: ServerOptions['events']
  mail?: SmtpOptions
  // The operator's address for problem reports.
  supportAddress?: string
  // Keyword discovery suggestion source and recorded transports for tests.
  discovery?: ServerOptions['discovery']
  // The public model list. Only the developer installation asks the real one.
  models?: ServerOptions['models']
  // The private directory of the GitHub service. Without it GitHub is off.
  github?: string
}
type StartOptions = LocalOptions & {
  marketLibrary?: MarketLibrary
  marketDemo?: { config: MarketSupplier; manual: boolean }
  simulatedRates?: RateCard | undefined
  connectTest?: ServerOptions['connectTest']
  // Starts the site crawl service in-process (ADR 0008). Only for the loopback
  // developer installation, without the operating system isolation of the service.
  siteCrawl?: { contact?: string | undefined }
}
// A local restart should retain the cache without exposing a hash of the gateway token.
export function localSuggestionSet(signing: string, epoch: string, config: AutocompleteConfig) {
  const hash = createHmac('sha256', signing)
    .update(JSON.stringify(['crawl-foundry/autocomplete/v1', epoch, AutocompleteConfig.parse(config)]))
    .digest('hex')
  // UUIDv8 with 120 bits from the installation-specific HMAC.
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    '8' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-')
}
// Hashing a password takes about 100 ms on purpose. All demos of one process share one.
let demoLogin: { password: string; hash: Promise<string> } | undefined
function demoAccount() {
  if (demoLogin) return demoLogin
  const password = secret()
  return (demoLogin = { password, hash: hashPassword(password) })
}
export function local(
  options: LocalOptions & {
    linkedSite?: string
    marketLibrary?: readonly (DomainSnapshot | MarketLinks)[]
    marketGateway?: NonNullable<LocalOptions['providers']>['externalSend']
    marketPurchases?: true | { manual: true }
    simulateKeywords?: boolean
    connectTest?: ServerOptions['connectTest']
  } = {},
) {
  const { simulateKeywords, marketLibrary, marketGateway, marketPurchases, linkedSite, ...config } =
    options
  if (
    config.connectTest &&
    (simulateKeywords ||
      marketPurchases ||
      config.providers ||
      config.autocomplete ||
      config.mail ||
      config.worker !== false)
  )
    throw new Error('Connect tests use a separate worker and profile')
  if (simulateKeywords && (config.providers || config.autocomplete || config.worker === false))
    throw new Error('The keyword demo requires its own sample worker and no external providers')
  // Only this disposable, seeded installation creates the simulation profile.
  const simulatedRates: RateCard | undefined = simulateKeywords
    ? {
        accountId: randomUUID(),
        channel: 'cloud',
        simulated: true,
        priceVersion: 1,
        validUntil: Date.now() + 365 * 86400000,
        riskLimitCents: 1000,
        eurPerUsd: '1',
        metricsBase: '0.02',
        metricsEach: '0',
        serp10: '0.01',
        serp100: '0.01',
      }
    : undefined
  const initial: StartOptions = { ...config, simulatedRates }
  return environment(initial, true, async (url, epoch, origin) => {
    const user = await seed(url, epoch, { origin, passwordHash: await demoAccount().hash })
    if (linkedSite) {
      if (!config.providers?.externalSend) throw new Error('Use a simulated Umami')
      initial.providers = {
        ...config.providers,
        linkedUmami: [
          {
            workspaceId: user.a,
            domain: 'garten.example',
            id: linkedSite,
            address: 'https://metrics.example',
            scriptOrigin: 'https://tracker.example',
            token: 'synthetic',
          },
        ],
      }
    }
    if (simulatedRates || marketPurchases) {
      // Fund only the fictional payer. The sample audit remains free.
      const db = new Client({ connectionString: url })
      await db.connect()
      try {
        await db.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [user.org])
      } finally {
        await db.end()
      }
    }
    if (marketPurchases)
      initial.marketDemo = {
        manual: marketPurchases !== true,
        config: MarketSupplier.parse({
          organizationId: user.org,
          workspaceId: user.a,
          customerId: user.customerA,
          grantId: randomUUID(),
          origin: 'https://supplier.example',
          bearer: randomUUID(),
          keepCopy: true,
          simulated: true,
          eurPerUsd: '0.92',
          priceVersion: 1,
          // Covers the longest monthly domain schedule in the disposable simulation.
          validUntil: Date.now() + 366 * 86400000,
          dailyBudgetCents: 1000,
          domainSnapshot: { maximumCents: 17, rows: 2000 },
          marketLinks: { maximumCents: 9, rows: 2000 },
        }),
      }
    if (marketLibrary?.length || marketGateway)
      initial.marketLibrary = createMarketLibrary(
        [
          {
            grantId: randomUUID(),
            organizationId: user.org,
            workspaceId: user.a,
            customerId: user.customerA,
            keepCopy: true,
            expiresAt: Date.now() + 86400000,
            ...(marketLibrary?.length ? { bodies: marketLibrary } : {}),
            ...(marketGateway
              ? {
                  gateway: {
                    origin: 'https://licensed.example',
                    bearer: 'test'.repeat(10),
                    kinds: ['domainSnapshot', 'marketLinks'],
                    maximumCents: 0,
                  },
                }
              : {}),
          },
        ],
        marketGateway ? { external: true, send: marketGateway } : undefined,
      )
    return user
  })
}
export function blankInstallation(options: LocalOptions = {}) {
  return environment(options, false, () => Promise.resolve(null))
}
async function environment<T>(
  options: StartOptions,
  demo: boolean,
  prepare: (url: string, epoch: string, origin: string) => Promise<T>,
) {
  return start(options, demo, prepare, async (resources) => {
    const pg = resources.use(await sharedPostgres())
    return { ...(await testDatabase(pg)), signing: secret() }
  })
}

export async function developer(home: string, port: number) {
  const tracking = await trackingLogin(join(home, '..', 'monitoring'))
  async function optionalConfig<T>(name: string, schema: { parse: (v: unknown) => T }) {
    try {
      return schema.parse(JSON.parse(await readFile(join(home, '..', name + '.json'), 'utf8')))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    }
    // Parsing failures can contain fragments of a credential.
    throw new Error('Invalid developer ' + name + ' configuration')
  }
  const google = await optionalConfig('google', GoogleConfig)
  const googleFiles = google ? undefined : await optionalConfig('google-local', LocalGoogleFiles)
  const marketLibrary = await optionalConfig('market-library', {
    parse: (input) => createMarketLibrary(input, { external: true }),
  })
  // DataForSEO comes only from the provider settings. The former file is not read.
  if (await stat(join(home, '..', 'dataforseo.json')).catch(() => undefined))
    console.warn(
      'dataforseo.json is no longer read. Enter the account under Settings → Operator → Providers or use corepack pnpm providers:import.',
    )
  const autocomplete = await optionalConfig('autocomplete', AutocompleteConfig)
  const visibility = await optionalConfig('visibility', LocalVisibility)
  // The public contact for the crawler user agent, from CF_CRAWL_CONTACT or crawl.json.
  const crawl = await optionalConfig('crawl', LocalCrawl)
  const contact = process.env.CF_CRAWL_CONTACT ?? crawl?.contact
  const providers: ServerOptions['providers'] = {
    ...(visibility ? { visibility } : {}),
    external: true,
    ...(tracking ? { tracking } : {}),
    ...(google ? { google } : {}),
  }
  return start(
    {
      port,
      web: true,
      github: join(home, '..', 'github'),
      models: { send: providerHttp(undefined, 30_000) },
      providers,
      siteCrawl: {
        contact: contact === undefined ? undefined : LocalCrawl.shape.contact.parse(contact),
      },
      ...(marketLibrary ? { marketLibrary } : {}),
      ...(autocomplete ? { autocomplete } : {}),
      ...(process.env.CF_SUPPORT_ADDRESS ? { supportAddress: process.env.CF_SUPPORT_ADDRESS } : {}),
    },
    false,
    () => Promise.resolve(null),
    async (resources) => {
      const pg = resources.use(await developerPostgres(home, 'app'))
      await migrate(pg.urls.migrate, pg.epoch, policy, { requireActive: true })
      const linked = await readLinkedUmami(join(home, '..'), connectionKey(pg.signing, pg.epoch)).catch(
        () => {
          throw new Error('Cannot read the linked Umami configuration')
        },
      )
      if (googleFiles) {
        const local = await developerGoogle(googleFiles, port, resources).catch(() => {
          throw new Error('Invalid local Google configuration')
        })
        Object.assign(providers, local)
      }
      if (linked.length) providers.linkedUmami = linked
      return pg
    },
    'cfdev',
  )
}

// Resolve the supplier, prices and suggestion cache once for the API and workers.
function localSources(
  options: StartOptions,
  demo: boolean,
  config: AutocompleteConfig | undefined,
  signing: string,
  epoch: string,
) {
  const rates = demo ? options.simulatedRates : undefined
  const marketSupplier = demo ? options.marketDemo?.config : options.providers?.marketSupplier
  const suggestions = config && {
    suggestionsEnabled: true,
    suggestionSet: localSuggestionSet(signing, epoch, config),
    ...('direct' in config ? { suggestionDirect: config.direct } : {}),
  }
  const serverOptions: Pick<ServerOptions, 'providers' | 'discovery'> = {}
  if (options.providers || config || options.marketLibrary || marketSupplier || rates) {
    serverOptions.providers = {
      ...options.providers,
      ...(options.marketLibrary && { marketLibrary: options.marketLibrary }),
      ...(marketSupplier && { marketSupplier }),
      ...suggestions,
      ...(rates && { keywordRates: rates }),
    }
  }
  // The local worker holds the installation key and answers AI questions as well.
  serverOptions.discovery = {
    models: true,
    ...options.discovery,
    autocomplete: options.discovery?.autocomplete ?? config,
  }
  return { marketSupplier, rates, suggestionSet: suggestions?.suggestionSet, serverOptions }
}

async function start<T>(
  options: StartOptions,
  demo: boolean,
  prepare: (url: string, epoch: string, origin: string) => Promise<T>,
  database: (resources: AsyncDisposableStack) => Promise<{
    urls: Connections
    epoch: string
    signing: string
    prepareBackup?: (password?: string) => Promise<void>
    pruneCheckpoints?: () => Promise<void>
  }>,
  prefix: 'cf' | 'cfdev' = 'cf',
) {
  const password = demo ? demoAccount().password : secret()
  const resources = new AsyncDisposableStack()
  try {
    // Keep the port from the first moment. Preparing the database takes seconds,
    // and a port that was only looked up can be gone by then.
    let answer: Awaited<ReturnType<typeof createApp>>['app']['fetch'] = () =>
      new Response(null, { status: 503 })
    const server = serve({
      fetch: (req, env) => answer(req, env),
      port: options.port ?? 0,
      hostname: '127.0.0.1',
    })
    await once(server, 'listening')
    const closeServer = async () => {
      if (!server.listening) return
      const finished = once(server, 'close')
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await finished
    }
    resources.defer(closeServer)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No loopback port available')
    const origin = 'http://127.0.0.1:' + address.port
    const { urls, epoch, signing, pruneCheckpoints, prepareBackup } = await database(resources)
    const fixture = await prepare(urls.migrate, epoch, origin)
    const db = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
    resources.defer(() => db.close())
    const auth = await sessions(urls.auth, origin, signing, epoch, prefix)
    resources.defer(() => auth.close())
    const key = connectionKey(signing, epoch)
    // Settings saved by the installation operator take precedence over the
    // developer files. Autocomplete changes apply after a restart.
    const { providerHub, agentKey } = await import('@crawlfoundry/core/provider-settings')
    const installed = providerHub(db, key)
    await installed.refresh().catch(() => console.error('Provider settings could not be loaded'))
    const config = installed.suggestions(options.autocomplete)
    const { marketSupplier, rates, suggestionSet, serverOptions } = localSources(
      options,
      demo,
      config,
      signing,
      epoch,
    )
    // The worker and the image previews share one local site crawl service.
    const fetchSocket =
      options.worker !== false && options.siteCrawl
        ? await siteCrawlService(options.siteCrawl, resources)
        : undefined
    const { localFetch } = await import('@crawlfoundry/worker/fetch-client')
    const github =
      options.github === undefined
        ? undefined
        : await localGithub({ origin, epoch, connectionKey: key }, options.github, resources)
    const service = await createApp({
      mail: options.mail,
      mapProfile: options.mapProfile ?? { provider: demo ? 'off' : 'openfreemap' },
      ...(fetchSocket && { imagePreview: localFetch(fetchSocket) }),
      ...(demo && options.simulatePayments && { simulatePayments: true }),
      ...(options.payments && { payments: options.payments }),
      ...(demo && options.marketDemo && !options.marketDemo.manual && { simulateMarketSeries: true }),
      db,
      auth,
      origin,
      ...(demo
        ? {
            demo: (profile, headers) =>
              auth.login({ email: profile + '@demo.example', password }, headers),
          }
        : {}),
      connectionKey: key,
      ...(github && { github: { ...github, drive: true } }),
      ...(options.supportAddress ? { supportAddress: options.supportAddress } : {}),
      ...(demo && options.connectTest ? { connectTest: options.connectTest } : {}),
      ...serverOptions,
      ...(options.models && { models: options.models }),
      ...(options.events ? { events: options.events } : {}),
      // CF_WEB_DIST lets a check serve a separately built bundle (tests/browser/bundle.ts).
      ...(options.web ? { webRoot: process.env.CF_WEB_DIST || join(root, 'apps/web/dist') } : {}),
    })
    resources.defer(() => service.close())
    if (options.worker !== false) {
      resources.defer(
        await startWorker(
          urls.worker,
          epoch,
          config,
          suggestionSet,
          rates,
          fetchSocket || undefined,
          prefix === 'cfdev',
        ),
      )
      const { mailKey } = await import('@crawlfoundry/core/mail')
      const { mailWorker } = await import('@crawlfoundry/worker/mail')
      const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
      resources.defer(() => worker.close())
      await mailWorker(worker, mailKey(key), options.mail)
    }
    if (options.payments) {
      const { mailKey } = await import('@crawlfoundry/core/mail')
      const { paymentKey } = await import('@crawlfoundry/core/payments')
      const { paymentWorker } = await import('@crawlfoundry/worker/payments')
      const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
      resources.defer(() => worker.close())
      resources.defer(
        paymentWorker(worker, paymentKey(mailKey(key)), { ...options.payments, interval: 100 }),
      )
      // Only a purchase leaves an invoice.
      const { invoiceWorker } = await import('@crawlfoundry/worker/customer-invoices')
      resources.defer(invoiceWorker(worker, 100))
    }
    // Saving the DataForSEO account for the first time, or removing it,
    // switches the supplier worker within 15 seconds.
    // Keyword research starts with it, exactly as in the market service.
    const { closeWorker, runSupplierWorker, runInstallationSupplier } =
      await import('@crawlfoundry/worker/run')
    const { researchWorker } = await import('@crawlfoundry/worker/discovery')
    const research = { suggestions: config, test: options.discovery }
    const { providerKey } = await import('@crawlfoundry/core/provider-settings')
    const { linkUpkeep } = await import('@crawlfoundry/core/connect-installation')
    const fileSupplier = marketSupplier && !options.marketDemo?.manual ? marketSupplier : undefined
    let stopSupplier: (() => Promise<void>) | undefined
    let supplierMode: 'file' | 'installation' | 'none' | undefined
    async function alignSupplier() {
      const want = installed.installation() ? 'installation' : fileSupplier ? 'file' : 'none'
      if (want === supplierMode) return
      await stopSupplier?.()
      stopSupplier = undefined
      supplierMode = undefined
      const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
      const hub = providerHub(worker, key, marketSupplier ? { marketSupplier } : {})
      if (want === 'installation')
        stopSupplier = await runInstallationSupplier(
          worker,
          hub,
          research,
          linkUpkeep(worker, providerKey(key)),
        )
      else if (want === 'file')
        stopSupplier = await runSupplierWorker(worker, fileSupplier!, { ...research, hub })
      else {
        const stop = await researchWorker(worker, hub, research)
        stopSupplier = () => closeWorker(worker, [stop()])
      }
      supplierMode = want
    }
    await alignSupplier()
    let aligning: Promise<void> | undefined
    const supplierTimer = setInterval(() => {
      aligning ??= installed
        .refresh()
        .then(alignSupplier)
        .catch(() => console.error('Supplier worker could not switch. Retrying.'))
        .finally(() => {
          aligning = undefined
        })
    }, 15000)
    resources.defer(async () => {
      clearInterval(supplierTimer)
      await aligning
      await stopSupplier?.()
    })
    const { limitWorker } = await import('@crawlfoundry/worker/limits')
    const limitDb = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
    resources.defer(() => limitDb.close())
    resources.defer(limitWorker(limitDb))
    // The agents of the Action Center belong to the persistent installation. They
    // call paid models only for a confirmed start or schedule. CF_AGENT_WORKER=0
    // leaves them out, CF_AGENT_WORKER=1 adds them to the disposable demo.
    if ((process.env.CF_AGENT_WORKER ?? (prefix === 'cfdev' ? '1' : '0')) === '1') {
      const { installationAgent } = await import('@crawlfoundry/worker/agent')
      const { agentCatalog } = await import('@crawlfoundry/server/agent-catalog')
      resources.defer(
        await installationAgent(limitDb, agentKey(key), undefined, agentCatalog(db, origin)),
      )
    }
    answer = service.app.fetch
    // Requests end before the services they use are closed.
    resources.defer(closeServer)
    const dispose = () => resources.disposeAsync()
    await pruneCheckpoints?.().catch(() => console.warn('Local checkpoint cleanup incomplete.'))
    return {
      origin,
      password,
      fixture,
      prepareBackup,
      urls,
      epoch,
      db,
      marketSupplier: options.marketDemo?.config,
      close: dispose,
      [Symbol.asyncDispose]: dispose,
    }
  } catch (error) {
    await resources.disposeAsync()
    throw error
  }
}
export type Local = Awaited<ReturnType<typeof local>>
