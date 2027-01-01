// A word without a place to break must not push a page or a window apart.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator, Page } from 'playwright'
import { importKeywords } from '@crawlfoundry/core'
import { createTask } from '@crawlfoundry/core/task-work'
import { featureClient, ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { keywords } from '../db/rankings-fixture.ts'
import { verifyLayout, windowFits } from './checks.ts'
import { broken, lengthen, longHost, longList, longPhrase, wideHost } from './long-names.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'
import { open, theme } from './ranking-fixture.ts'

const widths = [1440, 1024, 768, 375] as const
const shots = '.agent-work/staging/browser/long/'
const word = 'w'.repeat(60)

// The open page or window at every width, with a picture of both themes for people.
async function inside(page: Page, name: string, fullPage = true) {
  const problems: string[] = []
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, `${name} ${width}`).catch((error: Error) => problems.push(error.message))
    problems.push(...(await broken(page)).map((what) => `${width}: ${what}`))
    for (const dark of [false, true]) {
      await theme(page, dark)
      await page.screenshot({ path: `${shots}${name}-${width}${dark ? '-dark' : ''}.png`, fullPage })
    }
    await theme(page, false)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.deepEqual(problems, [], name)
}
// The cross and the button that leads on are inside the window and inside the screen.
async function reachable(page: Page, dialog: Locator, buttons: string[]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 })
    const frame = await dialog.boundingBox()
    assert.ok(frame)
    for (const name of buttons) {
      const box = await dialog.getByRole('button', { name, exact: true }).boundingBox()
      assert.ok(box, name)
      assert.ok(box.x >= frame.x && box.x + box.width <= frame.x + frame.width, `${name} ${width}`)
      assert.ok(box.y >= frame.y && box.y + box.height <= frame.y + frame.height, `${name} ${width}`)
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}
const start = () => product(undefined, undefined, undefined, { open: false })
const address = (p: Awaited<ReturnType<typeof product>>, path: string) =>
  p.site.origin + '/o/studio-nord/w/garten-example' + path

await test('the title of a task breaks inside its card', async () => {
  await using p = await start()
  const { page, site } = p
  await createTask(site.db, site.fixture.owner, site.fixture.a, {
    from: 'free',
    task: { goal: word + word, rationale: 'Die Seite ist veraltet.' },
  })
  await page.goto(address(p, '/actions/packages/1'))
  await page.locator('.ac-summary h2').waitFor()
  await inside(page, 'task')
})

