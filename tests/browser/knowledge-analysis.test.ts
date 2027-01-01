import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AnalysisPreview } from '@crawlfoundry/contracts/website-knowledge'
import { accessibility, verifyLayout } from './checks.ts'
import { analysisRun, gardenShop, offer, playAnalysis } from './knowledge-brief-fixture.ts'
import { product } from './product.ts'

await test('a person picks the pages, sees one maximum price and buys with one click', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, screens } = p
  const main = page.getByRole('main')
  const says = (text: string | RegExp) => page.getByText(text, { exact: true }).first().waitFor()
  const pane = main.getByRole('region', { name: 'Wissen hinzufügen' })
  const start = (price: string) =>
    pane.getByRole('button', { name: 'Auswerten · ' + price, exact: true })
  const ways = pane.getByRole('group', { name: 'Was willst du hinzufügen?' })
  // Price and button are on screen without scrolling, wherever the choice above them ends.
  const reachable = async (price: string) => {
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
    ]) {
      await page.setViewportSize(size)
      await page.evaluate(() => window.scrollTo(0, 0))
      const button = await start(price).boundingBox()
      assert.ok(button)
      const end = button.y + button.height
      assert.ok(end <= size.height, 'the button ends at ' + end + ' of ' + size.height)
      const [list, side] = await Promise.all(
        ['.kx-grid', '.kx-side'].map((part) => main.locator(part).boundingBox()),
      )
      assert.ok(list && side)
      assert.ok(Math.abs(list.y + list.height - side.y - side.height) <= 1, 'both end together')
    }
  }
  const played = await playAnalysis(page)
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a)

  // The empty page has one action, and no price is asked for before somebody wants the website.
  await says('Was macht dein Unternehmen aus?')
  assert.equal(await main.getByRole('button', { name: 'Wissen hinzufügen' }).count(), 1)
  await screens('analysis-empty')
  await click('Wissen hinzufügen')
  assert.deepEqual(played.asked, [])
  await ways.getByRole('button', { name: 'Website' }).click()
  const group = (name: string) => pane.getByRole('checkbox', { name: new RegExp('^' + name) })
  await group('Startseite').waitFor()
  assert.equal(await pane.getByRole('checkbox', { checked: true }).count(), 4)
  // Everything about the price stands in the same pane: how many, what it costs, who pays.
  const size = pane.getByRole('group', { name: 'Wie viele Seiten?' })
  assert.deepEqual(await size.getByRole('button').allTextContents(), ['100', 'Alle 139'])
  await start('0,10 €').waitFor()
  await pane.getByText('Guthaben von Studio Nord', { exact: true }).waitFor()
  await pane.getByText('Unveränderte Seiten', { exact: true }).waitFor()
  await reachable('0,10 €')
  await screens('analysis-pages')
  await size.getByRole('button', { name: 'Alle 139' }).click()
  await start('0,14 €').waitFor()
  assert.deepEqual(played.asked.at(-1), { language: 'de', pages: 500 })
  await size.getByRole('button', { name: '100', exact: true }).click()
  await start('0,10 €').waitFor()
  await group('Ratgeber').uncheck()
  await group('Weitere').uncheck()
  await pane.getByText('40 Seiten', { exact: true }).waitFor()
  await start('0,04 €').waitFor()
  assert.deepEqual(played.asked.at(-1), { language: 'de', groups: ['company', 'offer'] })
  await reachable('0,04 €')
  await screens('analysis-price')
  // Without a group there is nothing to buy.
  await group('Startseite').uncheck()
  await group('Angebote').uncheck()
  await pane.getByText('Keine Seiten gewählt', { exact: true }).waitFor()
  assert.ok(await pane.getByRole('button', { name: 'Auswerten', exact: true }).isDisabled())
  await group('Angebote').check()

  // A price of the past is asked for again and never paid unseen.
  played.refuse = 'conflict'
  await start('0,04 €').click()
  await says('Der Preis war abgelaufen oder hat sich geändert. Hier ist der neue.')
  assert.equal(played.started.length, 1)
  const asked = played.asked.length
  await start('0,04 €').dblclick()
  await pane.waitFor({ state: 'detached' })
  assert.equal(played.started.length, 2, 'a double click buys once')
  assert.ok(played.asked.length >= asked)
  const [first, second] = played.started as { previewId: string; confirmed: true }[]
  assert.ok(first && second && first.previewId !== second.previewId)

  // The progress stands where the result will, and it arrives on its own.
  await says('Deine Website wird gelesen')
  await says('Die ersten Vorschläge kommen gleich.')
  const run = played.status.run
  assert.ok(run)
  played.status = { ...played.status, run: { ...run, processed: 43, proposed: 3 } }
  await says('43 von 86 Seiten')
  await screens('analysis-running')
  await gardenShop(site)
  await says('5 Aussagen offen')
  await says('3 Aussagen gefunden')
  // A page or a text can come in while the website is read.
  assert.ok(await main.getByRole('button', { name: 'Hinzufügen', exact: true }).isEnabled())
  assert.equal(await main.locator('.kx-strip').getByRole('button', { name: 'Abbrechen' }).count(), 0)
  played.status = { ...played.status, run: { ...run, processed: 43, proposed: 3, canCancel: true } }
  await screens('analysis-strip')
  await main.locator('.kx-strip').getByRole('button', { name: 'Abbrechen' }).click()
  await says('Die Auswertung wird beendet')
  const done = analysisRun({ ...run, state: 'cancelled', processed: 50, proposed: 3, chargedCents: 2 })
  played.status = { run: done, completed: null }
  const stopped = main.locator('.kx-strip')
  await stopped.getByText('Du hast die Auswertung beendet').waitFor()
  await page.reload()
  await stopped.getByText(/50 Seiten gelesen · 3 neue Aussagen/).waitFor()
  await stopped.getByText(/^Kosten: 0,02\s€\.$/).waitFor()
  assert.ok(await main.getByRole('button', { name: 'Hinzufügen', exact: true }).isEnabled())

  // The next one runs through. What it read, skipped and cost stands at the end of the page.
  const next = played.begin()
  await page.reload()
  await says('Deine Website wird gelesen')
  const result = analysisRun({ id: next.id, proposed: 2 })
  played.status = { run: result, completed: result }
  await says(/^Fertig\. 2 neue Aussagen\. Kosten: 0,04\s€\.$/)
  await main
    .getByText(
      /^Ausgewertet am 20\. Dezember 2026, 86 Seiten, davon 38 unverändert, 2 nicht lesbar, 0,04\s€/,
    )
    .waitFor()

  // A failure names its reason and its cost and offers the next step.
  const failed = analysisRun({ state: 'failed', reason: 'unreachable', chargedCents: 0 })
  played.status = { run: failed, completed: result }
  await page.reload()
  await says('Die Auswertung ist abgebrochen')
  await says('Deine Website hat nicht geantwortet. Es wurde nichts berechnet.')
  await screens('analysis-failed')
  await main.locator('.kx-strip').getByRole('button', { name: 'Erneut versuchen' }).click()
  await group('Startseite').waitFor()
  await pane.getByRole('button', { name: 'Schließen' }).click()
  await pane.waitFor({ state: 'detached' })
  await main.locator('.kx-strip').getByRole('button', { name: 'Schließen' }).click()
  assert.equal(await main.locator('.kx-strip').count(), 0)
  p.clean()
})

