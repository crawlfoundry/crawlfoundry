import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localRecords, webGrid } from '../local-fixture.ts'
import { product } from './product.ts'

async function recommendation(middle: number | null, gaps: number[] = []) {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  await using records = await localRecords(site)
  const spot = { center: { lat: 52.52, lon: 13.405 }, grid: 'ring9', radiusM: 500 } as const
  const body = webGrid('Cafe', Date.now() - 60_000, (i) => (i === 0 ? middle : 1), {
    spot,
    location: 'Berlin',
    depth: 20,
    gaps,
  })
  await records.keep({ ...body, source: 'Import' })
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  await page.locator('.lr-keywords').getByRole('button', { name: body.phrase, exact: true }).click()
  await page.locator('.lr-map .lr-pin').nth(8).waitFor()
  return await page.locator('.lr-detail .lr-next').innerText()
}

const widen = /Stark im ganzen Gebiet|größeren Umkreis/i

await test('Acht Ausfälle erlauben keine Aussage über das ganze Gebiet', async () => {
  assert.doesNotMatch(
    await recommendation(1, [1, 2, 3, 4, 5, 6, 7, 8]),
    widen,
    'Ein Treffer nur in der Mitte rechtfertigt keine Empfehlung für einen größeren Umkreis',
  )
})

await test('Bei neun ersten Plätzen passt der größere Umkreis', async () => {
  assert.match(await recommendation(1), widen, 'Bei neun ersten Plätzen passt der größere Umkreis')
})

await test('Der Hinweis zu Rang 11 nennt den betroffenen Punkt', async () => {
  const step = await recommendation(11)
  assert.match(step, /Mitte/i, 'Der Hinweis muss die Mitte als Punkt außerhalb der Top 10 nennen')
  assert.doesNotMatch(step, /Hier fehlst du/i, 'Platz 11 ist ein Treffer')
})

await test('Der Hinweis nennt die Mitte auch ohne Treffer', async () => {
  assert.match(await recommendation(null), /Mitte/i, 'Der fehlende Treffer muss die Mitte benennen')
})
