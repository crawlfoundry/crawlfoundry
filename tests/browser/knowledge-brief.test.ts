import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { ReviewStatements } from '@crawlfoundry/contracts/website-knowledge'
import {
  listStatements,
  proposeStatements,
  reviewStatements,
} from '@crawlfoundry/core/website-knowledge'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { gardenShop, key } from './knowledge-brief-fixture.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const parts = (page: Page) => {
  const main = page.getByRole('main')
  return {
    main,
    button: (name: string | RegExp) => main.getByRole('button', { name, exact: true }),
    pane: (name: string) => main.getByRole('region', { name, exact: true }),
    says: (text: string) => page.getByText(text, { exact: true }).first().waitFor(),
    // The rows of one area, as they are read.
    rows: (area: string) =>
      main
        .locator('.kx-area')
        .filter({ has: page.getByRole('heading', { name: area, exact: true }) })
        .locator('.kx-text')
        .allInnerTexts(),
  }
}

await test('the areas and the words show what is confirmed and suggested, each statement with its evidence beside it', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, screens } = p
  const { owner, a } = site.fixture
  const { main, button, pane, says, rows } = parts(page)
  await gardenShop(site)
  // A note of its own can be longer than a statement.
  const long = 'Wir beraten im Laden. '.repeat(60).trim()
  const writer = await featureClient(site, 'owner')
  await ok(
    await writer.call('documents/save', {
      ...{ id: randomUUID(), title: 'Beratung im Detail', version: null, maximumCents: 0 },
      body: {
        ...{ kind: 'note', category: 'offer', chamber: 'client', origin: null, tags: [] },
        ...{ content: long, reviewed: true },
      },
    }),
  )
  const saved = async (text: string) =>
    (await listStatements(site.db, owner, a, { limit: 100 })).items.find((row) => row.text === text)
  await page.goto(site.origin + '/#/wissen?site=' + a)
  await says('5 Aussagen offen')
  assert.deepEqual(await main.locator('.kx-area h2').allInnerTexts(), [
    ...['Marke', 'Angebot', 'Zielgruppen', 'Ton', 'Wörter', 'Orte', 'Personen und Belege'],
    ...['Produkte und Preise', 'Fragen', 'Wettbewerber', 'Tabus'],
  ])
  // A changed statement stands once, with the old text above the new one.
  assert.deepEqual(await rows('Produkte und Preise'), ['Balkonset ab 39 €\nBalkonset ab 44 €'])
  assert.deepEqual((await rows('Marke')).sort(), ['Familienbetrieb seit 1987', 'Garten Nord'])
  await screens('brief')

  // The details open to the right in the same frame and nothing moves down.
  const change = main.getByRole('button', { name: /^Balkonset ab 39 € ?Balkonset ab 44 €$/ })
  const top = async () => Math.round((await change.boundingBox())?.y ?? 0)
  await change.scrollIntoViewIfNeeded()
  const before = await top()
  await change.click()
  const price = pane('Produkte und Preise')
  await price.getByText('Unser Balkonset gibt es ab 44 €.', { exact: true }).waitFor()
  assert.ok(Math.abs((await top()) - before) <= 1, 'the row stays under the pointer')
  const [list, side] = await Promise.all([main.locator('.kx-grid').boundingBox(), price.boundingBox()])
  assert.ok(list && side && side.x >= list.x + list.width - 1)
  const link = price.getByRole('link', { name: '/balkon' })
  assert.equal(await link.getAttribute('href'), 'https://garten.example/balkon')
  await price.getByText('Aus deiner Website', { exact: true }).waitFor()
  await screens('brief-pane')
  await page.keyboard.press('Escape')
  await price.waitFor({ state: 'detached' })
  assert.ok(await change.evaluate((el) => el === document.activeElement), 'the focus goes back')

  // Taking the change over leaves one statement, under the new text.
  await change.click()
  await button('Übernehmen').click()
  await price.waitFor({ state: 'detached' })
  await says('4 Aussagen offen')
  assert.deepEqual(await rows('Produkte und Preise'), ['Balkonset ab 44 €'])
  await page.waitForFunction(() => !document.querySelector('.kx-act button:disabled'))
  assert.equal((await saved('Balkonset ab 44 €'))?.state, 'confirmed')
  assert.equal(await saved('Balkonset ab 39 €'), undefined)

  // A quote that left its page is marked, and the statement stays.
  await button('Beratung vor Ort bis 20 km um Kiel').click()
  await pane('Angebot').getByText('Dieses Zitat steht nicht mehr auf der Seite.').waitFor()
  await pane('Angebot').getByRole('button', { name: 'Schließen' }).click()

  // Rejecting says what follows and can be taken back.
  await button('Stimmt nicht: Familienbetrieb seit 1987').click()
  await says('Entfernt. Wir schlagen sie nicht noch einmal vor.')
  await says('3 Aussagen offen')
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  await says('4 Aussagen offen')
  await button('Stimmt nicht: Familienbetrieb seit 1987').click()
  await button('1 abgelehnt').click()
  const list1 = pane('Aussagen')
  await list1.getByRole('button', { name: 'Familienbetrieb seit 1987', exact: true }).waitFor()
  await screens('brief-list')
  await list1.getByRole('button', { name: 'Wieder öffnen: Familienbetrieb seit 1987' }).click()
  await list1.getByText('Hier ist nichts.').waitFor()
  await list1.getByRole('button', { name: 'Schließen' }).click()
  await says('4 Aussagen offen')

  // What only a person knows is written in place, a change of a suggestion confirms it.
  await button('Zu „Orte“ hinzufügen').click()
  const field = main.getByRole('textbox', { name: 'Text der Aussage' })
  assert.ok(await field.evaluate((el) => el === document.activeElement))
  assert.ok(await button('Speichern').isDisabled())
  await field.fill('Zweiter Laden in Lübeck')
  await button('Speichern').click()
  await button('Zweiter Laden in Lübeck').waitFor()
  await button('Ändern: Stauden auch im Abo').click()
  await main.getByRole('textbox', { name: 'Aussage ändern' }).fill('Stauden dreimal im Jahr im Abo')
  await button('Speichern').click()
  await says('3 Aussagen offen')
  await main.getByRole('button', { name: /^Stauden dreimal im Jahr im Abo von dir geändert$/ }).click()
  // Its area can change without a new text.
  await pane('Angebot').getByLabel('Bereich').selectOption('products_prices')
  await pane('Produkte und Preise').waitFor()
  await page.waitForFunction(() => !document.querySelector('.kx-side select:disabled'))
  assert.equal((await saved('Stauden dreimal im Jahr im Abo'))?.area, 'products_prices')
  await page.keyboard.press('Escape')

  // A long note is edited on its own page.
  await main.getByRole('button', { name: /^Beratung im Detail/ }).click()
  await pane('Angebot')
    .getByText(/Dieser Text ist lang/)
    .waitFor()
  await pane('Angebot').getByRole('button', { name: 'Ändern' }).click()
  await page.getByRole('heading', { name: 'Beratung im Detail', level: 1 }).waitFor()
  assert.match(new URL(page.url()).pathname, /\/knowledge\/\d+$/)
  await page.goBack()

  // One decision after the other, with the keyboard alone.
  await button('Durchgehen').click()
  await pane('Marke').getByText('3 offen').waitFor()
  await page.keyboard.press('Enter')
  await pane('Personen und Belege').getByText('2 offen').waitFor()
  await button('Später entscheiden').click()
  await pane('Fragen').getByText('2 offen').waitFor()
  await button('Stimmt').click()
  await pane('Personen und Belege').getByText('1 offen').waitFor()
  await button('Stimmt').click()
  await pane('Alles bestätigt').locator('.kx-do button').click()
  assert.equal(await main.locator('.kx-side').count(), 0)
  await page.reload()
  await says('Alles bestätigt')

  // On a phone the details take the place of the list.
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Zweiter Laden in Lübeck').click()
  await pane('Orte').waitFor()
  assert.equal(await main.locator('.kx-grid').isVisible(), false)
  await verifyLayout(page, 'brief phone pane')
  await pane('Orte').getByRole('button', { name: 'Zurück' }).click()
  await main.locator('.kx-grid').waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await says('Everything confirmed')
  await screens('brief-english-dark')
  p.clean()
})

