import type { DomainSnapshot, MarketLinks } from '@crawlfoundry/contracts/documents'
import type { SmtpOptions } from '@crawlfoundry/core/mail'
import { developerGoogle, LocalGoogleFiles } from './developer-google.ts'
import { readLinkedUmami } from './developer-link.ts'
import { createHmac, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { readFile, stat } from 'node:fs/promises'
import { GoogleConfig, AutocompleteConfig, LocalVisibility } from '@crawlfoundry/core/providers'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { setTimeout as delay } from 'node:timers/promises'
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
import { developerPostgres, disposablePostgres, freePort, root, secret } from './postgres.ts'

export async function startWorker(
  url: string,
  epoch: string,
  autocomplete?: AutocompleteConfig,
  suggestionSet?: string,
  simulatedRates?: RateCard,
  fetchSocket?: string,
) {
  const child = fork(new URL('./sample-worker.ts', import.meta.url), [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    // The worker reaches the local site crawl service through this socket only.
    ...(fetchSocket && { env: { ...process.env, CF_FETCH_SOCKET: fetchSocket } }),
  })
  const exited = once(child, 'exit')
  let stopping = false
  child.once('exit', (code, signal) => {
    // Jobs stay queued until the next start. The reason must reach the log.
    if (!stopping)
      console.error('Sample worker exited (' + (signal ?? code) + '). Jobs wait for a restart.')
  })
  try {
    const ready = once(child, 'message', { signal: AbortSignal.timeout(20000) })
    child.send({ url, epoch, autocomplete, suggestionSet, simulatedRates, site: !!fetchSocket })
    if ((await Promise.race([ready, exited]))[0] !== 'ready')
      throw new Error('Sample worker did not start')
  } catch (error) {
    child.kill()
    throw error
  }
  return async () => {
    stopping = true
    if (child.connected) child.disconnect()
    const controller = new AbortController()
    try {
      await Promise.race([
        exited,
        delay(8000, undefined, { signal: controller.signal }).then(() => child.kill()),
      ])
      const code: unknown = (await exited)[0]
      if (code !== 0) throw new Error('Unexpected worker exit')
    } finally {
      controller.abort()
    }
  }
}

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
  autocomplete?: AutocompleteConfig
  providers?: ServerOptions['providers']
  port?: number
  worker?: boolean
  web?: boolean
  events?: ServerOptions['events']
  mail?: SmtpOptions
  // The operator's address for problem reports.
  supportAddress?: string
  // Keyword discovery suggestion source and recorded transports for tests.
  discovery?: ServerOptions['discovery']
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
export function local(
  options: LocalOptions & {
    marketLibrary?: readonly (DomainSnapshot | MarketLinks)[]
    marketGateway?: NonNullable<LocalOptions['providers']>['externalSend']
    marketPurchases?: true | { manual: true }
    simulateKeywords?: boolean
    connectTest?: ServerOptions['connectTest']
  } = {},
) {
  const { simulateKeywords, marketLibrary, marketGateway, marketPurchases, ...config } = options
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
  return environment(initial, true, async (url, epoch, origin, password) => {
    const user = await seed(url, epoch, { origin, passwordHash: await hashPassword(password) })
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
  prepare: (url: string, epoch: string, origin: string, password: string) => Promise<T>,
) {
  return start(options, demo, prepare, async (resources) => {
    const pg = resources.use(await disposablePostgres())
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
      'dataforseo.json is no longer read. Enter the account under Settings → Instance → Providers or use corepack pnpm providers:import.',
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

async function start<T>(
  options: StartOptions,
  demo: boolean,
  prepare: (url: string, epoch: string, origin: string, password: string) => Promise<T>,
  database: (
    resources: AsyncDisposableStack,
  ) => Promise<{ urls: Connections; epoch: string; signing: string }>,
  prefix: 'cf' | 'cfdev' = 'cf',
) {
  const port = options.port ?? (await freePort())
  const origin = 'http://127.0.0.1:' + port
  const password = secret()
  const resources = new AsyncDisposableStack()
  try {
    const { urls, epoch, signing } = await database(resources)
    const fixture = await prepare(urls.migrate, epoch, origin, password)
    const db = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
    resources.defer(() => db.close())
    const auth = await sessions(urls.auth, origin, signing, epoch, prefix)
    resources.defer(() => auth.close())
    const key = connectionKey(signing, epoch)
    // Settings saved by the installation operator take precedence over the
    // developer files. Autocomplete changes apply after a restart.
    const { providerHub } = await import('@crawlfoundry/core/provider-settings')
    const installed = providerHub(db, key)
    await installed.refresh().catch(() => console.error('Provider settings could not be loaded'))
    const config = installed.profile().autocomplete ?? options.autocomplete
    const rates = demo ? options.simulatedRates : undefined
    const marketSupplier = demo ? options.marketDemo?.config : options.providers?.marketSupplier
    const profile = config
      ? {
          suggestionsEnabled: true,
          suggestionSet: localSuggestionSet(signing, epoch, config),
          ...('direct' in config ? { suggestionDirect: config.direct } : {}),
        }
      : undefined
    // The worker and the image previews share one local site crawl service.
    const fetchSocket =
      options.worker !== false && options.siteCrawl
        ? await siteCrawlService(options.siteCrawl, resources)
        : undefined
    const { localFetch } = await import('@crawlfoundry/worker/fetch-client')
    const service = await createApp({
      ...(fetchSocket && { imagePreview: localFetch(fetchSocket) }),
      ...(demo && options.simulatePayments && { simulatePayments: true }),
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
      ...(options.supportAddress ? { supportAddress: options.supportAddress } : {}),
      ...(demo && options.connectTest ? { connectTest: options.connectTest } : {}),
      ...(options.providers || config || options.marketLibrary || marketSupplier || rates
        ? {
            providers: {
              ...options.providers,
              ...(options.marketLibrary && { marketLibrary: options.marketLibrary }),
              ...(marketSupplier && { marketSupplier }),
              ...profile,
              ...(rates && { keywordRates: rates }),
            },
          }
        : {}),
      ...(options.events ? { events: options.events } : {}),
      // Discovery uses the same suggestion source as the live suggestions,
      // the gateway included.
      ...(options.discovery || config
        ? {
            discovery: { ...options.discovery, autocomplete: options.discovery?.autocomplete ?? config },
          }
        : {}),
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
          profile?.suggestionSet,
          rates,
          fetchSocket || undefined,
        ),
      )
      const { mailKey } = await import('@crawlfoundry/core/mail')
      const { mailWorker } = await import('@crawlfoundry/worker/mail')
      const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
      resources.defer(() => worker.close())
      await mailWorker(worker, mailKey(key), options.mail)
    }
    // Saving the DataForSEO account for the first time, or removing it,
    // switches the supplier worker within 15 seconds.
    const { runSupplierWorker, runInstallationSupplier } = await import('@crawlfoundry/worker/run')
    const fileSupplier = marketSupplier && !options.marketDemo?.manual ? marketSupplier : undefined
    let stopSupplier: (() => Promise<void>) | undefined
    let supplierMode: 'file' | 'installation' | undefined
    async function alignSupplier() {
      const want = installed.installation() ? 'installation' : fileSupplier ? 'file' : undefined
      if (want === supplierMode) return
      await stopSupplier?.()
      stopSupplier = undefined
      supplierMode = undefined
      if (!want) return
      const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
      stopSupplier =
        want === 'installation'
          ? await runInstallationSupplier(worker, providerHub(worker, key))
          : await runSupplierWorker(worker, fileSupplier!)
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
    // Keyword discovery tasks run in the worker role with their own provider view.
    const { discoveryWorker } = await import('@crawlfoundry/worker/discovery')
    const { limitWorker } = await import('@crawlfoundry/worker/limits')
    const { installationMeter } = await import('@crawlfoundry/core/provider-settings')
    const discoveryDb = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
    resources.defer(() => discoveryDb.close())
    resources.defer(limitWorker(discoveryDb))
    const discoveryHub = providerHub(discoveryDb, key, marketSupplier ? { marketSupplier } : {})
    await discoveryHub.refresh().catch(() => console.error('Provider settings could not be loaded'))
    resources.defer(
      await discoveryWorker(
        discoveryDb,
        {
          profile: () => discoveryHub.profile(),
          autocomplete: () =>
            options.discovery?.autocomplete ?? discoveryHub.profile().autocomplete ?? config,
          meter: installationMeter(discoveryDb),
          supplier: discoveryHub.supplier,
          send: options.discovery?.send,
        },
        { refresh: () => discoveryHub.refresh() },
      ),
    )
    const server = serve({ fetch: service.app.fetch, port, hostname: '127.0.0.1' })
    await once(server, 'listening')
    resources.defer(async () => {
      const finished = once(server, 'close')
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      await finished
    })
    const dispose = () => resources.disposeAsync()
    return {
      origin,
      password,
      fixture,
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
