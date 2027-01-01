import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type {
  ConnectAction,
  ConnectOrder,
  ConnectView,
} from '@crawlfoundry/contracts/connect-installation'
import { windowFits } from './checks.ts'
import { operatorJourney } from './journey-operator.ts'

async function connect(app: Awaited<ReturnType<typeof operatorJourney>>, mixed = false) {
  const { page, site, headers } = app
  const at = Date.now()
  const link: NonNullable<ConnectView['link']> = {
    id: randomUUID(),
    payer: 'Studio Nord',
    state: 'active',
    ended: null,
    since: at,
    contactAt: at,
    availableCents: 5000,
    stopped: null,
    fundsUrl: null,
    monthlyLimit: 10000,
    payerLimit: 10000,
    products: ['organic', 'visibility'],
  }
  const view: ConnectView = {
    at,
    link: mixed ? link : null,
    available: true,
    reachable: true,
    attempt: null,
    monthCents: 0,
    waiting: 0,
    organizations: [],
    uses: {},
    sources: {
      data: { source: 'own_key', revision: 1, login: null },
      answers: { source: mixed ? 'connect' : 'own_key', revision: 1, stored: false },
    },
  }
  await page.route('**/api/v1/operator/connect', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ headers, json: view })
    const action = route.request().postDataJSON() as ConnectAction
    if (action.action === 'start')
      view.attempt = { url: site.origin + '/admin/connect#asked', expiresAt: at + 3600000 }
    if (action.action === 'collect') {
      view.link = link
      view.attempt = null
      view.sources.data.source = 'connect'
      view.sources.answers.source = 'connect'
    }
    if (action.action === 'source') {
      const current = view.sources[action.area]
      if (current.revision === 1) current.revision++
      if (action.revision !== current.revision)
        return route.fulfill({ headers, json: { issue: 'conflict', view } })
      current.source = action.source
      current.revision++
    }
    if (action.action === 'limit') link.monthlyLimit = action.cents ?? link.payerLimit
    return route.fulfill({ headers, json: { issue: null, view } })
  })
  await page.route('**/api/v1/operator/setup/sources', (route) => {
    const own = view.sources.data.source === 'own_key'
    const via = view.link ? 'connect' : 'missing'
    return route.fulfill({
      headers,
      json: {
        available: true,
        connected: !!view.link,
        offers: { seo: true, answers: true, texts: false, agents: false, mail: true },
        offersModels: ['openai'],
        offersSuppliers: ['dataforseo'],
        uses: {
          seo: own && mixed ? 'own' : via,
          answers: via,
          mail: via,
          agents: 'missing',
          texts: 'missing',
        },
        providers: mixed ? [{ provider: 'dataforseo', uses: ['seo'], configured: true }] : [],
      },
    })
  })
  const items: ConnectOrder[] = []
  await page.route('**/api/v1/operator/connect/orders', (route) =>
    route.fulfill({ headers, json: { items } }),
  )
  await page.goto(site.origin + '/setup/sources')
  await page.getByRole('heading', { name: 'Wer liefert Daten, KI und E-Mail?' }).waitFor()
  return () => {
    view.monthCents = 125
    view.uses = { organic: 125 }
    link.availableCents = 4875
    items.push({
      id: randomUUID(),
      acceptedAt: at,
      organization: 'Studio Nord',
      product: 'organic',
      state: 'complete',
      maximumCents: 200,
      chargedCents: 125,
    })
  }
}

await test('pair the installation, reduce the ceiling and reconcile the first purchase', async () => {
  await using app = await operatorJourney()
  const { page, click, accept, dialog, main, visit } = app
  const purchase = await connect(app)
  const pairing = page.waitForURL('**/admin/connect#asked', { waitUntil: 'commit' })
  await click('Crawl Foundry Connect: Verbinden')
  await pairing
  await page.waitForURL('**/setup/sources')
  await page.getByText('Studio Nord, höchstens 100 € im Monat').waitFor()
  await click('Crawl Foundry Connect: Ansehen')
  await main.getByText('Noch keine Käufe').waitFor()
  await click('Limit ändern')
  const amount = dialog.getByLabel('Höchstens im Monat, in Euro')
  await amount.fill('100,01')
  await dialog.getByText(/Das zahlende Konto erlaubt höchstens 100/).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Speichern' }).isDisabled())
  await windowFits(page, 'Grenze des zahlenden Kontos')
  await amount.fill('37,50')
  await accept('Speichern')
  await dialog.waitFor({ state: 'detached' })
  await main.getByText('von 37,50 € Monatslimit').waitFor()
  purchase()
  await page.reload()
  const orders = main.getByRole('table', { name: 'Letzte Käufe' })
  const order = orders.getByRole('row').filter({ hasText: 'Studio Nord' })
  await order.getByText('1,25 €', { exact: true }).waitFor()
  await main.getByText('von 37,50 € Monatslimit').waitFor()
  await visit('Anbieter')
  const summary = main.getByRole('link', { name: /Crawl Foundry Connect.*48,75/ })
  await summary.getByText('1,25 € von 37,50 €').waitFor()
  await summary.click()
  const file = page.waitForEvent('download')
  await click('Exportieren')
  const csv = await readFile(await (await file).path(), 'utf8')
  const lines = csv.trim().split(/\r?\n/)
  assert.equal(lines.length, 2)
  assert.match(lines[1]!, /Suchergebnisse und Rankings.*Studio Nord.*"1\.25"$/)
  app.check()
})

await test('cancel a source switch, return to the original selection and change it deliberately', async () => {
  await using app = await operatorJourney()
  const { page, click, accept, dialog } = app
  await connect(app, true)
  const seo = page.getByRole('region', { name: 'SEO-Daten', exact: true })
  const own = seo.getByRole('button', { name: 'Eigener Zugang', pressed: true })
  await own.waitFor()
  await click('Doch alles über Connect')
  await dialog.getByText('Quelle für SEO-Daten').waitFor()
  // Another operator saved the same source while this window was open.
  await accept('Umstellen')
  await dialog.getByText('Der Stand hat sich geändert. Prüfe ihn und versuche es erneut.').waitFor()
  await windowFits(page, 'Quelle für SEO-Daten')
  await accept('Abbrechen')
  await dialog.waitFor({ state: 'detached' })
  await own.waitFor()
  await page.reload()
  await own.waitFor()
  await seo.getByRole('button', { name: 'DataForSEO: Ansehen' }).waitFor()
  await click('Doch alles über Connect')
  await dialog.getByText('Quelle für SEO-Daten').waitFor()
  await windowFits(page, 'Wechsel zu Connect')
  await accept('Umstellen')
  await dialog.waitFor({ state: 'detached' })
  await page.getByText('Studio Nord, höchstens 100 € im Monat').waitFor()
  await page.reload()
  await click('Eigene Zugänge')
  await seo.getByRole('button', { name: 'Connect', pressed: true }).waitFor()
  const mail = page.getByRole('region', { name: 'E-Mail', exact: true })
  await mail.getByRole('button', { name: 'Connect', exact: true, pressed: true }).waitFor()
  await mail.getByRole('button', { name: 'Eigener Zugang' }).click()
  await mail.getByRole('button', { name: 'Mailserver: Einrichten' }).waitFor()
  await mail.getByRole('button', { name: 'Connect', exact: true }).click()
  await mail.getByRole('button', { name: 'Crawl Foundry Connect: Ansehen' }).waitFor()
  app.check()
})
