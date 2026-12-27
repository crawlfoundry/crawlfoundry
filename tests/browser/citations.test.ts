// The page of AI citations and the file of the answers, with real rows and without a provider.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { errorRules, problemBody } from '@crawlfoundry/contracts/errors'
import { MeasuredSources } from '@crawlfoundry/contracts/visibility-measured'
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
  const list = page.locator('.kv-list')
  const detail = page.locator('.kv-detail')
  const open = (query = '') => page.goto(site.origin + '/#/ki/zitate?site=' + site.fixture.a + query)

  await open()
  // Nothing asked yet: the page says what to do, before the finished view.
  await visible('Nennen dich ChatGPT und Google?')
  await main.getByRole('textbox', { name: 'Deine Fragen' }).waitFor()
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

  // While the server still counts, the open page reads again without a click.
  let reads = 0
  await page.route('**/documents/visibility-measured-sources', async (route) => {
    const response = await route.fetch()
    if (reads++) return route.fulfill({ response })
    const data = MeasuredSources.parse(await response.json())
    return route.fulfill({ response, json: { ...data, counting: true, rows: data.rows.slice(0, 1) } })
  })
  await open()
  await list.locator('tbody tr').nth(1).waitFor()
  assert.ok(reads > 1)
  await page.unrouteAll({ behavior: 'wait' })
  // Without a competitor their links are links to others, and the page says how to change that.
  await main.getByRole('button', { name: 'Du 1', exact: true }).waitFor()
  await main.getByRole('button', { name: 'Andere 1', exact: true }).waitFor()
  assert.equal(await main.getByText(/Wettbewerber/u).count(), 0)
  await page.locator('.kv-named').getByText('50 %', { exact: true }).waitFor()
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
        response.url().includes('visibility-measured-sources') &&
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

  // The details stand beside the list, which stays open and gets its width back afterwards.
  const wide = await list.boundingBox()
  await list.getByRole('button', { name: /garten\.example/ }).click()
  await detail.getByText('Wo gibt es Rosen?').waitFor()
  await detail.getByText('1 von 2', { exact: true }).first().waitFor()
  assert.equal(await dialog.count(), 0)
  const narrow = await list.boundingBox()
  assert.ok(wide && narrow && narrow.x === wide.x && narrow.width < wide.width)
  assert.equal(
    await detail.getByRole('link', { name: 'Seite öffnen' }).getAttribute('href'),
    'https://garten.example/rosen',
  )
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'citation detail ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await detail.getByRole('button', { name: 'Einzelheiten schließen' }).click()
  await detail.waitFor({ state: 'detached' })
  assert.equal((await list.boundingBox())?.width, wide.width)

  // View and filter stand in the address, so a bookmark opens the same list.
  await main.getByRole('button', { name: 'Websites', exact: true }).click()
  await page.waitForURL((url) => url.href.includes('/ai/citations/domains'))
  await page.reload()
  await list.getByRole('button', { name: /garten\.example$/u }).waitFor()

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
  await page.locator('.kv-named').getByText('von 2 Antworten', { exact: true }).waitFor()
  // Without a competitor the overview says what an own one would show.
  await main.getByRole('button', { name: 'Wettbewerber eintragen', exact: true }).waitFor()
  await page.locator('.page-bar').getByRole('link', { name: 'Fragen', exact: true }).click()
  await list.getByRole('button', { name: 'Wo gibt es Rosen?' }).waitFor()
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

  // A website of others becomes a competitor right in its details. What stands in the way is
  // said in the same place, the own website has no such button.
  const foot = detail.locator('.kv-part-foot')
  const adopt = detail.getByRole('button', { name: 'Als Wettbewerber', exact: true })
  const look = async (name: RegExp) => {
    await open()
    await main.getByRole('button', { name: 'Websites', exact: true }).click()
    await page.waitForURL((url) => url.href.includes('/ai/citations/domains'))
    await list.getByRole('button', { name }).click()
    await detail.getByText('Wo gibt es Rosen?').waitFor()
  }
  await look(/garten\.example$/u)
  assert.equal(await foot.count(), 0)

  const module = (enabled: boolean, version: number) =>
    owner.call('settings/modules', { level: 'organization', feature: 'competition', version, enabled })
  await ok(await module(false, 0))
  await look(/lexikon\.example$/u)
  await foot.getByText('Das Modul „Wettbewerbsanalyse“ ist für diese Website ausgeschaltet.').waitFor()
  await foot.getByRole('button', { name: 'Modul ansehen' }).waitFor()
  assert.equal(await adopt.count(), 0)
  await ok(await module(true, 1))

  const pool = (domain: string, method: 'PUT' | 'DELETE') =>
    owner.call(
      'competitors/pool',
      { domain, ...(method === 'PUT' && { state: 'confirmed' }) },
      site.fixture.a,
      {},
      method,
    )
  const taken: string[] = []
  for (let i = 0; ; i++) {
    const response = await pool(`laden-${i}.example`, 'PUT')
    if (response.status === errorRules.limit_reached.status) break
    await ok(response)
    taken.push(`laden-${i}.example`)
  }
  assert.ok(taken.length)
  await look(/lexikon\.example$/u)
  await foot.getByText('Es sind schon 10 Wettbewerber eingetragen. Entferne zuerst einen.').waitFor()
  await verifyLayout(page, 'citation detail, full list')
  await foot.getByRole('button', { name: 'Wettbewerber ansehen' }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/competitors'))
  for (const domain of taken) await ok(await pool(domain, 'DELETE'))

  // Who may only read sees the same source without the button.
  const sign = async (profile: 'owner' | 'reader') => {
    const signed = await context.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile },
    })
    assert.equal(signed.status(), 200)
  }
  await sign('reader')
  await page.goto(site.origin)
  await look(/lexikon\.example$/u)
  assert.equal(await foot.count(), 0)
  await sign('owner')
  await page.goto(site.origin)

  await look(/lexikon\.example$/u)
  await adopt.waitFor()
  await verifyLayout(page, 'citation detail, takeover')
  await adopt.click()
  // One click is all: the website counts as a competitor in the details, the shares and the filter.
  await detail.getByText('lexikon.example · gehört zu: Wettbewerber').waitFor()
  await page.getByText('lexikon.example zählt jetzt als Wettbewerber.').waitFor()
  assert.equal(await dialog.count(), 0)
  assert.equal(await adopt.count(), 0)
  await main.getByRole('button', { name: 'Andere 0', exact: true }).waitFor()
  await main.getByRole('button', { name: 'Wettbewerber 1', exact: true }).click()
  await list.getByRole('button', { name: /garten\.example$/u }).waitFor({ state: 'detached' })
  await list.getByRole('button', { name: /lexikon\.example$/u }).waitFor()
  assert.equal(await list.locator('tbody tr').count(), 1)
  p.clean()
})
