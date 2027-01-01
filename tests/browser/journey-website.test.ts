import assert from 'node:assert/strict'
import { test } from 'node:test'
import { garden, journey } from './journey-research.ts'

await test('a keyword added from the website overview can be found and deleted only on that site', async () => {
  await using p = await journey()
  const { page, main, dialog, accept, fits } = p
  const phrase = 'balkonrosen überwintern'
  const search = page.getByRole('combobox', { name: 'Suchen', exact: true })
  const hit = page
    .getByRole('group', { name: 'Keywords', exact: true })
    .getByRole('option', { name: /balkonrosen/ })
  await p.visit(garden)
  await main.getByRole('button', { name: 'Keywords eintragen' }).click()
  await dialog.getByLabel('Keywords, eins je Zeile').fill(phrase)
  await dialog.getByRole('button', { name: '1 Keyword speichern' }).waitFor()
  await fits('Keyword in der Übersicht')
  await accept('1 Keyword speichern')
  await dialog.waitFor({ state: 'hidden' })
  const card = main.getByRole('region', { name: 'Keywords', exact: true })
  await card.getByRole('button', { name: 'Zur Keyword-Datenbank' }).waitFor()
  await card.getByText('ohne Liste', { exact: true }).waitFor()
  await page.reload()
  await card.getByRole('button', { name: 'Zur Keyword-Datenbank' }).waitFor()

  await p.visit('/#/uebersicht?site=' + p.site.fixture.b)
  await main.getByRole('button', { name: 'Keywords eintragen' }).waitFor()
  await search.fill('balkonrosen')
  await page
    .getByText('Keine Treffer in radhaus.example', { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor()
  assert.equal(await hit.count(), 0)
  await p.visit(garden)
  await card.waitFor()
  await search.fill('balkonrosen')
  await hit.click()
  await page.getByRole('heading', { name: phrase, exact: true }).waitFor()
  await main.getByRole('button', { name: 'Keyword löschen', exact: true }).click()
  await dialog.getByText(/balkonrosen überwintern/).waitFor()
  await fits('Keyword löschen')
  await accept('Löschen')
  await main.getByRole('heading', { name: 'Noch keine Keywords gespeichert' }).waitFor()
  await p.visit(garden)
  await main.getByRole('button', { name: 'Keywords eintragen' }).waitFor()
  await search.fill('balkonrosen')
  await page.getByText('Keine Treffer in garten.example', { exact: true }).first().waitFor()
  assert.equal(await hit.count(), 0)
  p.clean()
})
