import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { countAnswers } from '@crawlfoundry/core'
import { Visibility } from '@crawlfoundry/contracts/visibility'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('draft questions stay in the explorer and only saved prompts enter tracking', async () => {
  await using p = await product(undefined, undefined, undefined, {
    open: false,
    marketPurchases: { manual: true },
  })
  const { site, page, click, visible, dialog, accept, screens } = p
  const visit = async (path: string) => page.goto(site.origin + '/#/' + path + '?site=' + site.fixture.a)
  const sample = 'fahrradladen in bad tölz'
  const question = page.getByRole('textbox', { name: 'Frage', exact: true })
  const empty = async () => {
    await visible('Noch keine Prompts')
    assert.equal(await page.getByText(sample).count(), 0)
    assert.equal(await page.locator('.vis-prompts tbody tr').count(), 0)
  }
  await visit('ki/prompts')
  await empty()
  await screens('ai-template')
  await visit('ki/explorer')
  await question.fill(sample)
  assert.equal(await question.inputValue(), sample)
  await visit('ki/prompts')
  await empty()
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Where can I buy roses?')
  await dialog.getByRole('combobox', { name: 'Suchmarkt', exact: true }).selectOption('AT')
  await dialog.getByRole('combobox', { name: 'Suchsprache', exact: true }).selectOption('en')
  await dialog.getByLabel('Markenname').fill('Flower')
  await accept('Prompt speichern')
  await visible('Noch keine Antwort erfasst')
  await click('Prompt bearbeiten')
  await dialog.getByLabel('Markenname').fill('Florist')
  await screens('ai-edit')
  await accept('Prompt speichern')
  await visible('Florist · AT · EN')
  await page.getByRole('link', { name: 'KI-Sichtbarkeit', exact: true }).click()
  await visible('Noch keine Fragen im Tracking')
  assert.equal(await page.getByText(sample).count(), 0)
  await click('Tracking erweitern')
  const track = dialog.getByRole('button', { name: 'Where can I buy roses?' })
  await track.click()
  await dialog.getByText('Aus Tracking nehmen').waitFor()
  await screens('ai-manage')
  await page.keyboard.press('Escape')
  await visible('Noch keine Antwort erfasst')
  await click('Fragen')
  await visible('Where can I buy roses?')
  const owner = await featureClient(site, 'owner')
  const data = Visibility.parse(await ok(await owner.call('documents/visibility', { page: 1 })))
  assert.equal(data.total, 1)
  assert.equal(data.observationsTotal, 0)
  assert.deepEqual(data.questions[0]?.body, {
    kind: 'prompt',
    text: 'Where can I buy roses?',
    market: 'AT',
    language: 'en',
    brand: 'Florist',
    tracked: true,
  })
  await visit('ki/prompts')
  await visible('Where can I buy roses?')
  await page.getByRole('searchbox', { name: 'Frage oder Marke suchen' }).fill('missing')
  await page.locator('.vis-prompts .notice').waitFor()
  assert.equal(await page.getByText(sample).count(), 0)
  await ok(
    await owner.call('keywords/import', {
      market: 'AT',
      language: 'en',
      device: 'desktop',
      engine: 'google',
      location: null,
      source: 'manual',
      list: null,
      tracked: false,
      maximumCents: 0,
      entries: [{ phrase: 'floral design', topic: null }],
    }),
  )
  await visit('ki/explorer')
  const suggestion = 'Which providers offer floral design?'
  await page.getByRole('button', { name: suggestion }).click()
  // The checks ask in one language per market. The market of the keyword stays.
  assert.equal(await page.getByRole('combobox', { name: 'Markt und Sprache' }).inputValue(), 'AT|de')
  assert.equal(await question.inputValue(), suggestion)
  assert.equal(await page.getByText(sample).count(), 0)
  await page.goto(site.origin + '/#/ki/prompts?site=' + site.fixture.b)
  await empty()
  assert.equal(await page.getByText('Where can I buy roses?').count(), 0)
  p.clean()
})