await test('only the current Connect price can start the selected pages', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click } = p
  const played = await playAnalysis(page)
  let latest = ''
  played.preview = (_, pages = 100) => {
    const { offer: base } = offer()
    assert.ok(base)
    if (pages === 500 && !played.started.length) latest = base.previewId
    return AnalysisPreview.parse({
      status: 'ready',
      choices: [{ group: 'guide', pages: 500, maximumCents: 50 }],
      offer: {
        ...base,
        connectPayer: 'Agentur Nord',
        pages,
        groups: pages / 10,
        maximumCents: pages / 10,
      },
    })
  }
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a)
  await click('Wissen hinzufügen')
  const pane = page.getByRole('region', { name: 'Wissen hinzufügen' })
  await pane.getByRole('button', { name: 'Website', exact: true }).click()
  const size = pane.getByRole('group', { name: 'Wie viele Seiten?' })
  const buy = pane.getByRole('button', { name: /^Für höchstens/ })
  await pane.getByText('Connect · Guthaben von Agentur Nord', { exact: true }).waitFor()
  await pane.getByRole('button', { name: 'Für höchstens 0,10 € auswerten' }).waitFor()
  assert.deepEqual(await size.getByRole('button').allTextContents(), ['100', '250', '500'])
  const release = Promise.withResolvers<void>()
  const preview = '**/company/website/preview'
  await page.route(
    preview,
    async (route) => {
      await release.promise
      await route.fallback()
    },
    { times: 1 },
  )
  try {
    const pending = page.waitForRequest(preview)
    await size.getByRole('button', { name: '250' }).click()
    assert.deepEqual((await pending).postDataJSON(), { language: 'de', pages: 250 })
    assert.ok(await buy.isDisabled())
    assert.deepEqual(played.started, [])
  } finally {
    release.resolve()
  }
  await pane.getByRole('button', { name: 'Für höchstens 0,25 € auswerten' }).waitFor()
  await size.getByRole('button', { name: '500' }).click()
  await pane.getByRole('button', { name: 'Für höchstens 0,50 € auswerten' }).click()
  await pane.waitFor({ state: 'detached' })
  assert.ok(latest)
  assert.deepEqual(played.started, [{ previewId: latest, maximumCents: 50, confirmed: true }])
  p.clean()
})

