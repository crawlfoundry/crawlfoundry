import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Library, MutationResult, SavedViews } from '@crawlfoundry/contracts/keywords'
import { xlsx } from '../../apps/web/src/export-xlsx.ts'
import { exampleRates } from '../keyword-orders.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('a large selection is planned and priced in one step, an Excel file comes in and a view goes', async () => {
  await using p = await product({ keywordRates: exampleRates() })
  const { site, page, dialog, click, visible, accept, screens } = p
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  await db.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [site.fixture.org])
  const owner = await featureClient(site, 'owner')
  const saved = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'mobile',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        maximumCents: 0,
        tracked: false,
        entries: Array.from({ length: 130 }, (_, i) => ({ phrase: 'beet ' + (100 + i), topic: null })),
      }),
    ),
  )
  assert.equal(saved.ids.length, 130)
  const library = async (query: object = {}) =>
    Library.parse(
      await ok(await owner.call('keywords/search', { page: 1, order: 'phrase', desc: false, ...query })),
    )
  const bar = page.getByRole('region', { name: 'Auswahl' })
  const all = async () => {
    await page.getByRole('checkbox', { name: 'Alle 130 Treffer auswählen' }).check()
    await bar.getByText('Alle 130 ausgewählt', { exact: true }).first().waitFor()
  }
  // An action stands in the bar or behind "more", depending on the width.
  const act = async (short: string, long: string) => {
    const direct = bar.getByRole('button', { name: short, exact: true }).filter({ visible: true })
    if (await direct.count()) return direct.first().click()
    await bar.getByRole('button', { name: 'Weitere Aktionen' }).click()
    await page.getByRole('menuitem', { name: long }).click()
  }
  await page.goto(site.origin + '/#/datenbank?site=' + site.fixture.a)
  await page.locator('main .kt tbody tr').first().waitFor()

  // Priority and target page for all matches.
  await all()
  await act('Priorität', 'Priorität setzen')
  await dialog.getByRole('combobox', { name: 'Priorität' }).selectOption({ label: 'Hoch' })
  await screens('keyword-priority')
  await accept('Übernehmen')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await library({ priority: 'high' })).total, 130)
  await all()
  await act('Zielseite', 'Zielseite setzen')
  const target = dialog.getByRole('textbox', { name: 'Zielseite' })
  await target.fill('/beete/?quelle=1')
  await dialog.getByText(/ohne Parameter/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Übernehmen', exact: true }).isDisabled())
  await target.fill('/beete/')
  await accept('Übernehmen')
  await dialog.waitFor({ state: 'hidden' })
  assert.match((await library()).items[0]?.targetPage ?? '', /^https:\/\/[^/]+\/beete\/$/)

  // 130 keywords: two orders, one price, one confirmation. A lost answer is sent again.
  await all()
  await bar.getByRole('button', { name: 'Daten abrufen', exact: true }).filter({ visible: true }).click()
  await dialog.getByText('130 Keywords abrufen', { exact: true }).waitFor()
  await dialog.getByText(/2 Aufträge zu höchstens 100 Keywords/).waitFor()
  await dialog.getByText(/Je Auftrag .* Grundgebühr/).waitFor()
  await screens('keyword-batch')
  const orders = async () =>
    (await db.query("SELECT FROM jobs.keyword_order WHERE state<>'quoted'")).rowCount
  assert.equal(await orders(), 0)
  let sent = 0
  await page.route('**/keywords/orders/batch', async (route) => {
    if (sent++) return route.fallback()
    await route.fetch()
    return route.abort('connectionreset')
  })
  await accept('Testabruf bestätigen')
  await dialog.getByText(/Bestätigung konnte nicht geprüft/).waitFor()
  assert.equal(await orders(), 2)
  await accept('Bestätigung erneut senden')
  await dialog.waitFor({ state: 'hidden' })
  await visible('Abruf für 130 Keywords gestartet')
  assert.equal(await orders(), 2)

  // Topic, priority and target page of one keyword together.
  const first = page
    .getByRole('main')
    .getByRole('button', { name: /^beet \d{3}$/ })
    .first()
  const phrase = await first.innerText()
  await first.click()
  await click('Planung')
  await dialog.getByRole('textbox', { name: 'Thema' }).fill('Beete')
  await dialog.getByRole('combobox', { name: 'Priorität' }).selectOption({ label: 'Niedrig' })
  await dialog.getByText('Die Seite, die für das Keyword ranken soll', { exact: false }).waitFor()
  await dialog.getByRole('textbox', { name: 'Zielseite' }).fill('')
  await dialog.getByRole('textbox', { name: 'Notiz' }).fill('Zuerst Bilder machen')
  await screens('keyword-planning')
  await accept('Übernehmen')
  await dialog.waitFor({ state: 'hidden' })
  const [row] = (await library({ topic: 'Beete' })).items
  assert.deepEqual(
    [row?.phrase, row?.priority, row?.targetPage, row?.note],
    [phrase, 'low', null, 'Zuerst Bilder machen'],
  )
  await page.goBack()
  await page.locator('main .kt tbody tr').first().waitFor()

  // An empty topic clears it for the whole selection.
  await all()
  await act('Thema', 'Thema setzen')
  await accept('Übernehmen')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await library({ topic: 'Beete' })).total, 0)

  // A saved view goes, the rows stay.
  await page
    .getByRole('main')
    .getByRole('button', { name: /Spalten/ })
    .click()
  await dialog.getByRole('checkbox', { name: 'CPC' }).check()
  await accept('Als neue Ansicht')
  await dialog.getByRole('textbox', { name: 'Name der Ansicht' }).fill('Mit CPC')
  await accept('Ansicht speichern')
  await visible('Ansicht gespeichert')
  await page
    .getByRole('main')
    .getByRole('button', { name: /Spalten/ })
    .click()
  await screens('keyword-view-delete')
  // The message moves into the open window, so "Undo" stays within reach.
  await accept('Ansicht Mit CPC löschen')
  await dialog.getByRole('button', { name: 'Ansicht Mit CPC löschen' }).waitFor({ state: 'detached' })
  await accept('Rückgängig')
  await dialog.getByText('„Mit CPC“ ist wieder da.').waitFor()
  await accept('Ansicht Mit CPC löschen')
  await dialog.getByText('„Mit CPC“ liegt im Papierkorb.').waitFor()
  await dialog.getByRole('button', { name: 'Ansicht Mit CPC löschen' }).waitFor({ state: 'detached' })
  assert.equal(SavedViews.parse(await ok(await owner.call('keywords/views'))).views.length, 0)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // Excel: the first sheet fills the same columns as a CSV file.
  await click('Keywords hinzufügen')
  const book = await xlsx([
    {
      name: 'Liste',
      columns: [
        { label: 'Keyword', kind: 'text', width: 20 },
        { label: 'Suchvolumen', kind: 'number', width: 10 },
      ],
      rows: [
        ['kräuterbeet anlegen', 880],
        ['kräuterspirale', 1300],
      ],
    },
  ])
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'liste.xlsx',
    mimeType: book.type,
    buffer: Buffer.from(await book.arrayBuffer()),
  })
  await dialog.getByRole('button', { name: '2 neu' }).waitFor()
  await dialog.getByRole('button', { name: '0 schon da' }).waitFor()
  await accept('2 Spalten erkannt')
  await dialog.getByLabel('Stand der Kennzahlen').fill('2026-01-31')
  await screens('keyword-excel')
  await accept('2 Keywords speichern')
  await dialog.waitFor({ state: 'hidden' })
  const spiral = (await library({ text: 'kräuterspirale' })).items[0]
  assert.equal(spiral?.metrics?.value.volume, 1300)
  p.clean()
})
