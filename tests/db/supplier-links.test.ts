import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { json } from 'node:stream/consumers'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { LinkDataQuoteRequest, LinkPart } from '@crawlfoundry/contracts/data-suppliers'
import { LinkData } from '@crawlfoundry/contracts/link-report'
import { digest, discoveryRunner, exportService, exportSources } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { linkDataService } from '@crawlfoundry/core/link-insights'
import {
  installationMeter,
  providerHub,
  providerSettingsService,
} from '@crawlfoundry/core/provider-settings'
import type { Database, Principal } from '@crawlfoundry/database'
import { links } from '../contracts/market-snapshot.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'
import { setup, type TestSystem } from '../setup.ts'
import { code } from './keyword-discovery-fixture.ts'
import { marketReceipt } from './market-channel-fixture.ts'

const domain = links.domain
const request = { domain, parts: LinkPart.options, limit: 100 }
const consent = ({
  id,
  maximumCents,
  priceVersion,
}: {
  id: string
  maximumCents: number
  priceVersion: number
}) => ({ id, maximumCents, priceVersion, confirmed: true })

async function world(t: TestSystem) {
  const { owner } = t.fixture
  const stub = seRankingStub()
  const key = randomBytes(32)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const settings = providerSettingsService(t.app, key, providerHub(t.app, key), stub.check)
  const worker = await t.worker()
  const hub = providerHub(worker, key)
  const runner = discoveryRunner(worker, {
    profile: () => hub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(worker),
    supplier: hub.supplier,
    receiptDelays: [],
    send: { seranking: (input) => stub.send(input) },
  })
  const connect = async () => {
    const saved = await settings.save(owner, {
      kind: 'seranking',
      version: 0,
      settings: { eurPer1000Units: '0.18', dailyLimitCents: 10000, monthlyLimitCents: 10000 },
      secret: seRankingKey,
    })
    assert.ok(saved.ok)
    await hub.refresh()
  }
  return {
    service: linkDataService(t.app),
    stub,
    connect,
    runner,
    [Symbol.asyncDispose]: () => worker.close(),
  }
}

