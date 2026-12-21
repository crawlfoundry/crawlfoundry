import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { z } from 'zod'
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

await test('the disposable Cloud app and dedicated worker start with no credit, order or supplier call', async () => {
  assert.deepEqual(await rehearse(false), {
    app: 'ready',
    market: 'ready',
    compose: 'skipped',
    providerCalls: 0,
    purchases: 0,
  })
})