await test('everything is confirmed in the background, what changed meanwhile stays open and is named', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const { owner, a } = site.fixture
  const { main, button, says } = parts(page)
  const names = Array.from({ length: 243 }, (_, i) => 'Frage ' + String(i + 1).padStart(3, '0'))
  for (let at = 0; at < names.length; at += 50)
    await proposeStatements(site.db, owner, a, {
      items: names
        .slice(at, at + 50)
        .map((text) => ({ area: 'questions' as const, text, page: '/fragen', quote: text })),
    })
  await proposeStatements(site.db, owner, a, {
    items: [{ area: 'brand', text: 'Seit 1987', page: '/', quote: 'Seit 1987' }],
  })
  const open = async () =>
    (await listStatements(site.db, owner, a, { state: 'proposed', limit: 100 })).items
  await page.goto(site.origin + '/#/wissen?site=' + a)
  await says('244 Aussagen offen')
  // An area with many shows a few of them and the pane all.
  await button('Alle 243 ansehen').click()
  const list = main.getByRole('region', { name: 'Fragen' })
  await list.getByRole('button', { name: 'Offen 243' }).waitFor()
  await list.locator('.kx-text').nth(49).waitFor()
  assert.equal(await list.locator('.kx-text').count(), 50)
  await list.getByRole('button', { name: 'Schließen' }).click()

  // Another person decides on one of them while the first part is on its way.
  const sent: number[] = []
  let decided: string | undefined
  await page.route('**/company/statements/review', async (route) => {
    const { items } = ReviewStatements.parse(route.request().postDataJSON())
    sent.push(items.length)
    if (!decided) {
      const row = (await open()).find(({ area }) => area === 'questions')
      assert.ok(row)
      decided = row.text
      await reviewStatements(site.db, owner, a, {
        items: [{ ...key(row), action: 'edit', text: row.text + ', geändert' }],
      })
    }
    await route.continue()
  })
  await button('Alle in „Fragen“ bestätigen').click()
  await main.getByRole('progressbar').waitFor()
  // It goes on while the person looks at the notes.
  await main.getByRole('link', { name: 'Notizen', exact: true }).click()
  await main.getByRole('table').waitFor()
  await main.getByRole('link', { name: 'Unternehmen', exact: true }).click()
  await says('242 bestätigt, 1 noch offen')
  await says('Eine Aussage wurde inzwischen geändert.')
  assert.ok(sent.every((size) => size <= 100) && sent.length > 3, sent.join())
  assert.deepEqual((await open()).map(({ text }) => text).sort(), [decided + ', geändert', 'Seit 1987'])
  await verifyLayout(page, 'bulk left')
  await accessibility(page)
  await main.locator('.kx-strip').getByRole('button', { name: 'Durchgehen' }).click()
  await main.getByRole('region', { name: 'Marke' }).waitFor()
  await main.locator('.kx-side').getByRole('button', { name: 'Schließen' }).click()

  // A lost connection stops it. Going on takes only what is still open.
  await page.unroute('**/company/statements/review')
  await page.route('**/company/statements/review', (route) => route.abort(), { times: 1 })
  await button('Alle bestätigen').click()
  await main.getByText('Die Verbindung ist abgebrochen.').waitFor()
  await button('Weitermachen').click()
  await says('2 Aussagen bestätigt.')
  await says('Alles bestätigt')
  assert.deepEqual(await open(), [])
  p.clean()
})

