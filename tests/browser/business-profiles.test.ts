// Listings on Google Maps in the browser with real rows: the own one beside the neighbours, what
// to do next, what customers write about, their reviews and the window for an answer.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { openOn, storeBusiness, type StoredBusiness } from '../business-rows.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout, windowEverywhere } from './checks.ts'
import { evaluationOrders, places } from './evaluation-orders.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

const shots = '.agent-work/staging/business-profiles/'
const long =
  'Beratung war gut, aber das Hochbeet kam mit einem gebrochenen Brett an. Auf die Mail an […] kam seit fünf Tagen keine Antwort.'
const quiet = [
  'Tolle Auswahl an Kräutern und sehr geduldige Beratung. Die Pflanzen sind nach drei Wochen noch top.',
  'Schöner Laden, großer Parkplatz. An der Kasse dauert es am Samstag etwas länger.',
  'Gute Beratung beim Hochbeet, faire Preise.',
  'Große Auswahl, aber die Schilder sind schwer zu lesen.',
]
const garden: StoredBusiness = {
  ...{ name: 'Garten Example', cid: '1001', address: 'Elbchaussee 12, Hamburg' },
  measured: [
    [0, 4.3],
    [40, 4.4],
    [80, 4.3],
    [120, 4.2],
    [160, 4.2],
    [200, 4.1],
  ],
  ...{ votes: 312, stars: [10, 9, 18, 61, 214] },
  facts: {
    ...{ website: 'https://www.garten.example/', description: null, photos: 38, hours: openOn(5) },
    attributes: ['has_parking_lot_free', 'accepts_nfc_mobile_payments', 'has_delivery'],
    categories: ['Gartencenter'],
    topics: [
      { word: 'Beratung', reviews: 84 },
      { word: 'Auswahl', reviews: 71 },
      { word: 'Parkplatz', reviews: 38 },
      { word: 'Preis', reviews: 33 },
      { word: 'Kasse', reviews: 19 },
      { word: 'Lieferung', reviews: 14 },
      { word: 'Öffnungszeiten', reviews: 11 },
    ],
  },
  reviews: [
    { days: 3, rating: 2, text: long },
    {
      ...{ days: 7, rating: 1 },
      text: 'Vor verschlossener Tür gestanden. Bei Google steht bis 18 Uhr geöffnet, geschlossen war schon um 16 Uhr.',
    },
    ...Array.from({ length: 22 }, (_, i) => ({
      ...{ days: 9 + i * 3, rating: 3 + (i % 3) },
      ...(i % 6 < 4 && { text: quiet[i % quiet.length] ?? '' }),
    })),
    {
      days: 90,
      rating: 1,
      text: 'Falsche Lieferung.',
      answer: 'Das tut uns leid. Wir tauschen sie um.',
    },
    { days: 95, rating: 5, text: 'Sehr freundlich.', answer: 'Vielen Dank für den Besuch!' },
  ],
}
const offers = [
  ...['has_wheelchair_accessible_entrance', 'offers_online_appointments', 'accepts_credit_cards'],
  ...['has_parking_lot_free', 'accepts_nfc_mobile_payments', 'has_in_store_pickup'],
  ...['has_same_day_delivery', 'has_restroom', 'welcomes_dogs', 'has_gift_wrapping'],
  'has_wheelchair_accessible_parking',
]
const rival = (
  name: string,
  cid: string,
  rating: number,
  votes: number,
  facts: StoredBusiness['facts'],
): StoredBusiness => ({
  ...{ name, cid, votes, measured: [[0, rating]] },
  facts: { website: `https://nachbar-${cid}.example/`, ...facts },
})
const rivals = [
  rival('Pflanzenhof', '2001', 4.6, 841, {
    ...{ photos: 214, hours: openOn(7), attributes: offers },
    categories: ['Gartencenter', 'Baumschule', 'Blumenladen', 'Gärtnerei'],
  }),
  rival('Hortus 24', '2002', 4.1, 507, {
    ...{
      photos: 96,
      attributes: offers.slice(0, 6),
      category: 'Gärtnerei',
      categories: ['Gärtnerei', 'Baumschule', 'Gartencenter'],
    },
  }),
  rival('Grünkraft', '2003', 3.8, 126, {
    ...{ photos: 22, category: 'Gärtnerei', categories: ['Gärtnerei'] },
    ...{ hours: [], description: null, website: null },
  }),
]

