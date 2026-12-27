import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { countAnswers } from '@crawlfoundry/core'
import { BrandReport } from '@crawlfoundry/contracts/visibility-export'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

const check = 'Gespeicherte Antworten prüfen'
const free =
  'Kostenlos und ohne neue KI-Abfrage. Es zählen die Antworten, die auf deiner Website gespeichert sind.'

await test('a check of a brand shows its price first and starts only after the confirmation', async () => {
  // The played supplier answers in the real format. No worker runs, so the check stays open.
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, context, page, visible, click, screens, dialog } = p
  const sent: string[] = []
  const customers: unknown[] = []
  page.on('request', (req) => {
    const name = /\/checks\/(quote|buy)$/.exec(new URL(req.url()).pathname)?.[1]
    if (name) sent.push(name)
    if (name === 'quote') customers.push((req.postDataJSON() as { customer?: string }).customer)
  })
  // A client has a name. A website without one belongs to nobody the form could offer.
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  await db.query("UPDATE app.customer SET name='Gartenbau Nord' WHERE id=$1", [site.fixture.customerA])
  await page.goto(site.origin + '/#/tools')
  await click('Markencheck')
  await visible('Noch keine Marke geprüft')
  // No sample brand: the field starts empty.
  const brand = page.getByRole('combobox', { name: 'Marke oder Website', exact: true })
  const submit = page.locator('.dc-lead button[type=submit]')
  assert.equal(await brand.inputValue(), '')
  assert.ok(await submit.isDisabled())
  assert.doesNotMatch(await page.locator('main').innerText(), /Alpenrad|Nordlicht/)
  assert.equal(await page.getByLabel('Richtige Angaben').inputValue(), 'Angebot: ')
  await screens('brand-start')

  await brand.fill('Nordlicht Studio')
  await submit.click()
  const confirm = dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/ })
  await confirm.waitFor()
  await dialog.getByText('Dieser Zugang liefert Testdaten. Es entstehen keine Kosten.').waitFor()
  await dialog.getByText('Höchstpreis für alles').waitFor()
  await screens('brand-price')
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(sent, ['quote'])
  assert.equal(await brand.inputValue(), 'Nordlicht Studio')
  assert.ok(!page.url().includes('Nordlicht'))

  // Naming a client is free to choose. The price says whose check it becomes.
  const client = page.getByRole('combobox', { name: 'Kunde (freiwillig)', exact: true })
  assert.equal(await client.inputValue(), '')
  await client.selectOption('Gartenbau Nord')
  await submit.click()
  await dialog.getByText('Gartenbau Nord', { exact: true }).waitFor()
  await screens('brand-price-client')
  await confirm.click()
  await page.waitForURL(/\/o\/studio-nord\/checks\/1$/)
  await visible('Nordlicht Studio wird geprüft')
  assert.deepEqual(customers, [undefined, site.fixture.customerA])
  assert.deepEqual(sent, ['quote', 'quote', 'buy'])
  await screens('brand-running')

  // Who may only read sees why nothing can be bought here.
  const changed = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(changed.status(), 200)
  await page.goto(site.origin + '/#/tools?tool=check')
  await visible('Du darfst hier noch nicht prüfen')
  assert.equal(await submit.count(), 0)
  await screens('brand-locked')
  assert.deepEqual(sent, ['quote', 'quote', 'buy'])
  p.clean()
})

