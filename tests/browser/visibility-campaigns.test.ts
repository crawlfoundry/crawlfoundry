import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { countAnswers } from '@crawlfoundry/core'
import { Visibility } from '@crawlfoundry/contracts/visibility'
import { Measurements } from '@crawlfoundry/contracts/visibility-summary'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('draft questions stay in the explorer and only saved questions are measured', async () => {
  await using p = await product(undefined, undefined, undefined, {
    open: false,
    marketPurchases: { manual: true },
  })
  const { site, page, click, visible, dialog, accept, screens } = p
  const visit = async (path: string) => page.goto(site.origin + '/#/' + path + '?site=' + site.fixture.a)
  const sample = 'fahrradladen in bad tölz'
  const wanted = 'Where can I buy roses?'
  const question = page.getByRole('textbox', { name: 'Frage', exact: true })
  const list = page.locator('.kv-list')
  const detail = page.locator('.kv-detail')
  const empty = async () => {
    await visible('Nennen dich ChatGPT und Google?')
    assert.equal(await page.getByText(sample).count(), 0)
    assert.equal(await list.count(), 0)
  }
  await visit('ki/prompts')
  await empty()
  await screens('ai-template')
  await visit('ki/explorer')
  await question.fill(sample)
  assert.equal(await question.inputValue(), sample)
  await visit('ki/prompts')
  await empty()
  // The card takes the question, the window behind it asks for brand, market and language.
  await page.getByRole('textbox', { name: 'Deine Fragen' }).fill(wanted)
  await click('Ändern')
  const asked = dialog.getByRole('textbox', { name: 'Deine Fragen' })
  assert.equal(await asked.inputValue(), wanted)
  await dialog.getByRole('combobox', { name: 'Suchmarkt', exact: true }).selectOption('AT')
  await dialog.getByRole('combobox', { name: 'Suchsprache', exact: true }).selectOption('en')
  await dialog.getByLabel('Markenname').fill('Flower')
  await accept('Weiter')
  await screens('ai-new')
  await accept('Speichern')
  await visible('Gespeichert.')
  await list.getByRole('button', { name: wanted }).click()
  await detail.getByText('Noch nicht gemessen').waitFor()
  await detail.getByText('Flower · Österreich').waitFor()
  await detail.getByRole('button', { name: 'Frage bearbeiten' }).click()
  await dialog.getByLabel('Markenname').fill('Florist')
  await screens('ai-edit')
  await accept('Speichern')
  await detail.getByText('Florist · Österreich').waitFor()
  // Everything that is not measured yet waits behind one button on the overview.
  await page.getByRole('link', { name: 'KI-Sichtbarkeit', exact: true }).click()
  await visible('Deine Frage ist bereit')
  assert.equal(await page.getByText(sample).count(), 0)
  await screens('ai-ready')
  const owner = await featureClient(site, 'owner')
  const data = Visibility.parse(await ok(await owner.call('documents/visibility', { page: 1 })))
  assert.equal(data.total, 1)
  assert.equal(data.observationsTotal, 0)
  assert.deepEqual(data.questions[0]?.body, {
    kind: 'prompt',
    text: wanted,
    market: 'AT',
    language: 'en',
    brand: 'Florist',
    tracked: true,
  })
  await visit('ki/prompts')
  await list.getByRole('button', { name: wanted }).waitFor()
  await page.getByRole('searchbox', { name: 'Fragen durchsuchen' }).fill('missing')
  await visible('Keine Treffer')
  assert.equal(await page.getByText(sample).count(), 0)
  await click('Filter zurücksetzen')
  await list.getByRole('button', { name: wanted }).waitFor()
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
  assert.equal(await page.getByText(wanted).count(), 0)
  p.clean()
})

