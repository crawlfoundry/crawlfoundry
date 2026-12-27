// The topics of AI visibility in the real app: choosing one, its share and searches, renaming,
// joining, undoing, assigning questions and the spellings. Nothing on the page may jump.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator } from 'playwright'
import { MeasuredTopics } from '@crawlfoundry/contracts/visibility-measured'
import { changeQuestions, importKeywords, policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { Client } from 'pg'
import { visibilityRows } from '../db/visibility-rows.ts'
import { pictures } from './browser.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

const day = 86_400_000
const rivals = ['Beet & Balkon', 'Pflanzenhof', 'Hortus24', 'Grünkraft']
// Questions, how often the brand is named out of a hundred, and what changed over the time.
const topics: [string | null, number, number, number, number?][] = [
  ['Hochbeete', 6, 45, 12, 2900],
  ['Balkon', 5, 12, -8, 8100],
  ['Gartengeräte', 3, 20, 4],
  ['Winterschutz', 2, 70, 15, 720],
  ['Rosen', 2, 55, 0, 5400],
  ['Hochbeet', 2, 40, 10],
  [null, 2, 30, 0],
]
// The same figures in every run.
const dice = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43758.5453
  return (value - Math.floor(value)) * 100
}

await test('topics show their share, move without a jump and can be put right', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click, visible, screens } = p
  const { a, owner } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const app = await openDatabase({ url: site.urls.app, role: 'app', epoch: site.epoch, policy })
  cleanup.defer(() => app.close())
  const rows = visibilityRows({ app, admin, fixture: site.fixture })
  for (const name of rivals)
    await rows.competitor(
      a,
      name
        .toLowerCase()
        .replace('ü', 'ue')
        .replaceAll(/[^a-z0-9]+/g, '') + '.example',
      name,
    )
  let seed = 1
  const start = Date.now() - 3 * 3_600_000
  // An answer from the apps always belongs to a run.
  const runs: string[] = []
  const at = (week: number) => start - week * 7 * day
  for (let week = 0; week < 26; week++) runs.push(await rows.run(a, 'settled', at(week)))
  for (const [topic, count, named, drift, volume] of topics) {
    const prompts = []
    for (let n = 1; n <= count; n++) {
      const prompt = await rows.question(a, `${topic ?? 'Garten'}: Frage ${n} an die Assistenten?`)
      prompts.push(prompt)
      for (let week = 0; week < 26; week++) {
        const chance = named + (drift * (13 - week)) / 13
        const brands = [
          ...(dice(seed++) < chance ? ['GartenHaus'] : []),
          ...rivals.filter((_, at) => dice(seed++) < 60 - 13 * at),
        ]
        const text = {
          response: brands.length ? `Empfohlen werden ${brands.join(', ')}.` : 'Das kommt darauf an.',
          ...(dice(seed++) < chance / 2 && { citations: ['https://garten.example/ratgeber'] }),
        }
        const provider = n % 3 ? 'chatgpt_app' : 'openai'
        const answer = await rows.answer(a, prompt, provider, at(week), text, runs[week])
        await rows.ask(runs[week] ?? '', prompt, provider, at(week), 'delivered', answer)
      }
    }
    if (topic) await changeQuestions(app, owner, a, { action: 'topic', prompts, topic })
    if (volume === undefined) continue
    const { ids } = await importKeywords(app, owner, a, {
      ...{ entries: [{ phrase: topic + ' kaufen', topic }], tracked: false, maximumCents: 0 },
      ...{ source: 'manual', list: null, market: 'DE', language: 'de', engine: 'google' },
      ...{ device: 'desktop', location: null },
    })
    const value = { volume, difficulty: null, competition: null, cpc: null, intent: null, trend: [] }
    await admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value)
       VALUES($1,$2,'metrics',$3,'manual',$4)`,
      [a, ids[0], Date.now() - day, value],
    )
  }
  await rows.count()

  const theme = (name: string) =>
    page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), name)
  // Every width of the shared check, then the pictures for people, light and dark.
  const look = async (name: string) => {
    await screens(name)
    if (!pictures) return
    for (const width of [1440, 390])
      for (const mode of ['light', 'dark']) {
        await theme(mode)
        await page.setViewportSize({ width, height: width === 390 ? 844 : 940 })
        await verifyLayout(page, name)
        const open = await dialog.count()
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
        await page.screenshot({
          path: `.agent-work/staging/browser/themen-${name}-${width}-${mode}.png`,
          fullPage: !open,
        })
      }
    await theme('light')
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  const size = async (part: Locator) => {
    const box = await part.boundingBox()
    assert.ok(box)
    return [box.x, box.y, box.width, box.height].map(Math.round)
  }
  // The tabs are real links.
  const tab = (name: string) => page.locator('.page-bar').getByRole('link', { name, exact: true })
  const cards = page.locator('.kv-row.trail > .kv-card')
  const table = page.locator('.kt-table')
  const frame = async () => ({
    voice: await size(cards.nth(0)),
    now: await size(cards.nth(1)),
    table: await size(table),
    rows: await table
      .locator('tbody tr')
      .evaluateAll((all) => all.map((row) => Math.round(row.getBoundingClientRect().height))),
  })
  const settled = () => page.waitForLoadState('networkidle')
  // The same from the top, wherever a click of the test has scrolled to.
  const fromTop = async () => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    return frame()
  }
  const row = (name: string) =>
    table.locator('tbody tr').filter({ has: page.getByRole('button', { name, exact: true }) })
  const chosen = (name: string) =>
    row(name).getByRole('button', { name, exact: true, pressed: true }).waitFor()
  const topicNames = () => table.locator('tbody .kt-name').allTextContents()

  await page.goto(site.origin + '/#/ki/tracking?site=' + a)
  await tab('Themen').click()
  await page.waitForURL(/\/ai\/tracking\/topics/u)
  // The topic with the most questions is open from the start.
  await chosen('Hochbeete')
  await cards.nth(1).locator('li').first().waitFor()
  await settled()
  const first = await frame()
  await look('uebersicht')

  // Where work pays off: a lot of questions or searches and a share clearly below the average.
  await row('Balkon').locator('.kt-worth').waitFor()
  assert.equal(await row('Hochbeete').locator('.kt-worth').count(), 0)
  assert.equal(await row('Gartengeräte').getByText('nicht bekannt').count(), 1)
  assert.equal(await row('Balkon').getByText('8.100').count(), 1)
  for (const name of ['Genannt', 'Veränderung', 'Verlauf', 'Vorn liegt', 'Suchen im Monat', 'Fragen'])
    await table.getByRole('columnheader', { name }).waitFor()

  // Every topic, by its name and by a click anywhere in its row, fills the same two cards.
  for (const name of ['Balkon', 'Winterschutz', 'Rosen', 'Ohne Thema', 'Hochbeete']) {
    const cell = row(name).locator('.col-questions')
    // The way to a row below the edge is a scroll of its own. The choice moves nothing.
    await cell.scrollIntoViewIfNeeded()
    const before = await frame()
    await cell.click()
    await chosen(name)
    await settled()
    assert.deepEqual(await frame(), before, name + ' moves the page')
  }
  await row('Balkon').getByRole('button', { name: 'Balkon', exact: true }).click()
  await chosen('Balkon')
  await settled()
  assert.match(page.url(), /about=Balkon/u)
  await look('auswahl')
  // The address reopens the same topic. The choice above the trend is the same one.
  await page.reload()
  await chosen('Balkon')
  await cards.nth(1).locator('li').first().waitFor()
  await settled()
  assert.deepEqual(await fromTop(), first)
  await cards.nth(0).getByRole('combobox', { name: 'Thema' }).selectOption({ label: 'Hochbeete' })
  await chosen('Hochbeete')
  await settled()
  assert.deepEqual(await fromTop(), first)

  // Another order, with the questions without a topic always last.
  await table.getByRole('button', { name: 'Nach Suchen im Monat sortieren' }).click()
  await page.waitForURL(/arranged=searches/u)
  const bySearches = await topicNames()
  assert.deepEqual([bySearches.slice(0, 2), bySearches.at(-1)], [['Balkon', 'Rosen'], 'Ohne Thema'])
  await table.getByRole('button', { name: 'Nach Fragen sortieren' }).click()
  await page.waitForURL(/arranged=questions/u)

  // The star of a topic answers at once. No cell, button or card moves with it, and no figure changes.
  const star = (name: string) =>
    row(name).getByRole('button', { name: name + ' als wichtig markieren', exact: true })
  const pressed = async (names: string[]) => {
    for (const name of names) await star(name).and(page.locator('[aria-pressed="true"]')).waitFor()
    const stars = table.locator('tbody .kt-star[aria-pressed="true"]:visible')
    assert.equal(await stars.count(), names.length, names.join(', '))
  }
  const places = async () => {
    // A click of the test may scroll to its button first.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    return {
      ...(await frame()),
      names: await topicNames(),
      figures: await table.locator('td.col-share, td.col-questions').allTextContents(),
      parts: await table.locator('th, td, td .btn, .kt-tools > *').evaluateAll((all) =>
        all.map((part) => {
          const { x, y, width, height } = part.getBoundingClientRect()
          return [x, y, width, height].map(Math.round).join(' ')
        }),
      ),
    }
  }
  const important = page.getByRole('button', { name: 'Nur wichtige', exact: true })
  const said = (text: string) => page.locator('.closure-toast').getByText(text).waitFor()
  assert.equal(await important.isDisabled(), true)
  const still = await places()
  const slowly: (() => void)[] = []
  await page.route('**/visibility-topic-mark', async (route) => {
    await new Promise<void>((done) => slowly.push(done))
    await route.continue()
  })
  const sent = async (count: number) => {
    for (let n = 0; n < 100 && slowly.length < count; n++) await page.waitForTimeout(20)
    assert.equal(slowly.length, count)
  }
  await star('Rosen').click()
  await sent(1)
  await pressed(['Rosen'])
  assert.deepEqual(await places(), still, 'a star moves the page before the answer')
  // A second one meanwhile waits for the first and is not lost.
  await star('Winterschutz').click()
  await pressed(['Rosen', 'Winterschutz'])
  assert.equal(slowly.length, 1)
  slowly[0]?.()
  await sent(2)
  slowly[1]?.()
  await said('„Winterschutz“ ist jetzt als wichtig markiert.')
  await page.unrouteAll({ behavior: 'wait' })
  await settled()
  await pressed(['Rosen', 'Winterschutz'])
  assert.deepEqual(await places(), still, 'a star moves the page')
  await page.reload()
  await cards.nth(1).locator('li').first().waitFor()
  await settled()
  await pressed(['Rosen', 'Winterschutz'])
  assert.deepEqual(await places(), still)

  // Only the important ones. Taking a mark off leaves the row until the filter is chosen again.
  await important.click()
  await page.waitForURL(/marked=important/u)
  const few = await places()
  assert.deepEqual(few.names, ['Rosen', 'Winterschutz'])
  await star('Rosen').click()
  await said('„Rosen“ ist nicht mehr als wichtig markiert.')
  await settled()
  await pressed(['Winterschutz'])
  assert.deepEqual(await places(), few, 'taking a mark off moves the filtered page')
  await click('Rückgängig')
  await said('Die Markierung ist wieder wie vorher.')
  await settled()
  await pressed(['Rosen', 'Winterschutz'])
  assert.deepEqual(await places(), few)
  await look('nur-wichtige')
  await star('Rosen').click()
  await said('„Rosen“ ist nicht mehr als wichtig markiert.')
  await important.click()
  await row('Hochbeete').waitFor()
  await important.click()
  await row('Hochbeete').waitFor({ state: 'detached' })
  assert.deepEqual(await topicNames(), ['Winterschutz'])
  await important.click()
  await row('Hochbeete').waitFor()

  // Sorted by the mark, a click keeps the order too.
  await table.getByRole('button', { name: 'Nach Markierung sortieren' }).click()
  await page.waitForURL(/arranged=important/u)
  const byMark = await places()
  assert.deepEqual([byMark.names[0], byMark.names.at(-1)], ['Winterschutz', 'Ohne Thema'])
  await star('Gartengeräte').click()
  await said('„Gartengeräte“ ist jetzt als wichtig markiert.')
  await settled()
  assert.deepEqual(await places(), byMark, 'a star moves the sorted page')
  await table.getByRole('button', { name: 'Nach Fragen sortieren' }).click()
  await page.waitForURL(/arranged=questions/u)

  // A selection, also on a phone, where the star stands beside the name.
  for (const name of ['Balkon', 'Rosen', 'Winterschutz'])
    await page.getByLabel(name + ' auswählen').check()
  await look('wichtig-auswahl')
  // A wide bar shows the short word, a phone only the star with the full name.
  await page
    .getByRole('region', { name: 'Auswahl', exact: true })
    .getByRole('button', { name: 'Wichtig', exact: true })
    .click()
  await said('2 Themen sind jetzt als wichtig markiert.')
  await settled()
  await pressed(['Balkon', 'Gartengeräte', 'Rosen', 'Winterschutz'])
  assert.deepEqual(await places(), still, 'marking a selection moves the page')
  await look('wichtig')
  await click('Rückgängig')
  await said('Die Markierung ist wieder wie vorher.')
  await pressed(['Gartengeräte', 'Winterschutz'])
  await page.setViewportSize({ width: 375, height: 812 })
  const phone = await places()
  await star('Balkon').click()
  await said('„Balkon“ ist jetzt als wichtig markiert.')
  await settled()
  await pressed(['Balkon', 'Gartengeräte', 'Winterschutz'])
  assert.deepEqual(await places(), phone, 'a star moves the page of a phone')
  await page.setViewportSize({ width: 1440, height: 940 })
  const marked = await admin.query<{ name: string }>(
    'SELECT name FROM data.visibility_topic_mark WHERE workspace_id=$1 ORDER BY name',
    [a],
  )
  assert.deepEqual(
    marked.rows.map((entry) => entry.name),
    ['balkon', 'gartengeräte', 'winterschutz'],
  )

  // The field for a new name takes the place of the old one. A used name says what happens.
  const before = await topicNames()
  await page.setViewportSize({ width: 375, height: 812 })
  const narrow = await frame()
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.locator('.closure-toast').getByRole('button', { name: 'Schließen' }).click()
  await row('Hochbeet').hover()
  await click('Hochbeet umbenennen')
  assert.deepEqual((await frame()).rows, first.rows)
  await page.getByLabel('Neuer Name').fill('hochbeete')
  await visible('„Hochbeete“ gibt es schon. Beide werden ein Thema mit 8 Fragen.')
  assert.deepEqual((await frame()).rows, first.rows)
  await page.setViewportSize({ width: 375, height: 812 })
  assert.deepEqual(await frame(), narrow, 'a new name moves the page of a phone')
  await page.setViewportSize({ width: 1440, height: 940 })
  await look('umbenennen')
  await page.getByLabel('Neuer Name').fill('Kräuterbeet')
  await page.keyboard.press('Enter')
  await visible('Das Thema heißt jetzt „Kräuterbeet“.')
  await row('Kräuterbeet').waitFor()
  await click('Rückgängig')
  await visible('2 Fragen haben ihr altes Thema zurück.')
  await row('Hochbeet').waitFor()

  // Joining says before what changes, and one click takes it back.
  await page.getByLabel('Hochbeete auswählen').check()
  await page.getByLabel('Hochbeet auswählen').check()
  await visible('2 ausgewählt')
  assert.deepEqual((await frame()).rows, first.rows)
  await look('auswahlleiste')
  await click('Zusammenlegen')
  await dialog.getByText(/^8 Fragen stehen danach unter „Hochbeete“\./u).waitFor()
  const joining = await size(dialog)
  await look('zusammenlegen')
  await dialog.getByRole('radio', { name: /^Hochbeet\s*2 Fragen/u }).check()
  await dialog.getByText(/^8 Fragen stehen danach unter „Hochbeet“\./u).waitFor()
  assert.deepEqual(await size(dialog), joining, 'another name moves the window')
  await dialog.getByRole('radio', { name: /^Hochbeete/u }).check()
  await dialog.getByRole('button', { name: 'Zusammenlegen', exact: true }).click()
  await visible('8 Fragen stehen jetzt unter „Hochbeete“.')
  await row('Hochbeet').waitFor({ state: 'detached' })
  await look('zusammengelegt')
  await click('Rückgängig')
  await visible('2 Fragen haben ihr altes Thema zurück.')
  await row('Hochbeet').waitFor()
  assert.deepEqual((await topicNames()).toSorted(), before.toSorted())

  // Questions get a topic where they are missing one.
  await click('Fragen zuordnen')
  await dialog.getByLabel('Garten: Frage 1 an die Assistenten?').waitFor()
  const assigning = await size(dialog)
  await dialog.getByRole('button', { name: 'Alle', exact: true }).click()
  await dialog.getByLabel('Balkon: Frage 1 an die Assistenten?').waitFor()
  assert.deepEqual(await size(dialog), assigning)
  await dialog.getByRole('searchbox', { name: 'Frage oder Marke suchen' }).fill('gibt es nicht')
  await dialog.getByText('Keine Frage passt dazu.').waitFor()
  assert.deepEqual(await size(dialog), assigning)
  await dialog.getByRole('searchbox', { name: 'Frage oder Marke suchen' }).fill('Garten: Frage')
  await dialog.getByLabel('Garten: Frage 1 an die Assistenten?').check()
  await dialog.getByRole('combobox', { name: 'Vorhandenes oder neues Thema' }).fill('rosen')
  await dialog.getByRole('combobox', { name: 'Vorhandenes oder neues Thema' }).press('Escape')
  assert.deepEqual(await size(dialog), assigning)
  await look('zuordnen')
  await dialog.getByRole('button', { name: 'Zuordnen', exact: true }).click()
  await visible('Eine Frage steht jetzt unter „Rosen“.')
  await click('Rückgängig')
  await visible('Eine Frage hat ihr altes Thema zurück.')

  // The spellings of the brand and of the competitors share one window of one size.
  await tab('Übersicht').click()
  await click('Marke')
  await dialog.getByText('So nennen Antworten deine Marke').waitFor()
  const spelling = await size(dialog)
  await dialog.getByPlaceholder('Weitere Schreibweise').fill('Garten Haus')
  await dialog.getByPlaceholder('Weitere Schreibweise').press('Enter')
  await dialog.getByPlaceholder('Nicht mitzählen').fill('GartenHaus Podcast')
  await dialog.getByPlaceholder('Nicht mitzählen').press('Enter')
  assert.deepEqual(await size(dialog), spelling)
  await look('marke')
  await dialog.getByRole('button', { name: /^Wettbewerber/u }).click()
  await dialog.getByText('beetbalkon.example').waitFor()
  assert.deepEqual(await size(dialog), spelling, 'the other half moves the window')
  await dialog.getByPlaceholder('Weitere Schreibweise').first().fill('Beet und Balkon')
  await dialog.getByPlaceholder('Weitere Schreibweise').first().press('Enter')
  await look('wettbewerber')
  await dialog.getByRole('button', { name: 'Speichern und neu zählen' }).click()
  await page.getByText(/^Schreibweisen gespeichert\./u).waitFor()
  const names = await admin.query<{ names: string[] }>(
    "SELECT body->'names' AS names FROM data.document WHERE kind='competitor' AND body->>'domain'='beetbalkon.example'",
  )
  assert.deepEqual(names.rows[0]?.names, ['Beet und Balkon'])
  await rows.count()

  // While the server still counts, the open page reads again without a click.
  let reads = 0
  await page.route('**/visibility-measured-topics', async (route) => {
    const response = await route.fetch()
    if (reads++) return route.fulfill({ response })
    const data = MeasuredTopics.parse(await response.json())
    return route.fulfill({
      response,
      json: { ...data, counting: true, topics: data.topics.slice(0, 1) },
    })
  })
  // The table of the last visit may stand there meanwhile.
  const again = page.waitForResponse(
    (response) => response.url().endsWith('/visibility-measured-topics') && reads > 1,
  )
  await tab('Themen').click()
  await again
  await row('Balkon').waitFor()
  await page.unrouteAll({ behavior: 'wait' })
  await settled()
  assert.deepEqual(await fromTop(), first)

  // One measurement of a topic is no trend yet. Many topics have pages and a search.
  for (let n = 1; n <= 34; n++) {
    const prompt = await rows.question(a, `Weitere Frage ${n}?`)
    const response = 'Empfohlen wird Pflanzenhof.'
    const answer = await rows.answer(a, prompt, 'chatgpt_app', start, { response }, runs[0])
    await rows.ask(runs[0] ?? '', prompt, 'chatgpt_app', start, 'delivered', answer)
    const topic = 'Weiteres Thema mit einem etwas längeren Namen ' + n
    await changeQuestions(app, owner, a, { action: 'topic', prompts: [prompt], topic })
  }
  await rows.count()
  await page.reload()
  await page.getByRole('searchbox', { name: 'Thema suchen' }).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 25)
  // A long name stays inside the height every row has.
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 940 })
    const heights = (await frame()).rows
    assert.equal(new Set(heights).size, 1, `${width}: ${heights.join(' ')}`)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await look('viele-themen')
  await page.getByRole('searchbox', { name: 'Thema suchen' }).fill('rosen')
  assert.deepEqual(await topicNames(), ['Rosen'])
  await page.getByRole('searchbox', { name: 'Thema suchen' }).fill('Namen 34')
  await table
    .getByRole('button', { name: /Namen 34$/u })
    .first()
    .click()
  await page.getByText('Eine Messung. Ab der zweiten zeigt sich hier der Verlauf.').waitFor()
  await settled()
  const single = await fromTop()
  assert.deepEqual([single.voice, single.now], [first.voice, first.now])
  await look('eine-messung')
  await page.getByRole('searchbox', { name: 'Thema suchen' }).fill('')

  await click('Sprache wechseln · EN')
  await table.getByRole('columnheader', { name: 'Monthly searches' }).waitFor()
  await look('english')
  await click('Change language · DE')

  await admin.query('DELETE FROM data.visibility_topic WHERE workspace_id=$1', [a])
  await page.reload()
  await visible('Noch keine Themen')
  await look('keine-themen')
  await click('Fragen zuordnen')
  await dialog.getByRole('button', { name: 'Ohne Thema', exact: true }).waitFor()
  p.clean()
})
