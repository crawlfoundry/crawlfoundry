import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy, startAudit, getOperation } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { ContentRankings, Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

await test('content ranks are specific to the audit URL, independent of the best domain hit', async () => {
  await using t = await local({ worker: false })
  const { a, b, c, owner } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  const adapter = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html: '<html lang="de"><title>Blumen</title><h1>Blumen</h1><a href="/pflege">Pflege</a><a href="/garten">Garten</a>',
    }),
  )
  const example = await startAudit(t.db, owner, a, randomUUID(), { mode: 'sample', pageLimit: 5 })
  await processAudit(worker, adapter, example.operationId)
  const sample = await getOperation(t.db, owner, a, example.operationId)
  assert.ok(sample.auditId)
  const samplePage = await admin.query<{ url_id: string }>(
    'SELECT p.url_id FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id WHERE p.workspace_id=$1 AND p.audit_id=$2 AND u.path=$3',
    [a, sample.auditId, '/'],
  )
  assert.ok(samplePage.rows[0])
  await authorizedHttps(t, admin, worker)
  const { operationId } = await startAudit(t.db, owner, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  await processAudit(worker, adapter, operationId)
  const { auditId } = await getOperation(t.db, owner, a, operationId)
  assert.ok(auditId)
  const pages = await admin.query<{ path: string; url_id: string }>(
    'SELECT u.path,p.url_id FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=p.workspace_id AND u.id=p.url_id WHERE p.workspace_id=$1 AND p.audit_id=$2',
    [a, auditId],
  )
  function query(path: string) {
    const id = pages.rows.find((u) => u.path === path)?.url_id
    assert.ok(id)
    return 'keywords/content/' + auditId + '/' + id
  }
  const manager = await featureClient(t, 'owner')
  const viewer = await featureClient(t, 'reader')
  const stranger = await featureClient(t, 'other')
  const get = async (path: string) => ContentRankings.parse(await ok(await viewer.call(query(path))))
  assert.equal((await get('/pflege')).total, 0)
  const phrases = ['Rosen pflegen', 'Rosen auf dem Balkon', 'Rosen im Winter', 'Garten']
  const created = MutationResult.parse(
    await ok(
      await manager.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'mobile',
        engine: 'google',
        location: null,
        source: 'csv',
        tracked: true,
        list: null,
        maximumCents: 0,
        entries: phrases.map((phrase) => ({ phrase, topic: null })),
      }),
    ),
  )
  const base = Date.now() - 10000
  async function measure(index: number, offset: number, urls: string[]) {
    await ok(
      await manager.call('keywords/readings', {
        id: created.ids[index],
        reading: {
          kind: 'serp',
          source: 'file',
          costCents: 0,
          observedAt: base + offset,
          value: {
            depth: urls.length,
            results: [
              { organic: null, absolute: 1, url: 'https://garten.example/pflege', title: null },
              ...urls.map((url, i) => ({ url, title: null, absolute: i + 2, organic: i + 1 })),
            ],
          },
        },
      }),
    )
  }
  const root = 'https://garten.example',
    own = root + '/pflege',
    shop = 'https://shop.garten.example/pflege',
    other = 'https://gartenwelt.example/'
  await measure(0, 0, [other, shop, own])
  await measure(0, 1, [shop, 'https://GARTEN.example/pflege', own])
  await measure(1, 0, [own, other, shop])
  await measure(1, 1, [other, root + '/Pflege', 'http://garten.example/pflege'])
  await measure(2, 0, [other, other + 'shop', other + 'kunden'])
  await measure(2, 1, [root, shop, root + '/pflege/'])
  await measure(3, 0, [root + '/', shop, other])
  await measure(3, 1, [other, root, shop])
  const care = await get('/pflege')
  assert.equal(care.total, 1)
  const recent = async (since: number) =>
    ContentRankings.parse(await ok(await viewer.call(query('/pflege') + '?since=' + since)))
  const latest = await recent(base + 1)
  assert.equal(latest.total, 1)
  assert.equal(latest.items[0]?.previous, null)
  assert.equal((await recent(base + 2)).total, 0)
  await expectProblem(await viewer.call(query('/pflege') + '?since=-1'), 400)
  await expectProblem(await viewer.call(query('/pflege') + '?since=1&since=2'), 400)
  await expectProblem(await manager.call('keywords/orders?since=1'), 400)
  assert.equal(care.items[0]?.id, created.ids[0])
  assert.equal(care.items[0]?.position?.organic, 2)
  assert.equal(care.items[0]?.position?.absolute, 3)
  assert.equal(care.items[0]?.previous?.organic, 3)
  assert.equal(care.items[0]?.previous?.url, own)
  const home = await get('/')
  assert.equal(home.total, 2)
  assert.deepEqual(
    home.items.map((r) => [r.position?.organic, r.previous?.organic]),
    [
      [1, null],
      [2, 1],
    ],
  )
  assert.equal((await get('/garten')).total, 0)
  const library = Library.parse(
    await ok(await viewer.call('keywords/search', { order: 'position', page: 1, desc: false })),
  )
  assert.equal(library.items.find((k) => k.id === created.ids[0])?.position?.url, shop)
  assert.equal(library.summary?.up, 1)
  assert.equal(library.summary?.down, 2)
  assert.equal(library.summary?.new, 1)
  await expectProblem(await manager.call(query('/'), undefined, b), 404)
  await expectProblem(await stranger.call(query('/'), undefined, c), 404)
  await expectProblem(await viewer.call('keywords/content/' + auditId + '/' + randomUUID()), 404)
  await expectProblem(
    await viewer.call('keywords/content/' + randomUUID() + '/' + pages.rows[0]?.url_id),
    404,
  )
  await expectProblem(await manager.call(query('/') + '?url=' + encodeURIComponent(other)), 400)
  await expectProblem(
    await manager.call('keywords/content/' + sample.auditId + '/' + samplePage.rows[0].url_id),
    404,
  )
  for (const [i, feature] of ['keywords', 'content'].entries()) {
    const off = { level: 'organization', feature, version: i * 2, enabled: false }
    await ok(await manager.call('settings/modules', off))
    await expectProblem(await viewer.call(query('/')), 403)
    await ok(await manager.call('settings/modules', { ...off, version: i * 2 + 1, enabled: true }))
    assert.equal((await get('/')).total, 2)
  }
})
