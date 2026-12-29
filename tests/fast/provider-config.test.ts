import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { createMarketLibrary } from '@crawlfoundry/core/market-library'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { adapters } from '@crawlfoundry/core/providers'
import { productionProviders } from '../../apps/server/src/production-providers.ts'
import {
  prepareProviders,
  prepareAutocomplete,
  ProviderSet,
  providerServices,
  providerTemplates,
  readProviders,
  removeProviderFiles,
} from '../../deploy/providers.ts'
import { proxyDefinition } from '../../deploy/proxy.ts'

const origin = 'https://controller.example:3410'
const epoch = randomUUID()
const google = {
  clientId: 'local-test.apps.googleusercontent.com',
  clientSecret: randomBytes(32).toString('hex'),
  testing: true,
}
const autocomplete = { address: 'https://gateway.example', token: randomBytes(24).toString('hex') }
const parse = (value: unknown) => readProviders(Readable.from([Buffer.from(JSON.stringify(value))]))

async function fixture() {
  const root = resolve('.agent-work/staging')
  await mkdir(root, { recursive: true })
  const parent = await realpath(root)
  const home = await mkdtemp(join(parent, 'provider-settings-'))
  const secrets = join(home, 'secrets')
  const mounts = join(home, 'mounts')
  await mkdir(secrets, { mode: 0o700 })
  await mkdir(mounts, { mode: 0o700 })
  return {
    home,
    epoch,
    origin,
    secrets,
    mounts,
    async [Symbol.asyncDispose]() {
      assert.equal(dirname(home), parent)
      assert.equal(await realpath(home), home)
      await rm(home, { recursive: true, maxRetries: 3 })
    },
  }
}

await test('only a Cloud app with a Google route can configure its own client', async () => {
  const routed = { CF_GOOGLE_EGRESS: '1' }
  const cloud = { CF_SERVICE_MODE: 'cloud' }
  const read = (env: NodeJS.ProcessEnv) => productionProviders(origin, epoch, env)
  assert.deepEqual(await read(cloud), {})
  assert.deepEqual(await read(routed), {})
  assert.deepEqual(await read({ ...routed, CF_SERVICE_MODE: 'connect-cloud' }), {})
  assert.deepEqual(await read({ ...routed, ...cloud }), { cloudGoogle: true })
})

await test('existing Umami connections stay app-only and cannot enable general Cloud providers', async () => {
  await using f = await fixture()
  const site = {
    workspaceId: randomUUID(),
    domain: 'garten.example',
    id: randomUUID(),
    address: 'https://metrics.example',
    scriptOrigin: 'https://site.example',
    token: randomBytes(32).toString('hex'),
  }
  const input = { linkedUmami: [site] }
  await assert.rejects(parse({ linkedUmami: [site, { ...site, workspaceId: randomUUID() }] }))
  await assert.rejects(parse({ ...input, cloudMetrics: true, external: true }))
  assert.ok((await parse({ ...input, cloudMetrics: true })).cloudMetrics)
  const first = prepareProviders(f, await parse(input))
  const next = prepareAutocomplete({ ...f, providers: first }, true)!
  assert.notEqual(next.id, first.id)
  assert.deepEqual(providerTemplates(first), ['linked-umami.yaml'])
  assert.deepEqual(providerServices(first), [])
  assert.ok(!JSON.stringify(next).includes(site.token))
  removeProviderFiles(f.home, first)
  await copyFile(join(f.secrets, 'linked-umami-' + next.id), join(f.mounts, 'linked-umami'))
  const env = { CF_LINKED_UMAMI: next.id, CF_SERVICE_MODE: 'cloud' }
  const options = await productionProviders(origin, epoch, env, f.mounts)
  assert.deepEqual(options, input)
  assert.deepEqual(adapters(options).providers, ['umami'])
  const id = randomUUID()
  const tracking = { id, origin, epoch, password: randomBytes(32).toString('hex') }
  await writeFile(join(f.mounts, 'tracking'), JSON.stringify(tracking), { mode: 0o600 })
  const both = await productionProviders(origin, epoch, { ...env, CF_TRACKING_ID: id }, f.mounts)
  assert.deepEqual(adapters(both).providers, ['tracking', 'umami'])
  assert.deepEqual(both.linkedUmami, input.linkedUmami)
  await assert.rejects(
    productionProviders(origin, epoch, { ...env, CF_PROVIDER_SET: next.id }, f.mounts),
  )
  await assert.rejects(productionProviders(origin, randomUUID(), env, f.mounts))
  await assert.rejects(productionProviders('https://another.example', epoch, env, f.mounts))
  await assert.rejects(
    productionProviders(origin, epoch, { ...env, CF_LINKED_UMAMI: first.id }, f.mounts),
  )
  removeProviderFiles(f.home, next)
  assert.deepEqual(await readdir(f.secrets), [])
})

