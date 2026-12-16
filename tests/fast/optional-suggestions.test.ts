import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { prepareAutocomplete, prepareProviders, removeProviderFiles } from '../../deploy/providers.ts'

async function fixture() {
  const staging = resolve('.agent-work/staging')
  await mkdir(staging, { recursive: true })
  const parent = await realpath(staging)
  const home = await mkdtemp(join(parent, 'autocomplete-'))
  const secrets = join(home, 'secrets')
  await mkdir(secrets, { mode: 0o700 })
  return {
    home,
    secrets,
    epoch: randomUUID(),
    origin: 'https://installation.example',
    async [Symbol.asyncDispose]() {
      assert.equal(dirname(home), parent)
      assert.equal(await realpath(home), home)
      await rm(home, { recursive: true, maxRetries: 3 })
    },
  }
}

await test('direct suggestions are opt-in and an identical selection never rotates the files', async () => {
  await using f = await fixture()
  assert.equal(prepareAutocomplete(f, false), undefined)
  const providers = prepareAutocomplete(f, true)
  assert.ok(providers)
  assert.equal(providers.direct, 'google-web')
  assert.equal(prepareAutocomplete({ ...f, providers }, true), providers)
  assert.equal(prepareAutocomplete({ ...f, providers }, false), undefined)
  // The controller retires the previous files only after it has switched the installation.
  assert.deepEqual(await readdir(f.secrets), ['suggestions-' + providers.id])
})

await test('a direct request never replaces an existing gateway silently', async () => {
  await using f = await fixture()
  const providers = prepareProviders(f, {
    autocomplete: { address: 'https://gateway.example', token: randomBytes(32).toString('hex') },
    external: true,
  })
  const files = await readdir(f.secrets)
  assert.throws(
    () => prepareAutocomplete({ ...f, providers }, true),
    /Disable the current autocomplete gateway/,
  )
  assert.deepEqual(await readdir(f.secrets), files)
  const off = prepareAutocomplete({ ...f, providers }, false)
  assert.ok(off?.external)
  assert.equal(off.suggestions, false)
  assert.equal(prepareAutocomplete({ ...f, providers: off }, false), off)
})

await test('only bound Google and market copies survive a toggle, without rereading the mutable source', async () => {
  await using f = await fixture()
  const google = {
    clientId: 'demo.apps.googleusercontent.com',
    clientSecret: randomBytes(32).toString('hex'),
    testing: true,
  }
  const entries = [
    {
      grantId: randomUUID(),
      customerId: randomUUID(),
      workspaceId: randomUUID(),
      organizationId: randomUUID(),
      keepCopy: true,
      expiresAt: Date.now() + 3600000,
      bodies: [
        {
          kind: 'marketLinks',
          links: [],
          total: 0,
          date: '2025-11-15',
          domain: 'shop.example',
          origin: 'snapshot',
          partial: false,
          source: 'Test',
          market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
        },
      ],
    },
  ]
  const file = join(f.home, 'market-library.json')
  await writeFile(file, JSON.stringify(entries), { mode: 0o600 })
  const providers = prepareProviders(f, { external: true, google, marketLibrary: true })
  await writeFile(file, '[]')
  const original = await readdir(f.secrets)
  const error = { message: 'Unable to prepare private provider files' }
  for (const change of [{ epoch: randomUUID() }, { origin: 'https://wrong.example' }])
    assert.throws(() => prepareAutocomplete({ ...f, providers, ...change }, true), error)
  assert.throws(
    () => prepareAutocomplete({ ...f, providers: { ...providers, google: false } }, true),
    error,
  )
  assert.deepEqual(await readdir(f.secrets), original)

  const on = prepareAutocomplete({ ...f, providers }, true)
  assert.ok(on)
  removeProviderFiles(f.home, providers)
  const off = prepareAutocomplete({ ...f, providers: on }, false)
  assert.ok(off)
  for (const set of [on, off]) {
    const binding = { id: set.id, epoch: f.epoch, origin: f.origin }
    const read = async (name: string): Promise<unknown> =>
      JSON.parse(await readFile(join(f.secrets, name + '-' + set.id), 'utf8'))
    assert.deepEqual(await read('providers'), { ...binding, external: true, google })
    assert.deepEqual(await read('market-library'), { ...binding, entries })
    assert.ok(set.external && set.google && set.marketLibrary)
    assert.notEqual(set.id, providers.id)
  }
  assert.notEqual(on.id, off.id)
  removeProviderFiles(f.home, on)
  const missing = join(f.secrets, 'market-library-' + off.id)
  await rm(missing, { force: true })
  assert.throws(() => prepareAutocomplete({ ...f, providers: off }, true), error)
  assert.deepEqual(await readdir(f.secrets), ['providers-' + off.id])
})
