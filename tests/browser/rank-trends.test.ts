import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('UTC trends, depth-specific SERPs, movement filters and CSV use the same saved days', async () => {
  await using p = await product()
  const { site, page, visible, click, screens } = p
  const owner = await featureClient(site, 'owner')
  const day = 86400000
  const noon = Math.floor(Date.now() / day) * day - day / 2
  function metrics(observedAt: number, volume: number) {
    return {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt,
      value: { volume, trend: [], difficulty: null, cpc: null, intent: null, competition: null },
    }
  }
  const { ids } = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: true,
        maximumCents: 0,
        entries: [
          { phrase: 'Rosen', topic: null, metrics: metrics(noon, 1000) },
          { phrase: 'Beet', topic: null, metrics: metrics(noon - 12 * day, 250) },
          { phrase: 'Hortensien', topic: null },
        ],
      }),
    ),
  )
  async function read(index: number, observedAt: number, rank: number, slug: string, depth = 20) {
    await ok(
      await owner.call('keywords/readings', {
        id: ids[index],
        reading: {
          kind: 'serp',
          source: 'manual',
          costCents: 0,
          observedAt,
          value: {
            depth,
            results: Array.from({ length: depth }, (_, i) => ({
              absolute: i + 1,
              organic: i + 1,
              title: null,
              url: i + 1 === rank ? 'https://garten.example/' + slug : 'https://nachbar.example/' + i,
            })),
          },
        },
      }),
    )
  }
  await read(0, noon - day, 3, 'rosen')
  await read(0, noon - 3600000, 12, 'kurz')
  await read(0, noon + 3600000, 7, 'rosen')
  await read(0, noon + 7200000, 1, 'spaeter', 10)
  await read(1, noon - 10 * day, 8, 'beet')
  await read(1, noon, 6, 'beet')
  await read(2, noon, 100, 'hortensien', 100)
  const paid: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/keywords\/(quotes|orders|campaigns)/.test(request.url()))
      paid.push(request.url())
  })
  await page.goto(site.origin + '/#/rankings?site=' + site.fixture.a)
  await visible('3 von 3 gemessen')
  await visible('Gewinner 1')
  await visible('Verlierer 0')
  await page.getByRole('combobox', { name: 'Geprüfte Tiefe' }).selectOption('20')
  await visible('2 von 3 gemessen')
  await visible('Verlierer 1')
  await page.getByRole('combobox', { name: 'Zeitraum', exact: true }).selectOption('7')
  await visible('Gewinner 0')
  await click('Verlierer 1')
  await visible('1 von 1 Keywords')
  assert.match(page.url(), /rnDepth=20/)
  assert.match(await page.locator('.kl-table tbody').innerText(), /↘ −4/)
  const pending = page.waitForEvent('download')
  await click('Exportieren')
  const stream = await (await pending).createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const csv = Buffer.concat(chunks).toString('utf8')
  assert.match(csv, /"7","-4","https:\/\/garten.example\/rosen","20"/)
  assert.doesNotMatch(csv, /kurz|spaeter|Beet|Hortensien/)
  await click('Positionsverlauf')
  const history = page.locator('.rn-matrix tr').filter({ hasText: 'Rosen' })
  await history.waitFor()
  assert.deepEqual(await history.locator('.rn-point [aria-hidden=true]').allTextContents(), ['3', '7'])
  await click('Zielseiten')
  await click('URL-Wechsel')
  await page.getByText(/^Kein URL-Wechsel im Zeitraum belegbar/).waitFor()
  await click('Überblick')
  const trends = page.locator('.rn-trends')
  await trends.locator('summary').first().click()
  await trends.getByRole('combobox', { name: 'Kennzahl im Verlauf' }).selectOption('rnClicks')
  await trends.locator('summary', { hasText: 'Tageswerte und Berechnungsbasis' }).click()
  const values = trends.locator('tbody tr')
  assert.deepEqual(await values.locator('td:first-of-type').allTextContents(), ['51', '–'])
  assert.deepEqual(await values.locator('td:last-child').allTextContents(), ['2 von 2', '0 von 1'])
  await screens('rank-trends-daily')
  await page.setViewportSize({ width: 375, height: 900 })
  const widths = await trends
    .locator('thead th')
    .evaluateAll((headers) => headers.map((cell) => cell.clientWidth))
  assert.ok(widths.length === 3 && widths.every((n) => n >= 75))
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('Nachfrage')
  const band = trends.locator('.rn-band').filter({ hasText: '4–10' })
  assert.match(await band.innerText(), /1\.250/)
  assert.equal(await trends.locator('.rn-scatter circle').count(), 2)
  await band.press('Enter')
  await trends.getByRole('button', { name: /Gespeicherte Suchergebnisse · Rosen/ }).press('Enter')
  await p.dialog
    .locator('.kl-results')
    .getByText('https://garten.example/rosen', { exact: true })
    .waitFor()
  assert.doesNotMatch(await p.dialog.innerText(), /spaeter|kurz/)
  await page.keyboard.press('Escape')
  await screens('rank-trends-demand')
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await visible('Position and search volume')
  await screens('rank-trends-en')
  await trends.getByRole('button', { name: 'Rosen', exact: true }).click()
  await page.locator('.kl-bread').getByRole('button', { name: 'Rankings' }).click()
  await visible('2 of 3 measured')
  assert.equal(await page.getByRole('combobox', { name: 'Depth checked' }).inputValue(), '20')
  assert.match(page.url(), /zeit=7/)
  assert.match(await page.locator('.kl-table tbody').innerText(), /↘ −4/)
  assert.deepEqual(paid, [])
  p.clean()
})
