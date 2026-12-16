import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { PgBoss } from 'pg-boss'
import { keywordSource, readLocalSupplier } from '@crawlfoundry/core/dataforseo'
import type { Database } from '@crawlfoundry/database'
import { runSupplierWorker } from '@crawlfoundry/worker/run'
import { mountedSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { productionProviders } from '../../apps/server/src/production-providers.ts'
import { withoutService } from '../../deploy/optional-services.ts'
import {
  prepareAutocomplete,
  prepareProviders,
  providerServices,
  providerTemplates,
  readProviders,
  removeProviderFiles,
} from '../../deploy/providers.ts'

const origin = 'https://installation.example'
const epoch = randomUUID()
const supplier = {
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
  origin: 'https://supplier.example',
  bearer: randomBytes(32).toString('hex'),
  simulated: false,
  priceVersion: 1,
  validUntil: Date.now() + 3600000,
  dailyBudgetCents: 10000,
  domainSnapshot: { maximumCents: 17, rows: 2000 },
  marketLinks: { maximumCents: 9, rows: 2000 },
}
const parse = (input: unknown) => readProviders(Readable.from([Buffer.from(JSON.stringify(input))]))

await test('market credentials and egress stay separate from the audit worker', async () => {
  const yaml = (name: string) => readFile(resolve('deploy/templates', name + '.yaml'), 'utf8')
  const base = await yaml('compose')
  assert.match(base, /networks: \[state, cache\]/)
  assert.doesNotMatch(base, /market-supplier|market-outbound/)
  const overlay = await yaml('market-supplier')
  const [web = '', worker = ''] = overlay.split(/\n {2}market:\s*\n/)
  for (const service of [web, worker])
    assert.match(service, /CF_MARKET_SUPPLIER: \$\{CF_PROVIDER_SET:\?\}/)
  assert.match(web, /secrets: \[market-supplier\]/)
  assert.match(worker, /CF_TASK: market/)
  assert.match(worker, /secrets: \[worker, market-supplier\]/)
  assert.match(worker, /networks: \[state, market-outbound\]/)
  assert.doesNotMatch(worker, /ports:|volumes:|valkey|browser|suggestions/)
})

async function installation(t: TestContext) {
  const staging = resolve('.agent-work/staging')
  await mkdir(staging, { recursive: true })
  const parent = await realpath(staging)
  const home = await mkdtemp(join(parent, 'market-deploy-'))
  t.after(async () => {
    assert.equal(dirname(home), parent)
    assert.equal(await realpath(home), home)
    await rm(home, { recursive: true, maxRetries: 3 })
  })
  const secrets = join(home, 'secrets')
  await mkdir(secrets, { mode: 0o700 })
  return { home, epoch, origin }
}

await test('paid market service requires explicit external selection and a private production profile', async (t) => {
  await assert.rejects(parse({ marketSupplier: true }))
  await assert.rejects(parse({ marketSupplier: supplier, external: true }))
  const settings = await parse({ marketSupplier: true, external: true })
  const target = await installation(t)
  const { home } = target
  const secrets = join(home, 'secrets')
  const file = join(home, 'market-supplier.json')
  const simulated = { ...supplier, simulated: true }
  for (const invalid of [
    simulated,
    { ...supplier, keepCopy: false },
    { ...supplier, dailyBudgetCents: 0 },
  ]) {
    await writeFile(file, JSON.stringify(invalid), { mode: 0o600 })
    assert.throws(() => prepareProviders(target, settings), {
      message: 'Unable to prepare private provider files',
    })
    assert.deepEqual(await readdir(secrets), [])
  }
  await writeFile(file, JSON.stringify(supplier))
  const providers = prepareProviders(target, settings)
  assert.deepEqual(providerTemplates(providers), ['providers.yaml', 'market-supplier.yaml'])
  assert.deepEqual(providerServices(providers), ['market'])
  assert.ok(!JSON.stringify(providers).includes(supplier.bearer))
  const fallback = withoutService({ providers, tracking: undefined }, 'market')
  assert.deepEqual(providerTemplates(fallback.providers), ['providers.yaml'])
  assert.equal(providers.marketSupplier, true)

  // Changing suggestions rotates the active copy, even when the import was edited.
  await writeFile(file, JSON.stringify(simulated))
  const rotated = prepareAutocomplete({ ...target, providers }, true)
  assert.ok(rotated?.marketSupplier && rotated.suggestions)
  const { id } = rotated
  for (const name of ['providers', 'market-supplier'])
    await copyFile(join(secrets, name + '-' + id), join(home, name))
  const env = { CF_PROVIDER_SET: id, CF_MARKET_SUPPLIER: id }
  assert.deepEqual(await productionProviders(origin, epoch, { CF_PROVIDER_SET: id }, home), {
    external: true,
  })
  const options = await productionProviders(origin, epoch, env, home)
  assert.ok(options.marketSupplier)
  assert.deepEqual(options.marketSupplier, supplier)
  assert.equal(options.keywordRates, undefined)
  assert.equal(keywordSource(options.marketSupplier), undefined)
  assert.deepEqual(await mountedSupplier(env, origin, epoch, home), supplier)
  await assert.rejects(productionProviders(origin, epoch, { CF_MARKET_SUPPLIER: id }, home))
  await assert.rejects(mountedSupplier({ ...env, CF_PROVIDER_SET: randomUUID() }, origin, epoch, home))
  await assert.rejects(mountedSupplier(env, origin, randomUUID(), home))
  await assert.rejects(mountedSupplier(env, 'https://other.example', epoch, home))
  await rm(join(home, 'market-supplier'))
  await writeFile(
    join(home, 'market-supplier'),
    JSON.stringify({ id, epoch, origin, config: simulated }),
  )
  await assert.rejects(productionProviders(origin, epoch, env, home), {
    message: 'Invalid or missing provider configuration for this installation',
  })
  removeProviderFiles(home, providers)
  removeProviderFiles(home, rotated)
  assert.deepEqual(await readdir(secrets), [])
})

await test('developer and rotated production credentials bind the same keyword rates and worker', async (t) => {
  const target = await installation(t)
  const { home } = target
  const config = {
    provider: 'dataforseo',
    organizationId: supplier.organizationId,
    workspaceId: supplier.workspaceId,
    customerId: supplier.customerId,
    grantId: supplier.grantId,
    keepCopy: true,
    validUntil: supplier.validUntil,
    priceVersion: 1,
    dailyBudgetCents: 500,
    eurPerUsd: '0.95',
    login: 'user@example.org',
    password: randomBytes(18).toString('hex'),
    keywords: true,
    domainSnapshot: { rows: 50 },
  }
  assert.equal(await readLocalSupplier(home), undefined)
  const localFile = join(home, 'dataforseo.json')
  for (const invalid of [
    JSON.stringify({ ...config, dailyBudgetCents: 501 }),
    JSON.stringify({ ...config, keepCopy: false }),
    JSON.stringify(config).padEnd(16385),
    '{',
  ]) {
    await writeFile(localFile, invalid, { mode: 0o600 })
    await assert.rejects(readLocalSupplier(home), {
      message: 'Invalid local market supplier configuration',
    })
  }
  for (const file of ['dataforseo.json', 'market-supplier.json'])
    await writeFile(join(home, file), JSON.stringify(config), { mode: 0o600 })
  const local = await readLocalSupplier(home)
  assert.ok(local)
  const providers = prepareProviders(target, await parse({ marketSupplier: true, external: true }))
  const active = prepareAutocomplete({ ...target, providers }, true)
  assert.ok(active?.marketSupplier)
  const { id } = active
  for (const name of ['providers', 'market-supplier'])
    await copyFile(join(home, 'secrets', name + '-' + id), join(home, name))
  const env = { CF_PROVIDER_SET: id, CF_MARKET_SUPPLIER: id }
  const app = await productionProviders(origin, epoch, env, home)
  const worker = await mountedSupplier(env, origin, epoch, home)
  assert.deepEqual(app.marketSupplier, worker)
  assert.equal(app.keywordRates?.simulated, false)
  assert.deepEqual(keywordSource(local)?.rates, app.keywordRates)
  assert.deepEqual(keywordSource(worker)?.rates, app.keywordRates)
  for (const value of [active, app.keywordRates])
    for (const secret of [config.login, config.password])
      assert.ok(!JSON.stringify(value).includes(secret))

  // No network or database. Keep both initial checks pending past their timers.
  t.mock.timers.enable({ apis: ['setInterval'] })
  const queues: string[] = []
  const waiting = Promise.withResolvers<unknown>()
  const queue = new PgBoss({ connectionString: 'postgres://localhost:1/test' })
  t.mock.method(queue, 'work', (name: string) => queues.push(name))
  const unexpected = () => assert.fail('Unexpected worker database access')
  let checks = 0
  let closed = false
  const db: Database = {
    entry: unexpected,
    read: unexpected,
    write: unexpected,
    listen: unexpected,
    queue,
    process: <T>() => {
      checks++
      return waiting.promise as Promise<T>
    },
    close: () => {
      closed = true
      return Promise.resolve()
    },
  }
  const stop = await runSupplierWorker(db, worker)
  assert.deepEqual(queues, ['market-data-v1', 'keyword-data-v1'])
  t.mock.timers.tick(10000)
  assert.equal(checks, 2)
  const stopped = stop()
  assert.equal(closed, false)
  waiting.resolve([])
  await stopped
  assert.equal(closed, true)
  t.mock.timers.tick(10000)
  assert.equal(checks, 2)
})
