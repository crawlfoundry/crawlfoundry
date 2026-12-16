import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { productionProviders } from '../../apps/server/src/production-providers.ts'

await test('local model configuration requires explicit opt-in and accepts neither a remote host nor a key', async () => {
  const origin = 'https://installation.example'
  const epoch = randomUUID()
  const config = { local: true, model: 'local-qa:1', port: 11434, maximumCents: 0 }
  const parse = (value: unknown) =>
    productionProviders(origin, epoch, { CF_VISIBILITY_LOCAL: JSON.stringify(value) })
  assert.deepEqual(await productionProviders(origin, epoch, {}), {})
  assert.deepEqual(await parse(config), { visibility: config })
  for (const patch of [
    { local: false },
    { maximumCents: 1 },
    { url: 'https://other.example' },
    { key: 'dummy' },
    { port: 443 },
  ])
    await assert.rejects(parse({ ...config, ...patch }), /Invalid or missing provider configuration/u)
})
