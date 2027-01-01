// The window that adds keywords: one field, what happens to each line beside it, a list with
// pages for more, files and pasted tables, and one click to save.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { accessibility, windowEverywhere } from './checks.ts'
import { open as openRankings } from './ranking-fixture.ts'
import { product } from './product.ts'

const phrases = (count: number, word = 'gartenidee') =>
  Array.from({ length: count }, (_, i) => `${word} ${i + 1}`)
async function size(page: Page) {
  const box = await page.locator('dialog[open]').boundingBox()
  assert.ok(box)
  return [box.width, box.height].map(Math.round)
}

async function setup() {
  const p = await product(undefined, undefined, undefined, { open: false })
  const { page, site } = p
  const owner = await featureClient(site, 'owner')
  const save = async (...entries: string[]) =>
    MutationResult.parse(
      await ok(
        await owner.call('keywords/import', {
          ...{ market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
          ...{ source: 'manual', list: null, tracked: false, maximumCents: 0 },
          entries: entries.map((phrase) => ({ phrase, topic: null })),
        }),
      ),
    )
  await save('rosen schneiden', 'rosen düngen')
  const window = page.getByRole('dialog', { name: 'Keywords hinzufügen' })
  const open = async () => {
    await page.goto(site.origin + '/o/studio-nord/w/garten-example/keywords/library')
    await page.getByRole('button', { name: 'Keywords hinzufügen', exact: true }).first().click()
    await window.waitFor()
    // Market and device come from the settings of the website.
    await window.getByRole('group', { name: 'Gerät' }).getByRole('button', { pressed: true }).waitFor()
  }
  const count = (name: string) => window.getByRole('button', { name, exact: true })
  const button = (name: string) => window.getByRole('button', { name, exact: true })
  const field = window.getByRole('textbox', { name: 'Keywords, eins je Zeile' })
  return { p, open, window, count, button, field, save }
}

await test('typed keywords say line by line what happens to them and save with one key', async () => {
  const { p, open, window, count, button, field } = await setup()
  await using held = p
  const { page } = held
  await open()
  assert.ok(await field.evaluate((box) => box === document.activeElement))
  assert.equal(await button('Speichern').isDisabled(), true)
  await accessibility(page)
  await windowEverywhere(page, 'keywords-leer')
  const frame = await size(page)

  await field.fill(
    ['rosen schneiden', 'hecke pflanzen', 'beet anlegen', 'x'.repeat(181), 'hecke pflanzen'].join('\n'),
  )
  for (const name of ['2 neu', '1 schon da', '1 doppelt', '1 unklar']) await count(name).waitFor()
  assert.deepEqual(await window.locator('.ka-paper ol li').allInnerTexts(), [
    'schon da',
    'neu',
    'neu',
    'unklar',
    'doppelt',
  ])
  assert.deepEqual(await size(page), frame)
  await windowEverywhere(page, 'keywords-getippt')

  // A count opens its rows with the reason, a second click leads back to the field.
  await count('1 unklar').click()
  await window.getByText(/^Zeile 4 · Keyword/).waitFor()
  await window.getByRole('button', { name: /^x+ weglassen$/ }).click()
  await count('0 unklar').waitFor()
  await count('1 schon da').click()
  await window.getByRole('listitem').filter({ hasText: 'rosen schneiden' }).waitFor()
  await count('1 schon da').click()
  await field.waitFor()

  // Escape asks in the foot before it throws typed words away. Nothing opens above the window.
  await page.keyboard.press('Escape')
  await window.locator('.dialog-discard').waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 1)
  await windowEverywhere(page, 'keywords-verwerfen')
  await window.locator('.dialog-discard .btn.primary').click()
  await field.waitFor()
  assert.match(await field.inputValue(), /hecke pflanzen/)

  // Only what is new is sent, and Ctrl and Enter save as the button does.
  const sent = page.waitForRequest('**/keywords/import')
  await field.press('Control+Enter')
  const entries = ((await sent).postDataJSON() as { entries: { phrase: string }[] }).entries
  assert.deepEqual(
    entries.map((entry) => entry.phrase),
    ['hecke pflanzen', 'beet anlegen'],
  )
  await window.waitFor({ state: 'hidden' })
  await page.getByText('2 Keywords wurden gespeichert.').waitFor()
  // Everything typed again is there already, so there is nothing to save.
  await open()
  await field.fill('hecke pflanzen\nbeet anlegen')
  await count('2 schon da').waitFor()
  assert.equal(await button('Nichts Neues').isDisabled(), true)
  await windowEverywhere(page, 'keywords-nur-da')
  // With tracking the saved ones join in, so they count again.
  await window.getByRole('switch', { name: 'Positionen beobachten' }).click()
  await button('2 Keywords speichern').waitFor()
  p.clean()
})

