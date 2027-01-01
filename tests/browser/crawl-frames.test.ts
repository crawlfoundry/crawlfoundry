import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import type { AuditCrawlLog } from '@crawlfoundry/contracts/audit-crawl-log'
import type { RenderGroup, RenderSummary } from '@crawlfoundry/contracts/evidence'
import { accessibility, verifyLayout } from './checks.ts'
import { crawlRun } from './crawl-run-fixture.ts'

const total = 142
const slug = (n: number) => (n ? '/beitrag-zur-gartenpflege-im-jahr-' + n : '/')
// Synthetic pages, each linked from the one before it. `lost` never answers.
function answer(path: string) {
  if (path === '/ohne-antwort') return { ok: false as const, reason: 'unreachable' as const }
  const n = path === '/' ? 0 : Number(path.split('-').at(-1))
  const next = [1, 2, 3, 9, 27].filter((step) => n + step < total).map((step) => slug(n + step))
  return {
    ok: true as const,
    path,
    status: n % 40 === 39 ? 500 : 200,
    redirects: 0,
    elapsed: 40 + n,
    html:
      '<html lang="de"><head>' +
      (n % 3 ? '<title>Garten ' + n + '</title>' : '') +
      '</head><body><h1>Garten ' +
      n +
      '</h1><main><p>' +
      'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(8) +
      '</p>' +
      [...next, ...(n ? [] : ['/ohne-antwort'])].map((to) => `<a href="${to}">${to}</a>`).join('') +
      '</main></body></html>',
  }
}
const group = (pages: number, more: Partial<RenderGroup> = {}): RenderGroup => ({
  pattern: '/*',
  pages,
  rendered: Math.min(3, pages),
  failed: 0,
  decision: 'html',
  reasons: [],
  ...more,
})
// 24 templates whose pages all look like /*, two of them need JavaScript.
const list = [
  ...Array.from({ length: 22 }, (_, i) => group(i < 10 ? 10 : 1)),
  group(20, { decision: 'render', rendered: 20, reasons: ['content'], example: '/preise-und-termine' }),
  group(10, { decision: 'render', rendered: 10, reasons: ['links'], example: '/galerie' }),
]
const render: RenderSummary = {
  mode: 'auto',
  state: 'complete',
  pages: total,
  rendered: 78,
  failed: 0,
  skipped: total - 78,
  groups: list.length,
  control: 4,
  controlHits: 0,
  ms: 40_000,
  list,
}

const boxes = (page: Page, frames = '.ax-frames > .ax-frame') =>
  page.locator(frames).evaluateAll((all) =>
    all.map((frame) => {
      const { x, y, width, height } = frame.getBoundingClientRect()
      return [x, y + window.scrollY, width, height].map(Math.round) as [number, number, number, number]
    }),
  )
const place = (page: Page) =>
  page.evaluate(() => ({ top: window.scrollY, height: document.documentElement.scrollHeight }))
// The first row of a list is another one than before.
const replaced = (page: Page, rows: string, old: string) =>
  page.waitForFunction(
    ([rows, old]) => document.querySelector(rows ?? '')?.textContent !== old,
    [rows, old],
  )
// The lowest place the page had while `act` ran, as a jump back would otherwise go unseen.
async function lowest(page: Page, act: () => Promise<unknown>) {
  const seen = await page.evaluateHandle(() => {
    const seen = { least: window.scrollY, on: true }
    const look = () => {
      seen.least = Math.min(seen.least, window.scrollY)
      if (seen.on) requestAnimationFrame(look)
    }
    look()
    return seen
  })
  await act()
  return seen.evaluate((seen) => {
    seen.on = false
    return seen.least
  })
}