await test('unconfigured installations ignore ambient credentials and never delegate visitor trust', async () => {
  await using f = await fixture()
  await writeFile(join(f.mounts, 'providers'), 'unbound')
  const defaults = await productionProviders(
    origin,
    epoch,
    {
      CF_EXTERNAL: 'true',
      CF_PROXY_VISITOR: 'true',
      GOOGLE_CLIENT_SECRET: google.clientSecret,
    },
    f.mounts,
  )
  assert.deepEqual(defaults, {})
  assert.deepEqual(adapters(defaults).providers, [])
  assert.deepEqual(providerTemplates(), [])
  assert.deepEqual(providerServices(), [])
  const id = randomUUID()
  const active = { CF_SUGGESTIONS_ENABLED: '1', CF_SUGGESTION_SET: id }
  assert.deepEqual(await productionProviders(origin, epoch, active, f.mounts), {
    suggestionsEnabled: true,
    suggestionSet: id,
  })
  await assert.rejects(
    productionProviders(origin, epoch, { CF_SUGGESTION_SOURCE: 'google-web' }, f.mounts),
  )
  await assert.rejects(
    productionProviders(origin, epoch, { ...active, CF_SUGGESTION_SOURCE: 'unsupported' }, f.mounts),
  )
  await assert.rejects(productionProviders(origin, epoch, { CF_SUGGESTIONS_ENABLED: '1' }, f.mounts))
  await assert.rejects(productionProviders(origin, epoch, { CF_SUGGESTION_SET: id }, f.mounts))
  await assert.rejects(
    productionProviders(origin, epoch, { ...active, CF_SUGGESTION_SET: 'bad' }, f.mounts),
  )
  await assert.rejects(productionProviders(origin, epoch, { CF_SUGGESTIONS_ENABLED: 'false' }, f.mounts))
  await assert.rejects(productionProviders(origin, epoch, { CF_PROVIDER_SET: 'true' }, f.mounts))
})

await test('controller rejects unsupported switches, implicit Google access and private or malformed suggestion gateways without disclosing input', async () => {
  for (const value of [
    {},
    { external: false },
    { google },
    { external: true, google: { ...google, testing: 'yes' } },
    { external: true, google: { ...google, clientId: google.clientSecret } },
    { external: true, google: { ...google, redirect: origin } },
    { external: true, proxyVisitor: true },
    { tracking: autocomplete },
    { external: true, externalSend: autocomplete.address },
    { autocomplete: { ...autocomplete, token: 'short' } },
    { autocomplete: { direct: 'https://other.example' } },
    { autocomplete: { direct: 'google-web', ...autocomplete } },
    { autocomplete: { direct: 'google-web', token: autocomplete.token } },
    ...[
      'http://gateway.example',
      'http://127.0.0.1:3000',
      'https://127.0.0.1',
      'https://test.internal',
      'https://user@gateway.example',
      'https://gateway.example:4010',
      'https://gateway.example/path',
      'https://gateway.example?query=1',
      'https://gateway.example/#fragment',
    ].map((address) => ({ autocomplete: { ...autocomplete, address } })),
  ])
    await assert.rejects(parse(value), { message: /^Invalid provider configuration\./ })
  for (const input of [Buffer.from(google.clientSecret), Buffer.alloc(16385), Buffer.from([255])]) {
    await assert.rejects(readProviders(Readable.from([input])), {
      message: 'Invalid provider configuration. Supply a private UTF-8 JSON document of at most 16 KiB.',
    })
  }
})