await test('a late save leaves the next statement and the next area open', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const { main, button, pane, says } = parts(page)
  await gardenShop(site)
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a)
  await button('Stauden auch im Abo').click()
  await pane('Angebot').getByRole('button', { name: 'Ändern', exact: true }).click()
  await main.getByRole('textbox', { name: 'Aussage ändern' }).fill('Stauden im Jahresabo')
  const review = Promise.withResolvers<void>()
  await page.route('**/company/statements/review', async (route) => {
    await review.promise
    await route.continue()
  })
  await button('Speichern').click()
  await pane('Angebot').getByRole('button', { name: 'Schließen' }).click()
  await button('Familienbetrieb seit 1987').click()
  review.resolve()
  await says('4 Aussagen offen')
  await pane('Marke').getByText('Seit 1987 sind wir ein Familienbetrieb.').waitFor()
  await pane('Marke').getByRole('button', { name: 'Schließen' }).click()

  await button('Zu „Orte“ hinzufügen').click()
  await main.getByRole('textbox', { name: 'Text der Aussage' }).fill('Laden in Lübeck')
  const next = button('Zu „Angebot“ hinzufügen')
  const added = Promise.withResolvers<void>()
  await page.route('**/company/statements/add', async (route) => {
    await added.promise
    await route.continue()
  })
  await button('Speichern').click()
  await next.click()
  added.resolve()
  await button('Laden in Lübeck').waitFor()
  await main.getByRole('textbox', { name: 'Text der Aussage' }).fill('Beratung im Laden')
  assert.equal(await next.getAttribute('aria-expanded'), 'true')
})

await test('a concurrent edit leaves the original draft in the form', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const { owner, a } = site.fixture
  const { main, button } = parts(page)
  await gardenShop(site)
  await page.goto(site.origin + '/#/wissen?site=' + a)
  await button('Ändern: Stauden auch im Abo').click()
  const field = main.getByRole('textbox', { name: 'Aussage ändern' })
  await field.fill('Mein Entwurf')
  const row = (await listStatements(site.db, owner, a, {})).items.find(
    (r) => r.text === 'Stauden auch im Abo',
  )
  assert.ok(row)
  const reloaded = page.waitForResponse('**/company/statements')
  await reviewStatements(site.db, owner, a, {
    items: [{ ...key(row), action: 'edit', text: 'Neue Fassung' }],
  })
  await reloaded
  await button('Speichern').click()
  await page.getByText(/Jemand war schneller/).waitFor()
  assert.equal(await field.inputValue(), 'Mein Entwurf')
  assert.ok((await listStatements(site.db, owner, a, {})).items.some((r) => r.text === 'Neue Fassung'))
})
