import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted, Operation } from '@crawlfoundry/contracts/audit'
import { policy } from '@crawlfoundry/core'
import { complete, prepare } from '@crawlfoundry/core/worker'
import { openDatabase, work } from '@crawlfoundry/database'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('cancel explicitly, keep the old run in history and start a different audit in either language', async () => {
  await using p = await product()
  const { site, page, click, accept, dialog, visible } = p
  const root = site.origin + '/api/v1/workspaces/' + site.fixture.a
  const calls: string[] = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/cancel')) calls.push(req.url())
  })
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Beispiel prüfen')
  const first = page.waitForResponse(root + '/audits')
  await accept('Prüfung starten')
  const prior = Accepted.parse(await (await first).json())
  const cancel = site.origin + prior.statusPath + '/cancel'
  await click('Prüfung abbrechen')
  await dialog.getByText('garten.example', { exact: true }).waitFor()
  await accept('Weiterlaufen lassen')
  assert.deepEqual(calls, [])
  await click('Prüfung abbrechen')
  await p.screens('cancel-audit-confirmation')
  const stopped = page.waitForResponse(cancel)
  await accept('Prüfung abbrechen')
  assert.equal(Operation.parse(await (await stopped).json()).status, 'cancelled')
  await visible('Abgebrochen')
  await page.reload()
  await visible('Abgebrochen')
  await switchLanguage(page, 'EN')
  await visible('Cancelled')
  await click('Audit sample')
  const next = page.waitForResponse(root + '/audits')
  await accept('Start audit')
  const current = Accepted.parse(await (await next).json())
  assert.notEqual(current.operationId, prior.operationId)
  await click('Cancel audit')
  await accept('Keep running')
  await page.goto(site.origin + '/#/lauf?site=' + site.fixture.a + '&job=' + prior.operationId)
  await visible('Cancelled')
  assert.equal(await page.getByRole('button', { name: 'Cancel audit', exact: true }).count(), 0)
  await click('Open site audit')
  await visible('Queued')
  assert.deepEqual(calls, [cancel])
  const worker = await openDatabase({ url: site.urls.worker, epoch: site.epoch, role: 'worker', policy })
  try {
    const lease = await work.claim(worker, current.operationId, Date.now())
    assert.ok(lease)
    assert.equal((await prepare(worker, lease, Date.now()))?.action, 'run')
    const counter = page.getByTitle('Live view', { exact: true })
    await counter.filter({ hasText: /^Running$/ }).waitFor()
    await click('Cancel audit')
    await accept('Cancel audit')
    await counter.filter({ hasText: /^Cancellation requested$/ }).waitFor()
    await page.getByRole('button', { name: 'Cancel audit', exact: true }).waitFor({ state: 'hidden' })
    assert.deepEqual(calls, [cancel, site.origin + current.statusPath + '/cancel'])
    await complete(worker, lease, Date.now(), null)
    await visible('Cancelled')
  } finally {
    await worker.close()
  }
  p.clean()
})
