import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted, AuditSummary } from '@crawlfoundry/contracts/audit'
import { prepare, processAudit } from '@crawlfoundry/core/worker'
import { work } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { publicSite } from '../public-https.ts'
import { accessibility } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

// Test fixture: a confirmed free public HTML audit measures the synthetic site,
// saves its verified state and then loses the worker before completion.
await test('a saved state after a lost worker is a marked partial report and never restarts an audit', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, click, visible, dialog, accept } = p
  const domain = 'garten.auditfixture'
  const { pg, fileGrant, worker } = await publicSite(handles, site, {
    domain,
    origin: 'https://' + domain,
  })
  const grant = await fileGrant()
  const start = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/start'
  const starts: string[] = []
  page.on('request', (request) => {
    if (request.url() === start) starts.push(request.url())
  })
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Website über HTTPS prüfen')
  // Only a run up to 25 pages ends with its interim state. Larger ones continue from
  // their journal (ADR 0001).
  await dialog.getByLabel('Seitenlimit für diese Prüfung').selectOption('25')
  await dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ }).check()
  const response = page.waitForResponse(start)
  await accept('Prüfung starten')
  await grant.check()
  const { operationId } = Accepted.parse(await (await response).json())

  // Measure for real through the crawl's interim callback, keep the first
  // derived state and lose the process before anything is published.
  const lease = await work.claim(worker, operationId, Date.now())
  assert.ok(lease)
  const step = await prepare(worker, lease, Date.now())
  assert.ok(step?.action === 'run' && step.resumable)
  const lost = new AbortController()
  let saved = 0
  const running = samples(undefined, grant.fetch).run(
    step.effectId,
    step.input,
    AbortSignal.any([lost.signal, AbortSignal.timeout(30000)]),
    step.target,
    () => work.renew(worker, lease),
    async (details) => {
      const kept = await work.saveProgress(worker, lease, step.effectId, details)
      if (kept) saved++
      lost.abort()
      return kept
    },
  )
  await assert.rejects(running, 'The lost process never produces a final report')
  assert.equal(saved, 1, 'The first interim state is stored through the crawl callback')
  await pg.query('UPDATE jobs.operation SET lease_until=0 WHERE id=$1', [operationId])
  const fetched = grant.received.length
  await processAudit(worker, samples(undefined, grant.fetch), operationId)
  assert.equal(grant.received.length, fetched, 'Recovery must not fetch again')
  const { rows } = await pg.query<{
    id: string
    pages_checked: number
    coverage: string
    interrupted: boolean
  }>('SELECT id,pages_checked,coverage,interrupted FROM data.audit WHERE operation_id=$1', [operationId])
  const [stored] = rows
  assert.ok(stored && stored.pages_checked > 0)
  assert.equal(stored.coverage, 'partial')
  assert.equal(stored.interrupted, true)

  await page.goto(page.url())
  const notice = page.getByRole('status').filter({ hasText: 'Abgebrochen · Teilbericht' })
  await notice
    .getByText(new RegExp('Gesichert (ist|sind) ' + stored.pages_checked + ' geprüfte Seite'))
    .waitFor()
  await notice.getByText(/Eine neue Prüfung startet nie automatisch/).waitFor()
  assert.equal(await page.getByText(/nur einen Teil der Seiten erfassen/).count(), 0)
  await p.screens('audit-interrupted-partial')

  // The crawl history marks the same run as stopped, not as a deliberately limited crawl.
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a + '&ansicht=history')
  const history = page.getByRole('table', { name: 'Crawl-Verlauf' })
  await history.getByRole('row').filter({ hasText: 'Abgebrochen · Teilbericht' }).waitFor()
  assert.equal(await history.getByText('Ausschnitt', { exact: true }).count(), 0)
  await accessibility(page)

  const read = page.waitForResponse((r) => r.url().endsWith('/audits/' + stored.id))
  await page.goto(site.origin + '/#/lauf?site=' + site.fixture.a + '&job=' + operationId)
  const summary = AuditSummary.parse(await (await read).json())
  assert.equal(summary.interrupted, true)
  assert.equal(summary.coverage, 'partial')
  assert.equal(summary.pagesChecked, stored.pages_checked)
  await visible('Abgebrochen · Teilbericht')
  await click('Zum Site Audit')
  await switchLanguage(page, 'EN')
  await page
    .getByRole('status')
    .filter({ hasText: 'Stopped · partial report' })
    .getByText(/A new audit never starts automatically/)
    .waitFor()
  assert.deepEqual(starts, [start], 'Only the explicitly confirmed request may start an audit')
  p.clean()
})
