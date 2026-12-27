import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { checkAddress, startSiteCrawl } from '@crawlfoundry/core'
import { work } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

await test('an offline crawler keeps its row version and last ready time', async () => {
  await using t = await setup()
  const worker = await t.worker()
  const check = async () =>
    (
      await t.admin.query<{ version: string; seen: string; ready: boolean }>(
        "SELECT xmin::text AS version,seen,ready FROM app.service_check WHERE name='site_crawl'",
      )
    ).rows[0]!
  try {
    await work.markSiteCrawl(worker, false)
    const missing = await check()
    assert.equal(Number(missing.seen), 0)
    await work.markSiteCrawl(worker, false)
    assert.deepEqual(await check(), missing)
    await work.markSiteCrawl(worker, true)
    const online = await check()
    assert.ok(online.ready && Number(online.seen) > 0)
    await work.markSiteCrawl(worker, false)
    const offline = await check()
    assert.equal(offline.seen, online.seen)
    assert.equal(offline.ready, false)
    await work.markSiteCrawl(worker, false)
    assert.deepEqual(await check(), offline)
  } finally {
    await worker.close()
  }
})

async function withoutCrawler(t: TestSystem, start: () => Promise<unknown>) {
  const worker = await t.worker()
  try {
    await work.markSiteCrawl(worker, false)
    await assert.rejects(start(), {
      code: 'not_configured',
      details: { fields: [{ path: 'crawler', issue: 'not_running' }] },
    })
    await work.markSiteCrawl(worker, true)
    await work.markSiteCrawl(worker, false)
    await assert.rejects(start(), { code: 'unavailable' })
  } finally {
    await worker.close()
  }
}

await test('starting a site crawl distinguishes a missing crawler from a recent stop', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await t.admin.query("UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1", [
    a,
  ])
  await withoutCrawler(t, () => startSiteCrawl(t.app, owner, a, randomUUID(), { pageLimit: 5 }))
})

await test('checking content by address distinguishes a missing crawler from a recent stop', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const origin = 'https://garten.auditfixture'
  await t.admin.query('UPDATE app.workspace SET origin=$2 WHERE id=$1', [a, origin])
  await withoutCrawler(t, () => checkAddress(t.app, owner, a, { url: origin + '/balkon' }, () => []))
})
