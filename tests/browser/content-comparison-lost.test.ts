import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { area, asked, buy, look, question, scene, step } from './content-comparison-area.ts'
import { switchLanguage } from './language.ts'
import { product } from './product.ts'

// What the first run on a real installation looked like: no results page, an empty account at one
// assistant, a refused AI text and a single answer.
const real = {
  ...{ results: 0, unread: 0, cited: 2, topics: 2, method: 'words' as const },
  ...{ google: { state: 'failed' as const, unknown: [] }, own: 'no_match' as const },
  assistants: ['google_ai_overview' as const, 'openai' as const, 'perplexity' as const],
  answers: { google_ai_overview: 'failed' as const, openai: 'failed' as const },
  reasons: {
    ...{ openai: 'provider_balance' as const, text: 'model_unavailable' as const },
  },
}
const claims = [/zeigt hier keine Ergebnisse/, /Nicht unter den ersten/, /0 von 0/, /immer wieder/]
async function honest(page: Page) {
  const text = await page.locator('.cv').innerText()
  for (const claim of claims) assert.doesNotMatch(text, claim)
}
// The same page for somebody who runs this installation and for somebody who does not.
// Its answer is replaced once. Removing that while a request is under way would break the request.
const operators = new WeakMap<Page, boolean>()
async function runs(page: Page, operator: boolean) {
  const prepared = operators.has(page)
  operators.set(page, operator)
  if (prepared) return
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch().catch(() => undefined)
    if (!response) return
    const data = (await response.json()) as { directory?: object }
    await route.fulfill({
      response,
      json: { ...data, directory: { ...data.directory, operator: operators.get(page) } },
    })
  })
}

await test('without Google and with a single answer no finished result is claimed', async () => {
  await using t = await product()
  const { page, fake, start } = await area(t)
  const has = (text: string | RegExp) => page.getByText(text).first().waitFor()
  await runs(page, false)
  const { number, parts } = fake.add({ state: 'partial', reason: 'supplier', chargedCents: 2 }, real)
  const ask = async (name: RegExp, kind: string) => {
    const part = fake.views
      .find((view) => view.number === number)
      ?.parts.find((entry) => (entry.provider ?? entry.kind) === kind)
    await page.getByRole('button', { name }).click()
    await page.getByRole('heading', { name: 'Wir fragen gerade Google und die KIs.' }).waitFor()
    assert.equal(asked(fake, 'retry').at(-1)?.body.part, part?.operationId)
    fake.change(part && fake.views[0]?.id, { state: 'partial', parts })
    await page.getByRole('heading', { name: 'Für diesen Vergleich fehlt zu viel.' }).waitFor()
  }
  await page.goto(start + '&comparison=' + number)
  await page.getByRole('heading', { name: 'Für diesen Vergleich fehlt zu viel.' }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 0, 'four steps would claim a finished result')
  await has('Das Konto beim Anbieter hat kein Guthaben mehr.')
  await has('Bitte den Betreiber, es aufzuladen.')
  await has('Der Datenanbieter hat nicht geantwortet.')
  await has(/^Das Modell war nicht verfügbar\./)
  assert.equal(await page.getByRole('button', { name: 'Anbieter prüfen' }).count(), 0)
  // What is proven stays readable.
  await has('Was schon da ist')
  await page.getByRole('region', { name: 'Antwort von Perplexity' }).waitFor()
  await has('Platz unbekannt')
  await honest(page)
  for (const name of [/^Google erneut fragen.*höchstens/, /^ChatGPT erneut fragen.*höchstens/])
    await page.getByRole('button', { name }).waitFor()
  await page.getByRole('button', { name: /^Texte erneut vergleichen.*höchstens/ }).waitFor()
  const sizes = await page
    .locator('.cv-lost .cv-buy')
    .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)))
  assert.equal(new Set(sizes).size, 1, 'equal buttons: ' + sizes.join())
  await look(page, 'zu-wenig')
  await ask(/^Google erneut fragen/, 'serp')
  await ask(/^ChatGPT erneut fragen/, 'openai')
  await ask(/^Texte erneut vergleichen/, 'text')
  // Fetching everything again asks nobody who was left out before.
  const less = fake.add(
    { state: 'partial', reason: 'supplier' },
    { ...real, assistants: ['google_ai_overview', 'perplexity'] },
  )
  await page.goto(start + '&comparison=' + less.number)
  await page.getByRole('button', { name: 'Alles Fehlende holen' }).click()
  await page.getByText(/^Bezahlt aus: /).waitFor()
  const marked = (name: string) =>
    page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')
  assert.deepEqual([await marked('ChatGPT'), await marked('Perplexity')], ['false', 'true'])
  await page.goto(start + '&comparison=' + number)
  // Whoever runs the installation reaches the account from here.
  await runs(page, true)
  await page.reload()
  await has('Lade es dort auf und frag dann erneut.')
  await look(page, 'zu-wenig-betreiber')
  await page.getByRole('button', { name: 'Anbieter prüfen' }).click()
  await page
    .getByRole('dialog')
    .getByText(/OpenAI/)
    .first()
    .waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Schließen' }).first().click()
  await switchLanguage(page, 'EN')
  await page.getByRole('heading', { name: 'Too much is missing for this comparison.' }).waitFor()
  await has('The account at the provider has no credit left.')
  // Nothing at all arrived.
  await switchLanguage(page, 'DE')
  const none = fake.add({ state: 'failed', reason: 'supplier', chargedCents: 0 }, null)
  fake.change(none.id, {
    parts: none.parts.map((part) => ({
      ...part,
      ...{ state: 'failed' as const, reason: 'provider_access' as const },
    })),
  })
  await page.goto(start + '&comparison=' + none.number)
  await page.getByRole('heading', { name: 'Dieser Vergleich ist nicht gelungen' }).waitFor()
  await has('Der Anbieter hat den Zugang abgelehnt.')
  await has('Es wurde nichts berechnet.')
  await page.getByRole('button', { name: /^Google erneut fragen/ }).waitFor()
  await honest(page)
  await look(page, 'nichts-da')
})

