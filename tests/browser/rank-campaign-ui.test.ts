import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import {
  CampaignCommand,
  RankCampaign,
  RankCampaigns,
  RankHistory,
  campaignBudget,
} from '@crawlfoundry/contracts/rank-campaigns'
import { admitRankings } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { rankings as simulatedRankings } from '../keyword-supplier.ts'
import { ok } from '../features.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { product } from './product.ts'

const day = 86400000

function observe({ site, page }: Awaited<ReturnType<typeof product>>) {
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/keywords/'
  const rankings = site.origin + '/#/rankings?site=' + site.fixture.a
  const changes: CampaignCommand[] = []
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    const url = request.url()
    if (url === base + 'campaigns') changes.push(CampaignCommand.parse(request.postDataJSON()))
    if (url === base + 'quotes' || url === base + 'orders') requests.push(url)
  })
  return { base, rankings, changes, requests }
}

await test('opt-in UTC schedule persists without spending on preview, filtering, reload, pause or resume', async () => {
  const rates = exampleRates({ validUntil: Date.now() + 14 * day })
  await using p = await product({ keywordRates: rates })
  const { site, page, click, accept, dialog, screens } = p
  await using fixture = await orderFixture(rates, site)
  const targets = await fixture.add(['Rosen', 'Narzissen'])
  const { rankings, changes, requests, base } = observe(p)
  await page.goto(rankings)
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Daten abrufen')
  await accept('Top 100')
  const preview = page.waitForResponse(base + 'quotes')
  await accept('Preis prüfen')
  const quote = KeywordQuote.parse(await (await preview).json())
  assert.equal(quote.kind, 'tracking')
  assert.equal(quote.fresh, true)
  assert.equal(quote.depth, 100)
  await dialog.getByRole('button', { name: 'Testabruf bestätigen' }).waitFor()
  await accept('Zeitplan einrichten')
  const activate = dialog.getByRole('button', { name: 'Testzeitplan aktivieren' })
  const name = 'Frühjahrsblüher'
  await dialog.getByLabel('Name des Zeitplans').fill(name)
  await dialog.getByRole('combobox', { name: 'Intervall' }).selectOption('daily')
  const runs = dialog.getByLabel(/^Max.*Termine$/)
  await runs.fill('367')
  assert.ok(await activate.isDisabled())
  await runs.fill('3')
  await dialog.getByLabel('Später starten').check()
  const start = dialog.getByLabel('Erster Termin (UTC)')
  await start.fill(new Date(rates.validUntil + day).toISOString().slice(0, 16))
  assert.ok(await activate.isDisabled())
  const firstAt = Math.floor((Date.now() + 2 * day) / 60000) * 60000
  await start.fill(new Date(firstAt).toISOString().slice(0, 16))
  await dialog.getByText(/Zahler ·/).waitFor()
  await dialog.getByText(/Tarif gültig bis .*UTC/).waitFor()
  await dialog.getByText('Gesamtbudget', { exact: true }).waitFor()
  await dialog.getByText('2 × 0,15 €', { exact: true }).waitFor()
  await dialog.getByText(/0,30\s*€/).waitFor()
  await dialog.getByText(/0,90\s*€/).waitFor()
  await screens('rank-campaign-consent')
  assert.equal(changes.length, 0)
  assert.deepEqual(requests, [base + 'quotes'])
  const saved = page.waitForResponse(base + 'campaigns')
  await activate.evaluate((button) => {
    if (button instanceof HTMLButtonElement) {
      button.click()
      button.click()
    }
  })
  const campaign = RankCampaign.parse(await (await saved).json())
  assert.equal(campaign.nextAt, firstAt)
  assert.deepEqual(changes, [
    {
      targets: quote.items.map(({ id, version }) => ({ id, version })),
      action: 'schedule',
      offer: confirmation(quote),
      ...campaignBudget(quote, 3),
      confirmed: true,
      cadence: 'daily',
      firstAt,
      title: name,
    },
  ])
  await page.reload()
  const entry = page.getByRole('article', { name })
  await entry.getByText('Aktiv', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Zeitraum', exact: true }).selectOption('7')
  await entry.getByText('0 von 3 beauftragt', { exact: true }).waitFor()
  await click('Details und Verlauf')
  await entry.getByText('Noch kein Auftrag erteilt.').waitFor()
  await entry.getByRole('button', { name: 'Rosen', exact: true }).waitFor()
  const pause = page.waitForResponse(base + 'campaigns')
  await click('Pausieren')
  const paused = RankCampaign.parse(await (await pause).json())
  await entry.getByText('Pausiert', { exact: true }).waitFor()
  await click('Fortsetzen')
  await dialog.getByText(/Nächster Termin .*UTC/).waitFor()
  await dialog.getByRole('button', { name: 'Fortsetzung bestätigen' }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(changes.length, 2)
  await click('Sprache wechseln · EN')
  await click('Resume')
  await dialog.getByText('Total budget', { exact: true }).waitFor()
  await dialog.getByText('2 × 0.15 €', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Confirm resumption' }).waitFor()
  await screens('rank-campaign-resume')
  await accept('Confirm resumption')
  await entry.getByText('Active', { exact: true }).waitFor()
  assert.deepEqual(changes[2], {
    action: 'resume',
    id: campaign.id,
    version: paused.version,
    resumeAt: paused.resumeAt,
    offer: confirmation(quote),
    ...campaignBudget(quote, 3),
    confirmed: true,
  })
  // An old approval cannot follow a changed selection. Even the last deletion
  // must leave the saved schedule accessible to an authorized manager.
  await ok(
    await fixture.user.call('keywords/modify', {
      targets,
      change: { type: 'delete', confirmed: true },
    }),
  )
  await page.reload()
  await entry.getByText(/The selection changed/).waitFor()
  assert.equal(await entry.getByRole('button', { name: 'Resume' }).count(), 0)
  await click('Details and history')
  await entry.getByText('Keyword removed', { exact: true }).first().waitFor()
  assert.equal(await entry.getByRole('button', { name: 'Rosen', exact: true }).count(), 0)
  await click('End schedule')
  assert.equal(changes.length, 3)
  await accept('End schedule permanently')
  await entry.getByText('Ended', { exact: true }).waitFor()
  assert.deepEqual(
    changes.map(({ action }) => action),
    ['schedule', 'pause', 'resume', 'end'],
  )
  assert.deepEqual(requests, [base + 'quotes'])
  assert.equal((await fixture.db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
  assert.doesNotMatch(page.url(), /Frühjahr|Rosen|Narzissen/)
  await fixture.add(['Veilchen'])
  const user = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(user.ok())
  await page.reload()
  await page.getByText('Veilchen', { exact: true }).first().waitFor()
  assert.equal(await entry.count(), 0)
  assert.equal(await page.locator('.rc-panel').count(), 0)
  p.clean()
})

await test('own-account schedules distinguish supplier estimates from the platform ceiling', async () => {
  const rates = exampleRates({ channel: 'selfhost' })
  await using p = await product({ keywordRates: rates })
  await using fixture = await orderFixture(rates, p.site)
  await fixture.add(['Rosen', 'Krokus'])
  const { rankings, changes, requests, base } = observe(p)
  const { page, dialog, click, accept } = p
  await page.goto(rankings)
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Daten abrufen')
  await accept('Preis prüfen')
  await accept('Zeitplan einrichten')
  await dialog.getByLabel('Name des Zeitplans').fill('Blüten')
  await dialog.getByLabel(/^Max.*Termine$/).fill('3')
  await dialog.getByText('Höchstbetrag bei Crawl Foundry', { exact: true }).waitFor()
  await dialog.getByText(/0,00\s*€/).waitFor()
  await dialog.getByText('2 × 0,0119 USD', { exact: true }).waitFor()
  await dialog.getByText('Pro Termin geschätzt', { exact: true }).waitFor()
  await dialog.getByText('0,0238 USD', { exact: true }).waitFor()
  await dialog.getByText('Geschätzte Gesamtkosten', { exact: true }).waitFor()
  await dialog.getByText('0,0714 USD', { exact: true }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Gesamtbudget|Pro Termin bis zu/)
  assert.deepEqual(changes, [])
  assert.deepEqual(requests, [base + 'quotes'])
  p.clean()
})

await test('a lost confirmation never repeats the purchase and the final scheduled request is still queued', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { page, site, click, dialog, accept, screens } = p
  await using fixture = await orderFixture(rates, site)
  await fixture.add(['Krokus'])
  const { rankings, base, changes, requests } = observe(p)
  await page.goto(rankings)
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Daten abrufen')
  await accept('Preis prüfen')
  await accept('Zeitplan einrichten')
  await dialog.getByText('Gib dem Zeitplan einen Namen.').waitFor()
  await dialog.getByLabel('Name des Zeitplans').fill('Frühlingsbeet')
  await dialog.getByText(/Sofort nach Bestätigung/).waitFor()
  await dialog.getByLabel(/^Max.*Termine$/).fill('1')
  await page.route(
    base + 'campaigns',
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      assert.ok(response.ok())
      RankCampaign.parse(await response.json())
      await route.abort('connectionfailed')
    },
    { times: 1 },
  )
  await accept('Testzeitplan aktivieren')
  await dialog.getByText(/Der Status ist unklar/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Testzeitplan aktivieren' }).count(), 0)
  await admitRankings(site.db, rates)
  await page.reload()
  const entry = page.getByRole('article', { name: 'Frühlingsbeet' })
  await entry.getByText('Letzter Auftrag erteilt', { exact: true }).waitFor()
  await entry.getByText('Eingereiht', { exact: true }).waitFor()
  const run = page.waitForResponse(/\/campaigns\/[a-f0-9-]+\/runs$/)
  await click('Details und Verlauf')
  const history = RankHistory.parse(await (await run).json())
  assert.equal(history.runs.length, 1)
  const order = history.runs[0]?.order
  assert.ok(order)
  await entry
    .locator('summary')
    .filter({ hasText: /Geplant für/ })
    .click()
  await entry.getByText('Abrechnung offen', { exact: true }).waitFor()
  await entry.getByText('Auftrags-ID', { exact: true }).click()
  await entry.getByText(order.id, { exact: true }).waitFor()
  await entry.getByRole('table', { name: 'Positionen im Zeitplan' }).locator('.rn-missing').waitFor()
  await screens('rank-campaign-history')
  assert.deepEqual(
    changes.map(({ action }) => action),
    ['schedule'],
  )
  assert.deepEqual(requests, [base + 'quotes'])
  await click('Beenden')
  await accept('Zeitplan endgültig beenden')
  await entry.getByText('Beendet', { exact: true }).waitFor()
  assert.equal(changes.length, 2)
  p.clean()
})

await test('a mixed-device batch stays a one-off order even when all terms are tracked', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { page, site, click, dialog, accept } = p
  await using fixture = await orderFixture(rates, site)
  await fixture.add(['Krokus'])
  await fixture.add(['Tulpen'], 'desktop')
  const { rankings, base, changes } = observe(p)
  await page.goto(rankings)
  await page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  await click('Daten abrufen')
  await accept('Preis prüfen')
  await dialog.getByText(/Land, Sprache und Gerät übereinstimmen/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Zeitplan einrichten' }).count(), 0)
  const result = page.waitForResponse(
    (response) => response.url() === base + 'orders' && response.request().method() === 'POST',
  )
  await accept('Testabruf bestätigen')
  const order = KeywordOrder.parse(await (await result).json())
  assert.equal(order.requested, 2)
  assert.equal(order.kind, 'tracking')
  assert.equal(
    RankCampaigns.parse(await ok(await fixture.user.call('keywords/campaigns/page/1'))).total,
    0,
  )
  assert.deepEqual(changes, [])
  p.clean()
})

await test('an installation without a rate profile explains how to work with saved and manual results', async () => {
  await using p = await product()
  await using fixture = await orderFixture(exampleRates(), p.site)
  await fixture.add(['Tulpen'])
  const { rankings, changes, requests } = observe(p)
  await p.page.goto(rankings)
  await p.page.getByText(/Automatische Datenabrufe sind deaktiviert/).waitFor()
  await p.page.getByRole('checkbox', { name: 'Seite auswählen' }).check()
  assert.equal(await p.page.getByRole('button', { name: 'Daten abrufen' }).count(), 0)
  await p.click('Sprache wechseln · EN')
  await p.page.getByText(/Automatic data requests are disabled/).waitFor()
  assert.deepEqual(changes, [])
  assert.deepEqual(requests, [])
  p.clean()
})

await test('campaign cells open the exact search results and hide readings from another workspace', async () => {
  const rates = exampleRates()
  await using p = await product({ keywordRates: rates })
  const { site, page, dialog, click, screens } = p
  await using t = await orderFixture(rates, site)
  const targets = await t.add(['Blumen'])
  const quote = await t.offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  const campaign = RankCampaign.parse(
    await ok(
      await t.user.call('keywords/campaigns', {
        action: 'schedule',
        title: 'Gartensuche',
        firstAt: null,
        confirmed: true,
        cadence: 'weekly',
        targets,
        offer: confirmation(quote),
        ...campaignBudget(quote, 2),
      }),
    ),
  )
  assert.ok(await admitRankings(site.db, rates))
  const { rankings, requests, base } = observe(p)
  const history = RankHistory.parse(
    await ok(await t.user.call('keywords/campaigns/' + campaign.id + '/runs')),
  )
  const order = history.runs[0]?.order
  assert.ok(order)
  const { id, workspaceId, organizationId } = order
  const payload = { id, workspaceId, organizationId, v: 1 as const }
  const source = { ...simulatedRankings(), rates }
  const worker = await t.worker()
  assert.equal(await processKeywordOrder(worker, payload, source), 'waiting')
  await t.db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [id])
  assert.equal(await processKeywordOrder(worker, payload, source), 'completed')
  await page.goto(rankings)
  await click('Details und Verlauf')
  const entry = page.getByRole('article', { name: 'Gartensuche' })
  const table = entry.getByRole('table', { name: 'Positionen im Zeitplan' })
  const position = table.getByRole('button', { name: /Blumen/ })
  await position.waitFor()
  assert.equal(await position.locator('[aria-hidden=true]').textContent(), '3')
  await screens('campaign-positions')
  await position.click()
  await dialog.getByText('Gespeicherte Suchergebnisse', { exact: true }).waitFor()
  await dialog
    .getByText(/shop.garten.example/)
    .first()
    .waitFor()
  assert.doesNotMatch(await dialog.innerText(), /raw-secret/)
  await page.keyboard.press('Escape')
  const pattern = base + 'campaigns/' + campaign.id + '/matrix'
  await page.route(pattern, async (route) => {
    const response = await route.fetch()
    const result = (await response.json()) as { workspaceId: string }
    await route.fulfill({ response, json: { ...result, workspaceId: site.fixture.b } })
  })
  await page.reload()
  const changed = page.waitForResponse(pattern)
  await click('Details und Verlauf')
  await changed
  await page.getByText('Dafür fehlt dir die Berechtigung.').waitFor()
  assert.equal(await table.count(), 0)
  assert.deepEqual(requests, [])
  p.clean()
})