await test('business profiles: comparison, next steps, reviews, answer and purchase', async () => {
  await using p = await product()
  const { page, site, dialog, context } = p
  await mkdir(shots, { recursive: true })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: site.origin })
  // The public page of the listing never opens for real.
  await context.route('https://www.google.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Google</title>' }),
  )
  const release = (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? ''
  const shop = await evaluationOrders(context, release, (ask) =>
    ask.kind === 'local.profiles'
      ? [{ item: 'business_profile', quantity: ask.businessIds.length, unit: 0.005 }]
      : ask.kind === 'local.reviews'
        ? [{ item: 'business_reviews', quantity: (ask.reviews ?? 50) / 10, unit: 0.002 }]
        : [],
  )
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  const base = site.origin + (overview ?? assert.fail()) + '/local/profiles'
  const main = page.getByRole('main')
  const shot = async (name: string, fullPage = false) => {
    if (pictures) await page.screenshot({ path: shots + name + '.png', fullPage })
  }
  const looks = async (name: string, fullPage = false) => {
    for (const mode of ['light', 'dark'] as const) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), mode)
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await verifyLayout(page, `${name} ${mode} ${width}`)
        await shot(`${name}-${width}-${mode === 'dark' ? 'dunkel' : 'hell'}`, fullPage)
      }
      await accessibility(page)
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
    await page.setViewportSize({ width: 1440, height: 940 })
  }

  // Nothing yet: one sentence and one button.
  await page.goto(base)
  await main.getByText('Vergleich dein Profil mit den Nachbarn').waitFor()
  await main.getByRole('button', { name: 'Unternehmen wählen' }).waitFor()
  await looks('leer')

  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  const store = (business: StoredBusiness) => storeBusiness(pg, site.fixture.a, business)
  try {
    const own = await store(garden)
    for (const business of rivals) await store(business)
    const unread = await store({ name: 'Beetfreunde', cid: '2004' })
    await page.reload()
    await main.getByRole('heading', { name: 'Garten Example' }).waitFor()

    // The own business is found by its website. The most reviewed neighbours stand beside it.
    const cells = (name: string) =>
      main.locator('.lp-compare tbody tr').filter({ hasText: name }).locator('td').allInnerTexts()
    await main.locator('.lp-compare thead th').nth(3).waitFor()
    assert.deepEqual(await cells('Anzahl Bewertungen'), [
      ...['Anzahl Bewertungen', '312', '841', '507', '126'],
    ])
    assert.deepEqual(await cells('Öffnungszeiten'), [
      ...['Öffnungszeiten', '45 Std. je Woche', '63 Std. je Woche', '54 Std. je Woche', 'fehlen'],
    ])
    // The days stand in the tip, and what the others offer is counted.
    await main.locator('.lp-compare').getByText('45 Std. je Woche').hover()
    const tip = page.getByRole('tooltip')
    await tip.getByText('9 bis 18 Uhr').first().waitFor()
    assert.equal(await tip.getByText('geschlossen').count(), 2)
    await page.mouse.move(0, 0)
    assert.deepEqual(await cells('Angaben für Kunden'), [
      ...['Angaben für Kunden', '3 von 12', '11 von 12', '6 von 12', '–'],
    ])
    assert.deepEqual(await cells('Weitere Kategorien'), [
      ...['Weitere Kategorien', 'keine', '3', '2', 'keine'],
    ])
    assert.equal(await main.locator('.lp-compare .bad').filter({ hasText: '3,8' }).count(), 1)
    const steps = await main.locator('.lp-steps li strong').allInnerTexts()
    assert.deepEqual(steps, [
      ...['2 kritische Rezensionen beantworten', 'Beschreibung ergänzen'],
      ...['Samstags öffnen oder Termine anbieten', 'Fehlende Angaben für Kunden ergänzen'],
      ...['Weitere Kategorien eintragen', 'Mehr Fotos hochladen'],
      '22 Rezensionen ab 3 Sternen beantworten',
    ])
    await main.getByText('Bei 2 von 3 Unternehmen im Vergleich ist das ausgefüllt.').waitFor()
    await main.locator('.lp-list > li').nth(9).waitFor()
    await looks('profil', true)

    // Both new steps show what stands behind them and become a task there.
    await main.locator('.lp-steps').getByRole('button', { name: 'Zeiten prüfen' }).click()
    await dialog.getByRole('row', { name: /Samstag geschlossen 2 von 2 offen/ }).waitFor()
    await windowEverywhere(page, 'opening hours')
    await looks('zeiten')
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()
    await main.locator('.lp-steps').getByRole('button', { name: 'Liste ansehen' }).click()
    await dialog.getByRole('row', { name: /Barrierefreier Eingang fehlt 2 von 2/ }).waitFor()
    await windowEverywhere(page, 'details for customers')
    await looks('angaben')
    await dialog.getByRole('button', { name: 'Aufgabe anlegen' }).click()
    await dialog.getByText('Liegt im Action Center.').waitFor()
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()

    // Filters, pages and words move nothing around the list.
    const frame =
      '.lp-top, .lp-middle, .lp-top > *, .lp-middle > *, .lp-filters, .lp-bottom .panel-title'
    const still = await places(page, frame)
    const list = main.locator('.lp-list > li')
    const bottom = async () => Number((await places(page, '.lp-as-of'))[0]?.split(' ')[1])
    const low = await bottom()
    await main.getByRole('button', { name: /^1 und 2 Sterne/ }).click()
    await list.nth(3).waitFor({ state: 'detached' })
    assert.equal(await list.count(), 3)
    await main.getByText('Das tut uns leid. Wir tauschen sie um.').waitFor()
    assert.deepEqual(await places(page, frame), still)
    assert.ok(Math.abs((await bottom()) - low) < 70, 'the end of the page stays')
    await main.getByRole('button', { name: /^Alle/ }).click()
    await list.nth(9).waitFor()
    await main.getByRole('button', { name: /^Lieferung 14/ }).click()
    await main.getByRole('button', { name: /„Lieferung“ Filter entfernen/ }).waitFor()
    await list.nth(1).waitFor({ state: 'detached' })
    assert.deepEqual(await places(page, frame), still)
    assert.equal(new URL(page.url()).searchParams.get('mentions'), 'Lieferung')
    await looks('wort', true)
    await main.getByRole('button', { name: /„Lieferung“ Filter entfernen/ }).click()

    // The step leads to the reviews it is about.
    await main.locator('.lp-steps').getByRole('button', { name: 'Rezensionen ansehen' }).first().click()
    await page.waitForURL((url) => url.search.includes('reviews=low'))
    await list.filter({ hasText: 'Vor verschlossener Tür' }).waitFor()

    // The answer is written here and published on Google by the person.
    await list
      .filter({ hasText: 'gebrochenen Brett' })
      .getByRole('button', { name: 'Antworten' })
      .click()
    await dialog.getByText(/Du schreibst eine Antwort an den Kunden, keine Rezension/).waitFor()
    const send = dialog.getByRole('button', { name: 'Kopieren und bei Google öffnen' })
    assert.equal(await send.isDisabled(), true)
    const field = dialog.getByLabel('Deine Antwort an den Kunden')
    const size = 'dialog[open], dialog[open] textarea, dialog[open] .actions'
    const before = await places(page, size)
    const answer = 'Danke für die offene Rückmeldung. Wir ersetzen das Brett sofort.'
    await field.fill(answer)
    await dialog.getByText('64 von 4.096 Zeichen').waitFor()
    assert.deepEqual(await places(page, size), before)
    await looks('antwort')
    // The pictures scrolled the page behind the window.
    const written = await places(page, size)
    const [google] = await Promise.all([context.waitForEvent('page'), send.click()])
    await google.waitForURL('https://www.google.com/maps?cid=1001')
    await google.close()
    await dialog.getByText('Kopiert. Google ist in einem neuen Tab offen.').waitFor()
    assert.deepEqual(await places(page, size), written)
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), answer)
    // Without the right to copy the text stays and the way to Google too.
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new DOMException('no', 'NotAllowedError'))
    })
    await send.click()
    await dialog.getByText(/Markiere den Text und kopiere ihn selbst/).waitFor()
    await dialog.getByRole('link', { name: 'Bei Google öffnen' }).waitFor()
    assert.deepEqual(await places(page, size), written)
    // Closing loses nothing.
    await dialog.getByRole('button', { name: 'Schließen' }).click()
    await list
      .filter({ hasText: 'gebrochenen Brett' })
      .getByRole('button', { name: 'Antworten' })
      .click()
    assert.equal(await field.inputValue(), answer)
    await dialog.getByRole('button', { name: 'Schließen' }).click()

    // Others to compare with. One without values leads on to its price.
    await main.getByRole('button', { name: 'Unternehmen wählen' }).click()
    await dialog.getByText('Bis zu 4 Unternehmen neben Garten Example.').waitFor()
    const choice = 'dialog[open], dialog[open] ul, dialog[open] .actions'
    const open = await places(page, choice)
    await dialog.getByLabel('Grünkraft').uncheck()
    await dialog.getByLabel('Beetfreunde').check()
    await dialog.getByRole('button', { name: 'Übernehmen und Werte laden' }).waitFor()
    assert.deepEqual(await places(page, choice), open)
    await looks('waehlen')
    const deliver = shop.hold()
    await dialog.getByRole('button', { name: 'Übernehmen und Werte laden' }).click()
    await dialog.getByRole('heading', { name: 'Profile und Rezensionen laden' }).waitFor()
    const next = dialog.getByRole('button', { name: 'Weiter', exact: true })
    await next.click()
    await dialog.getByLabel('Land').waitFor()
    const window = 'dialog[open], dialog[open] .lp-buy-list, dialog[open] .actions'
    const waiting = await places(page, window)
    deliver()
    const buy = dialog.getByRole('button', { name: /^Für höchstens/ })
    await buy.waitFor()
    assert.deepEqual(await places(page, window), waiting)
    assert.deepEqual(shop.asked.at(-1), {
      ...{ kind: 'local.profiles', businessIds: [unread], market: 'DE', language: 'de' },
    })
    await dialog.getByRole('button', { name: 'Zurück', exact: true }).click()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    assert.equal(new URL(page.url()).searchParams.get('beside'), 'c2001,c2002,c2004')
    await main.locator('.lp-compare thead').getByText('Beetfreunde').waitFor()
    assert.deepEqual(await cells('Fotos'), ['Fotos', '38', '214', '96', '–'])

    // Updating asks for both kinds with one price and one button.
    await main.getByRole('button', { name: 'Aktualisieren' }).click()
    await next.click()
    await buy.waitFor()
    assert.deepEqual(await places(page, window), waiting)
    await dialog.getByText('4 Profile und Rezensionen').waitFor()
    // 4 × 0.005 and 5 × 0.002 for 50 reviews, each offer rounded up to whole cents.
    assert.match(await buy.innerText(), /^Für höchstens 0,03\s€ laden$/)
    await looks('laden')
    await dialog.getByRole('button', { name: '100', exact: true }).click()
    await dialog.getByRole('button', { name: 'Für höchstens 0,04 € laden' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(
      shop.bought.map(({ kind, maximumCents }) => [kind, maximumCents]),
      [
        ['local.profiles', 2],
        ['local.reviews', 2],
      ],
    )
    const last = shop.asked.at(-1)
    assert.ok(last?.kind === 'local.reviews')
    assert.deepEqual([last.businessIds, last.reviews], [[own], 100])
    await page.locator('.kd-status').filter({ hasText: 'Rezensionen' }).waitFor()
    await page.locator('.kd-status').filter({ hasText: 'Profile' }).waitFor()
    await shot('laeuft-1440-hell')

    // Another business in the same frame.
    const top = await places(page, '.lp-top, .lp-middle, .lp-top > *, .lp-middle > *')
    await main
      .getByRole('combobox', { name: 'Unternehmen', exact: true })
      .selectOption({ label: 'Pflanzenhof' })
    await main.getByRole('heading', { name: 'Pflanzenhof' }).waitFor()
    assert.deepEqual(await places(page, '.lp-top, .lp-middle, .lp-top > *, .lp-middle > *'), top)
    await main.getByRole('button', { name: 'Rezensionen laden' }).waitFor()
    await main.locator('.rating-course circle').waitFor()
    await shot('anderes-1440-hell', true)

    await pg.query(
      "UPDATE data.business_measure SET rating=4.8,votes=333 WHERE business_id=$1 AND kind='reviews'",
      [own],
    )
    await page.goto(base)
    await main.locator('.lp-score').filter({ hasText: '4,8' }).waitFor()
    assert.equal((await cells('Anzahl Bewertungen'))[1], '333')
    await main.getByText(/Bewertung vom/).waitFor()

    const only = await store({ name: 'Nur Rezensionen', cid: '9011', reviews: garden.reviews! })
    await pg.query('UPDATE data.business_review SET rating=NULL WHERE business_id=$1', [only])
    await page.goto(base + '?business=c9011')
    await main
      .locator('.lp-reviews')
      .getByText(/Vor verschlossener Tür/)
      .first()
      .waitFor()
    assert.match(await main.locator('.lp-when').first().innerText(), /^–/)
    await store({ name: 'Leer', cid: '9012', reviews: [] })
    await page.goto(base + '?business=c9012')
    await main.getByText('Google Maps hat keine Rezension geliefert.').waitFor()
    await page.goto(base + '?business=c9013')
    await main.getByText('Dieses Unternehmen ist nicht mehr verfügbar.').waitFor()
    await main.getByRole('button', { name: 'Zurück zu deinen Profilen' }).click()
    await main.getByRole('heading', { name: 'Garten Example' }).waitFor()

    // The same page in English.
    await page.goto(site.origin + '/account')
    await switchLanguage(page, 'EN')
    await page.goto(base)
    await main.getByText('What customers write about').waitFor()
    await looks('englisch', true)
  } finally {
    await pg.end()
  }
  p.clean()
})
