// What an account at a provider lacks leads to the page that is needed there. The guided setups
// have tests of their own (provider-guide, payment-guide).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Locator } from 'playwright'
import { ConnectAction, ConnectResult, ConnectView } from '@crawlfoundry/contracts/connect-installation'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { modelProbe } from '../visibility-model.ts'
import { accessibility, verifyLayout, windowEverywhere, windowSizes } from './checks.ts'
import { backlinkWorkspace } from './backlinks-seed.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

async function operate({ site }: Awaited<ReturnType<typeof product>>) {
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  await pg.end()
}

await test('a refused access and an own account besides the balance link to the provider', async (suite) => {
  let refuses = false
  await using p = await product({
    externalSend: (request) =>
      refuses ? Promise.reject(new ProviderResponse(401)) : modelProbe(request),
  })
  const { page, site, dialog } = p
  const main = page.getByRole('main')
  await operate(p)
  await suite.test('own accounts of a connected installation', async () => {
    const now = Date.now()
    const own = { revision: 1, source: 'connect' } as const
    const view: ConnectView = {
      at: now,
      available: true,
      reachable: true,
      attempt: null,
      link: {
        id: randomUUID(),
        payer: 'Studio Nord',
        state: 'active',
        ended: null,
        since: now - 86_400_000,
        contactAt: now,
        availableCents: 5000,
        stopped: null,
        fundsUrl: 'https://app.crawlfoundry.com/o/studio-nord/funds',
        monthlyLimit: 10000,
        payerLimit: 10000,
        products: ['organic'],
      },
      monthCents: 0,
      waiting: 0,
      organizations: [],
      uses: {},
      sources: { data: { ...own, login: null }, answers: { ...own, stored: false } },
    }
    const switched: string[] = []
    await page.route('**/api/v1/operator/connect', async (route) => {
      const response = await route.fetch()
      if (route.request().method() === 'GET')
        return route.fulfill({ response, status: 200, json: ConnectView.parse(view) })
      const action = ConnectAction.parse(route.request().postDataJSON())
      if (action.action !== 'source') return assert.fail(action.action)
      switched.push(action.source)
      Object.assign(view.sources[action.area], { source: action.source, revision: action.revision + 1 })
      return route.fulfill({ response, status: 200, json: ConnectResult.parse({ issue: null, view }) })
    })
    await page.goto(site.origin + '/admin/providers')
    for (const [name, file, expected] of [
      ['SEO-Daten', 'daten', ['https://app.dataforseo.com/api-access']],
      [
        'KI-Antworten',
        'antworten',
        ['https://openrouter.ai/settings/keys', 'https://openrouter.ai/settings/credits'],
      ],
    ] as const) {
      await main.getByRole('button', { name: 'Quelle ändern: ' + name }).click()
      await dialog.getByRole('radio', { name: /Eigen/ }).check()
      assert.deepEqual(
        await dialog
          .getByRole('link')
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).href)),
        expected,
      )
      await windowEverywhere(page, 'bezug-' + file)
      if (name === 'KI-Antworten') {
        // Nothing keeps buying with a key that the provider refused.
        refuses = true
        await dialog.getByLabel('API-Schlüssel').fill('sk-or-v1-test-0123456789abcdef')
        await dialog.getByRole('button', { name: 'Prüfen und umstellen' }).click()
        await dialog.getByText('Es bleibt bei Crawl Foundry.').waitFor()
        assert.deepEqual(switched, ['own_key', 'connect'])
        refuses = false
        // The entered key is still there, so leaving asks first.
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: 'Verwerfen' }).click()
      } else await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
    await page.unroute('**/api/v1/operator/connect')
  })
  await suite.test('the overview after a refused access', async () => {
    const guide = guided(page, 'openrouter')
    await page.goto(site.origin + '/admin/providers/openrouter?sheet=2')
    await guide.paste('key', 'sk-or-v1-test-0123456789abcdef') // gitleaks:allow, made up
    await guide.says('Passt.')
    await guide.next()
    await guide.press('Einschalten')
    await guide.title('OpenRouter antwortet')
    const pg = new Client({ connectionString: site.urls.migrate })
    await pg.connect()
    await pg.query("UPDATE app.provider_setting SET test_outcome='auth' WHERE kind='openrouter'")
    await pg.end()
    await page.goto(site.origin + '/admin')
    await main.getByRole('button', { name: /^OpenRouter lehnt den Zugang ab/ }).click()
    const link = main.getByRole('link', { name: 'Schlüssel bei OpenRouter anlegen' })
    assert.equal(await link.getAttribute('href'), 'https://openrouter.ai/settings/keys')
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      await verifyLayout(page, 'overview ' + width)
      if (process.env.CF_SHOTS)
        await page.screenshot({
          path: `.agent-work/staging/browser/fenster-uebersicht-abgelehnt-${width}-hell.png`,
        })
    }
  })
  p.clean()
})