await test('per-service files rotate independently of database credentials and bind Google to the active origin, epoch and selection', async () => {
  await using f = await fixture()
  const original = prepareProviders(f, await parse({ external: true, google, autocomplete }))
  // External providers bring the market worker of the installation account.
  assert.deepEqual(providerTemplates(original), [
    'providers.yaml',
    'market-installation.yaml',
    'suggestions.yaml',
  ])
  assert.deepEqual(providerServices(original), ['market', 'suggestions'])
  assert.deepEqual(Object.keys(original).sort(), ['external', 'google', 'id', 'suggestions'])
  const appFile = join(f.secrets, 'providers-' + original.id)
  const workerFile = join(f.secrets, 'suggestions-' + original.id)
  const appData = await readFile(appFile, 'utf8')
  assert.deepEqual(JSON.parse(appData), { origin, epoch, id: original.id, external: true, google })
  assert.deepEqual(JSON.parse(await readFile(workerFile, 'utf8')), autocomplete)
  if (process.platform !== 'win32') {
    for (const file of [appFile, workerFile]) assert.equal((await stat(file)).mode & 0o777, 0o444)
  }
  const enabled = {
    CF_PROVIDER_SET: original.id,
    CF_SUGGESTIONS_ENABLED: '1',
    CF_SUGGESTION_SET: original.id,
  }
  await assert.rejects(productionProviders(origin, epoch, enabled, f.mounts))
  await copyFile(appFile, join(f.mounts, 'providers'))
  const options = await productionProviders(origin, epoch, enabled, f.mounts)
  assert.deepEqual(options, {
    external: true,
    suggestionsEnabled: true,
    suggestionSet: original.id,
    google,
  })
  await assert.rejects(
    productionProviders(origin, epoch, { ...enabled, CF_SUGGESTION_SET: randomUUID() }, f.mounts),
  )
  assert.deepEqual(adapters(options).providers, [
    'umami',
    'matomo',
    'plausible',
    'cloudflare',
    'gsc',
    'ga4',
  ])
  await assert.rejects(productionProviders(origin, randomUUID(), enabled, f.mounts))
  await assert.rejects(productionProviders('https://different.example', epoch, enabled, f.mounts))
  const next = prepareProviders(f, await parse({ external: true }))
  assert.deepEqual(providerTemplates(next), ['providers.yaml', 'market-installation.yaml'])
  assert.deepEqual(providerServices(next), ['market'])
  assert.notEqual(next.id, original.id)
  await assert.rejects(productionProviders(origin, epoch, { CF_PROVIDER_SET: next.id }, f.mounts))
  removeProviderFiles(f.home, original)
  const suggestions = prepareProviders(f, await parse({ autocomplete }))
  assert.deepEqual(providerTemplates(suggestions), ['suggestions.yaml'])
  assert.deepEqual(await readdir(f.secrets), ['providers-' + next.id, 'suggestions-' + suggestions.id])
  removeProviderFiles(f.home, next)
  removeProviderFiles(f.home, suggestions)
  assert.deepEqual(await readdir(f.secrets), [])
})

await test('direct web suggestions are isolated from analytics and the application receives only the declared mode', async () => {
  await using f = await fixture()
  const direct = 'google-web'
  const set = prepareProviders(f, await parse({ autocomplete: { direct } }))
  assert.deepEqual(set, { id: set.id, direct, external: false, google: false, suggestions: true })
  assert.equal(ProviderSet.safeParse({ ...set, external: true, suggestions: false }).success, false)
  assert.deepEqual(providerTemplates(set), ['suggestions.yaml'])
  assert.deepEqual(await readdir(f.secrets), ['suggestions-' + set.id])
  assert.deepEqual(JSON.parse(await readFile(join(f.secrets, 'suggestions-' + set.id), 'utf8')), {
    direct,
  })
  const env = { CF_SUGGESTIONS_ENABLED: '1', CF_SUGGESTION_SET: set.id }
  assert.deepEqual(
    await productionProviders(origin, epoch, { ...env, CF_SUGGESTION_SOURCE: direct }, f.mounts),
    {
      suggestionsEnabled: true,
      suggestionSet: set.id,
      suggestionDirect: direct,
    },
  )
  assert.deepEqual(
    await productionProviders(origin, epoch, { ...env, CF_SUGGESTION_SOURCE: 'gateway' }, f.mounts),
    {
      suggestionsEnabled: true,
      suggestionSet: set.id,
    },
  )
  removeProviderFiles(f.home, set)
  assert.deepEqual(await readdir(f.secrets), [])
})