await test('stored measurements keep campaigns, repeated responses, weeks, domains and access separate', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, click, screens, dialog } = p
  const owner = await featureClient(site, 'owner')
  async function save(title: string, body: unknown) {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  async function create(text: string, market: string) {
    return save(text, { kind: 'prompt', text, market, language: 'de', brand: 'Garten', tracked: true })
  }
  const now = Date.now() - 4000
  const prompt = await create('Wo gibt es Rosen?', 'DE')
  const other = await create('Wo gibt es Tulpen?', 'AT')
  const answer = {
    kind: 'answer',
    prompt,
    model: 'Alpha',
    observedAt: now,
    response: 'Garten verkauft Rosen.',
    citations: ['https://garten.example/rosen'],
    sources: ['https://shop.example/rosen'],
    followUps: ['Wann blühen Rosen?'],
  }
  await save('Vorwoche', {
    ...answer,
    observedAt: now - 7 * 86400000,
    response: 'Kein Treffer.',
    citations: [],
    sources: [],
  })
  await save('Gestern', { ...answer, observedAt: now - 86400000 })
  await save('Heute', { ...answer, mentionRank: 2 })
  await save('Alternative', {
    ...answer,
    model: 'Beta',
    response: 'Kein Treffer.',
    citations: [],
    sources: [],
  })
  await save('Weitere Kampagne', {
    ...answer,
    prompt: other,
    model: 'Gamma',
    response: 'Garten verkauft Tulpen.',
    citations: [],
    sources: ['https://tulpen.example/'],
  })
  await countAnswers(site.db, new AbortController().signal)
  const url = site.origin + '/#/ki/tracking?site=' + site.fixture.a
  await page.goto(url)
  await visible('Gamma')
  const scope = page.getByRole('combobox', { name: 'Kampagne' })
  await scope.selectOption({ label: 'Garten · DE · DE' })
  await visible('50 %')
  const report = page.locator('.vt-report')
  await report.getByText('2 von 4 Antworten', { exact: true }).first().waitFor()
  assert.equal(await report.locator('.vis-prompts').count(), 0)
  // Brands and sources count the whole period on the server, within the chosen campaign.
  await click('Wettbewerb')
  await report.getByLabel('Markennamen, mit Komma trennen').fill('Garten')
  await click('Gespeicherte Antworten auswerten (2)')
  await report.getByText('1 / 2', { exact: true }).waitFor()
  await screens('ai-campaign-brands')
  await click('Quellen')
  const sources = report.locator('.vt-analysis .oa-list')
  assert.deepEqual(await sources.locator('bdi').allTextContents(), ['garten.example'])
  await screens('ai-campaign-sources')
  await sources.getByRole('button', { name: 'garten.example' }).click()
  await dialog.getByText('2 von 4', { exact: false }).waitFor()
  // Answers entered by hand carry no text of the question as it was asked.
  await dialog.getByRole('button', { name: 'Der Fragetext wurde damals nicht gespeichert.' }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await click('Modelle')
  await report.getByRole('slider').first().focus()
  await page.keyboard.press('Home')
  await screens('ai-campaign')
  // A phone shows what is measured and the first assistant. The others are beside it.
  async function phone(name: string, first: string) {
    await page.setViewportSize({ width: 375, height: 900 })
    const row = report.locator('.vt-scroll tbody tr').first()
    assert.ok(await row.getByText(first, { exact: true }).isVisible(), name)
    const cells = row.locator('.vt-cell')
    assert.equal(await cells.count(), 2)
    assert.ok(await cells.first().isVisible(), name)
    const box = await cells.first().boundingBox()
    assert.ok(box && box.x + box.width <= 375, name)
    await cells.last().click()
    await dialog.waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await verifyLayout(page, name + ' 375')
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  await phone('Topics', 'Alle Antworten')
  await click('Fragen')
  await report.locator('.vt-track').first().waitFor()
  await phone('Questions', 'Wo gibt es Rosen?')
  assert.equal(await report.locator('.vt-track button').count(), 3)
  assert.equal(await report.locator('.vt-cell').count(), 2)
  await click('Veränderungen')
  await report.locator('.vt-line').first().waitFor()
  await click('Messläufe')
  const models = page.locator('.vis-models')
  await models.getByText('+1', { exact: true }).waitFor()
  await models.getByRole('button', { name: 'Alpha' }).click()
  await visible('100 %')
  await page.locator('.vis-domains').getByRole('button', { name: 'shop.example' }).click()
  const history = page.locator('.vis-history')
  await history.getByRole('button', { name: 'Alpha' }).waitFor()
  assert.equal(await history.locator('tbody tr').count(), 1)
  await history.getByRole('button', { name: 'Alpha' }).click()
  await dialog.getByText('Platz 2').waitFor()
  await dialog.getByText('Wann blühen Rosen?').waitFor()
  await page.keyboard.press('Escape')
  await scope.selectOption({ label: 'Garten · AT · DE' })
  await visible('Gamma')
  assert.doesNotMatch(
    await page.getByRole('main').innerText(),
    /shop\.example|Alpha|Beta|Wo gibt es Rosen/,
  )
  await click('Alle Prompts')
  await scope.selectOption({ label: 'Garten · DE · DE' })
  await visible('1 von 2 Assistenten')
  const prompts = page.locator('.vis-prompts')
  assert.deepEqual(
    await prompts
      .locator('tbody td')
      .allTextContents()
      .then((cells) => cells.slice(1)),
    ['1 von 2 Assistenten', '2', '2'],
  )
  assert.doesNotMatch(
    await page.getByRole('main').innerText(),
    /Gamma|tulpen\.example|Beispieldaten|Wo gibt es Tulpen/,
  )
  // Mobile details use the ranks and sources of the selected campaign.
  await page.setViewportSize({ width: 375, height: 900 })
  const details = prompts.getByRole('button', { name: 'Mehr · Wo gibt es Rosen?' })
  await details.focus()
  await page.keyboard.press('Enter')
  assert.equal(await details.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await prompts.locator('.row-detail strong').allTextContents(), ['2', '2'])
  await page.keyboard.press('Enter')
  assert.equal(await details.getAttribute('aria-expanded'), 'false')
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.goto(site.origin + '/#/uebersicht?tab=ki&site=' + site.fixture.a)
  // No visitor source yet: the shared empty state comes first, the measured part follows.
  await visible('Kommen Besucher über KI?')
  await visible('Nennen dich KI-Assistenten?')
  await visible('Gamma')
  // Every answer of the period counts, not only the newest one of each assistant.
  assert.equal(await page.locator('.oa-figure .figure').first().innerText(), '3')
  await visible('von 5 Antworten nennen dich')
  await screens('ai-site-overview')
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  await page.goto(site.origin + '/#/einstellungen?site=' + site.fixture.a)
  await page.getByText('Aktive Auswahl', { exact: true }).click()
  await visible(site.fixture.a)
  await visible('Du hast Lesezugriff.')
  await page.goto(url)
  await visible('Gamma')
  assert.equal(await page.getByRole('button', { name: 'Tracking erweitern' }).count(), 0)
  await click('Fragen')
  await click('Wo gibt es Rosen?')
  await page
    .locator('.vis-history')
    .getByRole('button', { name: 'Alpha', exact: true })
    .first()
    .waitFor()
  assert.equal(await page.getByRole('button', { name: 'Aus Tracking nehmen' }).count(), 0)
  const query = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/visibility'
  await page.route(query, async (route) => {
    const response = await route.fetch()
    const result = Visibility.parse(await response.json())
    await route.fulfill({ response, json: { ...result, workspaceId: site.fixture.b } })
  })
  await page.goto(page.url())
  await visible('Der Server hat keine gültige Antwort gesendet.')
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Beispieldaten|Alpha|Wo gibt es Rosen/)
  p.clean()
})
