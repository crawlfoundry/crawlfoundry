import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Route } from 'playwright'
import { SaveSchedule, SchedulePreview, SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

const keywords = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
  source: 'manual',
  list: null,
  tracked: true,
  maximumCents: 0,
  entries: ['rosen pflegen', 'tulpen setzen'].map((phrase) => ({ phrase, topic: null })),
}

await test('only a current tracking price unlocks its draft, including after a failed or late preview', async () => {
  await using p = await product(undefined, undefined, undefined, { simulateKeywords: true })
  const { page, site, click, accept, dialog } = p
  const endpoint = '**/automation/preview'
  const submitted: SaveSchedule[] = []
  await page.route('**/automation/save', (route) => {
    submitted.push(SaveSchedule.parse(route.request().postDataJSON()))
    return route.abort()
  })
  const owner = await featureClient(site, 'owner')
  await ok(await owner.call('keywords/import', keywords))
  await page.goto(site.origin + '/jobs/schedules')
  await click('Neuer Zeitplan')
  await dialog.getByText('Monatskontingent', { exact: false }).first().waitFor()
  await accept('Rank-Tracking')
  const save = dialog.locator('.auto-modal-foot .primary')
  const binding = dialog.getByText(/Preis verbindlich bis/)
  const cap = dialog.getByLabel('Max. pro Monat (EUR)', { exact: true })
  const ready = async () => {
    await binding.waitFor()
    await save.and(page.locator(':enabled')).waitFor()
  }
  const blocked = async () => {
    assert.ok(await save.isDisabled())
    assert.equal(submitted.length, 0)
  }
  await ready()
  assert.match(await save.innerText(), /^Kostenpflichtig aktivieren · max\. .+ insgesamt$/)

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
  assert.equal(await binding.count(), 0)
  const received = page.waitForResponse((response) => response.url().endsWith('/automation/preview'))
  await older.fulfill({ response: answer })
  await (await received).finished()
  assert.equal(await cap.inputValue(), '17,25')
  await blocked()

  const retryWith = async (change: (preview: SchedulePreview) => Partial<SchedulePreview>) => {
    await page.route(
      endpoint,
      async (route) => {
        const response = await route.fetch()
        const preview = SchedulePreview.parse(await response.json())
        await route.fulfill({ response, json: { ...preview, ...change(preview) } })
      },
      { times: 1 },
    )
    await accept('Erneut versuchen')
  }
  await retryWith(() => ({ previewId: null, expiresAt: null, problems: ['no_price'] }))
  await dialog.getByText(/fehlt ein gültiger Preis/).waitFor()
  await blocked()
  await retryWith(() => ({ expiresAt: Date.now() - 1 }))
  await dialog.getByText(/Dieses Angebot ist abgelaufen/).waitFor()
  await blocked()
  await retryWith(({ expected }) => ({
    expected: {
      ...expected,
      lines: [
        { id: 'measurement', quantity: 120, unit: '0.0006', cents: 8, externalUsd: null },
        { id: 'protection', quantity: 120, unit: '0.0001', cents: 2, externalUsd: null },
        { id: 'recheck', quantity: 9, unit: '0.0007', cents: 1, externalUsd: null },
      ] as NonNullable<typeof expected.lines>,
    },
  }))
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
  for (const invalid of ['0', '1e3', '19.501', '21474836,48']) {
    await cap.fill(invalid)
    await dialog.getByText(/höchstens zwei Nachkommastellen/).waitFor()
    await blocked()
  }
  const run = dialog.getByLabel('Max. pro Lauf (EUR)', { exact: true })
  await run.fill('3.21')
  await cap.fill('1')
  await dialog.getByText(/Die Höchstbeträge je Monat und insgesamt müssen/).waitFor()
  await blocked()
  const maximum = page.waitForRequest(endpoint)
  await cap.fill('21474836.47')
  await ready()
  const priced = SchedulePreviewInput.parse((await maximum).postDataJSON())
  assert.deepEqual(priced.limits, { perRunCents: 321, perMonthCents: 2_147_483_647 })
  const last = page.waitForResponse(
    (response) =>
      response.url().endsWith('/automation/preview') &&
      SchedulePreviewInput.parse(response.request().postDataJSON()).limits?.perMonthCents === 1950,
  )
  await cap.fill('19,50')
  const { previewId, scope, limits } = SchedulePreview.parse(await (await last).json())
  await ready()
  assert.ok(await cap.evaluate((field) => field === document.activeElement))
  const sent = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/automation/save'),
  )
  await save.click()
  await sent
  assert.deepEqual(submitted, [{ previewId }])
  assert.deepEqual([limits.perRunCents, limits.perMonthCents], [321, 1950])
  assert.equal(scope?.kind === 'tracking' && scope.depth, 100)
  p.clean()
})