await test('each gateway activation gets a fresh scope while a saved deployment keeps its identity', async () => {
  await using f = await fixture()
  const settings = await parse({ autocomplete })
  const first = prepareProviders(f, settings)
  const saved = ProviderSet.parse(JSON.parse(JSON.stringify(first)))
  assert.equal(first.id, saved.id)
  removeProviderFiles(f.home, saved)
  const second = prepareProviders(f, settings)
  assert.notEqual(first.id, second.id)
  assert.deepEqual(await readdir(f.secrets), ['suggestions-' + second.id])
})

await test('startup rejects tampered app files without echoing parser errors or enabling custom transports', async () => {
  await using f = await fixture()
  const id = randomUUID()
  const valid = { id, origin, epoch, external: true }
  const enabled = { CF_PROVIDER_SET: id }
  const file = join(f.mounts, 'providers')
  for (const raw of [
    google.clientSecret,
    'x'.repeat(16385),
    ...[
      { ...valid, external: false },
      { ...valid, google: { ...google, clientId: google.clientSecret } },
      { ...valid, tracking: autocomplete },
      { ...valid, proxyVisitor: true },
      { ...valid, autocomplete },
    ].map((item) => JSON.stringify(item)),
  ]) {
    await writeFile(file, raw, { mode: 0o600 })
    await assert.rejects(productionProviders(origin, epoch, enabled, f.mounts), {
      message: 'Invalid or missing provider configuration for this installation',
    })
  }
})

await test('optional Compose services preserve both proxy layouts and keep each secret out of the other processes', async () => {
  const yaml = (name: string) => readFile(resolve('deploy/templates', name + '.yaml'), 'utf8')
  const base = await yaml('compose')
  assert.match(base, /network_mode: none/)
  assert.match(base, /networks: \[state, cache\]/)
  assert.match(base, /networks: \[frontend, state\]/)
  assert.doesNotMatch(base, /suggestions|provider-outbound|CF_PROVIDER_SET/)
  const app = await yaml('providers')
  assert.match(app, /secrets: \[providers\]/)
  assert.match(app, /provider-outbound: \{\}/)
  assert.match(app, /secrets\/providers-\$\{CF_PROVIDER_SET:\?\}/)
  assert.doesNotMatch(app, /worker|suggestions|ports:/)
  const overlay = await yaml('suggestions')
  const [web = '', worker = ''] = overlay.split(/\n {2}suggestions:\s*\n/)
  assert.match(web, /CF_SUGGESTIONS_ENABLED: '1'/)
  assert.match(web, /CF_SUGGESTION_SOURCE: \$\{CF_SUGGESTION_SOURCE:-gateway\}/)
  for (const service of [web, worker])
    assert.match(service, /CF_SUGGESTION_SET: \$\{CF_PROVIDER_SET:\?\}/)
  assert.doesNotMatch(web, /secrets:|networks:/)
  assert.match(worker, /CF_TASK: suggestions/)
  assert.match(worker, /networks: \[state, suggestions-outbound\]/)
  assert.match(worker, /secrets: \[worker, suggestions\]/)
  assert.match(worker, /secrets\/suggestions-\$\{CF_PROVIDER_SET:\?\}/)
  assert.doesNotMatch(
    worker,
    /ports:|volumes:|valkey|\/srv\/crawl\/bridge|CF_APP_IMAGE|secrets\/providers/,
  )
  assert.match(await yaml('nginx'), /127\.0\.0\.1:\$\{CF_UPSTREAM:\?\}:3000/)
  assert.match(await yaml('caddy'), /networks: \[frontend, ingress\]/)
})

