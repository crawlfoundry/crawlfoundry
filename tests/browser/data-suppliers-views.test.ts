// Domain overview, backlinks and research with values of two suppliers: who measured what, the choice
// between them and what further values cost. With one supplier nothing changes.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import dns from 'node:dns/promises'
import https, { type RequestOptions } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { discoveryRunner } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { DomainData } from '@crawlfoundry/contracts/data-suppliers'
import { LinkData } from '@crawlfoundry/contracts/link-report'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { priceReply } from '../dataforseo-rates.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { rankedKeyword, rivalDomain, seRankingKey, seRankingStub } from '../seranking.ts'
import { folder } from './agents.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { discovery } from './keyword-discovery-fixture.ts'
import { profileDocs, seedProfiles, type Profile } from './domain-view-seed.ts'
import { product } from './product.ts'

// No name is looked up and no connection opens here. Only the free price question gets an answer.
const prices = 'GET api.dataforseo.com/v3/appendix/user_data'
const asked: string[] = []
dns.lookup = (() => Promise.resolve([{ address: '9.9.9.9', family: 4 }])) as never
https.request = ((options: RequestOptions, done: (response: Readable) => void) => {
  const target = `${String(options.method)} ${String(options.servername)}${String(options.path)}`
  asked.push(target)
  const request = new EventEmitter()
  const end = () => {
    if (target === prices)
      done(Object.assign(Readable.from([Buffer.from(priceReply())]), { statusCode: 200, headers: {} }))
    else request.emit('error', new Error('no network in this test'))
  }
  return Object.assign(request, { end: () => setImmediate(end) })
}) as never
syncBuiltinESMExports()

const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
const overview = (domain: string): Profile => ({
  ...{
    domain,
    scale: 1,
    seed: 56,
    opened: ['domainOverview'],
    rivals: rivals.filter((r) => r !== domain),
  },
  ages: { ranked: 1, totals: 1, history: 0, rivals: 1, linkTotals: 1 },
})

// The second supplier sees most of the same keywords with figures of its own.
function secondAnswers(domain: string) {
  const stub = seRankingStub()
  const ranked = profileDocs(overview(domain)).find((doc) => doc.kind === 'domainSnapshot')
  const { rows } = ranked!.body as {
    rows: { phrase: string; traffic: number; organic: [{ position: number; url: string }] }[]
  }
  const seen = rows.filter((_, i) => i % 6 !== 0)
  const traffic = seen.reduce((sum, row) => sum + Math.round(row.traffic * 0.8), 0)
  const organic = { keywords_count: seen.length, traffic_sum: traffic, price_sum: 33 }
  const now = new Date()
  const dayBefore = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const answers: Record<string, (url: URL) => object> = {
    '/v1/backlinks/history/count': () => ({
      new_lost_backlinks_count: Array.from({ length: 28 }, (_, i) => ({
        ...{ date: dayBefore(28 - i), new: 3 + (i % 5), lost: i % 3 },
      })),
    }),
    '/v1/domain/overview/db': () => ({ organic, adv: { keywords_count: 2, traffic_sum: 12 } }),
    '/v1/domain/keywords': () =>
      seen.map((row, i) => ({
        ...rankedKeyword,
        ...{ keyword: row.phrase, position: row.organic[0].position, url: row.organic[0].url },
        ...{ block_position: row.organic[0].position, prev_pos: row.organic[0].position + (i % 3) },
        ...{ volume: 400 + i * 10, difficulty: 20 + (i % 50) },
        traffic: Math.round(row.traffic * 0.8),
      })),
    '/v1/domain/competitors': () =>
      rivals.slice(0, 2).map((name, i) => ({ ...rivalDomain, domain: name, common_keywords: 40 - i })),
    '/v1/domain/overview/history': () =>
      Array.from({ length: 18 }, (_, i) => {
        const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))
        const part = 1 - i * 0.03
        return {
          ...{ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, price_sum: 1 },
          keywords_count: Math.round(seen.length * part),
          traffic_sum: Math.round(traffic * part),
        }
      }),
  }
  const send = async (request: ProviderRequest) => {
    const answer = answers[new URL(request.url).pathname]
    const reply = await stub.send(request)
    return answer ? JSON.stringify(answer(new URL(request.url))) : reply
  }
  return { stub, send }
}