await test('a late status for a reader shows progress without claiming a free run', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, context } = p
  await gardenShop(site)
  const played = await playAnalysis(page)
  const run = analysisRun({ state: 'cancelled', processed: 50, skipped: 0, chargedCents: 2 })
  const completed = analysisRun()
  played.status = { run, completed }
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a)
  const strip = page.locator('main .kx-strip').filter({ hasText: 'Du hast die Auswertung beendet' })
  const foot = page.locator('main .kx-foot')
  await strip.getByText(/^Kosten: 0,02\s€\.$/).waitFor()
  await foot.filter({ hasText: /0,04\s€/ }).waitFor()

  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  const hidden = { maximumCents: null, chargedCents: null }
  played.status = { run: { ...run, ...hidden }, completed: { ...completed, ...hidden } }
  const status = '**/company/website/status'
  const release = Promise.withResolvers<void>()
  await page.route(
    status,
    async (route) => {
      await release.promise
      await route.fallback()
    },
    { times: 1 },
  )
  try {
    const pending = page.waitForRequest(status)
    await page.reload()
    await pending
    assert.equal(
      await page
        .locator('main')
        .getByText(/0,0[24]\s€/)
        .count(),
      0,
    )
  } finally {
    release.resolve()
  }
  await strip.getByText(/50 Seiten gelesen · 5 neue Aussagen/).waitFor()
  await foot.filter({ hasText: /86 Seiten, davon 38 unverändert/ }).waitFor()
  assert.doesNotMatch((await strip.innerText()) + (await foot.innerText()), /€|Kosten|nichts berechnet/)
  assert.deepEqual(played.asked, [])
  assert.deepEqual(played.started, [])
  p.clean()
})