await test('a single missing part keeps the four steps and says what it means', async () => {
  await using t = await product()
  const { page, fake, start } = await area(t)
  const has = (text: string | RegExp) => scene(page).getByText(text).first().waitFor()
  const open = (number: number, at = 1) =>
    page.goto(start + '&comparison=' + number + (at > 1 ? '&cvStep=' + at : ''))
  await runs(page, false)
  // The AI text was ordered and refused.
  const words = fake.add(
    { state: 'partial', reason: 'model_unavailable' },
    { method: 'words', reasons: { text: 'model_unavailable' } },
  )
  await open(words.number)
  await has('KI-Textvergleich')
  await has(/^Das Modell war nicht verfügbar\. Berechnet wurde dafür nichts\./)
  await scene(page)
    .getByRole('button', { name: /^Texte erneut vergleichen.*höchstens/ })
    .waitFor()
  await look(page, 'text-fehlt')
  // Google failed, two assistants answered: their sources still count, no place is made up.
  const blind = fake.add(
    { state: 'partial', reason: 'provider_balance' },
    {
      ...{ results: 0, unread: 0, cited: 3, google: { state: 'failed', unknown: [] } },
      answers: { google_ai_overview: 'failed', gemini: 'named' },
      reasons: { serp: 'provider_balance', google_ai_overview: 'provider_balance' },
    },
  )
  await open(blind.number)
  await has('Google-Ergebnisse')
  await scene(page)
    .getByRole('button', { name: /^Google erneut fragen/ })
    .waitFor()
  await honest(page)
  await look(page, 'google-fehlt')
  await step(page, /Wer es beantwortet/).click()
  await has('Platz unbekannt')
  await honest(page)
  await look(page, 'google-fehlt-2')
  // Two places of the page have no known website, so a page without a place may be one of them.
  const gaps = fake.add({}, { results: 4, cited: 1, google: { state: 'ready', unknown: [5, 6] } })
  await open(gaps.number)
  await has('2 Plätze unter den ersten 10 sind unbekannt.')
  assert.equal(
    await scene(page)
      .getByText(/Google zeigt hier nur/)
      .count(),
    0,
  )
  await step(page, /Wer es beantwortet/).click()
  await has('Bei Google nicht gefunden')
  await honest(page)
  // Only an answer of Google without results says so.
  const empty = fake.add(
    { state: 'partial', reason: 'no_results' },
    { results: 0, unread: 0, cited: 3, google: { state: 'empty', unknown: [] } },
  )
  await open(empty.number)
  await has('Google zeigt hier keine Ergebnisse.')
  assert.equal(await page.getByRole('button', { name: /^Google erneut/ }).count(), 0)
  // Without a shared question there is no share and no count.
  const bare = fake.add({}, { topics: 0, results: 3, unread: 0, assistants: [] })
  await open(bare.number, 2)
  await scene(page).getByRole('heading').first().waitFor()
  await honest(page)
})

