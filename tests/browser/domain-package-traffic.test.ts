import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('inspect organic traffic and its changes for a selected third-party snapshot and an earlier date', async () => {
  await using p = await product()
  const { site, page, click, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const domain = 'rosen.example'
  const organic = [{ position: 4, url: 'https://' + domain + '/beet' }]
  async function save(days: number, red: number, white: number) {
    const id = randomUUID()
    const body = DomainSnapshot.parse({
      kind: 'domainSnapshot',
      domain,
      market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
      origin: 'history',
      source: 'Import',
      sourceVersion: '1',
      depth: 20,
      partial: false,
      date: new Date(Date.now() - days * 86400000).toISOString().slice(0, 10),
      traffic: 1000,
      rows: [
        { phrase: 'Rote Rosen', organic, traffic: red },
        { phrase: 'Weiße Rosen', organic, traffic: white },
        { phrase: 'Gelbe Rosen', organic },
        { phrase: 'Angebot', paid: organic, traffic: 80 },
      ],
    })
    await ok(
      await owner.call('documents/save', {
        id,
        title: 'Rosen ' + body.date,
        body,
        version: null,
        maximumCents: 0,
      }),
    )
    return id
  }
  const before = await save(10, 0, 15)
  const current = await save(1, 23, 0)
  await page.goto(
    site.origin + '/#/domain?site=' + site.fixture.a + '&term=' + domain + '&marketDoc=' + current,
  )
  const tabs = page.getByRole('navigation', { name: 'Domain-Übersicht' })
  const table = page.getByRole('table', { name: 'Rankings', exact: true })
  const group = page.getByRole('combobox', { name: 'Ranking-Gruppe' })
  await visible('2 von 3 Keywords')
  await visible('Änderung bei 2 Keywords · +8')
  await click('Weniger Traffic · 1')
  await table.getByText('Weiße Rosen', { exact: true }).waitFor()
  assert.equal(await group.inputValue(), 'traffic-down')
  assert.equal(await table.locator('tbody tr').count(), 1)
  await click('Trefferseiten für Weiße Rosen')
  await visible('Vorheriger Traffic (gesch.)')
  await group.selectOption('traffic-missing')
  await table.getByText('Gelbe Rosen', { exact: true }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  await tabs.getByRole('button', { name: 'Verlauf' }).click()
  const matrix = page.locator('.do-matrix')
  await matrix.locator('summary').click()
  await matrix.getByRole('button', { name: 'Traffic (gesch.)', exact: true }).click()
  await matrix.getByRole('combobox', { name: 'Änderung im Verlauf' }).selectOption('doTrafficDown')
  assert.equal(await matrix.locator('tbody tr').count(), 1)
  await matrix.getByText('0 ↓', { exact: true }).waitFor()
  await matrix.getByText('15', { exact: true }).waitFor()
  await screens('domain-keyword-traffic-history')
  await page
    .locator('.do-history-point')
    .last()
    .getByRole('button', { name: 'Traffic der Keywords (gesch.) · 15' })
    .click()
  await table.getByText('Rote Rosen', { exact: true }).waitFor()
  assert.equal(await group.inputValue(), 'traffic')
  assert.equal(await table.locator('tbody tr').count(), 2)
  assert.equal(await page.getByRole('combobox', { name: 'Domain-Messstand' }).inputValue(), before)
  await click('Sprache wechseln · EN')
  await page.getByRole('combobox', { name: 'Ranking group' }).waitFor()
  await page
    .getByRole('table', { name: 'Rankings', exact: true })
    .getByText('Weiße Rosen', { exact: true })
    .waitFor()
  await screens('domain-keyword-traffic-en')
  p.clean()
})
