import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('domain drilldowns reuse saved rankings, keep exact URLs separate and explain comparable changes', async () => {
  await using p = await product()
  const { site, page, click, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const observedAt = Date.now() - 3000
  const phrases = ['Rosen schneiden', 'Alte Rosen richtig düngen', 'Rosen kaufen', 'Rosen im Winter']
  const result = MutationResult.parse(
    await ok(
      await owner.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        engine: 'google',
        location: null,
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
        entries: phrases.map((phrase, index) => ({
          phrase,
          topic: null,
          metrics: {
            kind: 'metrics',
            source: 'manual',
            costCents: 0,
            observedAt,
            value: {
              volume: [1200, 0, 300, 2400][index],
              difficulty: [21, 0, 44, 80][index],
              intent: index === 2 ? 'transactional' : 'informational',
              competition: null,
              cpc: { currency: 'EUR', minor: 125 },
              trend: [],
            },
          },
        })),
      }),
    ),
  )
  const target = 'https://shop.example/rosen'
  async function measure(index: number, rank: number | null, before: boolean) {
    await ok(
      await owner.call('keywords/readings', {
        id: result.ids[index],
        reading: {
          kind: 'serp',
          costCents: 0,
          source: 'manual',
          observedAt: observedAt - (before ? 86400000 : 0),
          value: {
            depth: 12,
            results: Array.from({ length: 12 }, (_, i) => ({
              absolute: i + 2,
              organic: i + 1,
              url:
                i + 1 === rank ? target + (index === 2 ? '/' : '') : 'https://other' + i + '.example/',
              title: i + 1 === rank ? 'Rosen im Garten' : null,
            })),
          },
        },
      }),
    )
  }
  await measure(0, 8, true)
  await measure(0, 5, false)
  await measure(1, 10, true)
  await measure(1, 11, false)
  await measure(2, 4, false)
  await measure(3, 6, true)
  await measure(3, null, false)
  const actions: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/keywords/'))
      actions.push(new URL(request.url()).pathname.split('/keywords/')[1] ?? '')
  })
  await page.goto(site.origin + '/#/domain?site=' + site.fixture.a + '&term=shop.example&zeit=7')
  const tabs = page.getByRole('navigation', { name: 'Domain-Übersicht' })
  const group = page.getByRole('combobox', { name: 'Ranking-Gruppe' })
  const table = page.getByRole('table', { name: 'Rankings', exact: true })
  const find = page.getByRole('searchbox', { name: 'Keyword oder URL suchen' })
  const band = page.getByRole('button', { name: 'Position 4–10 2' })
  await band.waitFor()
  await page.getByRole('button', { name: 'Position 11–12 1' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /Position 21–30/ }).count(), 0)
  await screens('domain-overview-groups')
  await band.press('Enter')
  await table.getByText('Rosen schneiden').waitFor()
  assert.equal(await group.inputValue(), 'r4')
  assert.equal(await table.locator('tbody tr').count(), 2)
  await table.getByRole('button', { name: 'Volumen' }).click()
  assert.equal(await table.locator('tbody tr').first().getByText('Rosen schneiden').count(), 1)
  await table.getByRole('button', { name: 'Volumen' }).click()
  assert.equal(await table.locator('tbody tr').first().getByText('Rosen kaufen').count(), 1)
  await find.fill('KAUFEN')
  assert.equal(await table.locator('tbody tr').count(), 1)
  await find.fill('/rosen/')
  await table.getByText('Rosen kaufen').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  assert.doesNotMatch(page.url(), /rosen|kaufen/i)
  await find.fill('keine passende Seite')
  await visible('Keine Treffer. Passe die Suche oder den Filter an.')
  await find.clear()
  await group.selectOption('lost')
  await table.getByText('Rosen im Winter').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  await group.selectOption('all')
  const detail = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/' + result.ids[0]
  await page.route(detail, (route) => route.abort('failed'), { times: 1 })
  await table.getByRole('button', { name: 'Trefferseiten für Rosen schneiden' }).click()
  await table.getByRole('button', { name: 'Erneut versuchen' }).click()
  await visible('Rosen im Garten')
  await visible('Absolute Position')
  assert.equal(await table.getByRole('link', { name: target, exact: true }).getAttribute('href'), target)
  await screens('domain-overview-keywords')
  await page.setViewportSize({ width: 375, height: 900 })
  const volume = await table.getByRole('columnheader', { name: 'Volumen' }).boundingBox()
  assert.ok(
    volume && volume.width > 70 && volume.height < 80,
    'expanded rows must keep mobile columns readable',
  )
  await page.setViewportSize({ width: 1440, height: 940 })
  await tabs.getByRole('button', { name: 'Chancen' }).click()
  await visible('Ziel Top 3')
  const byIntent = page.getByRole('combobox', { name: 'Suchabsicht', exact: true })
  await byIntent.selectOption('transactional')
  await visible('Rosen kaufen')
  assert.equal(await page.getByText('Rosen schneiden', { exact: true }).count(), 0)
  await byIntent.selectOption('all')
  await click('11–12 · 1')
  await visible('Ziel Top 10')
  await visible('Alte Rosen richtig düngen')
  assert.equal(await page.getByText('Rosen kaufen', { exact: true }).count(), 0)
  await screens('domain-overview-opportunities')
  await tabs.getByRole('button', { name: 'Seiten' }).click()
  const pages = page.getByRole('table', { name: 'Rankende Zielseiten' })
  const drill = pages.getByRole('button', { name: 'Keywords für ' + target, exact: true })
  await drill.waitFor()
  assert.equal(await pages.locator('tbody tr').count(), 2)
  await find.fill('düngen')
  assert.equal(await pages.locator('tbody tr').count(), 1)
  await find.clear()
  await drill.press('Enter')
  const children = pages.getByRole('table', { name: 'Keywords für ' + target, exact: true })
  await children.getByText('Rosen schneiden').waitFor()
  assert.equal(await children.locator('tbody tr').count(), 2)
  assert.equal(await children.getByText('Rosen kaufen').count(), 0)
  await screens('domain-overview-pages')
  await page.setViewportSize({ width: 375, height: 900 })
  const count = await pages.getByRole('columnheader', { name: 'Keywords', exact: true }).boundingBox()
  assert.ok(
    count && count.width > 70 && count.height < 80,
    'expanded pages must keep mobile columns readable',
  )
  await page.setViewportSize({ width: 1440, height: 940 })
  await drill.press('Enter')
  assert.equal(await children.count(), 0)
  await click('Dunkle Darstellung')
  await click('Sprache wechseln · EN')
  await page.getByRole('table', { name: 'Ranking pages' }).waitFor()
  await screens('domain-overview-pages-en-dark')
  assert.match(page.url(), /[?&]period=7(&|$)/)
  assert.deepEqual(actions, ['compare'])
  p.clean()
})