await test('refused link data leads the operator, and nobody else, to the supplier', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { page, site, dialog } = p
  const { ws, own } = await backlinkWorkspace(p)
  const main = page.getByRole('main')
  await operate(p)
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  const now = Date.now()
  const plan = {
    ...{ scope: 'fixture', simulated: false, rows: 1, refresh: true, report: { type: 'linkTotals' } },
    selection: { kind: 'marketLinks', domain: own.domain, page: 1 },
    pricing: { externalUsd: '0.02', eurPerUsd: '0.95' },
  }
  await pg.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
       access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,price,price_version,
       created_at,expires_at,accepted_at,settled_at,charged)
     SELECT $1,s.id,s.organization_id,s.customer_id,i.epoch,$3,'session','access','modules',$4,$4,$5,
       'marketLinks','failed','account',2,1,$6,$6::bigint+60000,$6,$6,0
     FROM app.workspace s CROSS JOIN app.installation i WHERE s.id=$2`,
    [randomUUID(), ws, site.fixture.owner.subject, 'a'.repeat(64), plan, now],
  )
  const refused = main.getByText('Der Zugang zum Datenanbieter wurde abgewiesen')
  const link = { name: 'Zugang beim Anbieter prüfen' }
  const leads = async (place: Locator) => {
    const shown = place.getByRole('link', link)
    assert.equal(await shown.getAttribute('href'), 'https://app.dataforseo.com/api-access')
    // The name stands in the tooltip only.
    assert.equal(await shown.getAttribute('title'), 'DataForSEO')
  }
  await page.goto(site.origin + '/#/backlinks?site=' + ws)
  await refused.waitFor()
  await leads(main)
  await verifyLayout(page, 'refused link data')
  await accessibility(page)
  const pack = dialog.locator('.ln-pack').filter({ hasText: 'Linkstärke' })
  const open = () => main.getByRole('button', { name: 'Nochmal holen' }).click()
  await open()
  await leads(pack)
  assert.doesNotMatch(await page.locator('body').innerText(), /DataForSEO/)
  await windowEverywhere(page, 'backlinks-abgelehnt')
  await accessibility(page, 'dialog[open]')

  await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.other.subject])
  await pg.end()
  await page.reload()
  await refused.waitFor()
  await open()
  await pack.getByText('Letztes Mal nicht angekommen').waitFor()
  assert.equal(await page.getByRole('link', { ...link, includeHidden: true }).count(), 0)
  assert.doesNotMatch(await page.content(), /DataForSEO/)
  p.clean()
})

await test('a connection of a website links to what it needs at the provider', async (suite) => {
  // Real sources, but nobody set up the access to Google yet.
  await using p = await product({ external: true, externalSend: modelProbe })
  const { page, site, dialog, click } = p
  await operate(p)
  const cloud = 'https://console.cloud.google.com/'
  const hrefs = () =>
    dialog
      .getByRole('link')
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).href))

  await suite.test('Search Console', async () => {
    const guide = guided(page, 'google-einrichten')
    await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
    await click('Google-Zugang einrichten')
    // The operator sets it up right there and comes back to the website afterwards.
    await guide.title('Search Console aktivieren')
    assert.deepEqual(await hrefs(), [
      cloud + 'apis/library/searchconsole.googleapis.com',
      cloud + 'apis/library/analyticsadmin.googleapis.com',
      cloud + 'apis/library/analyticsdata.googleapis.com',
    ])
    await guide.looks('dienste')
    await guide.press('Später weiter')
    await guide.window.waitFor({ state: 'hidden' })
  })
  await suite.test('Cloudflare', async () => {
    const guide = guided(page, 'cloudflare')
    await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
    await click('Monitoring einrichten')
    await guide.window.getByRole('radio', { name: /Cloudflare/ }).check({ force: true })
    await guide.next()
    await guide.title('Token von Cloudflare einfügen')
    // The page of Cloudflare opens with the right to read already filled in.
    const [token] = await hrefs()
    const address = new URL(token ?? '')
    assert.equal(address.origin + address.pathname, 'https://dash.cloudflare.com/profile/api-tokens')
    assert.match(address.searchParams.get('permissionGroupKeys') ?? '', /analytics/)
  })
  p.clean()
})
