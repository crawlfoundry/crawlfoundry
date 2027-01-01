// The server accepted a purchase and its answer got lost on the way. The page must not claim that
// nothing happened, a second click repeats the same order, and the person gets on.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { AreaChangeInput, type AreaScheduleCommand } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { day, localRecords } from '../local-fixture.ts'
import { visibilityModel } from '../visibility-model.ts'
import { comparisons } from './content-comparison-fixture.ts'
import { product } from './product.ts'

// The next such request reaches the server, its answer never reaches the page.
async function lose(page: Page, url: string, action: string) {
  let open = true
  await page.route(url, async (route) => {
    const input = route.request().postDataJSON() as { action?: string }
    if (!open || input.action !== action) return route.fallback()
    open = false
    const response = await route.fetch()
    assert.ok(response.ok(), 'the server accepted the order: ' + response.status())
    await route.abort('connectionreset')
  })
}

await test('a measurement of AI answers whose reply got lost is not called "not started"', async () => {
  await using model = await visibilityModel()
  await using p = await product(model.providers, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept } = p
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Deine Fragen' }).fill('Welches Werkzeug vergleicht Seiten?')
  await dialog.getByLabel('Markenname').fill('Foundry')
  await accept('Weiter')
  await dialog.getByRole('button', { name: 'Nur speichern', exact: true }).click()
  await accept('Speichern')
  const detail = page.locator('.kv-detail')
  await detail.getByText('Noch nicht gemessen').waitFor()
  await lose(page, '**/visibility-runs', 'run-batch')
  const measure = detail.getByRole('button', { name: /^Messen\s*kostenlos$/u })
  await measure.click()
  await dialog.getByText('Der Server antwortet nicht.', { exact: false }).waitFor()
  assert.equal(await dialog.getByText('Nicht gestartet').count(), 0, 'the answer is on its way')
  await dialog.getByText(/^Unklar, ob die Messung läuft/u).waitFor()
  // The same order once more. It is known already, so the window closes and nothing is asked twice.
  await accept('Erneut versuchen')
  await dialog.waitFor({ state: 'hidden' })
  await detail.locator('.kv-text').getByText(model.state.answer).waitFor()
  assert.equal(model.calls.length, 1)

  // Without a connection no order leaves. Then nothing was started, and the window says so.
  await page.route('**/visibility-runs', (route) => route.abort('internetdisconnected'))
  await measure.click()
  await dialog.getByText('Nicht gestartet').waitFor()
  p.clean()
})

await test('a comparison whose reply got lost is repeated and never bought again at a new price', async () => {
  await using p = await product()
  const { site, page, context } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const fake = comparisons(release, 'garten.example')
  await context.route('**/api/v1/workspaces/*/documents/comparisons/*', fake.handle)
  const sent = (op: string) => fake.asked.filter((entry) => entry.op === op)
  await page.goto(site.origin + '/#/content?site=' + site.fixture.a + '&coView=comparisons')
  await page.getByRole('textbox', { name: 'Suche oder Frage' }).fill('Was kostet eine Inspektion?')
  const buy = page.getByRole('button', { name: /^Vergleichen/u })
  await buy.getByText(/0,09\s€$/u).waitFor()
  fake.lose.add('start')
  await buy.click()
  await page.getByText('Der Server antwortet nicht.', { exact: false }).waitFor()
  assert.equal(fake.views.length, 1)
  // The accepted order changes the website like any other change, so the price is read once more.
  fake.price.cents = 5
  const prices = sent('preview').length
  const owner = await featureClient(site, 'owner')
  await ok(
    await owner.call('documents/save', {
      ...{ id: randomUUID(), title: 'Notiz', version: null, maximumCents: 0 },
      body: {
        ...{ kind: 'prompt', text: 'Was kostet eine Inspektion?', brand: 'Garten', market: 'DE' },
        ...{ language: 'de', tracked: false },
      },
    }),
  )
  for (let n = 0; n < 100 && sent('preview').length === prices; n++) await page.waitForTimeout(100)
  assert.ok(sent('preview').length > prices, 'the price was read again')
  await page.waitForTimeout(300)
  // What was confirmed stays on screen until its outcome is known.
  await buy.getByText(/0,09\s€$/u).waitFor()
  await buy.click()
  await page.waitForURL(/\/content\/comparisons\/1$/u)
  const [first, second] = sent('start')
  assert.deepEqual(second?.body, first?.body, 'the same request')
  assert.equal(sent('start').length, 2)
  assert.equal(fake.views.length, 1, 'one comparison, one bill')
  p.clean()
})

await test('a new place whose start got lost is measured once and its window closes', async () => {
  const rates = exampleRates({
    channel: 'selfhost',
    serp10: '0.0006',
    validUntil: Date.now() + 14 * day,
  })
  await using p = await product({ keywordRates: rates }, undefined, undefined, { open: false })
  const { page, site, click, accept, dialog } = p
  await using records = await localRecords(site)
  const commands: AreaScheduleCommand[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/change-area-schedule'))
      commands.push(AreaChangeInput.parse(request.postDataJSON()))
  })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await click('Standort anlegen')
  await dialog.getByRole('combobox').first().fill('52.498, 13.403')
  await dialog.getByRole('option').first().click()
  await accept('Weiter')
  const word = dialog.getByRole('textbox', { name: 'Suchbegriff' })
  await word.fill('gärtnerei')
  await word.press('Enter')
  await accept('Weiter')
  await lose(page, '**/documents/change-area-schedule', 'activate')
  const start = dialog.getByRole('button', { name: /^Jetzt messen · höchstens/u })
  await start.click()
  await dialog.getByText('Der Server antwortet nicht.', { exact: false }).waitFor()
  await start.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.lr-tools').getByText('Messung startet').waitFor()
  assert.deepEqual(
    commands.map(({ action }) => action),
    ['save', 'activate'],
  )
  const { rows } = await records.admin.query<{ state: string }>('SELECT state FROM jobs.area_schedule')
  assert.deepEqual(rows, [{ state: 'active' }])
  p.clean()
})