await test('from ten lines on a list with pages keeps the size of the window', async () => {
  const { p, open, window, count, button, field } = await setup()
  await using held = p
  const { page } = held
  await open()
  const frame = await size(page)
  await field.fill(phrases(9).join('\n'))
  await count('9 neu').waitFor()
  assert.equal(await field.count(), 1)
  await field.fill([...phrases(240), 'rosen düngen', 'gartenidee 7'].join('\n'))
  await count('240 neu').waitFor()
  await count('1 schon da').waitFor()
  assert.equal(await field.count(), 0)
  const rows = window.getByRole('listitem')
  await rows.filter({ hasText: /^gartenidee 1$/ }).waitFor()
  assert.deepEqual(await size(page), frame)
  await accessibility(page)
  await windowEverywhere(page, 'keywords-liste')
  await window.getByRole('button', { name: 'Nächste Seite' }).click()
  await rows.filter({ hasText: /^gartenidee 8$/ }).waitFor()
  await window.getByRole('button', { name: 'gartenidee 8 weglassen' }).click()
  await count('239 neu').waitFor()
  // Another keyword joins without leaving the list.
  const more = window.getByRole('textbox', { name: 'Weitere Keywords' })
  await more.fill('kompost anlegen')
  await more.press('Enter')
  await count('240 neu').waitFor()
  assert.equal(await more.inputValue(), '')
  // Where the keywords belong stays changeable: a new list by name.
  await window.getByRole('combobox', { name: 'Liste' }).selectOption({ label: 'Neue Liste …' })
  await window.getByRole('textbox', { name: 'Name der Liste' }).fill('Frühling')
  await window.getByRole('textbox', { name: 'Name der Liste' }).press('Enter')
  assert.equal(await window.getByRole('combobox', { name: 'Liste' }).inputValue(), 'Frühling')
  // The saved one joins the list too.
  await button('241 Keywords speichern').waitFor()

  // The second portion fails: what is saved stays, the rest waits in the same frame.
  let calls = 0
  await page.route('**/keywords/import', (route) => (++calls === 2 ? route.abort() : route.continue()))
  await button('241 Keywords speichern').click()
  await window.getByRole('alert').waitFor()
  await window.getByText(/^200 sind gespeichert\. Der Rest wartet hier\./).waitFor()
  assert.deepEqual(await size(page), frame)
  await windowEverywhere(page, 'keywords-abbruch')
  await button('Weiter speichern').click()
  await window.waitFor({ state: 'hidden' })
  await page.getByText('241 Keywords wurden gespeichert.').waitFor()
  p.clean()
})

