import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { garden, journey } from './journey-research.ts'

await test('a foreign top-three ranking becomes a keyword on our list without inheriting the position', async () => {
  await using p = await journey()
  const { main, page, site } = p
  const domain = 'stauden.example'
  const phrase = 'phlox schneiden'
  const other = 'phlox kaufen'
  const owner = await featureClient(site, 'owner')
  const body = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain,
    market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    date: new Date().toISOString().slice(0, 10),
    origin: 'snapshot',
    partial: false,
    depth: 50,
    source: 'Sortiment',
    sourceVersion: '1',
    rows: [
      { phrase, organic: [{ position: 3, url: 'https://stauden.example/pflege' }], traffic: 27 },
      { phrase: other, organic: [{ position: 4, url: 'https://stauden.example/shop' }], traffic: 41 },
    ],
  })
  await ok(
    await owner.call('documents/save', {
      id: crypto.randomUUID(),
      title: 'Sortiment',
      body,
      version: null,
      maximumCents: 0,
    }),
  )
  await p.visit('/#/domain?site=' + site.fixture.a + '&term=' + domain + '&zeit=180&doTab=rankings')
  const table = main.getByRole('table', { name: 'Alle rankenden Keywords' })
  const select = (name: string) => table.getByRole('checkbox', { name, exact: true })
  await select(other).waitFor()
  await main.getByRole('button', { name: 'Position 1–3' }).click()
  await p.dialog.getByRole('heading', { name: 'Position 1–3 · 1', exact: true }).waitFor()
  await p.dialog.getByRole('checkbox', { name: phrase, exact: true }).waitFor()
  await p.fits('Position 1–3')
  await page.keyboard.press('Escape')
  await p.dialog.waitFor({ state: 'hidden' })
  await main.getByRole('button', { name: 'Top 3 1', exact: true }).click()
  await select(other).waitFor({ state: 'hidden' })
  const rankings = main
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Alle rankenden Keywords' }) })
  const search = rankings.getByLabel('In der Liste suchen')
  await search.fill('kaufen')
  await rankings.getByText('Keine Einträge', { exact: true }).waitFor()
  await select(phrase).waitFor({ state: 'hidden' })
  await search.fill('phlox')
  await select(phrase).waitFor()
  await page.reload()
  await select(phrase).waitFor()
  assert.equal(await search.inputValue(), 'phlox')
  assert.equal(await select(other).count(), 0)
  await table
    .getByRole('row', { name: /phlox schneiden/ })
    .getByText('3', { exact: true })
    .waitFor()
  await select(phrase).check()
  await main.getByRole('button', { name: 'Zu Liste hinzufügen', exact: true }).click()
  const list = main.getByRole('textbox', { name: 'Neue Liste' })
  await list.fill('Staudenpflege')
  await list.press('Enter')
  await p.visible('1 Keyword zu „Staudenpflege“ hinzugefügt')

  await p.visit(garden + '/keywords/library')
  await main.getByRole('button', { name: /^Staudenpflege\s*1$/ }).click()
  await main.getByRole('button', { name: phrase, exact: true }).click()
  await page.getByRole('heading', { name: phrase, exact: true }).waitFor()
  await page.reload()
  await page.getByRole('heading', { name: phrase, exact: true }).waitFor()
  await main
    .getByRole('region', { name: 'Position', exact: true })
    .getByText('–', { exact: true })
    .waitFor()
  await main.getByRole('button', { name: 'Beobachten', exact: true }).waitFor()
  p.clean()
})
