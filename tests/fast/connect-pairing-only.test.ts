import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempDisposable, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { connectLinks, Database } from '@crawlfoundry/database'
import { exportKey, identity, linkClient, RelayUnavailable } from '@crawlfoundry/core/connect-relay'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import {
  mountedConfig,
  relayProfile,
  RelaySettingsError,
} from '../../packages/core/src/connect-relay/config.ts'

const signing = identity()
const settings = {
  mode: 'pairing-only',
  cloud: 'https://app.example',
  key: exportKey(signing.privateKey),
  nextPublicKey: null,
}

await test('pairing-only is explicit and accepts neither accounts nor prices', () => {
  const config = relayProfile(settings)
  assert.equal(config.identity.publicKey, signing.publicKey)
  assert.ok(!('accounts' in config))
  for (const change of [
    { mode: undefined },
    { mode: 'other' },
    { cloud: 'http://app.example' },
    { key: '' },
    { dataforseo: {} },
    { openrouter: null },
    { mail: {} },
    { priceVersion: 1 },
  ])
    assert.throws(() => relayProfile({ ...settings, ...change }), RelaySettingsError)
})

await test('a separate tracker secret only works in its installation and epoch', async () => {
  await using dir = await mkdtempDisposable('.agent-work/staging/relay-profile-')
  const save = (file: string, data: object) =>
    writeFile(join(dir.path, file), JSON.stringify(data), { mode: 0o600 })
  const profile = {
    id: randomUUID(),
    epoch: randomUUID(),
    location: 'Test region',
    publicOrigin: 'https://connect.example',
    origin: 'http://connect-umami:3000',
    scriptKey: '3'.repeat(64),
    password: 'e'.repeat(64),
  }
  const env = { CF_CONNECT_UMAMI_ID: profile.id, CF_EPOCH: profile.epoch }
  await save('connect-relay', settings)
  await assert.rejects(mountedConfig(dir.path, env))
  await save('connect-umami', profile)
  assert.equal((await mountedConfig(dir.path, {})).tracking, undefined)
  assert.equal((await mountedConfig(dir.path, env)).tracking?.location, profile.location)
  for (const change of [{ CF_CONNECT_UMAMI_ID: randomUUID() }, { CF_EPOCH: randomUUID() }])
    await assert.rejects(mountedConfig(dir.path, { ...env, ...change }), RelaySettingsError)
  for (const change of [
    { origin: 'http://umami:3000' },
    { scriptKey: profile.password },
    { scriptKey: undefined },
    { origin: 'http://connect-umami:3001' },
    { publicOrigin: 'http://connect.example' },
    { publicOrigin: 'https://internal.local' },
    { publicOrigin: 'https://connect.example/subpage' },
    { location: '' },
  ]) {
    await save('connect-umami', { ...profile, ...change })
    await assert.rejects(mountedConfig(dir.path, env), RelaySettingsError)
  }
})

await test('pairing-only leaves old purchases for reconciliation by the selling relay', async () => {
  const key = identity()
  const store: Partial<connectLinks.RelayStore> = {
    signer: () => Promise.resolve(key.publicKey),
    sale: () => Promise.resolve({ state: 'sent' } as connectLinks.SaleView),
  }
  const relay = createRelay({
    config: relayProfile(settings),
    db: {} as Database,
    store: store as connectLinks.RelayStore,
  })
  const client = linkClient(
    async (path, body) => {
      const result = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
      assert.equal(result.status, 503)
      return { status: result.status, body: await result.json() }
    },
    [signing],
    { installation: randomUUID(), epoch: randomUUID(), link: randomUUID(), key },
    { wait: () => Promise.resolve() },
  )
  const operation = randomUUID()
  await assert.rejects(client.close(operation), RelayUnavailable)
  await assert.rejects(client.part({ action: 'fetch', operation, part: 1 }), RelayUnavailable)
  await relay.sweep()
})