await test('files and tables are recognized, and what cannot be taken says why', async () => {
  const { p, open, window, count, button, field } = await setup()
  await using held = p
  const { page } = held
  await open()
  const frame = await size(page)
  const file = (name: string, text: string) =>
    window
      .locator('input[type=file]')
      .setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) })
  await file(
    'garten.csv',
    ['Keyword;Volumen;KD;CPC;Thema;Notiz', 'rosen düngen;880;12;0,40;Rosen;a']
      .concat(
        phrases(30).map((phrase, i) => `${phrase};${i * 10};${i};0,2;Garten;b`),
        'moos;viel;3;1;;c',
      )
      .join('\n'),
  )
  await count('30 neu').waitFor()
  await window.getByText('garten.csv').waitFor()
  assert.deepEqual(await size(page), frame)
  await windowEverywhere(page, 'keywords-datei')
  await button('5 Spalten erkannt').click()
  await window.getByRole('combobox', { name: 'Volumen' }).waitFor()
  assert.equal(
    await window.getByRole('combobox', { name: 'Keyword', exact: true }).inputValue(),
    'keyword',
  )
  await accessibility(page)
  assert.deepEqual(await size(page), frame)
  await windowEverywhere(page, 'keywords-spalten')
  // On a phone the row above the columns keeps its last field inside the window.
  await page.setViewportSize({ width: 390, height: 844 })
  const currency = await window.getByRole('combobox', { name: 'Währung' }).boundingBox()
  assert.ok(currency && currency.x + currency.width <= 390 - 16, JSON.stringify(currency))
  await page.setViewportSize({ width: 1440, height: 940 })
  await count('1 unklar').click()
  await window.getByText(/Suchvolumen nicht lesbar: viel/).waitFor()
  await windowEverywhere(page, 'keywords-unklar')
  // The trash empties the window, the field is back.
  await button('Leeren').click()
  await field.waitFor()

  // A dropped file works as a picked one.
  await window.locator('.ka-stage').evaluate((stage) => {
    const data = new DataTransfer()
    data.items.add(new File(['keyword\nmulch\nrindenmulch'], 'klein.csv', { type: 'text/csv' }))
    stage.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
  })
  await window.getByText('klein.csv').waitFor()
  await count('2 neu').waitFor()
  // Too many rows: nothing is taken and the window says how many fit.
  await file('riesig.csv', phrases(10_001).join('\n'))
  await window.getByRole('alert').filter({ hasText: 'Nicht übernommen' }).waitFor()
  await window.getByText('Höchstens 10.000 passen in einen Durchgang.', { exact: false }).waitFor()
  assert.deepEqual(await size(page), frame)
  await windowEverywhere(page, 'keywords-zu-gross')
  await button('Verstanden').click()
  await field.waitFor()
  // Exactly ten thousand fit.
  await file('voll.csv', phrases(10_000).join('\n'))
  await button('10.000 Keywords speichern').waitFor()
  p.clean()
})

await test('without the settings of the website the window keeps the words and asks again', async () => {
  const { p, window, field, button } = await setup()
  await using held = p
  const { page, site } = held
  let broken = true
  await page.goto(site.origin + '/o/studio-nord/w/garten-example/keywords/library')
  const add = page.getByRole('button', { name: 'Keywords hinzufügen', exact: true }).first()
  await add.waitFor()
  await page.route(/\/settings$/, (route) => (broken ? route.abort() : route.continue()))
  await add.click()
  await field.fill('hecke pflanzen')
  await window.getByRole('alert').filter({ hasText: 'Markt und Gerät' }).waitFor()
  assert.equal(await button('1 Keyword speichern').isDisabled(), true)
  await windowEverywhere(page, 'keywords-fehler')
  broken = false
  await button('Erneut versuchen').click()
  await window.getByRole('group', { name: 'Gerät' }).waitFor()
  assert.equal(await field.inputValue(), 'hecke pflanzen')
  await button('1 Keyword speichern').click()
  await window.waitFor({ state: 'hidden' })
})

await test('rankings keeps imported rows and duplicates through review without buying on save', async () => {
  const { p: session, base, terms, main } = await openRankings()
  await using p = session
  const { page } = p
  await page.goto(base)
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  const box = page.getByRole('dialog', { name: 'Keywords hinzufügen' })
  await box.locator('input[type=file]').setInputFiles({
    name: 'liste.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Keyword;Thema\nRosen rot;Beet\nRosen weiß;Garten\nRosen rot;Beet'),
  })
  await box.getByText('2 erkannt').waitFor()
  await box.getByRole('button', { name: '1 doppelt' }).waitFor()
  const frame = await size(page)
  await box.getByRole('button', { name: 'Weiter' }).click()
  await box.getByText('2 Keywords speichern und messen').waitFor()
  assert.deepEqual(await size(page), frame)
  assert.equal(terms.fake.imported.length, 0)
  await box.getByRole('button', { name: 'Zurück' }).click()
  await box.getByText('liste.csv').waitFor()
  await box.getByRole('button', { name: 'Nur speichern' }).click()
  await box.waitFor({ state: 'detached' })
  assert.equal(terms.fake.imported.length, 1)
  const sent = terms.fake.imported[0]!
  assert.equal(sent.source, 'csv')
  assert.equal(sent.tracked, true)
  assert.equal(sent.maximumCents, 0)
  assert.deepEqual(sent.entries, [
    { phrase: 'Rosen rot', topic: 'Beet' },
    { phrase: 'Rosen weiß', topic: 'Garten' },
  ])
  assert.equal(terms.fake.confirmed.length, 0)
  p.clean()
})
