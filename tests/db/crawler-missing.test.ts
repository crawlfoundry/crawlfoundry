import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { checkAddress, startSiteCrawl } from '@crawlfoundry/core'
import { work } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'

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