async function world(resources: AsyncDisposableStack) {
  const rates = exampleRates({ channel: 'selfhost', eurPerUsd: '0.9' })
  const second: { send?: ReturnType<typeof secondAnswers>['send'] } = {}
  const p = resources.use(
    await product({ keywordRates: rates }, undefined, undefined, {
      marketPurchases: true,
      discovery: { send: { seranking: (request) => second.send!(request) } },
    }),
  )
  const { site, page } = p
  const t = resources.use(await orderFixture(rates, site))
  await t.db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  const { own } = await backlinkWorkspace(p)
  const { stub, send } = secondAnswers(own.domain)
  second.send = send
  const worker = await t.worker()
  // Carries out what the page ordered, with answers that never left this machine.
  const deliver = async (state = 'completed') => {
    const { rows } = await t.db.query<Record<string, unknown>>(
      `SELECT settings,grant_id AS "grantId",version FROM app.provider_setting WHERE kind='seranking'`,
    )
    const account = { ...rows[0], apiKey: seRankingKey }
    const runner = discoveryRunner(worker, {
      profile: () => ({ seranking: account }) as never,
      autocomplete: () => undefined,
      meter: installationMeter(worker),
      supplier: () => undefined,
      receiptDelays: [],
      send: { seranking: send },
    })
    const { rows: tasks } = await t.db.query<{ id: string }>(
      `SELECT id FROM data.discovery_task WHERE kind LIKE 'supplier_%' AND accepted_at IS NOT NULL
       ORDER BY accepted_at DESC LIMIT 1`,
    )
    const id = tasks[0]?.id
    assert.ok(id)
    // The worker of the installation starts at its own time and may be faster. It uses the same answers.
    await runner.step(id)
    for (;;) {
      const { rows: done } = await t.db.query<{ state: string; task: object }>(
        'SELECT state,to_jsonb(t) AS task FROM data.discovery_task t WHERE id=$1',
        [id],
      )
      if (done[0] && ['queued', 'running'].includes(done[0].state)) await page.waitForTimeout(100)
      else return assert.equal(done[0]?.state, state, JSON.stringify(done[0]?.task))
    }
  }
  const connect = async () => {
    const main = page.getByRole('main')
    const dialog = page.getByRole('dialog')
    await page.goto(site.origin + '/admin/providers')
    await main.getByRole('row').filter({ hasText: 'DataForSEO' }).getByRole('button').first().click()
    await dialog.getByLabel('API-Login').fill('betrieb@garten.example')
    await dialog.getByLabel('API-Passwort').fill('nur-fuer-den-test')
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await dialog.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    await page.keyboard.press('Escape')
    await main.locator('details.ad-more > summary').click()
    await main.getByRole('listitem').filter({ hasText: 'SE Ranking' }).getByRole('button').click()
    await dialog.getByLabel('API-Schlüssel').fill(seRankingKey)
    await dialog.getByRole('button', { name: /Speichern|Verbinden/ }).click()
    await dialog.getByText('Verbindung funktioniert').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  // The free check would leave the machine, so the test answers it.
  await page.route('**/api/v1/operator/providers/test', async (route) => {
    const { 'x-crawl-session': session = '' } = route.request().headers()
    const reply = await page.request.get(site.origin + '/api/v1/operator/providers', {
      headers: { 'X-Crawl-Session': session },
    })
    const view = (await reply.json()) as { items: { kind: string }[] }
    const items = view.items.map((item) =>
      item.kind === 'seranking' ? { ...item, testOutcome: 'ok', testedAt: Date.now() } : item,
    )
    await route.fulfill({
      response: reply,
      json: { outcome: 'ok', settings: { ...view, items } },
    })
  })
  return { ...p, site, page, own, ws: site.fixture.a, db: t.db, stub, deliver, connect }
}

async function shots(page: Page, name: string, selector?: string) {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, name + ' ' + String(width))
    await page.screenshot({
      path: `${folder}paket6-${name}-${String(width)}.png`,
      fullPage: !selector,
    })
  }
  await accessibility(page, selector)
  await page.setViewportSize({ width: 1440, height: 940 })
}
// A tile keeps its label and its values inside its own frame.
const inside = (page: Page, tile: string, parts: string) =>
  page.locator(tile).evaluateAll(
    (tiles, inner) =>
      tiles.every((frame) => {
        const box = frame.getBoundingClientRect()
        return [...frame.querySelectorAll(inner)].every((part) => {
          const { left, right, top, bottom } = part.getBoundingClientRect()
          return left >= box.left && right <= box.right + 1 && top >= box.top && bottom <= box.bottom + 1
        })
      }),
    parts,
  )