await test('the free evaluation never borrows counts, buys or writes a question until the user explicitly saves', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, click, screens, dialog, accept } = p
  const reads: string[] = []
  const writes: string[] = []
  const bought: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/documents/visibility-brand-report')) reads.push(req.url())
    if (/\/documents\/(save|visibility-questions)$/.test(req.url())) writes.push(req.url())
    if (/\/checks\/(quote|buy)$/.test(new URL(req.url()).pathname)) bought.push(req.url())
    // The same address also reads what was measured. Only a confirmed request buys.
    if (req.postData()?.includes('"confirmed":true')) bought.push(req.url())
  })
  await page.goto(site.origin + '/#/tools')
  await click('Markencheck')
  // Below the paid check, marked as free. No sample brand: the field starts empty.
  await visible('Aus deinen KI-Antworten')
  await visible(free)
  const brand = page.getByRole('textbox', { name: 'Marke', exact: true })
  assert.equal(await brand.inputValue(), '')
  assert.ok(await page.getByRole('button', { name: check, exact: true }).isDisabled())
  // The faded shape behind the empty state names its columns, but holds no value and no brand.
  const main = page.locator('main')
  const shape = (await main.locator('.es-backdrop').allInnerTexts()).join('\n')
  assert.match(shape, /ChatGPT/)
  assert.doesNotMatch(shape, /\d/)
  assert.doesNotMatch(await main.innerText(), /Alpenrad|Beispiel/)
  // The free evaluation has no result yet: no number, no assistant and no answer.
  const own = page.locator('.brand-check')
  await own.getByText(free, { exact: true }).waitFor()
  assert.doesNotMatch(await own.innerText(), /\d|ChatGPT|Gemini|Perplexity/)
  assert.equal(await page.locator('.bc-report, .bc-answer').count(), 0)
  await brand.fill('Nordlicht Studio')
  const target = page.getByRole('combobox', { name: 'Website auswählen' })
  assert.equal(await target.inputValue(), '')
  await target.selectOption(site.fixture.a)
  assert.equal(reads.length, 0)
  await click(check)
  await visible('Keine passenden Antworten')
  assert.equal(reads.length, 1)
  assert.equal(await dialog.count(), 0)
  await page.getByRole('button', { name: 'Zu den Fragen der Website', exact: true }).waitFor()
  await screens('brand-empty')
  await click('Neue Frage')
  const question = dialog.getByRole('textbox', { name: 'Deine Fragen', exact: true })
  const name = dialog.getByRole('textbox', { name: 'Markenname' })
  assert.equal(await name.inputValue(), 'Nordlicht Studio')
  assert.equal(await question.inputValue(), '')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(writes.length, 0)
  await target.selectOption(site.fixture.b)
  assert.equal(await page.locator('.bc-report').count(), 0)
  await click('Neue Frage')
  await question.fill('Wer gestaltet unseren neuen Garten?')
  await accept('Weiter')
  await accept('Speichern')
  await visible('Noch nicht gemessen')
  assert.equal(writes.length, 1)
  assert.ok(writes[0]?.includes(site.fixture.b))
  // Readable addresses name the website by its slug (paths.ts).
  assert.match(page.url(), /\/w\/radhaus-example\/ai\/prompts\//)
  assert.ok(!page.url().includes('Nordlicht'))
  assert.deepEqual(bought, [])
  p.clean()
})

await test('the site reader sees only exact brand measurements and can inspect the supporting prompt', async () => {
  await using p = await product()
  const { site, page, visible, click, screens } = p
  const owner = await featureClient(site, 'owner')
  const save = async (title: string, body: unknown) => {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  const main = 'Welche Anbieter für Gärten gibt es?'
  const prompt = {
    kind: 'prompt',
    text: main,
    brand: 'Garten',
    market: 'DE',
    language: 'de',
    tracked: true,
  }
  const good = await save(main, prompt)
  const wrong = await save('Garten Vergleich', {
    ...prompt,
    brand: 'Gartenmarkt',
    text: 'Garten im Vergleich',
  })
  const answer = {
    kind: 'answer',
    prompt: good,
    model: 'Alpha',
    observedAt: Date.now() - 4000,
    response: 'Garten ist eine Option.',
    citations: [],
    sources: [],
    followUps: [],
  }
  await save('Current', answer)
  await save('Previous', { ...answer, observedAt: answer.observedAt - 1000, response: 'Kein Treffer' })
  await save('Missing', { ...answer, model: 'Beta', response: 'Kein Treffer' })
  await save('Unrelated', { ...answer, prompt: wrong, model: 'Unrelated' })
  await countAnswers(site.db, new AbortController().signal)
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  const route = site.origin + '/#/tools?tool=check'
  await page.goto(route)
  // Buying is locked for a reader. The free evaluation stays.
  await visible('Du darfst hier noch nicht prüfen')
  const brand = page.getByRole('textbox', { name: 'Marke', exact: true })
  const target = page.getByRole('combobox', { name: 'Website auswählen' })
  await brand.fill('garten')
  await target.selectOption(site.fixture.a)
  assert.equal(await page.getByRole('button', { name: 'Neue Frage' }).count(), 0)
  await click(check)
  await visible('Alpha')
  await visible('Beta')
  await visible('100 %')
  await visible('0 %')
  const report = page.locator('.bc-report')
  assert.doesNotMatch(await report.innerText(), /Unrelated|Gartenmarkt|Alpenrad/)
  const row = report.locator('details').filter({ hasText: 'Alpha' })
  await row.locator('summary').click()
  await visible(main)
  await screens('brand-results')
  await row.getByRole('button', { name: 'Zu den Antworten' }).click()
  await page.waitForURL(/\/ai\/prompts\/\d+/)
  await visible(main)
  await page.goto(route)
  await brand.fill('Garten')
  await target.selectOption(site.fixture.a)
  const endpoint =
    site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/visibility-brand-report'
  await page.route(endpoint, async (route) => {
    const response = await route.fetch()
    const result = BrandReport.parse(await response.json())
    await route.fulfill({ response, json: { ...result, workspaceId: site.fixture.b } })
  })
  await click(check)
  await visible('Der Server hat keine gültige Antwort gesendet.')
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Alpha|Beta|Alpenrad/)
  p.clean()
})
