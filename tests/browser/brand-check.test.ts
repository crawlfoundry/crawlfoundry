import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Visibility } from '@crawlfoundry/contracts/visibility'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

const check = 'Gespeicherte Antworten prüfen'

await test('brand preview never borrows counts or writes a prompt until the user explicitly saves', async () => {
  await using p = await product()
  const { site, page, visible, click, screens, dialog, accept } = p
  const reads: string[] = []
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/documents/visibility')) reads.push(req.url())
    if (req.url().endsWith('/documents/save')) writes.push(req.url())
  })
  await page.goto(site.origin + '/#/tools')
  await click('Markencheck')
  // No sample brand: the field starts empty and only the user's own websites are offered.
  await visible('Marken deiner Websites')
  await screens('brand-preview')
  const brand = page.getByRole('searchbox', { name: 'Marke' })
  assert.equal(await brand.inputValue(), '')
  assert.doesNotMatch(await page.locator('main').innerText(), /Alpenrad|Beispiel|ChatGPT/)
  await brand.fill('Nordlicht Studio')
  await click('Marke prüfen')
  const target = page.getByRole('combobox', { name: 'Website auswählen' })
  assert.equal(await target.inputValue(), '')
  await target.selectOption(site.fixture.a)
  assert.equal(reads.length, 0)
  await click(check)
  await visible('Keine passenden Antworten')
  assert.equal(reads.length, 1)
  await screens('brand-empty')
  await click('Prompt entwerfen')
  const question = dialog.getByRole('textbox', { name: 'Prompt', exact: true })
  const name = dialog.getByRole('textbox', { name: 'Markenname' })
  assert.equal(await name.inputValue(), 'Nordlicht Studio')
  assert.equal(await question.inputValue(), '')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(writes.length, 0)
  await target.selectOption(site.fixture.b)
  assert.equal(await page.locator('.bc-report').count(), 0)
  await click('Prompt entwerfen')
  await question.fill('Wer gestaltet unseren neuen Garten?')
  await accept('Prompt speichern')
  await visible('Noch keine Antwort erfasst')
  assert.equal(writes.length, 1)
  assert.ok(writes[0]?.includes(site.fixture.b))
  // Readable addresses name the website by its slug (paths.ts).
  assert.match(page.url(), /\/w\/radhaus-example\/ai\/prompts\//)
  assert.ok(!page.url().includes('Nordlicht'))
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
  await p.context.clearCookies()
  await page.goto(site.origin)
  await page.getByRole('combobox', { name: 'Testzugang wählen' }).selectOption('reader')
  await click('Demo öffnen')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  const route = site.origin + '/#/tools?tool=check'
  await page.goto(route)
  const brand = page.getByRole('searchbox', { name: 'Marke' })
  const target = page.getByRole('combobox', { name: 'Website auswählen' })
  await brand.fill('garten')
  await click('Marke prüfen')
  await target.selectOption(site.fixture.a)
  assert.equal(await page.getByRole('button', { name: 'Prompt entwerfen' }).count(), 0)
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
  await click('Marke prüfen')
  await target.selectOption(site.fixture.a)
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/documents/visibility'
  await page.route(endpoint, async (route) => {
    const response = await route.fetch()
    const result = Visibility.parse(await response.json())
    await route.fulfill({ response, json: { ...result, workspaceId: site.fixture.b } })
  })
  await click(check)
  await visible('Der Server hat keine gültige Antwort gesendet.')
  assert.doesNotMatch(await page.getByRole('main').innerText(), /Alpha|Beta|Alpenrad/)
  p.clean()
})