async function firstSupplier(t: TestSystem) {
  const id = randomUUID()
  const body = {
    ...links,
    delivery: 'purchase',
    total: 2,
    links: ['/', '/different'].map((path, i) => ({
      from: 'https://ref.example/' + i,
      to: 'https://' + domain + path,
      anchor: null,
      first: null,
      lost: null,
      follow: null,
    })),
  }
  await t.admin.query('ALTER TABLE data.document DISABLE TRIGGER library_guard')
  try {
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'marketLinks','Synthetic receipt',$3,$4,$5,$5)`,
      [t.fixture.a, id, body, digest(id), Date.now()],
    )
  } finally {
    await t.admin.query('ALTER TABLE data.document ENABLE TRIGGER library_guard')
  }
  await marketReceipt(t, t.fixture.a, id, false)
}

await test('backlinks keep the first list intact and mark exact matches once in the second', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a, reader } = t.fixture
  const { service, stub } = w
  await firstSupplier(t)
  const first = () =>
    backlinkService(t.app).table(owner, a, { domain, table: 'links', span: 30, size: 100 })
  const before = JSON.stringify(await first())
  assert.equal(await code(() => service.quote(owner, a, request)), 'not_configured')
  assert.equal(JSON.stringify(await first()), before)
  await w.connect()
  const q = await service.quote(owner, a, request)
  assert.deepEqual(
    q.parts.map((p) => p.units),
    [100, 100, 100, 100, 110],
  )
  assert.equal(q.units, 510)
  assert.equal(q.maximumCents, 10)
  assert.equal(q.remainingCents, 5000)
  assert.equal(stub.paid().length, 0)
  const key = randomUUID()
  const buy = () => service.confirm(owner, a, key, consent(q))
  assert.equal(
    await code(() => service.confirm(owner, a, key, { ...consent(q), maximumCents: 9 })),
    'conflict',
  )
  assert.deepEqual(await buy(), { id: q.id })
  await buy()
  assert.ok(await w.runner.step(q.id))
  assert.equal(stub.paid().length, 5)
  for (const call of stub.paid().slice(1, 4))
    assert.equal(new URL(call.url).searchParams.get('limit'), '100')
  const history = new URL(stub.paid()[4]?.url ?? '').searchParams
  const end = Date.parse(history.get('date_to') ?? '')
  assert.equal(end - Date.parse(history.get('date_from') ?? ''), 99 * 86400000)
  const result = await service.read(reader, a, { domain, limit: 2 })
  assert.deepEqual(result.missing, [])
  assert.partialDeepStrictEqual(result.summary, { inlink_rank: 24, domain_inlink_rank: 68 })
  assert.equal(result.links?.total, 100)
  assert.equal(result.links?.rows.length, 2)
  assert.equal(result.links?.rows[0]?.alsoFirst, true)
  assert.equal(result.links?.rows[1]?.alsoFirst, undefined)
  assert.equal(result.links?.nextCursor, '2')
  assert.deepEqual(result.links.rows[1], {
    ...{ from: 'https://ref.example/1', to: 'https://' + domain + '/', anchor: 'Shop', inlink_rank: 37 },
    ...{ title: 'Garden links', nofollow: true, firstSeen: '2021-11-05', lastVisited: '2023-06-01' },
  })
  assert.equal(result.links.skipped, 0)
  const files = exportService(t.app, exportSources(t.app))
  const filter = { domain, part: 'links', listId: result.links.listId, search: 'REF.EXAMPLE/99' }
  const input = { kind: 'backlinks.second_source', filter }
  const saved = await files.create(reader, a, input)
  assert.equal(saved.rows, 1)
  const chunks: Uint8Array[] = []
  for await (const chunk of (await files.open(reader, a, saved.id)).body) chunks.push(chunk)
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.ok(csv.includes('https://ref.example/99'))
  assert.ok(!csv.includes('https://ref.example/98'))
  assert.ok(!csv.includes('alsoFirst'))
  assert.equal(await code(() => files.create(t.fixture.other, a, input)), 'not_found')
  assert.equal(await code(() => files.open(t.fixture.other, a, saved.id)), 'not_found')
  assert.equal(await code(() => files.create(owner, t.fixture.b, input)), 'conflict')
  assert.equal(
    await code(() =>
      files.create(reader, a, { ...input, filter: { ...filter, listId: result.domains?.listId } }),
    ),
    'conflict',
  )
  assert.equal(stub.paid().length, 5)
  assert.deepEqual(result.domains?.rows, [
    { refdomain: 'ref.example', backlinks: 12, firstSeen: '2019-02-22' },
  ])
  assert.equal(result.anchors?.rows[0]?.anchor, 'Shop')
  assert.equal(result.history?.rows[0]?.lost, 1)
  assert.ok(!JSON.stringify(result).includes(seRankingKey))
  assert.equal(JSON.stringify(await first()), before)
  assert.partialDeepStrictEqual((await service.list(owner, a)).items[0], {
    state: 'completed',
    delivered: 5,
    chargedCents: 4,
    maximumCents: 10,
  })
})

await test('the fixed row limit caps both the price and the stored pages', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, a } = t.fixture
  const { service, stub } = w
  for (const limit of [99, 101, 10001])
    assert.equal(LinkDataQuoteRequest.safeParse({ ...request, limit }).success, false)
  assert.equal(LinkDataQuoteRequest.safeParse({ ...request, parts: ['links', 'links'] }).success, false)
  const q = await service.quote(owner, a, { domain, parts: ['links'], limit: 10000 })
  assert.equal(q.units, 10000)
  assert.equal(q.maximumCents, 180)
  stub.balance = 20000
  const send = stub.send
  stub.send = async (input) => {
    const raw = await send(input)
    if (!input.url.includes('/backlinks/all')) return raw
    const body = JSON.parse(raw) as { backlinks: object[] }
    body.backlinks.push({ ...body.backlinks[0], url_from: 'https://extra.example/' })
    stub.balance -= 1
    return JSON.stringify(body)
  }
  await service.confirm(owner, a, randomUUID(), consent(q))
  await w.runner.step(q.id)
  const result = await service.read(owner, a, { domain, cursor: '9749', limit: 500 })
  assert.equal(result.links?.total, 10000)
  assert.equal(result.links?.rows.length, 251)
  assert.equal(result.links?.rows.at(-1)?.from, 'https://ref.example/9999')
  assert.equal(result.links?.skipped, 0)
  assert.equal(result.links?.nextCursor, null)
  assert.ok(result.links)
  const { listId } = result.links
  const filter = { domain, part: 'links', listId, search: 'ref.example/9999' }
  const files = exportService(t.app, exportSources(t.app))
  const input = { kind: 'backlinks.second_source', filter }
  assert.equal((await files.create(t.fixture.reader, a, input)).rows, 1)
  // Same time and size, another purchase.
  await t.admin.query('UPDATE data.supplier_links SET purchase=$1 WHERE purchase=$2', [
    randomUUID(),
    q.id,
  ])
  assert.equal(await code(() => files.create(t.fixture.reader, a, input)), 'conflict')
  assert.equal((await service.list(owner, a)).items[0]?.chargedCents, 180)
})

await test('a second-source file cannot mix two purchases across a cursor', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, reader, a } = t.fixture
  const q = await w.service.quote(owner, a, { domain, parts: ['links'], limit: 1000 })
  await w.service.confirm(owner, a, randomUUID(), consent(q))
  assert.ok(await w.runner.step(q.id))
  const pages: NonNullable<LinkData['links']>[] = []
  const db: Database = {
    ...t.app,
    read: async (actor, run) => {
      const value = await t.app.read(actor, run)
      const page = LinkData.safeParse(value).data?.links
      if (page) pages.push(page)
      if (page && pages.length === 1) {
        // Same observation time and size, different purchase and contents.
        await t.admin.query(
          `UPDATE data.supplier_links SET purchase=$1,
             items=replace(items::text,'ref.example','new.example')::jsonb
           WHERE workspace_id=$2 AND purchase=$3`,
          [randomUUID(), a, q.id],
        )
      }
      return value
    },
  }
  const files = exportService(t.app, exportSources(db))
  const create = () =>
    files.create(reader, a, {
      kind: 'backlinks.second_source',
      format: 'json',
      filter: { domain, part: 'links' },
    })
  await assert.rejects(create(), { code: 'conflict' })
  assert.equal(pages[0]?.rows.at(-1)?.from, 'https://ref.example/499')
  assert.equal(pages[1]?.rows[0]?.from, 'https://new.example/500')
  assert.equal(pages[0]?.observedAt, pages[1]?.observedAt)
  const file = await create()
  const rows = (await json((await files.open(reader, a, file.id)).body)) as { from: string }[]
  assert.deepEqual(
    rows.map(({ from }) => from),
    Array.from({ length: 1000 }, (_, i) => 'https://new.example/' + i),
  )
  assert.equal(w.stub.paid().length, 1)
})

await test('lost second answer keeps the first part, never repeats or sends the third', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, a } = t.fixture
  const { service, stub } = w
  const q = await service.quote(owner, a, { ...request, parts: ['summary', 'links', 'anchors'] })
  const send = stub.send
  stub.send = (input) => {
    if (input.url.includes('/backlinks/all')) stub.next = 'lose'
    return send(input)
  }
  const key = randomUUID()
  await service.confirm(owner, a, key, consent(q))
  await w.runner.step(q.id)
  await service.confirm(owner, a, key, consent(q))
  await w.runner.step(q.id)
  assert.equal(stub.paid().length, 2)
  assert.partialDeepStrictEqual((await service.list(owner, a)).items[0], {
    state: 'partial',
    reason: 'lost_answer',
    asked: 2,
    delivered: 1,
    chargedCents: 4,
  })
  const result = await service.read(owner, a, { domain })
  assert.equal(result.summary?.backlinks, 12000)
  assert.equal(result.links, null)
  assert.deepEqual(result.missing, ['links', 'domains', 'anchors', 'history'])
})

await test('unreadable rows are left out and counted, a missing side value is null', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, a } = t.fixture
  const { service, stub } = w
  const q = await service.quote(owner, a, request)
  const send = stub.send
  stub.send = async (input) => {
    const raw = await send(input)
    const day = new URL(input.url).searchParams.get('date_to')
    const url_to = 'https://' + domain + '/'
    const answers: Record<string, object> = {
      summary: { summary: [{ target: domain, backlinks: 5, refdomains: 2 }] },
      all: {
        backlinks: [
          { url_from: 'https://ref.example/a', url_to, first_seen: 'soon', anchor: 'x'.repeat(400) },
          { url_from: 'https://ref.example/a', url_to },
          { url_from: 'ref.example', url_to },
          { url_from: 'https://ref.example/b', url_to: 'https://foreign.example/' },
          null,
        ],
      },
      refdomains: { refdomains: [{ refdomain: 'ref.example', backlinks: 1 }, { refdomain: 'x_y' }] },
      anchors: {
        anchors: [
          { anchor: '', backlinks: 3 },
          { anchor: 'Shop', backlinks: 'three' },
        ],
      },
      count: {
        new_lost_backlinks_count: [
          { date: day, new: 1, lost: 0 },
          { date: day, new: 2, lost: 0 },
          { date: '2019-01-01', new: 1, lost: 0 },
        ],
      },
    }
    const answer = answers[new URL(input.url).pathname.split('/').at(-1) ?? '']
    return answer ? JSON.stringify(answer) : raw
  }
  await service.confirm(owner, a, randomUUID(), consent(q))
  await w.runner.step(q.id)
  assert.partialDeepStrictEqual((await service.list(owner, a)).items[0], {
    state: 'completed',
    delivered: 5,
  })
  const result = await service.read(owner, a, { domain })
  assert.partialDeepStrictEqual(result.summary, {
    backlinks: 5,
    inlink_rank: null,
    domain_inlink_rank: null,
  })
  assert.partialDeepStrictEqual(result.links, { total: 1, skipped: 4 })
  assert.deepEqual(result.links?.rows, [
    {
      ...{ from: 'https://ref.example/a', to: 'https://' + domain + '/', anchor: 'x'.repeat(300) },
      ...{ inlink_rank: null, title: null, nofollow: null, firstSeen: null, lastVisited: null },
    },
  ])
  assert.partialDeepStrictEqual(result.domains, { skipped: 1, rows: [{ firstSeen: null }] })
  assert.partialDeepStrictEqual(result.anchors, { skipped: 1, rows: [{ anchor: null, backlinks: 3 }] })
  assert.partialDeepStrictEqual(result.history, { total: 1, skipped: 2, rows: [{ new: 1 }] })
})

await test('244 means a site too large for the backlink list', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, a } = t.fixture
  const q = await w.service.quote(owner, a, { ...request, parts: ['links'] })
  w.stub.next = 244
  await w.service.confirm(owner, a, randomUUID(), consent(q))
  await w.runner.step(q.id)
  assert.partialDeepStrictEqual((await w.service.list(owner, a)).items[0], {
    state: 'failed',
    reason: 'too_large',
    chargedCents: 0,
  })
})

await test('a missing required field leaves the whole part unreadable', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, a } = t.fixture
  const { service, stub } = w
  const q = await service.quote(owner, a, { ...request, parts: ['summary', 'domains'] })
  const send = stub.send
  stub.send = async (input) => {
    const raw = await send(input)
    return input.url.includes('/backlinks/refdomains')
      ? JSON.stringify({ refdomains: [{ refdomain: 'ref.example' }] })
      : raw
  }
  await service.confirm(owner, a, randomUUID(), consent(q))
  await w.runner.step(q.id)
  const result = await service.read(owner, a, { domain })
  assert.equal(result.domains, null)
  assert.ok(result.missing.includes('domains'))
  assert.partialDeepStrictEqual((await service.list(owner, a)).items[0], {
    state: 'partial',
    reason: 'unavailable',
    delivered: 1,
  })
})

await test('link orders and observations stay inside the website and organization', async () => {
  await using t = await setup()
  await using w = await world(t)
  await w.connect()
  const { owner, a, b, other, c, reader, grant } = t.fixture
  const { service } = w
  const q = await service.quote(owner, a, { ...request, parts: ['summary'] })
  for (const who of [reader, other, grant.identity as Principal])
    assert.ok(
      ['forbidden', 'not_found'].includes(
        await code(() => service.confirm(who, a, randomUUID(), consent(q))),
      ),
    )
  assert.equal(await code(() => service.confirm(owner, b, randomUUID(), consent(q))), 'not_found')
  await service.confirm(owner, a, randomUUID(), consent(q))
  await w.runner.step(q.id)
  assert.equal(await code(() => service.read(other, a, { domain })), 'not_found')
  assert.equal(await code(() => service.read(grant.identity as Principal, a, { domain })), 'forbidden')
  assert.equal((await service.read(owner, b, { domain })).summary, null)
  assert.equal((await service.read(other, c, { domain })).summary, null)
  assert.deepEqual((await service.list(other, c)).items, [])
  const denied = await t.app.read(other, (tx) =>
    tx.execute(sql`SELECT 1 FROM data.supplier_links WHERE workspace_id=${a}`),
  )
  assert.equal(denied.rows.length, 0)
})
