// The page of AI citations and the file of the answers, with real rows and without a provider.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { errorRules, problemBody } from '@crawlfoundry/contracts/errors'
import { VisibilityCitations } from '@crawlfoundry/contracts/visibility-citations'
import { countAnswers } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { catchPrint, shoot, shots, tools } from './export-pages.ts'
import { product } from './product.ts'

await test('citations lead from the shares to a page, its questions and the file', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, visible, context } = p
  await mkdir(shots, { recursive: true })
  await context.addInitScript(catchPrint)
  const owner = await featureClient(site, 'owner')
  const save = async (title: string, body: unknown) => {
    const id = randomUUID()
    await ok(await owner.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  const main = page.getByRole('main')
  const list = page.locator('.zt-table')
  const open = (query = '') => page.goto(site.origin + '/#/ki/zitate?site=' + site.fixture.a + query)

  await open()
  await visible('Welche Seiten zitiert die KI?')
  await verifyLayout(page, 'citations empty')

  const prompt = await save('Rosen', {
    kind: 'prompt',
    text: 'Wo gibt es Rosen?',
    market: 'DE',
    language: 'de',
    brand: 'Garten',
    tracked: true,
  })
  const answer = {
    kind: 'answer',
    prompt,
    model: 'Alpha',
    observedAt: Date.now() - 86_400_000,
    response: 'Garten verkauft Rosen.',
    citations: ['https://garten.example/rosen', 'https://lexikon.example/rosen'],
    sources: ['https://gelesen.example/'],
    followUps: [],
  }
  await save('Alpha', answer)
  await save('Beta', {
    ...answer,
    model: 'Beta',
    response: 'Kein Treffer.',
    citations: ['https://lexikon.example/rosen'],
  })
  await countAnswers(site.db, new AbortController().signal)

  // While the server still counts, the open page reads again without a new revision of the website.
  let reads = 0
  await page.route('**/documents/visibility-citations', async (route) => {
    const response = await route.fetch()
    if (reads++) return route.fulfill({ response })
    const data = VisibilityCitations.parse(await response.json())
    return route.fulfill({ response, json: { ...data, counting: true, rows: data.rows.slice(0, 1) } })
  })
  await open()
  await list.locator('tbody tr').nth(1).waitFor()
  assert.ok(reads > 1)
  await page.unrouteAll({ behavior: 'wait' })
  // Without a competitor their links are links to others, and the page says how to change that.
  await visible('Noch kein Wettbewerber eingetragen')
  assert.equal(await main.getByText('zitieren Wettbewerber', { exact: true }).count(), 0)
  assert.match(await list.locator('tbody tr').first().innerText(), /lexikon\.example[\s\S]*100\s%/)
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'citations ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })

  // Typing goes on while the list loads: the field keeps its text and the cursor.
  const find = main.getByRole('searchbox', { name: 'Adresse suchen' })
  const typed = (text: string) =>
    page.waitForResponse(
      (response) =>
        response.url().includes('citations') &&
        (response.request().postData() ?? '').includes(`"text":"${text}"`),
    )
  await find.click()
  const early = typed('lexi')
  await page.keyboard.type('lexi')
  await early
  const late = typed('lexikon')
  await page.keyboard.type('kon')
  await late
  assert.equal(await find.inputValue(), 'lexikon')
  assert.equal(await find.evaluate((field) => field === document.activeElement), true)
  await find.fill('')
  await list.locator('tbody tr').nth(1).waitFor()

  await list.getByRole('button', { name: /garten\.example/ }).click()
  await dialog.getByText('Wo gibt es Rosen?').or(dialog.getByText('Der Fragetext wurde')).waitFor()
  await dialog.getByText('1 von 2 Antworten').waitFor()
  assert.equal(
    await dialog.getByRole('link', { name: 'Seite öffnen' }).getAttribute('href'),
    'https://garten.example/rosen',
  )
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // View and filter stand in the address, so a bookmark opens the same list.
  await main
    .getByRole('button', { name: /^Domains/ })
    .or(main.getByRole('tab', { name: /^Domains/ }))
    .click()
  await page.waitForURL((url) => url.href.includes('/ai/citations/domains'))
  await page.reload()
  await list.getByRole('button', { name: 'garten.example', exact: true }).waitFor()

  await open()
  await list.locator('tbody tr').nth(1).waitFor()
  const e = tools(page)
  await e.start()
  await shoot(page, 'zitate-dialog', [1440, 375])
  const file = await e.csv()
  assert.match(file.name, /ai-cited-pages/)
  assert.equal(file.lines.length, 3)
  // The server has checked the answers itself.
  assert.equal(e.checks.length, 0)
  await e.print('Kunden-PDF', 'zitate-kunde')

  await page.goto(site.origin + '/#/ki/tracking?site=' + site.fixture.a)
  await main.getByText('1 von 2 Antworten', { exact: true }).first().waitFor()
  // More answers than a file holds lock that choice only. The page stays available.
  const address = '**/visibility-answer-export'
  await page.route(address, async (route) => {
    const asked = route.request().postDataJSON() as { prompts?: string[] }
    if (asked.prompts) return route.continue()
    const response = await route.fetch({ postData: '{}' })
    const json = problemBody('limit_reached', randomUUID())
    return route.fulfill({ response, status: errorRules.limit_reached.status, json })
  })
  await e.start()
  await dialog.getByText(/mehr als 50\.000 Zeilen/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /^Alle/ }).first().isDisabled(), true)
  assert.ok((await e.csv()).lines.some((line) => line.includes('Garten verkauft Rosen.')))
  await page.unroute(address)

  await e.start()
  const answers = await e.csv()
  assert.match(answers.name, /ai-answers/)
  assert.ok(answers.lines.some((line) => line.includes('Garten verkauft Rosen.')))
  assert.ok(e.checks.some((check) => check.kind === 'visibility'))
  p.clean()
})