const top = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!

await test('one source, a comparison bought once and the choice between both', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const w = await world(resources)
  const { page, site, own, ws, stub, deliver } = w
  const main = page.getByRole('main')
  const broken: string[] = []
  page.on('console', (message) => {
    if (message.text().includes('Error:')) broken.push(message.text())
  })
  const dialog = page.getByRole('dialog')
  const tip = page.getByRole('tooltip')
  await seedProfiles(site.urls.migrate, ws, [overview(own.domain)])
  const linked = 'blumenhaus.example'
  await seedBacklinks(site.urls.migrate, ws, linked, rivals)
  const domainPage = `${site.origin}/#/domain?site=${ws}&kwMarket=DE&kwLanguage=de&zeit=480`
  const linkPage = `${site.origin}/#/backlinks?site=${ws}&blDomain=${linked}`
  const compare = main.getByRole('button', { name: 'Zum Vergleich weitere Werte holen' })
  const choose = (name: string) => main.getByRole('button', { name, exact: true }).first().click()

  await suite.test('with one supplier only the tip of a value names it', async () => {
    for (const address of [domainPage, linkPage]) {
      await page.goto(address)
      await main
        .getByText(/Leistung|Linkstärke/)
        .first()
        .waitFor()
      await main.locator('[aria-description*="DataForSEO, "]').first().waitFor()
      assert.equal(await main.locator('.src-v.marked').count(), 0)
      assert.equal(await compare.count(), 0)
      assert.equal(await main.getByText(/SE Ranking|DataForSEO/).count(), 0)
    }
  })

  await suite.test('every kind of data can come from either supplier first', async () => {
    await w.connect()
    for (const kind of ['Keyword-Kennzahlen', 'Keyword-Ideen', 'Domaindaten', 'Backlinks'])
      await main.getByRole('button', { name: kind + ': SE Ranking zuerst' }).waitFor()
    await shots(page, 'admin-tabelle')
    await main.getByRole('button', { name: 'Backlinks: SE Ranking zuerst' }).focus()
    await page.keyboard.press('Enter')
    await main.getByRole('button', { name: 'Backlinks: DataForSEO zuerst' }).click()
    await page.getByText('Backlinks kommen ab jetzt zuerst von DataForSEO.').waitFor()
  })

  // Only a hosted installation lets every website decide, so the browser is told that it is one.
  await suite.test('a website decides for itself where the installation is hosted', async () => {
    const answer = '**/api/v1/capabilities'
    await page.route(answer, async (route) => {
      const response = await route.fetch()
      const capabilities = (await response.json()) as object
      await route.fulfill({ response, json: { ...capabilities, hosted: true } })
    })
    await page.goto(`${site.origin}/#/einstellungen?s=connections&site=${ws}`)
    await page.reload()
    for (const kind of ['Keyword-Kennzahlen', 'Keyword-Ideen', 'Domaindaten', 'Backlinks'])
      await main.getByRole('button', { name: kind + ': SE Ranking zuerst' }).waitFor()
    await shots(page, 'website-tabelle')
    await main.getByRole('button', { name: 'Domaindaten: SE Ranking zuerst' }).click()
    await main.getByRole('button', { name: 'Domaindaten: DataForSEO zuerst' }).click()
    await main.getByRole('button', { name: 'Domaindaten: SE Ranking zuerst' }).waitFor()
    await page.unroute(answer)
  })

  await suite.test('the domain overview offers further values at one maximum', async () => {
    await page.goto(domainPage)
    await compare.waitFor()
    await main.locator('.kl-price:not(.pending)').first().waitFor()
    await shots(page, 'domain-einer')
    await main.locator('.dv-kpi').first().hover()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO'])
    await page.mouse.move(0, 0)
    await compare.click()
    await dialog.getByText('Heute im Tageslimit übrig').waitFor()
    await dialog.getByText(/^Bleibt erhalten · Werte vom/).waitFor()
    assert.equal(await dialog.getByText(/SE Ranking|DataForSEO/).count(), 0)
    await shots(page, 'domain-vorschau', 'dialog[open]')
    await dialog.getByRole('button', { name: /^Holen für höchstens/ }).click()
    await dialog.waitFor({ state: 'hidden' })
    await main.getByRole('button', { name: 'Wird geholt' }).waitFor()
    await deliver()
    assert.equal(stub.paid().length, 4)
    await main.getByRole('button', { name: 'Beide', exact: true }).waitFor()
  })

  await suite.test('on a phone the choice moves nothing either', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    const place = () => Promise.all(['.dv-kpis', '.dv-fig'].map((part) => top(page, part)))
    await choose('DataForSEO')
    // The head measures its tabs once more after the width changed.
    await page.waitForTimeout(500)
    const before = await place()
    for (const view of ['SE Ranking', 'Beide', 'DataForSEO']) {
      await choose(view)
      await page.waitForTimeout(300)
      assert.deepEqual(await place(), before, view)
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  })

  await suite.test('the choice changes the values, never the page', async () => {
    const place = () => Promise.all(['.dv-domain', '.dv-kpis', '.dv-fig'].map((part) => top(page, part)))
    await main.locator('.dv-kpi-second').first().waitFor()
    await page.waitForLoadState('networkidle')
    const before = await place()
    await shots(page, 'domain-dataforseo')
    await choose('Beide')
    await main.locator('.dv-line.dashed').first().waitFor()
    assert.deepEqual(await place(), before)
    assert.ok(await inside(page, '.dv-kpi', '.dv-kpi-label, .dv-kpi-value, .dv-kpi-second, svg'))
    await main.getByText(/^Werte vom .* und vom /).waitFor()
    await shots(page, 'domain-beide')
    const tile = main.locator('.dv-kpi').first()
    await tile.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await tip.waitFor()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO', 'SE Ranking'])
    await page.screenshot({ path: folder + 'paket6-domain-tooltip-1440.png' })
    await page.keyboard.press('Escape')
    await choose('SE Ranking')
    await main.getByText(/^Werte vom [^u]*$/).waitFor()
    assert.deepEqual(await place(), before)
    await shots(page, 'domain-seranking')
    // What it does not measure itself names the first one.
    await main.getByRole('heading', { name: 'Suchintention' }).locator('.src-v').hover()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO'])
    await page.mouse.move(0, 0)
  })

  await suite.test('every list carries its own day', async () => {
    const day = 86400000
    const older = '**/api/v1/workspaces/*/domains/data?*'
    await page.route(older, async (route) => {
      const response = await route.fetch()
      const data = DomainData.parse(await response.json())
      data.keywords!.observedAt -= 10 * day
      data.competitors!.observedAt -= 20 * day
      await route.fulfill({ response, json: data })
    })
    await page.reload()
    await choose('SE Ranking')
    const dated = async (card: string) => {
      await main.locator('section.dv-card', { hasText: card }).locator('td .src-v').first().hover()
      return tip.locator('dd.sub').last().textContent()
    }
    const text = (days: number) =>
      new Intl.DateTimeFormat('de', { dateStyle: 'medium' }).format(Date.now() - days * day)
    assert.equal(await dated('Top-Keywords'), text(10))
    assert.equal(await dated('Wettbewerber'), text(20))
    await page.mouse.move(0, 0)
    await page.unroute(older)
  })

  await suite.test('backlinks: links, domains, anchors and the course of both', async () => {
    await page.goto(linkPage)
    await compare.waitFor()
    await main.locator('.kl-price:not(.pending)').first().waitFor()
    await shots(page, 'links-einer')
    await compare.click()
    await dialog.getByLabel('Zeilen je Liste').waitFor()
    await dialog.getByText('Heute im Tageslimit übrig').waitFor()
    await shots(page, 'links-vorschau', 'dialog[open]')
    // The purchase is done before the page hears of it, so it never sees it running.
    const orders = '**/api/v1/workspaces/*/links/orders/data'
    await page.route(orders, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const response = await route.fetch()
      await deliver()
      await route.fulfill({ response })
    })
    await dialog.getByRole('button', { name: /^Holen für höchstens/ }).click()
    await dialog.waitFor({ state: 'hidden' })
    await main.getByRole('button', { name: 'Beide', exact: true }).waitFor()
    const place = () =>
      Promise.all(['.page-actions', '.bl2-cells', '.bl2-chart'].map((part) => top(page, part)))
    const before = await place()
    await choose('Beide')
    await main
      .locator('.bl2-cell-second')
      .getByText(/68, andere Skala/)
      .waitFor()
    await page.unroute(orders)
    assert.deepEqual(await place(), before)
    // The tile and its comparison speak of the same figure.
    const strength = main.locator('.bl2-cell').nth(2)
    const authority = await strength.locator('.bl2-cell-value').textContent()
    await strength.hover()
    assert.equal(await tip.locator('dd').first().textContent(), authority)
    await page.mouse.move(0, 0)
    assert.ok(await inside(page, '.bl2-cell', '.bl2-cell-label, .bl2-cell-value, .bl2-cell-second'))
    await shots(page, 'links-beide')
    await choose('SE Ranking')
    await main.locator('.bl2-cell-value').getByText('12.000').waitFor()
    // The strength, the course and the count of new links follow the choice as well.
    assert.equal(await main.locator('.bl2-cell-value').nth(2).textContent(), '68')
    await main
      .locator('.bl2-cell-foot')
      .getByText(/^Links · \d+ Tage$/)
      .waitFor()
    assert.equal(await main.locator('.bl2-cell:not(:disabled)').count(), 1)
    // A tile without a course cannot be chosen, its source is still within reach of the keyboard.
    await main.getByRole('button', { name: 'Exportieren' }).focus()
    await page.keyboard.press('Tab')
    await tip.waitFor()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO', 'SE Ranking'])
    await page.keyboard.press('Escape')
    // What only the first supplier has says so.
    await main.getByRole('heading', { name: 'Neu und verloren' }).locator('.src-v').hover()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['DataForSEO'])
    await page.mouse.move(0, 0)
    assert.deepEqual(await place(), before)
    await shots(page, 'links-seranking')
    for (const [table, text] of [
      ['links', 'Garden links'],
      ['domains', 'ref.example'],
      ['anchors', 'Shop'],
    ] as const) {
      await page.goto(linkPage + '&blTable=' + table)
      await choose('SE Ranking')
      await main.getByRole('table').getByText(text).first().waitFor()
      await shots(page, 'liste-' + table)
      await choose('Beide')
      await main.getByRole('table').first().waitFor()
    }
    await shots(page, 'liste-beide')
  })

  await suite.test('without its list or its course the second supplier claims nothing', async () => {
    const bare = '**/api/v1/workspaces/*/links/data?*'
    await page.route(bare, async (route) => {
      const response = await route.fetch()
      const data = LinkData.parse(await response.json())
      await route.fulfill({
        response,
        json: { ...data, domains: null, history: { ...data.history, total: 0, rows: [] } },
      })
    })
    await page.goto(linkPage)
    await page.reload()
    await choose('SE Ranking')
    await main.locator('.bl2-cell-value').getByText('12.000').waitFor()
    await main.locator('.bl2-chart-empty').waitFor()
    await main.locator('.bl2-cell').nth(3).hover()
    await page.waitForTimeout(200)
    assert.equal(await tip.count(), 0)
    const stored = page.waitForResponse(bare)
    await page.goto(linkPage + '&blTable=domains')
    await page.reload()
    await stored
    // The list at hand stays, without a choice that would lead to an empty one.
    await main.getByRole('table').first().locator('tbody td .src-v').first().waitFor()
    assert.equal(await main.getByRole('button', { name: 'SE Ranking', exact: true }).count(), 0)
    await page.unroute(bare)
  })

  await suite.test('research names who measured a figure and what is bought', async () => {
    const release = await page.locator('meta[name=cf-release]').getAttribute('content')
    const fake = discovery(ws, release!)
    // The second supplier measured every other keyword and leads for ideas in the offer.
    const patch = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(patch)
      if (!value || typeof value !== 'object') return value
      const entry = Object.fromEntries(Object.entries(value).map(([name, part]) => [name, patch(part)]))
      if (entry.kind === 'related' && 'purchased' in entry)
        // Above the amount that is bought without a dialog.
        return { ...entry, supplier: 'seranking', maximumCents: 37 }
      if (!entry.metrics || /[02468]$/.test(String(entry.key))) return entry
      return { ...entry, metrics: { ...entry.metrics, supplier: 'seranking' } }
    }
    const answer = '**/api/v1/workspaces/*/keyword-discovery/**'
    await page.route(answer, (route) =>
      fake.handle(
        Object.assign(Object.create(route) as typeof route, {
          request: () => route.request(),
          fulfill: (reply: Parameters<typeof route.fulfill>[0]) =>
            route.fulfill({
              ...reply,
              ...(typeof reply?.body === 'string' &&
                reply.body.startsWith('{') && { body: JSON.stringify(patch(JSON.parse(reply.body))) }),
              ...(!!reply?.json && { json: patch(reply.json) }),
            }),
        }),
      ),
    )
    const overviewPage = await page
      .getByRole('navigation', { name: 'Navigation' })
      .first()
      .getByRole('link', { name: 'Übersicht', exact: true })
      .getAttribute('href')
    await page.goto(site.origin + overviewPage! + '/keywords/r/7')
    const table = main.locator('.kd-table table').first()
    const marked = table.locator('.src-v.marked')
    await marked.first().waitFor()
    assert.ok((await table.locator('.src-v:not(.marked)').count()) > 0)
    await marked.first().hover()
    assert.deepEqual(await tip.locator('dt').allTextContents(), ['SE Ranking'])
    await page.mouse.move(0, 0)
    await shots(page, 'recherche')
    await main.locator('button.kd-card').filter({ hasText: 'Verwandte' }).click()
    await dialog.getByText(/ähnliche Keywords und Fragen/).waitFor()
    assert.equal(await dialog.getByText(/SE Ranking|DataForSEO/).count(), 0)
    await shots(page, 'recherche-kauf', 'dialog[open]')
    await page.keyboard.press('Escape')
    await page.unroute(answer)
  })

  await suite.test('English and the other scheme', async () => {
    await page.goto(domainPage)
    await page.getByRole('button', { name: 'Sprache wechseln · EN' }).click()
    await page.getByRole('button', { name: 'Dark theme' }).click()
    await choose('Both')
    await main.getByText(/^Values from .* and /).waitFor()
    await shots(page, 'domain-beide-en-dunkel')
    await page.goto(linkPage)
    await choose('Both')
    await main
      .getByText(/other scale/)
      .first()
      .waitFor()
    await shots(page, 'links-beide-en-dunkel')
  })

  await suite.test('a purchase without an answer says why and leaves the page as it was', async () => {
    const other = rivals[0]!
    await seedProfiles(site.urls.migrate, ws, [overview(other)])
    await page.goto(domainPage + '&term=' + other)
    const again = main.getByRole('button', { name: 'Get further values to compare' })
    await again.click()
    stub.next = 402
    await dialog.getByRole('button', { name: /^Get for at most/ }).click()
    await dialog.waitFor({ state: 'hidden' })
    await deliver('failed')
    await main.locator('.src-v:has(.btn)').filter({ hasText: 'Get further values to compare' }).waitFor()
    await again.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await tip.waitFor()
    await main.locator('.dv-kpi').first().waitFor()
    await shots(page, 'domain-fehlschlag')
  })
  assert.deepEqual(broken, [])
  w.clean()
})

await test('outside only the free price question was asked', () => {
  assert.ok(
    asked.every((target) => target === prices),
    asked.join(),
  )
})
