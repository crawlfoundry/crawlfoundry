import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page, Route } from 'playwright'
import { errorRules, problemBody, type ErrorCode } from '@crawlfoundry/contracts/errors'
import { browseDocuments } from '@crawlfoundry/core'
import { accessibility } from './checks.ts'
import { gardenShop, playAnalysis } from './knowledge-brief-fixture.ts'
import { product } from './product.ts'

// Reading a page needs a crawler, so the test answers for it. Files are read by the real server.
async function playPages(page: Page) {
  const played = {
    answer: undefined as { title: string; content: string; origin: string } | undefined,
    refuse: undefined as { code: ErrorCode; details?: object } | undefined,
    hold: undefined as Promise<void> | undefined,
    asked: [] as unknown[],
  }
  await page.route('**/documents/read-source', async (route: Route) => {
    const body = route.request().postDataJSON() as { url?: string }
    if (!body.url) return route.fallback()
    played.asked.push(body)
    await played.hold
    const release = await page.locator('meta[name=cf-release]').getAttribute('content')
    const headers = { 'X-Crawl-Release': release ?? '' }
    const { refuse } = played
    // The person may have stopped waiting by now.
    const send = refuse
      ? route.fulfill({
          status: errorRules[refuse.code].status,
          json: { ...problemBody(refuse.code, randomUUID()), ...refuse.details },
          headers,
        })
      : route.fulfill({ json: played.answer, headers })
    await send.catch(() => undefined)
  })
  return played
}

await test('an address, a text and a file become knowledge beside what is known already', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, screens } = p
  const { owner, a } = site.fixture
  await gardenShop(site)
  const main = page.getByRole('main')
  const pages = await playPages(page)
  await page.goto(site.origin + '/#/wissen?site=' + a)
  await visible('5 Aussagen offen')
  await click('Hinzufügen')
  const pane = main.getByRole('region', { name: 'Wissen hinzufügen' })
  const check = main.getByRole('region', { name: 'Kurz prüfen' })
  const button = (name: string) => pane.getByRole('button', { name, exact: true })
  const address = pane.getByLabel('Adresse der Seite')
  await address.waitFor()
  // What is known stays in sight, and the way in needs no scrolling.
  assert.ok(
    await main.getByRole('button', { name: 'Laden in Kiel, Hafenstraße 4', exact: true }).isVisible(),
  )
  assert.ok(await button('Lesen').isDisabled())
  await screens('add-address')

  // Every reason a page cannot be read says what helps, and the address stays.
  await address.fill('garten.example/preise')
  for (const [refuse, text, next] of [
    [{ code: 'unavailable' }, /^Die Seite antwortet nicht\./, 'Erneut versuchen'],
    [{ code: 'rate_limited', details: { retryAfter: 60 } }, /^Das waren viele/, 'Erneut versuchen'],
    [
      { code: 'invalid_request', details: { fields: [{ path: 'url', issue: 'invalid' }] } },
      /^Diese Adresse lässt sich nicht lesen\./,
      'Text einfügen',
    ],
    [{ code: 'too_large' }, /^Der Text ist zu lang\. /, 'Text einfügen'],
  ] as const) {
    pages.refuse = refuse
    await button('Lesen').click()
    await pane.getByRole('alert').getByText(text).waitFor()
    await button(next).waitFor()
    assert.equal(await address.inputValue(), 'garten.example/preise')
    await address.fill('garten.example/')
    await address.fill('garten.example/preise')
  }
  await screens('add-address-error')
  // Somebody who does not want to wait stops it.
  let release = () => undefined as void
  pages.hold = new Promise((resolve) => (release = resolve))
  pages.refuse = undefined
  await button('Lesen').click()
  await pane.getByText('Die Seite wird gelesen. Das dauert höchstens 45 Sekunden.').waitFor()
  await button('Abbrechen').click()
  release()
  pages.hold = undefined
  assert.equal(await address.inputValue(), 'garten.example/preise')

  pages.answer = {
    title: 'Preise und Leistungen',
    content: 'Balkonset ab 44 €.\n\nBeratung 30 € je Stunde.',
    origin: 'https://garten.example/preise',
  }
  await button('Lesen').click()
  assert.deepEqual(pages.asked.at(-1), { url: 'https://garten.example/preise' })
  await check.getByLabel('Titel').waitFor()
  assert.equal(await check.getByLabel('Titel').inputValue(), 'Preise und Leistungen')
  await screens('add-check')
  // Nothing is stored before the person agrees.
  const notes = async () =>
    (await browseDocuments(site.db, owner, a, { kind: 'note', page: 1 })).items.filter(
      ({ note }) => note?.category === 'fact',
    )
  const before = (await notes()).length
  await check.getByLabel('Inhalt').fill('Balkonset ab 44 €.')
  await check.getByRole('button', { name: 'Übernehmen' }).click()
  await visible('„Preise und Leistungen“ gilt ab jetzt.')
  assert.equal((await notes()).length, before + 1)
  const recent = pane.locator('.kx-recent')
  await recent.getByText('garten.example/preise', { exact: true }).waitFor()

  // A page of somebody else counts as a source, not as a statement about the own company.
  pages.answer = { ...pages.answer, title: 'Mitbewerber', origin: 'https://other.example/' }
  await address.fill('other.example')
  await button('Lesen').click()
  await check.getByRole('button', { name: 'Später prüfen' }).click()
  await visible('„Mitbewerber“ liegt bei den Notizen, bis du es prüfst.')
  const [other] = (await notes()).filter(({ title }) => title === 'Mitbewerber')
  assert.equal(other?.note?.chamber, undefined)
  assert.equal(other?.note?.reviewed, false)

  await button('Text').click()
  await pane.getByLabel('Titel').fill('Lieferzeiten')
  assert.ok(await button('Übernehmen').isDisabled())
  await pane.getByLabel('Inhalt').fill('Wir liefern dienstags und freitags.')
  // What somebody typed survives a look at a statement.
  await main.getByRole('button', { name: 'Laden in Kiel, Hafenstraße 4', exact: true }).click()
  await main.getByRole('region', { name: 'Orte' }).waitFor()
  await click('Hinzufügen')
  await button('Text').click()
  assert.equal(await pane.getByLabel('Titel').inputValue(), 'Lieferzeiten')
  await screens('add-text')
  await button('Übernehmen').click()
  await visible('„Lieferzeiten“ gilt ab jetzt.')
  assert.equal(await pane.getByLabel('Inhalt').inputValue(), '')

  await button('Datei').click()
  await screens('add-file')
  const input = pane.locator('input[type=file]')
  const file = (name: string, buffer: Buffer) =>
    input.setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
  for (const [name, buffer, text] of [
    ['bild.png', Buffer.from([1, 2, 3]), /Wähle eine PDF-, Word- oder Textdatei\./],
    ['leer.txt', Buffer.from('  \n'), /Kein lesbarer Text\./],
    ['kaputt.pdf', Buffer.from('%PDF-1.7 nothing'), /Die Datei lässt sich nicht lesen\./],
    ['gross.txt', Buffer.alloc(5_000_001, 65), /Die Datei ist größer als 5 MB\./],
  ] as const) {
    await file(name, buffer)
    await pane.getByRole('alert').getByText(text).waitFor()
    await pane.getByRole('alert').getByText(name).waitFor()
  }
  const reads: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/read-source')) reads.push(request.url())
  })
  await file('leitfaden.md', Buffer.from('# Leitfaden\n\nWir duzen alle.'))
  await check.getByLabel('Titel').waitFor()
  assert.deepEqual(reads, [])
  assert.equal(await check.getByLabel('Titel').inputValue(), 'leitfaden')
  await check.getByRole('button', { name: 'Zurück' }).click()
  await input.waitFor({ state: 'attached' })
  await file('leitfaden.md', Buffer.from('# Leitfaden\n\nWir duzen alle.'))
  await check.getByRole('button', { name: 'Übernehmen' }).click()
  await visible('„leitfaden“ gilt ab jetzt.')
  assert.equal((await notes()).length, before + 4)
  await click('Ansehen')
  await page.getByRole('heading', { name: 'leitfaden', level: 1 }).waitFor()
  p.clean()
})

