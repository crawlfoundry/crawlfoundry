import assert from 'node:assert/strict'
import { test } from 'node:test'
import { garden, journey } from './journey-research.ts'

await test('free keyword research saves one filtered suggestion to a new list across reloads', async () => {
  const seed = 'hochbeet'
  const phrase = 'hochbeet befüllen'
  await using p = await journey({
    discovery: {
      autocomplete: { direct: 'google-web' },
      send: {
        autocomplete: (request) => {
          const q = new URL(request.url).searchParams.get('q') ?? ''
          return Promise.resolve(JSON.stringify([q, q === seed ? [phrase, 'hochbeet bauen'] : []]))
        },
      },
    },
  })
  const { main, page, dialog } = p
  await p.visit(garden + '/keywords')
  await main.getByRole('combobox', { name: 'Suchbegriff' }).fill(seed)
  await main.getByRole('button', { name: 'Suchen', exact: true }).click()
  await main
    .getByRole('group', { name: 'Ansicht' })
    .getByRole('button', { name: /^Keywords/ })
    .click()
  const candidate = main.getByRole('button', { name: phrase, exact: true })
  await candidate.waitFor()
  const search = main.getByRole('searchbox', { name: 'Keyword suchen' })
  await search.fill('tomatenernte')
  await main.getByText('Keine Treffer für diese Filter', { exact: true }).waitFor()
  await search.fill('befüllen')
  await candidate.click()
  await dialog.getByText('Keine Position bekannt').waitFor()
  await p.fits('Rechercheergebnis')
  await p.accept('In Liste speichern')
  await dialog.getByRole('combobox', { name: 'Liste' }).selectOption({ label: 'Neue Liste …' })
  await dialog.getByLabel('Name der neuen Liste').fill('Beetplanung')
  await p.fits('Recherche speichern')
  await p.accept('Ein Keyword speichern')
  await main.getByText('Ein Keyword gespeichert, 0 waren schon vorhanden.').waitFor()
  await page.reload()
  const saved = main.getByRole('button', { name: '„' + phrase + '“ ist gespeichert' })
  await saved.waitFor()
  assert.ok(await saved.isDisabled())
  assert.equal(await search.inputValue(), 'befüllen')
  await main.getByRole('link', { name: 'Datenbank öffnen' }).click()
  await main.getByRole('button', { name: /^Beetplanung\s*1$/ }).click()
  const list = main.getByRole('region', { name: 'Beetplanung', exact: true })
  await list.waitFor()
  await page.reload()
  await list.getByRole('button', { name: phrase, exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: 'hochbeet bauen', exact: true }).count(), 0)
  p.clean()
})