await test('stored measurements keep questions, repeated responses, weeks, domains and access separate', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, click, screens } = p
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
  // The tabs are real links.
  const tab = (name: string) => page.locator('.page-bar').getByRole('link', { name, exact: true })
  const named = page.locator('.kv-named')
  const list = page.locator('.kv-list')
  const detail = page.locator('.kv-detail')
  await page.goto(url)
  // Each question counts once for each assistant, with its newest answer: two of three.
  await named.getByText('67 %', { exact: true }).waitFor()
  await screens('ai-measured')
  // One assistant alone is a click away and stands in the address.
  const assistants = page.getByRole('list', { name: 'Assistenten', exact: true })
  assert.equal(await assistants.getByRole('button').count(), 3)
  await assistants.getByRole('button', { name: /^Alpha/u }).click()
  await named.getByText('100 %', { exact: true }).first().waitFor()
  await page.reload()
  await named.getByText('100 %', { exact: true }).first().waitFor()
  await named.getByRole('combobox', { name: 'Assistent', exact: true }).selectOption('')
  await named.getByText('67 %', { exact: true }).waitFor()

  // The questions side by side, and one of them beside the list with every assistant.
  await tab('Fragen').click()
  const rose = list.locator('tbody tr').filter({ hasText: 'Wo gibt es Rosen?' })
  await rose.getByText('1 von 2', { exact: true }).waitFor()
  assert.equal(await list.locator('tbody tr').count(), 2)
  await screens('ai-questions-list')
  await rose.getByRole('button', { name: 'Wo gibt es Rosen?' }).click()
  await detail.getByRole('button', { name: 'Alpha', exact: true }).click()
  await detail.locator('.kv-text').getByText('Garten verkauft Rosen.').waitFor()
  // The rank somebody read in the answer counts.
  await detail.getByText('Platz 2', { exact: true }).first().waitFor()
  await detail.getByRole('button', { name: 'Suchen 1', exact: true }).click()
  await detail.getByText('Wann blühen Rosen?').waitFor()
  // The weeks before stay as a history of the question.
  const history = page.getByRole('region', { name: 'Verlauf dieser Frage' })
  assert.equal(await history.locator('tbody tr').count(), 3)
  await history.getByText('0 von 1', { exact: true }).waitFor()
  assert.doesNotMatch(await detail.innerText(), /Gamma|tulpen\.example|Tulpen/)
  await screens('ai-question-history')
  // A phone shows the question instead of the list, and one click leads back.
  await page.setViewportSize({ width: 375, height: 900 })
  assert.equal(await list.isVisible(), false)
  await detail.getByRole('button', { name: 'Zurück', exact: true }).click()
  await list.waitFor()
  await verifyLayout(page, 'Questions 375')
  await page.setViewportSize({ width: 1440, height: 940 })
  await list.getByRole('button', { name: 'Wo gibt es Tulpen?' }).click()
  await detail.getByRole('button', { name: 'Gamma', exact: true }).waitFor()
  assert.doesNotMatch(await detail.innerText(), /shop\.example|Alpha|Beta|Wo gibt es Rosen/)
  await detail.getByRole('button', { name: 'Einzelheiten schließen' }).click()

  // Only linked pages count as linked, pages that were only read have their own view.
  await tab('Quellen').click()
  const source = (name: string | RegExp) => list.getByRole('button', { name })
  await source(/garten\.example/u).waitFor()
  assert.equal(await list.locator('tbody tr').count(), 1)
  await screens('ai-sources')
  await source(/garten\.example/u).click()
  await detail.getByText('1 von 3', { exact: false }).first().waitFor()
  await detail.getByText('Wo gibt es Rosen?').first().waitFor()
  await detail.getByRole('button', { name: 'Einzelheiten schließen' }).click()
  await page.getByRole('combobox', { name: 'Links', exact: true }).selectOption('read')
  await source(/shop\.example/u).waitFor()
  await source(/tulpen\.example/u).waitFor()
  assert.equal(await list.locator('tbody tr').count(), 2)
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
  await page.getByRole('group', { name: 'Name', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Name ändern' }).count(), 0)
  await page.goto(url)
  await named.getByText('67 %', { exact: true }).waitFor()
  for (const name of ['Neue Frage', 'Assistenten wählen', 'Jetzt messen'])
    assert.equal(await page.getByRole('button', { name }).count(), 0, name)
  await tab('Fragen').click()
  await list.getByRole('button', { name: 'Wo gibt es Rosen?' }).click()
  await detail.getByRole('button', { name: 'Alpha', exact: true }).waitFor()
  for (const name of ['Pausieren', 'Löschen', 'Frage bearbeiten', 'Messen'])
    assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, name)
  assert.equal(await list.getByRole('checkbox').count(), 0)
  // An answer that belongs to another website is never shown.
  const query =
    site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/visibility-measurements'
  await page.route(query, async (route) => {
    const response = await route.fetch()
    const result = Measurements.parse(await response.json())
    await route.fulfill({ response, json: { ...result, workspaceId: site.fixture.b } })
  })
  await page.goto(page.url())
  await visible('Der Server hat keine gültige Antwort gesendet.')
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Beispieldaten|Alpha|Wo gibt es Rosen/)
  p.clean()
})