await test('a finished crawl shows rendering and log in two frames of one height', async () => {
  await using p = await crawlRun({ page: answer, limit: 200, render })
  const { page } = p
  const answers: Extract<AuditCrawlLog, { part: 'pages' }>[] = []
  let delay = 0
  await page.route('**/audit-crawl-log?**part=pages**', async (route) => {
    const response = await route.fetch()
    answers.push((await response.json()) as (typeof answers)[number])
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    await route.fulfill({ response })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(p.run)
  const log = page.locator('.ax-frame.cr-log')
  const rendering = page.locator('.ax-frame.cr-render')
  const rows = log.locator('tbody tr')
  const paths = () => rows.locator('.audit-url').allTextContents()
  await rows.first().waitFor()

  // Side by side, equally high and with rows of one height.
  const [left, right] = await boxes(page)
  assert.ok(left && right)
  assert.equal(left[1], right[1])
  assert.equal(left[3], right[3])
  assert.ok(left[3] <= 500, String(left[3]))
  assert.ok(right[0] > left[0] + left[2])
  assert.ok(Math.abs(left[2] - right[2]) <= 1)
  const heights = await page
    .locator('.ax-frames tbody tr')
    .evaluateAll((all) => [...new Set(all.map((row) => Math.round(row.getBoundingClientRect().height)))])
  assert.ok(
    Math.max(...heights) - Math.min(...heights) <= 1 && Math.max(...heights) <= 36,
    String(heights),
  )

  // The server sends the twenty rows that are shown.
  assert.equal(await rows.count(), 20)
  assert.equal(answers.at(-1)?.rows.length, 20)
  assert.equal(answers.at(-1)?.total, total)

  // What needs JavaScript comes first with a page of its template, the rest is one line.
  const found = await rendering.locator('tbody tr').allInnerTexts()
  assert.equal(found.length, 3, found.join('\n'))
  assert.match(found[0] ?? '', /Braucht JavaScript[^]*\/preise-und-termine[^]*20/)
  assert.match(found[1] ?? '', /Braucht JavaScript[^]*\/galerie[^]*10/)
  assert.match(found[2] ?? '', /HTML genügt[^]*22 Vorlagen[^]*112/)
  assert.doesNotMatch(found.join(' '), /\/\*/)

  // The next rows arrive late. Nothing gives way meanwhile, the page stays, the frame starts anew.
  delay = 400
  const inside = log.locator('.ax-frame-rows')
  const next = log.getByRole('button', { name: 'Nächste Seite', exact: true })
  const back = log.getByRole('button', { name: 'Vorherige Seite', exact: true })
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const before = await place(page)
  const kept = await boxes(page)
  assert.ok(before.top > 0)
  const seen = [await paths()]
  const turn = async (button: typeof next, at: number) => {
    await inside.evaluate((box) => box.scrollTo(0, box.scrollHeight))
    const old = (await paths())[0] ?? ''
    const least = await lowest(page, async () => {
      await button.click()
      await log.getByText(at + ' / 8', { exact: true }).waitFor()
      assert.ok((await rows.count()) > 0, 'the rows stay while the next ones load')
      await replaced(page, '.cr-log tbody .audit-url', old)
    })
    assert.equal(least, before.top, 'the page never moves up')
    assert.deepEqual(await place(page), before, 'page ' + at)
    assert.deepEqual(await boxes(page), kept, 'page ' + at)
    assert.equal(await inside.evaluate((box) => box.scrollTop), 0)
  }
  for (let at = 2; at <= 8; at++) {
    await turn(next, at)
    seen.push(await paths())
  }
  assert.deepEqual(
    seen.map((part) => part.length),
    [20, 20, 20, 20, 20, 20, 20, 2],
  )
  const oldest = seen.flat()
  assert.equal(new Set(oldest).size, total)
  assert.ok(await next.isDisabled())
  await turn(back, 7)
  assert.deepEqual(await paths(), seen[6])

  // Another order starts with its first page and holds while paging.
  const asked = answers.length
  await log.getByRole('columnheader', { name: 'Zeit' }).getByRole('button').click()
  await log.getByText('1 / 8', { exact: true }).waitFor()
  await replaced(page, '.cr-log tbody .audit-url', oldest[120] ?? '')
  assert.deepEqual(await paths(), oldest.toReversed().slice(0, 20))
  await turn(next, 2)
  assert.deepEqual(await paths(), oldest.toReversed().slice(20, 40))
  assert.ok(answers.slice(asked).every((part) => part.rows.length === 20))
  assert.deepEqual(await place(page), before)

  // The page without an answer stands in the same frame.
  await log.getByRole('button', { name: /Nicht erreichbar/ }).click()
  assert.equal(await rows.count(), 1)
  assert.match(await rows.first().innerText(), /\/ohne-antwort/)
  assert.deepEqual(await boxes(page), kept)
  assert.deepEqual(await place(page), before)
  await log.getByRole('button', { name: /Geprüft/ }).click()
  await rows.nth(19).waitFor()
  await verifyLayout(page, 'crawl run')
  await accessibility(page, '.ax-frames')
  await page.screenshot({ path: '.agent-work/staging/browser/lauf-1440.png', fullPage: true })

  // Narrow screens stack the frames, both still equally high.
  await page.setViewportSize({ width: 390, height: 844 })
  const [first, second] = await boxes(page)
  assert.ok(first && second)
  assert.equal(first[0], second[0])
  assert.equal(first[3], second[3])
  assert.ok(second[1] > first[1] + first[3])
  await verifyLayout(page, 'crawl run on a phone')
  await page.screenshot({ path: '.agent-work/staging/browser/lauf-390.png', fullPage: true })

  // A crawl that rendered nothing says so in a frame of the same height.
  await p.admin.query('UPDATE data.audit SET render=$2 WHERE id=$1', [
    p.auditId,
    JSON.stringify({ ...render, pages: 0, rendered: 0, skipped: 0, groups: 0, control: 0, list: [] }),
  ])
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('about:blank')
  await page.goto(p.run)
  await rendering.getByText('Keine HTML-Seiten zum Rendern.').waitFor()
  await rows.first().waitFor()
  assert.deepEqual(
    (await boxes(page)).map((box) => box[3]),
    [left[3], left[3]],
  )
  await page.screenshot({ path: '.agent-work/staging/browser/lauf-leer-1440.png', fullPage: true })
})

await test('the affected pages of a finding keep the place while the next ones load', async () => {
  await using p = await crawlRun({ page: answer, limit: 200 })
  const { page } = p
  // Slow rows and slow titles show every height the page has on the way.
  await page.route(/\/findings\?.*cursor=|part=titles/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    await route.continue()
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(p.audit + '&ansicht=findings&rule=title_missing')
  const rows = page.locator('.audit-affected tbody tr')
  await rows.nth(19).waitFor()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const { top } = await place(page)
  assert.ok(top > 300, String(top))
  const old = await rows.locator('.audit-url').first().innerText()
  const least = await lowest(page, async () => {
    await page
      .locator('.audit-affected .audit-pagination')
      .getByRole('button', { name: 'Weiter' })
      .click()
    await replaced(page, '.audit-affected tbody .audit-url', old)
  })
  assert.equal(least, top)
  assert.equal((await place(page)).top, top)
})

await test('a running crawl keeps the height of its lists while requests come and go', async () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let requests = 0
  await using p = await crawlRun({
    page: async (path) => {
      if (++requests > 60) await held
      return answer(path)
    },
    limit: 200,
    during: async (page, run) => {
      try {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(run)
        const recent = page.locator('.cr-live .ax-frame.cr-log tbody tr')
        await recent.nth(9).waitFor()
        await page.locator('.cr-live .cr-active tbody tr').first().waitFor()
        const panels = '.cr-live .cr-flow, .cr-live .ax-frame'
        const before = await boxes(page, panels)
        const [flow, active, checked] = before
        assert.ok(flow && active && checked)
        // The open requests end on the line of the chart beside them.
        assert.deepEqual([active[1], active[3]], [flow[1], flow[3]])
        assert.ok(checked[3] <= 500, String(checked[3]))
        await verifyLayout(page, 'running crawl')
        await page.screenshot({
          path: '.agent-work/staging/browser/lauf-aktiv-1440.png',
          fullPage: true,
        })
        // The view asks again every two seconds.
        await page.waitForResponse((answer) => answer.url().includes('part=live'))
        assert.deepEqual(await boxes(page, panels), before)
      } finally {
        release()
      }
    },
  })
  await p.page.locator('.cr-run .ax-frame.cr-log').waitFor({ timeout: 20_000 })
})