await test('generated proxies protect OAuth queries, preserve host and browser headers and strip visitor claims', () => {
  const caddy = proxyDefinition('caddy', origin, 3110).content
  const nginx = proxyDefinition('nginx', origin, 3110).content
  assert.ok(caddy.includes(origin + ' {'))
  assert.match(caddy, /exclude http\.log\.access http\.log\.error/)
  assert.match(caddy, /header_up -X-Crawl-Visitor/)
  assert.match(caddy, /reverse_proxy app:3000/)
  assert.match(
    nginx,
    /location = \/api\/v1\/google\/callback \{\s+access_log off;\s+error_log \/dev\/null;/,
  )
  assert.match(nginx, /location \^~ \/api\/v1\/github\/ \{\s+access_log off;\s+error_log \/dev\/null;/)
  assert.equal(nginx.match(/proxy_set_header Host \$http_host;/g)?.length, 3)
  assert.equal(nginx.match(/proxy_set_header X-Crawl-Visitor "";/g)?.length, 3)
  assert.equal(nginx.match(/proxy_pass http:\/\/127\.0\.0\.1:3110;/g)?.length, 3)
  for (const proxy of [nginx, caddy])
    assert.doesNotMatch(proxy, /(?:proxy_set_header|header_up)\s+(?:Origin|Cookie|Set-Cookie)\b/i)
})

await test('operator market library grants private snapshots without network access or shared keys', async () => {
  await using f = await fixture()
  const org = OrganizationId.parse(randomUUID()),
    site = WorkspaceId.parse(randomUUID()),
    customer = randomUUID()
  const template = {
    grantId: randomUUID(),
    organizationId: org,
    workspaceId: site,
    customerId: customer,
    expiresAt: Date.now() + 3600000,
    keepCopy: true,
    bodies: [
      {
        kind: 'domainSnapshot',
        domain: 'shop.example',
        date: '2025-11-15',
        origin: 'snapshot',
        partial: false,
        source: 'Private source',
        sourceVersion: '1',
        depth: 100,
        market: { engine: 'google', market: 'DE', device: 'desktop', language: 'de', location: null },
        rows: [{ phrase: 'roses', organic: [{ position: 12, url: 'https://shop.example/garden/' }] }],
      },
    ],
  }
  const file = join(f.home, 'market-library.json')
  const write = (entries: unknown) => writeFile(file, JSON.stringify(entries), { mode: 0o600 })
  const scope = { org, site, customer }
  const settings = await parse({ marketLibrary: true })
  await assert.rejects(parse({ marketLibrary: 'elsewhere.json' }))
  assert.throws(() => prepareProviders(f, settings))
  for (const invalid of [
    [{ ...template, keepCopy: false }],
    [template, template],
    [{ ...template, bodies: [{ ...template.bodies[0], delivery: 'library' }] }],
  ]) {
    await write(invalid)
    assert.throws(() => prepareProviders(f, { ...settings, external: true, google }), {
      message: 'Unable to prepare private provider files',
    })
    assert.deepEqual(await readdir(f.secrets), [])
  }
  await write([template])
  const set = prepareProviders(f, settings)
  assert.equal(JSON.stringify(set).includes('shop.example'), false)
  assert.deepEqual(providerTemplates(set), ['market-library.yaml'])
  assert.deepEqual(providerServices(set), [])
  assert.equal(set.external, false)
  const cfg = { CF_MARKET_LIBRARY: set.id }
  const filename = join(f.mounts, 'market-library')
  await copyFile(join(f.secrets, 'market-library-' + set.id), filename)
  for (const [address, instance, key] of [
    [origin, randomUUID(), set.id],
    [origin, epoch, randomUUID()],
    ['https://other.example', epoch, set.id],
  ] as const) {
    await assert.rejects(productionProviders(address, instance, { CF_MARKET_LIBRARY: key }, f.mounts), {
      message: 'Invalid or missing provider configuration for this installation',
    })
  }
  await assert.rejects(
    productionProviders(origin, epoch, { ...cfg, CF_PROVIDER_SET: randomUUID() }, f.mounts),
  )
  const providers = await productionProviders(origin, epoch, cfg, f.mounts)
  assert.deepEqual(Object.keys(providers), ['marketLibrary'])
  const { marketLibrary } = providers
  assert.ok(marketLibrary)
  const entry = marketLibrary(scope, 'domainSnapshot')[0]
  assert.ok(entry)
  assert.equal(entry.info.delivery, 'library')
  assert.equal(entry.count, 1)
  assert.equal(marketLibrary(scope, 'marketLinks').length, 0)
  assert.equal(marketLibrary({ ...scope, customer: randomUUID() }, 'domainSnapshot').length, 0)
  assert.equal(
    marketLibrary({ ...scope, site: WorkspaceId.parse(randomUUID()) }, 'domainSnapshot').length,
    0,
  )
  assert.equal(
    marketLibrary({ ...scope, org: OrganizationId.parse(randomUUID()) }, 'domainSnapshot').length,
    0,
  )
  const renewed = createMarketLibrary([{ ...template, expiresAt: template.expiresAt + 60000 }])
  assert.equal(renewed(scope, 'domainSnapshot')[0]?.token, entry.token)
  const expired = createMarketLibrary([{ ...template, expiresAt: Date.now() - 1 }])
  assert.deepEqual(expired(scope, 'domainSnapshot'), [])
  const changed = createMarketLibrary([{ ...template, grantId: randomUUID() }])
  assert.notEqual(changed(scope, 'domainSnapshot')[0]?.token, entry.token)
  const tomorrow = createMarketLibrary([
    { ...template, bodies: [{ ...template.bodies[0], date: '2099-12-31' }] },
  ])
  assert.deepEqual(tomorrow(scope, 'domainSnapshot'), [])
  removeProviderFiles(f.home, set)
  assert.deepEqual(await readdir(f.secrets), [])
})

await test('remote market grants require an explicit outbound setting, a matching deployment and an exact entitlement', async () => {
  await using f = await fixture()
  const scope = {
    org: OrganizationId.parse(randomUUID()),
    site: WorkspaceId.parse(randomUUID()),
    customer: randomUUID(),
  }
  const gateway = {
    origin: 'https://licensed.example',
    bearer: randomBytes(32).toString('hex'),
    kinds: ['domainSnapshot'],
    maximumCents: 0,
  }
  const grant = {
    grantId: randomUUID(),
    organizationId: scope.org,
    workspaceId: scope.site,
    customerId: scope.customer,
    keepCopy: true,
    expiresAt: Date.now() + 3600000,
    gateway,
  }
  const selection = MarketSelection.parse({
    kind: 'domainSnapshot',
    domain: 'shop.example',
    market: { engine: 'google', market: 'DE', device: 'desktop', language: 'de', location: null },
    from: '2025-11-01',
    to: '2025-11-30',
    page: 1,
  })
  const allowed = { external: true }
  for (const other of [
    { origin: 'http://licensed.example' },
    { origin: 'https://127.0.0.1' },
    { origin: 'https://licensed.example/other' },
    { maximumCents: 1 },
    { bearer: '' },
  ]) {
    assert.throws(() => createMarketLibrary([{ ...grant, gateway: { ...gateway, ...other } }], allowed))
  }
  assert.throws(() => createMarketLibrary([grant, grant], allowed))
  await writeFile(join(f.home, 'market-library.json'), JSON.stringify([grant]), { mode: 0o600 })
  assert.throws(() => prepareProviders(f, { marketLibrary: true }))
  const set = prepareProviders(f, { marketLibrary: true, external: true })
  for (const name of ['providers', 'market-library'])
    await copyFile(join(f.secrets, name + '-' + set.id), join(f.mounts, name))
  const env = { CF_MARKET_LIBRARY: set.id }
  await assert.rejects(productionProviders(origin, epoch, env, f.mounts))
  const config = await productionProviders(origin, epoch, { ...env, CF_PROVIDER_SET: set.id }, f.mounts)
  const library = config.marketLibrary
  assert.ok(library)
  assert.equal(library.gateway(scope, selection)?.offer.host, 'licensed.example')
  assert.equal(library.gateway(scope, { ...selection, kind: 'marketLinks' }), undefined)
  assert.equal(library.gateway({ ...scope, customer: randomUUID() }, selection), undefined)
  assert.equal(
    createMarketLibrary([{ ...grant, expiresAt: 1 }], allowed).gateway(scope, selection),
    undefined,
  )
  assert.equal(
    JSON.stringify([config, set, library.gateway(scope, selection)?.offer]).includes(gateway.bearer),
    false,
  )
})
