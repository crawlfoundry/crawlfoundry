import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, readFile, writeFile, unlink, mkdir, readdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { z } from 'zod'
import { withoutService } from '../../deploy/optional-services.ts'
import {
  checkMarketFiles,
  prepareAutocomplete,
  prepareProviders,
  providerServices,
  providerTemplates,
  readProviders,
  removeProviderFiles,
} from '../../deploy/providers.ts'
import { cloudPreflight } from '../../deploy/cloud-metrics-lab.ts'
import { labProfile, rehearse } from '../../tools/cloud-metrics-lab.ts'

await test('Cloud preflight compares both private files and rejects other modes, accounts and installations', async () => {
  await using stack = new AsyncDisposableStack()
  const { directory, env, home } = await labProfile(stack)
  const check = (patch: NodeJS.ProcessEnv = {}) => cloudPreflight(directory, { ...env, ...patch })
  const cardPath = join(directory, 'cloud-card')
  const supplierPath = join(directory, 'cloud-supplier')
  const raw = await readFile(supplierPath, 'utf8')
  const { card, account } = z
    .object({
      card: z.record(z.string(), z.unknown()),
      account: z.object({ login: z.string(), password: z.string() }),
    })
    .parse(JSON.parse(raw))
  const ok = await check()
  assert.deepEqual(Object.keys(ok).sort(), ['accountHash', 'accountId', 'priceVersion', 'validUntil'])
  assert.match(ok.accountHash, /^[a-f0-9]{64}$/)
  assert.notEqual(ok.accountHash, card.approvedLoginHash)
  for (const patch of [
    { CF_SERVICE_MODE: 'selfhost' },
    { CF_SERVICE_MODE: 'connect-cloud' },
    { CF_MARKET_MODE: 'installation' },
    { CF_MARKET_SUPPLIER: randomUUID() },
    { CF_CONNECT_PROFILE: randomUUID() },
    { CF_PROVIDER_SET: randomUUID() },
    { CF_EPOCH: randomUUID() },
    { CF_ORIGIN: 'https://other.example' },
    { CF_ORIGIN: 'http://cloud-metrics.example' },
  ])
    await assert.rejects(check(patch))
  for (const changed of [
    { card, account: { ...account, login: 'other@cloud.invalid' } },
    { card: { ...card, priceVersion: 3 }, account },
    { card: { ...card, connectLoginHash: 'a'.repeat(64) }, account },
    { card, account, endpoint: 'https://other.example' },
  ]) {
    await writeFile(supplierPath, JSON.stringify(changed))
    await assert.rejects(check(), {
      message: 'Review the isolated Cloud profile, permissions and installation identity',
    })
  }
  for (const patch of [
    { connectLoginHash: card.approvedLoginHash },
    { origin: 'http://cloud-metrics.example' },
    { validUntil: Date.now() - 1 },
    { account },
  ]) {
    const next = { ...card, ...patch }
    await writeFile(cardPath, JSON.stringify(next))
    await writeFile(supplierPath, JSON.stringify({ card: next, account }))
    await assert.rejects(check(typeof patch.origin === 'string' ? { CF_ORIGIN: patch.origin } : {}))
  }
  await writeFile(cardPath, JSON.stringify(card))
  await writeFile(supplierPath, raw)
  const twin = join(home, 'copy')
  await link(supplierPath, twin)
  stack.defer(() => unlink(twin))
  await assert.rejects(check())
})

await test('the Cloud installer binds both files to the approved installation, rotates only active copies and can disable an expired profile', async () => {
  await using stack = new AsyncDisposableStack()
  const { directory, env, home, epoch } = await labProfile(stack)
  const target = { home, epoch, origin: env.CF_ORIGIN, cloud: true as const }
  const secrets = join(home, 'secrets')
  await mkdir(secrets, { mode: 0o700 })
  stack.defer(() => rmdir(secrets))
  const parse = (input: string) => readProviders(Readable.from([Buffer.from(input)]))
  for (const bad of ['{"external":true}', '{"marketLibrary":true}', '{"cloudMetrics":false}'])
    await assert.rejects(parse('{"cloudMetrics":true,' + bad.slice(1)))
  const input = await parse('{"cloudMetrics":true}')
  for (const other of [
    { ...target, cloud: undefined },
    { ...target, epoch: randomUUID() },
    { ...target, origin: 'https://other.example' },
  ])
    assert.throws(() => prepareProviders(other, input))
  const original = join(directory, 'cloud-card')
  const card = await readFile(original, 'utf8')
  await writeFile(original, '{"origin":"https://other.example",' + card.slice(1))
  assert.throws(() => prepareProviders(target, input))
  assert.deepEqual(await readdir(secrets), [])
  await writeFile(original, card)
  const providers = prepareProviders(target, input)
  stack.defer(() => removeProviderFiles(home, providers))
  assert.deepEqual(providerServices(providers), ['market'])
  assert.deepEqual(providerTemplates(providers), ['cloud-metrics.yaml', 'cloud-supplier.yaml'])
  assert.equal(withoutService({ providers }, 'market').providers, undefined)
  const check = () => checkMarketFiles({ ...target, providers })
  check()
  const active = join(secrets, 'cloud-card-' + providers.id)
  assert.deepEqual(JSON.parse(await readFile(active, 'utf8')), JSON.parse(card))
  assert.doesNotMatch(JSON.stringify(providers), /login|account|password/i)
  await writeFile(original, '{}')
  const enabled = prepareAutocomplete({ ...target, providers }, true)
  assert.ok(enabled)
  stack.defer(() => removeProviderFiles(home, enabled))
  assert.notEqual(enabled.id, providers.id)
  checkMarketFiles({ ...target, providers: enabled })
  assert.deepEqual(providerServices(enabled), ['market', 'suggestions'])
  assert.deepEqual(providerServices(withoutService({ providers: enabled }, 'market').providers), [
    'suggestions',
  ])
  const rotated = prepareAutocomplete({ ...target, providers: enabled }, false)
  assert.ok(rotated)
  stack.defer(() => removeProviderFiles(home, rotated))
  assert.deepEqual(providerServices(rotated), ['market'])
  await unlink(active)
  const old = z.record(z.string(), z.unknown()).parse(JSON.parse(card))
  await writeFile(active, JSON.stringify({ ...old, validUntil: Date.now() - 1 }), { mode: 0o400 })
  assert.throws(check)
  removeProviderFiles(home, providers)
  removeProviderFiles(home, enabled)
  removeProviderFiles(home, rotated)
  assert.deepEqual(await readdir(secrets), [])
})

await test('the disposable Cloud app and dedicated worker start with no credit, order or supplier call', async () => {
  assert.deepEqual(await rehearse(false), {
    app: 'ready',
    market: 'ready',
    compose: 'skipped',
    providerCalls: 0,
    purchases: 0,
  })
})
