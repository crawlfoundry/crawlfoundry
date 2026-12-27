import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AnalysisPreview } from '@crawlfoundry/contracts/website-knowledge'
import { accessibility, verifyLayout } from './checks.ts'
import { analysisRun, gardenShop, offer, playAnalysis } from './knowledge-brief-fixture.ts'
import { product } from './product.ts'

await test('a person picks the pages, sees one maximum price and buys with one click', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, dialog, accept, screens } = p
  const main = page.getByRole('main')
  const says = (text: string | RegExp) => page.getByText(text, { exact: true }).first().waitFor()
  const start = (price: string) =>
    dialog.getByRole('button', { name: 'Auswerten · ' + price, exact: true })
  const played = await playAnalysis(page)
  await page.goto(site.origin + '/#/wissen?site=' + site.fixture.a)

  // The empty page says what it costs before anybody asks.
  await says(/^Wir lesen 100 Seiten für höchstens 0,10\s€/)
  assert.equal(await main.getByRole('button', { name: 'Website auswerten' }).count(), 1)
  await screens('analysis-empty')
  await click('Website auswerten')
  const group = (name: string) => dialog.getByRole('checkbox', { name: new RegExp('^' + name) })
  await group('Startseite').waitFor()
  assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 4)
  await dialog.getByText(/^34 Seiten, höchstens 0,04\s€$/).waitFor()
  await dialog.getByText(/Höchstens 100 Seiten auf einmal/).waitFor()
  await screens('analysis-pages')
  await group('Ratgeber').uncheck()
  await group('Weitere').uncheck()
  assert.equal(await dialog.getByText(/Höchstens 100 Seiten auf einmal/).count(), 0)
  await accept('Weiter')
  await dialog.getByText('40 Seiten auswerten', { exact: true }).waitFor()
  await dialog.getByText('Guthaben von Studio Nord', { exact: true }).waitFor()
  await dialog.getByText(/^Unveränderte Seiten kosten nichts\. Wie viele es sind/).waitFor()
  assert.deepEqual(played.asked.at(-1), { language: 'de', groups: ['company', 'offer'] })
  await dialog.getByText(/ersten 5.500 Zeichen/).waitFor()
  await screens('analysis-price')
  // Going back keeps the choice, and without a group there is nothing to buy.
  await accept('Zurück')
  assert.equal(await group('Ratgeber').isChecked(), false)
  await group('Startseite').uncheck()
  await group('Angebote').uncheck()
  assert.ok(await dialog.getByRole('button', { name: 'Weiter' }).isDisabled())
  await group('Angebote').check()
  await accept('Weiter')

  // A price of the past is asked for again and never paid unseen.
  played.refuse = 'conflict'
  await start('0,04 €').click()
  await says('Der Preis war abgelaufen oder hat sich geändert. Hier ist der neue.')
  assert.equal(played.started.length, 1)
  const asked = played.asked.length
  await start('0,04 €').dblclick()
  await dialog.waitFor({ state: 'detached' })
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
  assert.ok(await main.getByRole('button', { name: 'Website auswerten' }).isDisabled())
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
  assert.ok(await main.getByRole('button', { name: 'Website auswerten' }).isEnabled())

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
  await accept('Abbrechen')
  await main.locator('.kx-strip').getByRole('button', { name: 'Schließen' }).click()
  assert.equal(await main.locator('.kx-strip').count(), 0)
  p.clean()
})

await test('what keeps an analysis from starting is named with the next step', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, dialog, accept } = p
  const main = page.getByRole('main')
  const played = await playAnalysis(page)
  const root = site.origin + '/#/wissen?site=' + site.fixture.a
  const says = (text: string | RegExp) => page.getByText(text, { exact: true }).first().waitFor()
  const blocked = (status: AnalysisPreview['status']) => () =>
    AnalysisPreview.parse({ status, choices: [], offer: null })
  await page.goto(root)
  await main.getByRole('button', { name: 'Website auswerten' }).waitFor()

  // Writing always works, so it is the other way out on the empty page.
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
    await says(text)
    await main.getByRole('button', { name: 'Selbst eintragen' }).waitFor()
    assert.equal(await main.getByRole('button', { name: 'Website auswerten' }).count(), 0, status)
    if (next) await main.getByRole('button', { name: next }).waitFor()
    if (status === 'no_audit') await verifyLayout(page, 'analysis blocked')
  }
  await accessibility(page)
  played.preview = blocked('no_audit')
  await page.reload()
  await click('Zum Site Audit')
  await page.waitForURL(/\/audit$/)

  // Too little balance still shows the price, and the last button stays off.
  await gardenShop(site)
  played.preview = (groups) => offer(groups, { status: 'balance' })
  await page.goto(root)
  await click('Website auswerten')
  const pages = dialog.getByRole('region', { name: 'Seiten' })
  await pages.getByText(/^Dein Guthaben reicht nicht\. Nötig sind bis zu 0,10\s€\.$/).waitFor()
  await accept('Weiter')
  await dialog.getByText('100 Seiten auswerten', { exact: true }).waitFor()
  assert.ok(await dialog.getByRole('button', { name: /^Auswerten · / }).isDisabled())
  await page.keyboard.press('Escape')

  // A price that runs out is asked for again while the window is open.
  let left = 1500
  played.preview = (groups) => {
    const next = offer(groups)
    if (next.offer) next.offer.expiresAt = Date.now() + left
    left = 200_000
    return next
  }
  await page.reload()
  await click('Website auswerten')
  await accept('Weiter')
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
  for (const name of [
    'Website auswerten',
    'Alle bestätigen',
    'Durchgehen',
    'Notiz oder Datei hinzufügen',
  ])
    assert.equal(await main.getByRole('button', { name, exact: true }).count(), 0, name)
  await main.getByRole('button', { name: 'Familienbetrieb seit 1987', exact: true }).click()
  const pane = main.getByRole('region', { name: 'Marke' })
  await pane.getByText('Seit 1987 sind wir ein Familienbetrieb.', { exact: true }).waitFor()
  assert.equal(await pane.locator('.kx-do button').count(), 0)
  assert.equal(played.asked.length, asked, 'no price without the right')
  await accessibility(page)
  p.clean()
})