await test('the price takes the same room before and after it is known', async () => {
  await using t = await product()
  const { page, fake, start } = await area(t)
  const composer = page.locator('.cv-composer')
  const field = page.getByRole('textbox', { name: 'Suche oder Frage' })
  const rows = () => composer.getByRole('row').count()
  const total = async () =>
    Math.round((await composer.locator('tfoot').boundingBox())?.y ?? 0) -
    Math.round((await composer.boundingBox())?.y ?? 0)
  // The offers of the assistants arrive late.
  const offers = Promise.withResolvers<void>()
  await page.route(/\/visibility[^?]*schedule/, async (route) => {
    await offers.promise
    await route.fallback()
  })
  await page.goto(start)
  await field.waitFor()
  await composer.getByText('Seiten lesen').waitFor()
  const before = [await rows(), await total(), (await composer.boundingBox())?.height]
  offers.resolve()
  await page.getByText('Antworten von Gemini').waitFor()
  assert.deepEqual([await rows(), await total(), (await composer.boundingBox())?.height], before)
  await field.fill(question)
  await page.getByText(/^Bezahlt aus: /).waitFor()
  assert.deepEqual([await rows(), await total(), (await composer.boundingBox())?.height], before)
  // What is here already keeps its line.
  fake.price = { state: 'ready', cents: 6, stored: 1 }
  await field.fill('Was kostet ein Ölwechsel?')
  await composer.getByText('Schon vorhanden').waitFor()
  assert.deepEqual([await rows(), await total(), (await composer.boundingBox())?.height], before)
  // On a phone the same holds for the names that need two lines.
  await page.setViewportSize({ width: 375, height: 900 })
  const phone = [await total(), (await composer.boundingBox())?.height]
  fake.price = { state: 'ready', cents: 9, stored: 0 }
  await field.fill(question + ' Heute')
  await composer.getByText('unter 0,01\u00a0€').waitFor()
  await composer.getByText('Schon vorhanden').waitFor({ state: 'detached' })
  assert.deepEqual([await total(), (await composer.boundingBox())?.height], phone)
  await field.fill('')
  await composer.getByText('Schreib deine Frage', { exact: false }).waitFor()
  assert.deepEqual([await total(), (await composer.boundingBox())?.height], phone)
  fake.price = { state: 'ready', cents: 6, stored: 1 }
  await field.fill('Was kostet ein Ölwechsel?')
  await composer.getByText('Schon vorhanden').waitFor()
  await look(page, 'start-vorhanden')
  assert.ok(await buy(page).isEnabled())
  // A slow start: the page asks for the price once more, and the server refuses because it runs.
  fake.delay = 1500
  await buy(page).click()
  while (!asked(fake, 'start').length) await page.waitForTimeout(20)
  fake.delay = 0
  fake.refuse.set('preview', { status: 409, code: 'conflict' })
  const refused = page.waitForResponse((response) => response.status() === 409)
  await page.evaluate(() => ['offline', 'online'].map((name) => dispatchEvent(new Event(name))))
  await refused
  await page.waitForTimeout(100)
  assert.equal(
    await page.getByText('Die Daten haben sich inzwischen geändert', { exact: false }).count(),
    0,
  )
  await composer.getByText('Schon vorhanden').waitFor()
  await page.getByRole('heading', { name: 'Gleich geht es los.' }).waitFor()
  assert.equal(asked(fake, 'start').length, 1)
})
