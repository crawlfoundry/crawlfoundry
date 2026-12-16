import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { importSite, importKeywords, policy, registerSite } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { product } from './product.ts'

await test('audited sites offer real title and link ideas and local list checks without an external provider', async () => {
  await using p = await product()
  const { site, page, click, visible, dialog, screens } = p
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain: 'gartenbau.example',
    organizationId: org,
    confirmed: true,
  })
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    const { operationId } = await importSite(site.db, owner, workspaceId, randomUUID(), {
      mode: 'export',
      pageLimit: 25,
      files: [
        {
          path: '/',
          html: '<html lang="de"><title>Gärtnerei</title><main><a href="/schnitt/">Anleitung zum Rückschnitt</a></main></html>',
        },
        {
          path: '/schnitt/',
          html: '<html lang="de"><title>Wann Rosen schneiden? | Gärtnerei</title><main>Blüte</main></html>',
        },
      ],
    })
    await processAudit(worker, sampleSource, operationId)
  } finally {
    await worker.close()
  }
  await importKeywords(site.db, owner, workspaceId, {
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    tracked: false,
    maximumCents: 0,
    entries: [
      {
        phrase: 'Rasen pflegen',
        topic: null,
        metrics: {
          kind: 'metrics',
          source: 'manual',
          costCents: 0,
          observedAt: Date.now() - 4000,
          value: { volume: 0, competition: null, cpc: null, intent: null, difficulty: null, trend: [] },
        },
      },
    ],
  })
  const writes: string[] = []
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().includes('/keywords/') &&
      !/\/(?:search|lookup)$/.test(request.url())
    )
      writes.push(request.url())
  })
  await page.reload()
  await page.goto(site.origin + '/#/keywords?site=' + workspaceId)
  await visible('Begriffe aus dem Site Audit')
  await page.getByRole('button', { name: /^Anleitung zum Rückschnitt / }).waitFor()
  await page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' }).fill('Rosen')
  await click('Suchen')
  const table = page.getByRole('table')
  await table.getByRole('button', { name: 'Wann Rosen schneiden?', exact: true }).waitFor()
  await table.getByRole('button', { name: 'Anleitung zum Rückschnitt', exact: true }).waitFor()
  assert.doesNotMatch(await table.innerText(), /Suchvolumen|alpenrad|Gärtnerei/)
  assert.doesNotMatch(page.url(), /rosen/i)
  await screens('kw-research-audit')
  await click('Fragen')
  await page.getByRole('table', { name: 'Fragen' }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  await click('Passende Keywords')
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Einmalig prüfen')
  await visible('2 neue Keywords speichern')
  assert.equal(await table.locator('tbody tr').count(), 2)
  assert.equal(await table.getByText('/schnitt/', { exact: true }).count(), 2)
  await screens('kw-research-list')
  await click('2 neue Keywords speichern')
  assert.equal(await dialog.getByLabel('Position beobachten').isChecked(), false)
  await p.accept('Abbrechen')
  const list = page.getByLabel('Ein Suchbegriff pro Zeile')
  await list.fill('Rosen\nrosen\n  ROSEN \nRasen pflegen')
  await click('Einmalig prüfen')
  await visible('Ein neues Keyword speichern')
  assert.equal(await table.locator('tbody tr').count(), 2)
  const saved = table.getByRole('row').filter({ hasText: 'Rasen pflegen' })
  await saved.getByText('Gespeichertes Keyword', { exact: true }).waitFor()
  assert.match(await saved.getByRole('cell').nth(2).innerText(), /^0/)
  await click('Ein neues Keyword speichern')
  assert.equal(await dialog.locator('textarea').inputValue(), 'ROSEN')
  await p.accept('Abbrechen')
  await list.fill(Array.from({ length: 21 }, (_, n) => 'Begriff ' + n).join('\n'))
  await click('Einmalig prüfen')
  await page
    .getByRole('alert')
    .getByText(/höchstens 20/)
    .waitFor()
  assert.deepEqual(writes, [])
  await page.goto(site.origin + '/#/keywords?site=' + a)
  await visible('Probier eine Suche')
  await page.goto(site.origin + '/#/tools?tool=keywords')
  await page.getByRole('searchbox', { name: 'Suchbegriff oder Thema' }).fill('Rosen')
  await click('Suchen')
  await page.getByRole('combobox', { name: 'Zielwebsite' }).selectOption(workspaceId)
  await click('Auf dieser Website recherchieren')
  await table.getByRole('button', { name: 'Anleitung zum Rückschnitt', exact: true }).waitFor()
  assert.doesNotMatch(page.url(), /rosen/i)
  await click('Sprache wechseln · EN')
  await visible('Site audit · 2')
  assert.deepEqual(writes, [])
  p.clean()
})
