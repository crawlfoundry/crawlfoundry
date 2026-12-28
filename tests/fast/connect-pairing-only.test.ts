import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { connectLinks, Database } from '@crawlfoundry/database'
import { exportKey, identity, linkClient, RelayUnavailable } from '@crawlfoundry/core/connect-relay'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { relayProfile, RelaySettingsError } from '../../packages/core/src/connect-relay/config.ts'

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