await test('what keeps an analysis from starting is named with the next step', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click } = p
  const main = page.getByRole('main')
  const played = await playAnalysis(page)
  const root = site.origin + '/#/wissen?site=' + site.fixture.a
  const says = (text: string | RegExp) => page.getByText(text, { exact: true }).first().waitFor()
  const blocked = (status: AnalysisPreview['status']) => () =>
    AnalysisPreview.parse({ status, choices: [], offer: null })
  await page.goto(root)
  const pane = main.getByRole('region', { name: 'Wissen hinzufügen' })
  const ways = pane.getByRole('group', { name: 'Was willst du hinzufügen?' })
  const website = async (first: 'Wissen hinzufügen' | 'Hinzufügen') => {
    await main.getByRole('button', { name: first, exact: true }).click()
    await ways.getByRole('button', { name: 'Website' }).click()
  }

  // Everything else that can be added stays one click away.
  for (const [status, text, next] of [
    ['no_audit', /^Dafür braucht es zuerst ein Site Audit\./, 'Zum Site Audit'],
    ['no_pages', /^Im letzten Site Audit steht keine lesbare Seite\./, 'Zum Site Audit'],
    ['setup', /^Zum Auswerten fehlt der Zugang zu einem Modell\. .*Installation betreibt\.$/, undefined],
    ['limit', /^Eine Ausgabengrenze ist erreicht\./, undefined],
    ['closed', /^Auswertungen sind gerade nicht zu kaufen\.$/, undefined],
    ['account', /^Das Konto beim Anbieter ist gesperrt oder leer\.$/, undefined],
    ['unreachable', /^Der Preis ist gerade nicht erreichbar\./, 'Erneut versuchen'],
  ] as const) {
    played.preview = blocked(status)
    await page.reload()
    await website('Wissen hinzufügen')
    await says(text)
    assert.equal(await pane.getByRole('button', { name: /^Auswerten/ }).count(), 0, status)
    assert.ok(await ways.getByRole('button', { name: 'Adresse' }).isEnabled())
    if (next) await main.getByRole('button', { name: next }).waitFor()
    if (status === 'no_audit') await verifyLayout(page, 'analysis blocked')
  }
  await accessibility(page)
  played.preview = blocked('no_audit')
  await page.reload()
  await website('Wissen hinzufügen')
  await click('Zum Site Audit')
  await page.waitForURL(/\/audit$/)

  // Too little balance still shows the price, and the last button stays off.
  await gardenShop(site)
  played.preview = (groups) => offer(groups, { status: 'balance' })
  await page.goto(root)
  await website('Hinzufügen')
  await pane.getByText(/^Dein Guthaben reicht nicht\. Nötig sind bis zu 0,10\s€\.$/).waitFor()
  await pane.getByText('100 Seiten', { exact: true }).waitFor()
  assert.ok(await pane.getByRole('button', { name: /^Auswerten · / }).isDisabled())
  await page.keyboard.press('Escape')
  await pane.waitFor({ state: 'detached' })

  // An older relay sells a hundred pages at most, and those stay on offer.
  played.preview = (groups, most) =>
    most === 500 ? blocked('closed')() : offer(groups, {}, most ?? 100)
  await page.reload()
  await website('Hinzufügen')
  await pane.getByRole('button', { name: /^Auswerten · 0,10\s€$/ }).waitFor()
  await pane.getByText(/Höchstens 100 Seiten auf einmal/).waitFor()
  assert.equal(await pane.getByRole('group', { name: 'Wie viele Seiten?' }).count(), 0)

  // A price that runs out is asked for again while the pane is open.
  let left = 1500
  played.preview = (groups, most) => {
    const next = offer(groups, {}, most)
    // The first question only counts the pages. The price on screen is the second one.
    if (!next.offer || most === 500) return next
    next.offer.expiresAt = Date.now() + left
    left = 200_000
    return next
  }
  await page.reload()
  await website('Hinzufügen')
  await says('Der Preis war abgelaufen oder hat sich geändert. Hier ist der neue.')
  await page.keyboard.press('Escape')
  assert.deepEqual(played.started, [])

  // Without the right to buy or to write the page can only be read.
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  const asked = played.asked.length
  await page.goto(root)
  await says('5 Aussagen offen')
  for (const name of ['Hinzufügen', 'Wissen hinzufügen', 'Alle bestätigen', 'Durchgehen'])
    assert.equal(await main.getByRole('button', { name, exact: true }).count(), 0, name)
  await main.getByRole('button', { name: 'Familienbetrieb seit 1987', exact: true }).click()
  const detail = main.getByRole('region', { name: 'Marke' })
  await detail.getByText('Seit 1987 sind wir ein Familienbetrieb.', { exact: true }).waitFor()
  assert.equal(await detail.locator('.kx-do button').count(), 0)
  assert.equal(played.asked.length, asked, 'no price without the right')
  await accessibility(page)
  p.clean()
})