await test('a long agent name keeps its column and leaves the cross in the window', async () => {
  await using p = await start()
  const { page, dialog, click } = p
  await page.goto(address(p, '/actions/setup'))
  await click('Weiter')
  await click('Agent hinzufügen')
  const last = dialog.getByRole('button', { name: 'Nächste Seite' })
  while ((await last.count()) && (await last.isEnabled())) await last.click()
  await dialog.getByRole('radio').last().check({ force: true })
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await dialog.locator('input[type=text]:visible').first().fill(word)
  await dialog.locator('textarea:visible').fill('Prüft jede Woche die Preise.')
  await dialog.getByRole('button', { name: 'Agent hinzufügen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await inside(page, 'team')
  await click(word + ' ändern')
  await dialog.waitFor()
  await reachable(page, dialog, ['Schließen', 'Übernehmen'])
  await inside(page, 'agent-window', false)
})

await test('an empty domain overview shows a long domain whole', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
  const { page, site } = p
  const host = 'q'.repeat(60) + '.' + 'r'.repeat(60) + '.de'
  const market = `site=${site.fixture.a}&kwMarket=DE&kwLanguage=de&kwDevice=desktop`
  await page.goto(`${site.origin}/#/domain?${market}&term=${host}`)
  await page.getByRole('heading', { name: 'Noch keine Marktdaten für ' + host }).waitFor()
  await inside(page, 'domain-empty')
})

await test('the filters of the rankings never scroll sideways', async () => {
  const { p } = await open()
  await using held = p
  const { page, context, dialog } = held
  await lengthen(context, { Kern: longList })
  await page.goto(address(p, '/rankings?view=keywords'))
  await page.getByRole('button', { name: 'Filter', exact: true }).first().click()
  await dialog.getByText(longList).waitFor()
  await reachable(page, dialog, ['Schließen', 'Anwenden'])
  await inside(page, 'filters', false)
})

await test('audit links and findings fit on a phone', async () => {
  await using p = await start()
  const { page, site } = p
  const owner = await featureClient(site, 'owner')
  const fill = overviewFixture(site, owner)
  for (let run = 0; run < 2; run++) await (await fill.audit(site.fixture.a))()
  await page.goto(address(p, '/audit/links'))
  await page.locator('.ax-trends .ax-series').first().waitFor()
  // No card covers its neighbour.
  await page.setViewportSize({ width: 375, height: 900 })
  const covered = await page.locator('.ax-trends .ax-series').evaluateAll(
    (cards) =>
      cards.filter((card) => {
        const { right } = card.getBoundingClientRect()
        return [...card.querySelectorAll('*')].some(
          (part) => part.getBoundingClientRect().right > right + 1,
        )
      }).length,
  )
  await inside(page, 'audit-links')
  assert.equal(covered, 0)
  await page.goto(address(p, '/audit/findings'))
  await page.locator('.audit-issue-title').first().waitFor()
  await inside(page, 'audit-findings')
})

await test('a refused price stays in its card on the page of a keyword', async () => {
  await using p = await product({ keywordRates: exampleRates() }, undefined, undefined, { open: false })
  const { page, site } = p
  const { owner, a } = site.fixture
  const saved = await importKeywords(
    site.db,
    owner,
    a,
    keywords([{ phrase: longPhrase, topic: null }], null),
  )
  await page.route(/\/keywords\/quotes/, (route) =>
    route.fulfill({
      status: 400,
      contentType: 'application/problem+json',
      json: { error: 'invalid_request', status: 400, requestId: crypto.randomUUID() },
    }),
  )
  await page.goto(address(p, '/keywords/k/' + saved.ids[0]))
  await page.locator('.kl-priced .notice').first().waitFor()
  await inside(page, 'keyword')
})

await test('the marks of an imported file stay in their card', async () => {
  await using p = await start()
  const { page, dialog } = p
  await page.goto(address(p, '/backlinks'))
  await page.getByRole('button', { name: 'Datei aus der Search Console importieren' }).first().click()
  const line = (i: number) => `https://verein-${i}.example/seite,2026-12-12`
  const rows = [
    'Verweisende Seite,Zuletzt gecrawlt',
    ...Array.from({ length: 20_000 }, (_, i) => line(i)),
  ]
  await dialog
    .locator('.bl3-drop input')
    .first()
    .setInputFiles({
      name: 'garten.example-Neueste-Links-' + 'x'.repeat(40) + '.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(rows.join('\n')),
    })
  await dialog.locator('.bl3-file').waitFor()
  await inside(page, 'import', false)
  await reachable(page, dialog, ['Schließen', 'Weiter'])
})

await test('a refused search term of a place stays short and leaves the way on', async () => {
  await using p = await start()
  const { page, dialog, click } = p
  await page.goto(address(p, '/local'))
  await click('Standort anlegen')
  await dialog.getByRole('combobox', { name: 'Ort, Postleitzahl oder Adresse' }).fill('Mettmann')
  await dialog
    .getByRole('option', { name: /^Mettmann/ })
    .first()
    .click()
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  const term = dialog.getByRole('textbox', { name: 'Suchbegriff' })
  await term.fill('x'.repeat(1900))
  await term.press('Enter')
  await dialog.getByText(/lässt sich nicht messen/).waitFor()
  await inside(page, 'place-term', false)
  await reachable(page, dialog, ['Schließen', 'Weiter'])
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 })
    await windowFits(page, 'refused term ' + width)
  }
})

await test('a duel names both sides beside its tools', async () => {
  // With prices a button with words stands in the same row.
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
  const { page, site } = p
  const owner = await featureClient(site, 'owner')
  for (const domain of [longHost, wideHost])
    await ok(
      await owner.call('competitors/pool', { domain, state: 'confirmed' }, site.fixture.a, {}, 'PUT'),
    )
  await page.goto(address(p, '/competitors/duel/garten.example/' + wideHost))
  const pair = page.locator('.page-left .ca-pair:visible')
  await pair.waitFor()
  await page
    .getByRole('button', { name: /^Marktdaten abrufen/ })
    .first()
    .waitFor()
  for (const width of [...widths, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    // The head fits itself again after every new width.
    await page.waitForTimeout(300)
    // The own name is short and stays whole. Nothing covers the word between the two.
    const room = await pair.evaluate((box) => {
      const parts = [...box.children].map((part) => part.getBoundingClientRect())
      const own = box.querySelector('.ca-domain.own')!
      const name = own.querySelector('.ca-truncate')!
      const line = [...own.children].map((part) => part.getBoundingClientRect().right)
      return {
        cut: name.scrollWidth - name.clientWidth,
        over: Math.max(...line) - parts[0]!.right,
        rival: box.querySelector('.ca-domain:not(.own) .ca-truncate')!.clientWidth,
        between: parts[1]!.top === parts[0]!.top ? parts[1]!.left - Math.max(...line) : 0,
      }
    })
    // Beside the side bar the button still says what the data costs.
    const buy = page.locator('.page-actions .btn.primary')
    const wide = await buy.evaluate((part) => part.clientWidth)
    assert.ok(width < 1024 || wide > 100, `${width} the price is gone`)
    assert.ok(
      room.cut <= 1 && room.over <= 1 && room.between >= 0 && room.rival > 90,
      `${width} ${JSON.stringify(room)}`,
    )
  }
  await inside(page, 'duel')
})
