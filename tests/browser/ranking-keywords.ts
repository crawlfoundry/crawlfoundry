import assert from 'node:assert/strict'
import { accessibility, verifyLayout, windowFits, windowSizes } from './checks.ts'
import { noOverflow, type open, sent, shot, theme } from './ranking-fixture.ts'
import { rivals } from './ranking-rows.ts'

export async function checkRankingKeywords(session: Awaited<ReturnType<typeof open>>) {
  const {
    p: { page, dialog },
    main,
    table,
    url,
    ranks,
    terms,
    base,
  } = session
  // Quick filters: one click, server side, in the address.
  const quick = main.getByRole('group', { name: 'Schnellfilter' })
  assert.deepEqual(
    (await quick.getByRole('button').allInnerTexts()).map((s) => s.replace(/\s+[\d.]+$/, '')),
    ['Alle', 'Top 10', 'Gewinner', 'Verlierer'],
  )
  await quick.getByRole('button', { name: /Gewinner/ }).click()
  await page.waitForURL(() => url().searchParams.get('show') === 'up')
  await sent(ranks.fake.requests, 'keywords', (b) => b.status === 'up')
  await quick.getByRole('button', { name: /Top 10/ }).click()
  await page.waitForURL(() => url().searchParams.get('show') === 'top10')
  // Needs a look: in the filter dialog, filtered on the server, the reason in the title of the dot.
  await main.getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('group', { name: 'Zustand' }).getByText('Auffällig').click()
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(() => url().searchParams.get('show') === 'flagged')
  await sent(ranks.fake.requests, 'keywords', (b) => b.flag === 'any')
  await main.getByText(/^1 bis 50 von 1\.240$/).waitFor({ state: 'detached' })
  const dot = table.locator('.rk-flag').first()
  assert.match((await dot.getAttribute('title')) ?? '', /Aus den Top 100 gefallen|Andere Seite rankt/)
  await quick.getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('show'))

  // Column filters in a dialog: ranges, does not contain, several values per
  // column with their counts, active ones as removable tags with the match count.
  await main.getByRole('button', { name: 'Filter', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Filter' }).waitFor()
  const urlField = dialog.getByRole('group', { name: 'Rankende URL' })
  await urlField.getByRole('textbox').fill('/rosen/3/')
  const positions = dialog.getByRole('group', { name: 'Position' }).getByRole('spinbutton')
  await positions.nth(0).fill('1')
  await positions.nth(1).fill('20')
  await dialog.getByRole('group', { name: 'Listen' }).getByText('Kern').click()
  const places = dialog.getByRole('group', { name: 'Ort' })
  assert.match(await places.innerText(), /Berlin\s*\d+/)
  assert.match(await places.innerText(), /Landesweit\s*[\d.]+/)
  await places.getByText('Berlin').click()
  await places.getByText('Landesweit').click()
  await shot(page, 'filter-light', false)
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(
    () =>
      url().searchParams.get('path') === '/rosen/3/' &&
      url().searchParams.get('pos') === '1-20' &&
      url().searchParams.get('tag') === 'Kern' &&
      url().searchParams.get('place') === 'Berlin|~',
  )
  const tags = main.locator('.table-tags')
  await tags.getByText(/Treffer/).waitFor()
  assert.equal(await tags.locator('.table-tag').count(), 4)
  await sent(
    ranks.fake.requests,
    'keywords',
    (b) =>
      b.url === '/rosen/3/' &&
      b.position?.min === 1 &&
      b.position.max === 20 &&
      b.lists?.join() === 'Kern' &&
      JSON.stringify(b.locations) === '["Berlin",null]' &&
      b.facets === true,
  )
  await shot(page, 'filtered-light')
  await tags.getByRole('button', { name: /Rankende URL enthält/ }).click()
  await page.waitForURL(() => !url().searchParams.has('path'))
  await main.getByRole('button', { name: /^Filter \d+$/ }).click()
  await urlField.getByRole('combobox').selectOption('excludes')
  await urlField.getByRole('textbox').fill('/blog/')
  await dialog.getByRole('group', { name: 'Änderung' }).getByRole('spinbutton').nth(1).fill('-5')
  await dialog.getByRole('button', { name: 'Anwenden' }).click()
  await page.waitForURL(
    () => url().searchParams.get('nopath') === '/blog/' && url().searchParams.get('delta') === '_-5',
  )
  await sent(
    ranks.fake.requests,
    'keywords',
    (b) => b.excludeUrl === '/blog/' && b.change?.max === -5 && b.change.min === undefined,
  )
  await tags.getByRole('button', { name: /Rankende URL enthält nicht/ }).click()
  await tags.getByRole('button', { name: /Änderung/ }).click()
  await page.waitForURL(() => !url().searchParams.has('nopath') && !url().searchParams.has('delta'))

  // Saved views: per person and website on the server, a taken name updates.
  await main.getByRole('button', { name: 'Ansichten' }).click()
  await dialog.getByPlaceholder('Name der Ansicht').fill('Kern Top 20')
  await dialog.getByRole('button', { name: 'Aktuelle Ansicht speichern' }).click()
  await dialog.getByRole('button', { name: 'Kern Top 20', exact: true }).waitFor()
  assert.equal(ranks.fake.views.length, 1)
  assert.equal(ranks.fake.views[0]!.state.rkPos, '1-20')
  await page.keyboard.press('Escape')
  await tags.getByRole('button', { name: 'Alle entfernen' }).click()
  await page.waitForURL(() => !url().searchParams.has('pos') && !url().searchParams.has('tag'))
  await main.getByRole('button', { name: 'Ansichten' }).click()
  await dialog.getByRole('button', { name: 'Kern Top 20', exact: true }).click()
  await page.waitForURL(
    () => url().searchParams.get('pos') === '1-20' && url().searchParams.get('place') === 'Berlin|~',
  )
  await main.getByRole('button', { name: 'Ansichten' }).click()
  await dialog.getByRole('button', { name: 'Ansicht Kern Top 20 löschen' }).click()
  await dialog.getByText(/Noch keine gespeicherte Ansicht/).waitFor()
  assert.equal(ranks.fake.views.length, 0)
  await page.keyboard.press('Escape')
  await tags.getByRole('button', { name: 'Alle entfernen' }).click()
  await page.waitForURL(() => !url().searchParams.has('pos'))
  assert.equal(
    await page.evaluate(
      () => Object.keys(localStorage).filter((k) => k.startsWith('cf.rankViews')).length,
    ),
    0,
  )

  // Sort in the column head, pages and rows per page.
  await table
    .locator('thead')
    .getByRole('button', { name: /Suchvolumen/ })
    .click()
  await page.waitForURL(() => url().searchParams.get('by') === 'volume')
  assert.equal(url().searchParams.get('dir'), 'desc')
  await sent(ranks.fake.requests, 'keywords', (b) => b.sort === 'volume' && b.desc === true)
  const pages = main.getByRole('navigation', { name: 'Seiten der Tabelle' })
  await pages.getByRole('button', { name: 'Seite 2', exact: true }).click()
  await page.waitForURL(() => url().searchParams.get('page') === '2')
  await main.getByText('26 bis 50 von 1.240').waitFor()
  await pages.getByRole('combobox').selectOption('100')
  await page.waitForURL(() => url().searchParams.get('size') === '100')
  await main.getByText('1 bis 100 von 1.240').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 100)
  await pages.getByRole('button', { name: 'Seite 13', exact: true }).click()
  await main.getByText('1.201 bis 1.240 von 1.240').waitFor()
  await page.goBack()
  await main.getByText('1 bis 100 von 1.240').waitFor()

  // Every ranking URL is a link: icon, path only, new tab, full value in the title.
  const link = table.locator('a.url-link').first()
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.match((await link.getAttribute('rel')) ?? '', /noopener/)
  assert.match((await link.getAttribute('title')) ?? '', /^https:\/\/garten\.example\/rosen\//)
  assert.match((await link.innerText()).trim(), /^\/rosen\//)
  assert.ok((await table.locator('.rk-flag').count()) > 0, 'rows that need a look carry a dot')
  // Beside the position stands the place on the result page. Four or more elements above cost
  // clicks, and a reading from before says that nobody knows it.
  const visible = table.locator('td.col-visible')
  await table.getByRole('columnheader', { name: 'Sichtbarer Platz' }).waitFor()
  assert.match(
    (await visible.locator('b.low[title*="Darüber"]').first().getAttribute('title')) ?? '',
    /^Auf der Ergebnisseite steht dein Treffer an Stelle \d+\. Darüber: .*2 × .+\. Das kostet Klicks\. /,
  )
  assert.equal(
    await visible.locator('.rk-nil[title]').first().getAttribute('title'),
    'Den sichtbaren Platz zeigt erst die nächste Messung.',
  )
  // The head measures what the filters select, also beyond 100 keywords.
  await page.goto(base + '?view=keywords&show=flagged&size=100')
  await table.locator('tbody tr').first().waitFor()
  await sent(ranks.fake.requests, 'keywords', (b) => b.flag === 'any')
  await main.getByRole('button', { name: /Treffer messen/ }).click()
  const measured = await sent(ranks.fake.requests, 'measure/quotes', (b) => !!b.selection?.query)
  assert.equal(measured.selection?.query?.flag, 'any')
  assert.equal(measured.selection?.query?.page, undefined)
  await dialog.getByRole('heading', { name: 'Rankings messen' }).waitFor()
  await dialog.getByText(/Aufträge zu höchstens 100 Keywords/).waitFor()
  await shot(page, 'measure-filter-light', false)
  await page.keyboard.press('Escape')
  await quick.getByRole('button', { name: 'Alle' }).click()
  await page.waitForURL(() => !url().searchParams.has('show'))

  // Selection: the shared one-row bar, saving as a list, measure with the price.
  const checks = table.locator('tbody input[type=checkbox]')
  await checks.nth(0).check()
  await checks.nth(1).check()
  const actions = main.getByRole('region', { name: 'Auswahl' })
  await actions.getByText('2 ausgewählt').first().waitFor()
  await actions.getByRole('button', { name: /^Messen\s*0,06 €$/ }).waitFor()
  await shot(page, 'selection-light', false)
  assert.equal(await actions.evaluate((bar) => bar.getBoundingClientRect().height < 60), true)
  await actions.getByRole('button', { name: 'Liste', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Als Liste speichern' }).waitFor()
  // An existing manual list or a new name. Rule lists fill themselves and are not offered.
  await dialog.getByRole('button', { name: 'Vorhandene Liste' }).click()
  assert.deepEqual(
    await dialog.getByRole('combobox', { name: 'Vorhandene Liste' }).locator('option').allInnerTexts(),
    ['Kern'],
  )
  await dialog.getByRole('button', { name: 'Neue Liste' }).click()
  await dialog.getByRole('textbox', { name: 'Name der Liste' }).fill('Saison')
  await shot(page, 'selection-list-light', false)
  await dialog.getByRole('button', { name: '2 Keywords speichern' }).click()
  await main.getByText('2 Keywords stehen in der Liste Saison').waitFor()
  assert.deepEqual(terms.fake.bulk.at(-1)?.change, { type: 'add', list: 'Saison' })
  await page.goto(base + '?view=keywords&size=100')
  await table.locator('tbody tr').nth(99).waitFor()
  await table.locator('thead input[type=checkbox]').check()
  await actions.getByText('100 ausgewählt').first().waitFor()
  await actions.getByRole('button', { name: /^Messen\s*3,00 €$/ }).click()
  await dialog.getByRole('heading', { name: 'Rankings messen' }).waitFor()
  await dialog.getByText('100 Keywords jetzt messen').waitFor()
  await shot(page, 'measure-light', false)
  await theme(page, true)
  await shot(page, 'measure-dark', false)
  await theme(page, false)
  await noOverflow(page, 'measure dialog')
  await dialog.getByRole('button', { name: 'Für höchstens 3,00 € messen' }).click()
  await main.getByText(/Messung gestartet · 100 Keywords · höchstens 3,00\s€/).waitFor()
  assert.equal(terms.fake.confirmed.length, 1)
  assert.ok(terms.fake.confirmed[0]!.key)
  assert.equal(terms.fake.confirmed[0]!.body.maximumCents, 300)
  assert.equal(terms.fake.quotes.at(-1)?.targets.length, 100)

  // Detail E2: position, link, one history with competitor lines, page band, top ten, facts.
  await page.goto(base + '?view=keywords')
  await table.locator('tbody tr').nth(10).waitFor()
  const firstPhrase = (await table.locator('button.rk-phrase').first().innerText()).trim()
  const secondPhrase = (await table.locator('button.rk-phrase').nth(1).innerText()).trim()
  await table.locator('button.rk-phrase').first().click()
  await dialog.getByRole('heading', { name: firstPhrase }).waitFor()
  await dialog.locator('svg[aria-label^="Positionsverlauf von"]').waitFor()
  const band = dialog.locator('.rk-band svg[aria-label="Rankende Seiten im Zeitverlauf"] rect')
  assert.ok((await band.count()) >= 2, 'page band shows each page')
  assert.match((await band.first().locator('title').textContent()) ?? '', /\/rosen\/alt\/ · /)
  await dialog.getByRole('button', { name: rivals[0]! }).click()
  await dialog.locator('.rk-detail-chart path.other-1').waitFor()
  // Top ten of any measurement from the history, no second source.
  const top = dialog.locator('.rk-top li')
  assert.equal(await top.count(), 10)
  assert.equal(await top.first().locator('.rk-delta').innerText(), '±0')
  assert.equal(await dialog.locator('.rk-top li.own').count(), 1)
  const rivalLink = top.first().locator('a.url-link')
  assert.equal(await rivalLink.getAttribute('target'), '_blank')
  assert.match(
    (await rivalLink.getAttribute('title')) ?? '',
    /^https:\/\/[a-z]+\.example\/rosen-schneiden\/$/,
  )
  assert.equal((await rivalLink.innerText()).trim(), '/rosen-schneiden/')
  const ownBefore = await dialog.locator('.rk-top li.own .rk-num').innerText()
  const points = dialog.getByRole('combobox', { name: 'Messung wählen' })
  await points.selectOption({ index: 1 })
  await page.waitForFunction(
    (before) => document.querySelector('.rk-top li.own .rk-num')?.textContent !== before,
    ownBefore,
  )
  await points.selectOption({ index: 0 })
  await dialog.locator('.rk-facts').getByText('Suchvolumen').waitFor()
  assert.equal(await dialog.locator('details, [role=tablist]').count(), 0)
  await shot(page, 'detail-light', false)
  await theme(page, true)
  await shot(page, 'detail-dark', false)
  await theme(page, false)
  await verifyLayout(page, 'detail')
  await accessibility(page)
  await page.keyboard.press('ArrowRight')
  await dialog.getByRole('heading', { name: secondPhrase }).waitFor()
  await page.keyboard.press('ArrowLeft')
  await dialog.getByRole('heading', { name: firstPhrase }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Adding needs the website's settings. A failed read says so and can be repeated.
  await page.route('**/api/v1/workspaces/*/settings', (route) => route.abort(), { times: 1 })
  // Adding keywords: typed phrases, both devices, a tag, the price of one measurement.
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  await dialog.getByRole('heading', { name: 'Keywords hinzufügen' }).waitFor()
  await dialog.getByRole('alert').getByRole('button', { name: 'Erneut versuchen' }).click()
  await dialog.getByRole('alert').waitFor({ state: 'detached' })
  // Without input no amount, only the depth.
  const depth = dialog.getByRole('combobox', { name: 'Suchtiefe' })
  const depths = () => depth.locator('option').allInnerTexts()
  assert.deepEqual(
    await depths(),
    Array.from({ length: 10 }, (_, i) => 'Top ' + String(10 * (i + 1))),
  )
  await dialog
    .getByRole('textbox', { name: /Keywords, eines je Zeile/ })
    .fill('rosen düngen\nrosen schneiden, rosen')
  await dialog.getByText('3 erkannt').waitFor()
  await dialog.getByRole('button', { name: 'Beide', exact: true }).click()
  await dialog.getByRole('textbox', { name: /^Liste/ }).fill('Neu')
  // Top 10 is the default: 6 measurements at 1 cent, Top 100 at 3 cents each.
  await depth.locator('option', { hasText: /^Top 10 · 0,06\s€$/ }).waitFor({ state: 'attached' })
  assert.equal(await depth.inputValue(), '10')
  const priced = await depths()
  assert.equal(priced.length, 10)
  assert.match(priced[9] ?? '', /^Top 100 · 0,18\s€$/)
  // The first step names no purchase, the second one shows every item before its only button.
  assert.equal(await dialog.getByRole('button', { name: /^Messen/ }).count(), 0)
  for (const [step, name] of [
    [1, 'add'],
    [2, 'add-price'],
  ] as const) {
    if (step === 2) await dialog.getByRole('button', { name: 'Weiter' }).click()
    await dialog.getByRole('list', { name: `Schritt ${step} von 2` }).waitFor()
    if (step === 2) await dialog.getByRole('button', { name: /^Messen · 0,06\s€$/ }).waitFor()
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      await windowFits(page, name + ' ' + width)
      await verifyLayout(page, name + ' ' + width)
      for (const dark of [false, true]) {
        await theme(page, dark)
        await shot(page, name + '-' + width + (dark ? '-dark' : '-light'), false)
      }
      await theme(page, false)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await accessibility(page)
  }
  const bill = (await dialog.innerText()).replace(/\s+/g, ' ')
  for (const text of [
    '3 Keywords speichern und messen',
    'Desktop + Mobil · Landesweit · Top 10 · 6 Messungen je Lauf',
    'höchstens',
    'Messung · 6 × 0,01 €',
    'Kostenlos wiederverwendet 0 Keywords',
    'Guthaben von',
    'Aktuell verfügbar 1.000,00 €',
    'Preis gültig bis',
  ])
    assert.ok(bill.includes(text), text + ' in ' + bill)
  await dialog.getByRole('button', { name: 'Nur speichern' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(terms.fake.imported.length, 2)
  assert.deepEqual(
    terms.fake.imported.map((b) => [b.device, b.list, b.tracked, (b.entries as unknown[]).length]),
    [
      ['desktop', 'Neu', true, 3],
      ['mobile', 'Neu', true, 3],
    ],
  )

  // A saved list shows its keywords: tracked ones are marked, each new one can stay
  // out of this tracking order. Count and price follow, the list itself stays.
  await main.locator('.page-actions').getByRole('button', { name: 'Keywords', exact: true }).click()
  // Suggestions and saved lists turn their pages, so the window never scrolls.
  const fits = async (name: string) => {
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      await shot(page, name + '-' + width + '-light', false)
      await windowFits(page, name + ' ' + width)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  }
  await dialog.getByRole('button', { name: 'Vorschläge' }).click()
  await dialog.getByText('1 bis 4 von 8').waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 4)
  await fits('add-suggestions')
  await dialog.getByRole('button', { name: 'Nächste Seite' }).click()
  await dialog.getByText('5 bis 8 von 8').waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 3)
  await dialog.getByText('wird bereits beobachtet').waitFor()
  await dialog.getByRole('button', { name: 'Gespeicherte Liste' }).click()
  await dialog.getByText('Nach der Wahl stehen hier die Keywords der Liste').waitFor()
  const listPick = dialog.getByRole('combobox', { name: 'Gespeicherte Liste' })
  assert.deepEqual(await listPick.locator('option').allInnerTexts(), [
    'Liste wählen',
    'Kern · 7 Keywords',
    'Chancen · 12 Keywords',
  ])
  await listPick.selectOption({ label: 'Kern · 7 Keywords' })
  const members = dialog.locator('.rk-add-list li')
  await members.nth(3).waitFor()
  // Tracked keywords carry a check mark instead of a checkbox, the head counts them.
  assert.equal(await members.filter({ hasText: 'wird bereits beobachtet' }).count(), 2)
  assert.equal(await members.locator('.rk-add-done').count(), 2)
  assert.equal(await members.getByRole('checkbox').count(), 2)
  // The rest of the list lies on its next page, nothing scrolls.
  await fits('add-saved')
  await dialog.getByRole('button', { name: 'Nächste Seite' }).click()
  await dialog.getByText('5 bis 7 von 7').waitFor()
  assert.equal(await members.getByRole('checkbox').count(), 3)
  await dialog.getByRole('button', { name: 'Vorherige Seite' }).click()
  await members.nth(3).waitFor()
  await dialog.getByText('7 Keywords · 2 bereits beobachtet · 5 neu').waitFor()
  await depth.locator('option', { hasText: /^Top 10 · 0,05\s€$/ }).waitFor({ state: 'attached' })
  await members.nth(2).getByRole('checkbox').uncheck()
  await dialog.getByText('7 Keywords · 2 bereits beobachtet · 4 neu').waitFor()
  // Both halves of the dialog end on one line: no hole beside the list.
  const halves = await dialog
    .locator('.rk-add-columns > *')
    .evaluateAll((columns) => columns.map((c) => Math.round(c.getBoundingClientRect().bottom)))
  assert.equal(halves[0], halves[1], 'list and settings end together')
  await shot(page, 'add-list-light', false)
  await noOverflow(page, 'add dialog list')
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  await dialog.getByText('4 Keywords speichern und messen').waitFor()
  await dialog.getByText('Gerät und Ort wie gespeichert · Top 10').waitFor()
  // Keywords tracked already are not measured again.
  await dialog
    .locator('dl div', { hasText: 'Kostenlos wiederverwendet' })
    .getByText('2 Keywords')
    .waitFor()
  await dialog.getByRole('button', { name: /^Messen · 0,04\s€$/ }).waitFor()
  await dialog.getByRole('button', { name: 'Zurück' }).click()
  await dialog.getByRole('button', { name: 'Nur speichern' }).click()
  await dialog.waitFor({ state: 'detached' })
  const tracked = terms.fake.bulk.at(-1) as { selection: { ids?: string[] }; change: unknown }
  assert.deepEqual(tracked.change, { type: 'track', enabled: true })
  assert.equal(tracked.selection.ids?.length, 4)
  assert.ok(terms.fake.searches.every((s) => s.listId === '00000000-0000-4000-8000-00000000aaaa'))

  // Prices come from the free server preview: head by query, new keywords by count.
  assert.ok(ranks.fake.requests.some((x) => x.path === 'measure/price' && !!x.body.selection?.query))
  assert.ok(ranks.fake.requests.some((x) => x.path === 'measure/price' && x.body.count === 6))

  // Observed keywords without a measurement stay in the table: "–" and a quiet state.
  await page.goto(base + '?view=keywords&measure=never')
  const never = main.locator('.rk-table tbody tr').first()
  await never.getByText('noch nie gemessen').waitFor()
  assert.equal(
    (await sent(ranks.fake.requests, 'keywords', (x) => x.measurement === 'never')).measurement,
    'never',
  )
  await main.getByRole('button', { name: /^Filter 1$/ }).waitFor()
  // Rows without data stay calm: no chart frame, and columns without any
  // value on the page keep a short head.
  assert.equal(await main.locator('.rk-table tbody .rk-spark').count(), 0)
  assert.ok((await main.locator('.rk-table thead .rk-col-empty').count()) >= 2, 'short heads')
  await shot(page, 'never-light', false)
  await page.goto(base + '?view=keywords&measure=measuring')
  await main.locator('.rk-table tbody tr').first().getByText('wird gemessen').waitFor()
  await shot(page, 'unmeasured-light', false)
  await page.goto(base)
  return pages
}
