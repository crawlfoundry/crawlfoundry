import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { startMarketSource } from '../../tools/market-source.ts'

const market = { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null }
const target = { domain: 'shop.example', market }
const query = {
  ...target,
  kind: 'domainSnapshot',
  from: '2025-01-01',
  to: '2025-01-31',
  maximumCents: 0,
}
const info = { ...target, date: query.from, origin: 'snapshot', source: 'Catalogue', partial: false }
const domain = { ...info, kind: query.kind, depth: 10, rows: [{ phrase: 'Rose', organic: [] }] }
const links = { ...info, kind: 'marketLinks', links: [], total: 0 }

async function setup(t: TestContext) {
  const root = resolve('.agent-work/staging')
  await mkdir(root, { recursive: true })
  const home = await mkdtempDisposable(join(root, 'market-source-'))
  const token = randomUUID()
  const server = await startMarketSource(home.path, token)
  t.after(async () => {
    await server[Symbol.asyncDispose]()
    await home.remove()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  assert.equal(address.address, '127.0.0.1')
  const url = 'http://127.0.0.1:' + address.port + '/v1/market/latest'
  function post(input: unknown, headers: Record<string, string> = {}) {
    return fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'idempotency-key': 'a'.repeat(64),
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(input),
    })
  }
  const path = join(home.path, target.domain + '.json')
  return { post, path, save: (data: unknown) => writeFile(path, JSON.stringify(data)) }
}

await test('latest observation includes partial updates, checks the entire market and reads again on retry', async (t) => {
  const { post, save } = await setup(t)
  const none = { maximumCents: 0, body: null }
  assert.deepEqual(await (await post(query)).json(), none)
  await save([domain, links, { ...domain, date: query.to, market: { ...market, location: 'Bonn' } }])
  const response = await post(query)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { maximumCents: 0, body: domain })
  assert.deepEqual(await (await post({ ...query, kind: links.kind })).json(), {
    maximumCents: 0,
    body: links,
  })
  const latest = { ...domain, date: query.to, partial: true, total: 7 }
  await save([latest, domain, { ...domain, date: '2025-02-01' }])
  assert.deepEqual(await (await post(query)).json(), { maximumCents: 0, body: latest })
  assert.deepEqual(
    await (await post({ ...query, market: { ...market, device: 'mobile' } })).json(),
    none,
  )
})

await test('requires an explicit credential, idempotency key and strictly scoped free lookup', async (t) => {
  await assert.rejects(startMarketSource(resolve('.'), ''), /credential/)
  const { post } = await setup(t)
  assert.equal((await post(query, { authorization: 'Bearer ' + randomUUID() })).status, 401)
  assert.equal((await post(query, { 'idempotency-key': 'A'.repeat(64) })).status, 400)
  assert.equal((await post(query, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post('x'.repeat(4096))).status, 413)
  for (const fields of [
    { page: 1 },
    { domain: '../shop.example' },
    { maximumCents: 1 },
    { from: '2025-02-01' },
  ])
    assert.equal((await post({ ...query, ...fields })).status, 400)
})

await test('fails closed on invalid, ambiguous, misfiled or linked data without disclosing details', async (t) => {
  const { post, save, path } = await setup(t)
  for (const item of [
    domain,
    { ...domain, delivery: 'library' },
    { ...domain, domain: 'other.example' },
    { ...domain, rows: [] },
  ]) {
    await save([domain, item])
    const response = await post(query)
    assert.equal(response.status, 503)
    assert.equal(await response.text(), '')
  }
  await save([domain])
  await link(path, path + '.alias')
  assert.equal((await post(query)).status, 503)
})