await test('the website is one of the ways, and readers have none of them', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible } = p
  const { a } = site.fixture
  await gardenShop(site)
  const main = page.getByRole('main')
  const played = await playAnalysis(page)
  const root = site.origin + '/#/wissen?site=' + a
  await page.goto(root + '&entry=new')
  const pane = main.getByRole('region', { name: 'Wissen hinzufügen' })
  await pane.getByRole('button', { name: 'Website', exact: true }).click()
  await pane.getByRole('button', { name: /^Auswerten · 0,10\s€$/ }).waitFor()
  assert.deepEqual(played.started, [], 'nobody pays for looking')
  // On a phone the way in stands above what is known, and nothing is hidden for it.
  await page.setViewportSize({ width: 390, height: 844 })
  const [side, known] = await Promise.all([pane.boundingBox(), main.locator('.kx-top').boundingBox()])
  assert.ok(side && known && side.y + side.height <= known.y)
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.keyboard.press('Escape')
  await pane.waitFor({ state: 'detached' })
  assert.match(new URL(page.url()).pathname, /\/knowledge$/)

  const visit = async (profile: string) => {
    const answer = await p.context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.ok(answer.ok())
  }
  // An editor adds pages and texts. Buying takes another right, and the pane says so.
  await visit('editor')
  await page.goto(root)
  await visible('5 Aussagen offen')
  await click('Hinzufügen')
  await pane.getByLabel('Adresse der Seite').waitFor()
  await visit('reader')
  await page.goto(root + '&entry=new')
  await page.reload()
  await visible('5 Aussagen offen')
  assert.equal(await pane.count(), 0)
  assert.equal(await main.getByRole('button', { name: 'Hinzufügen', exact: true }).count(), 0)
  await accessibility(page)
  p.clean()
})
