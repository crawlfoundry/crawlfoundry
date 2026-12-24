import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Route } from 'playwright'
import {
  CostPreviewRequest,
  CostPreviewResponse,
  CreateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { product } from './product.ts'

await test('only a current tracking price unlocks its draft, including after a failed or late preview', async () => {
  await using p = await product(undefined, undefined, undefined, { simulateKeywords: true })
  const { page, site, click, accept, dialog } = p
  const endpoint = '**/automation/preview'
  const post = '**/automation/schedules'
  const submitted: CreateScheduleInput[] = []
  await page.route(post, (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    submitted.push(CreateScheduleInput.parse(route.request().postDataJSON()))
    return route.abort()
  })
  await page.goto(site.origin + '/jobs/schedules')
  await click('Neuer Zeitplan')
  await dialog.getByText('Monatskontingent', { exact: false }).first().waitFor()
  await accept('Rank-Tracking')
  const save = dialog.getByRole('button', { name: /^Kostenpflichtig aktivieren/ })
  const binding = dialog.getByText(/Preis verbindlich bis/)
  const cap = dialog.getByLabel('Max. pro Monat (EUR)', { exact: true })
  const ready = async () => {
    await binding.waitFor()
    assert.ok(await save.isEnabled())
  }
  const blocked = async () => {
    assert.ok(await save.isDisabled())
    assert.equal(await binding.count(), 0)
    assert.equal(submitted.length, 0)
  }
  await ready()

  // Hold a successful answer while a newer draft fails, then release the older one.
  const delayed = Promise.withResolvers<Route>()
  await page.route(endpoint, (route) => delayed.resolve(route), { times: 1 })
  const pending = page.waitForRequest(endpoint)
  await dialog.getByRole('combobox', { name: 'Suchtiefe' }).selectOption('100')
  await blocked()
  await pending
  const older = await delayed.promise
  const answer = await older.fetch()
  assert.equal(answer.status(), 200)
  const prior = CostPreviewResponse.parse(await answer.json())
  assert.equal(prior.mode, 'cents')
  await page.route(
    endpoint,
    (route) =>
      route.fulfill({
        response: answer,
        status: 503,
        json: { error: 'unavailable', requestId: crypto.randomUUID(), retry: 'now' },
      }),
    { times: 1 },
  )
  await cap.fill('17,25')
  await dialog.getByText(/Der Server antwortet nicht/).waitFor()
  const received = page.waitForResponse((response) => response.url().endsWith('/automation/preview'))
  await older.fulfill({ response: answer })
  await (await received).finished()
  assert.equal(await cap.inputValue(), '17,25')
  await blocked()

  const retryWith = async (change: Partial<Extract<CostPreviewResponse, { mode: 'cents' }>>) => {
    await page.route(
      endpoint,
      async (route) => {
        const response = await route.fetch()
        const price = CostPreviewResponse.parse(await response.json())
        assert.equal(price.mode, 'cents')
        await route.fulfill({ response, json: { ...price, ...change } })
      },
      { times: 1 },
    )
    await accept('Erneut versuchen')
  }
  await retryWith({ capPerMonthCents: prior.capPerMonthCents })
  await dialog.getByText(/Das Angebot ist nicht mehr gültig/).waitFor()
  await blocked()
  await retryWith({ rateVersion: null, priceValidUntil: null })
  await dialog.getByText(/fehlt ein gültiger Preis/).waitFor()
  await blocked()
  await retryWith({ priceValidUntil: Date.now() - 1 })
  await dialog.getByText(/Dieses Angebot ist abgelaufen/).waitFor()
  await blocked()
  await retryWith({
    pricePerRunCents: 11,
    lines: [
      { id: 'measurement', quantity: 120, unit: '0.0006', cents: 8, externalUsd: null },
      { id: 'protection', quantity: 120, unit: '0.0001', cents: 2, externalUsd: null },
      { id: 'recheck', quantity: 9, unit: '0.0007', cents: 1, externalUsd: null },
    ],
  } as Partial<Extract<CostPreviewResponse, { mode: 'cents' }>>)
  // The items of the dialog for measuring now. The note stands at the second measurement.
  const item = (text: string | RegExp) => dialog.locator('.auto-cost-box > div', { hasText: text })
  await item(/Messung · 120\s×/).waitFor()
  assert.match(await item('Schutz vor gekürzten Listen').innerText(), /120\s×.*0,02\s€/s)
  assert.match(
    await item('Zweite Messung').innerText(),
    /bis 9\s×.*wird es einmal nachgemessen.*bis\s0,01\s€/s,
  )
  await ready()

  // Keep the field mounted while typing. The valid draft reaches the transport exactly once.
  await cap.fill('1')
  await dialog.getByText(/Der Höchstbetrag je Monat muss/).waitFor()
  await blocked()
  for (const invalid of ['1e3', '19.501', '21474836,48']) {
    await cap.fill(invalid)
    await dialog.getByText(/höchstens zwei Nachkommastellen/).waitFor()
    await blocked()
  }
  const maximum = page.waitForRequest(endpoint)
  await cap.fill('21474836.47')
  await ready()
  assert.equal(CostPreviewRequest.parse((await maximum).postDataJSON()).capPerMonthCents, 2_147_483_647)
  await dialog.getByLabel('Max. pro Lauf (EUR)', { exact: true }).fill('3.21')
  await cap.fill('19,50')
  await ready()
  assert.ok(await cap.evaluate((field) => field === document.activeElement))
  const sent = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/automation/schedules'),
  )
  await save.click()
  await sent
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0]?.capPerRunCents, 321)
  assert.equal(submitted[0]?.capPerMonthCents, 1950)
  assert.equal(submitted[0]?.scope.kind === 'tracking' && submitted[0].scope.depth, 100)
  p.clean()
})
