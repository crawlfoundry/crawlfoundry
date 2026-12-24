import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { openProfile } from '@crawlfoundry/core/provider-settings'

await test('every kind of market service receives the suggestion source for keyword research', async () => {
  for (const name of ['market-installation', 'market-supplier', 'connect-local', 'cloud-metrics']) {
    const overlay = await readFile(resolve('deploy/templates', name + '.yaml'), 'utf8')
    const market = overlay.split(/\n {2}market:\s*\n/)[1] ?? ''
    assert.match(market, /CF_SUGGESTION_SOURCE: \$\{CF_SUGGESTION_SOURCE:-\}/, name)
  }
})

await test('without a key only a suggestion source without a secret is available', () => {
  const row = { grantId: 'g', version: 1, sealed: null, priceVersion: null, validUntil: null }
  const read = (rows: unknown[]) => openProfile(rows as Parameters<typeof openProfile>[0])
  assert.deepEqual(read([{ ...row, kind: 'autocomplete', settings: { mode: 'direct' } }]), {
    ai: {},
    autocomplete: { direct: 'google-web' },
  })
  const sealed = { ...row, sealed: 'x' }
  assert.deepEqual(
    read([
      {
        ...sealed,
        kind: 'autocomplete',
        settings: { mode: 'gateway', address: 'https://gateway.example' },
      },
      { ...sealed, kind: 'openrouter', settings: {} },
    ]),
    { ai: {} },
  )
})

await test('the local system starts no worker that the worker image does not start', async () => {
  const local = await readFile(resolve('tools/local.ts'), 'utf8')
  const image = (
    await Promise.all(
      ['main', 'run'].map((name) => readFile(resolve('apps/worker/src', name + '.ts'), 'utf8')),
    )
  ).join('\n')
  const started = [
    ...local.matchAll(/const \{([^}]+)\} = await import\('@crawlfoundry\/worker\/[^']+'\)/g),
  ].flatMap((match) => match[1]!.split(',').map((name) => name.trim()))
  assert.ok(started.includes('researchWorker'))
  for (const name of started.filter((entry) => /(Worker|Supplier|Agent)$/.test(entry)))
    assert.match(image, new RegExp('\\b' + name + '\\('), name)
})
