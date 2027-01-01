import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { storeCheck } from '../check-rows.ts'
import { keyword, ranked, save } from '../db/market-lists-fixture.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { product } from './product.ts'

type Browser = Awaited<ReturnType<typeof product>>

async function seed({ site }: Browser, write: (admin: Client, workspace: string) => Promise<void>) {
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await write(admin, site.fixture.a)
  } finally {
    await admin.end()
  }
}

async function checks({ page, site }: Browser) {
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const home = await nav.getByRole('link', { name: 'Übersicht', exact: true }).getAttribute('href')
  assert.ok(home)
  await page.goto(site.origin + home + '/domain/checks')
  const table = page.locator('.dc-table')
  await table.locator('tbody tr').first().waitFor()
  return table
}

async function noSuggestion(authority: number) {
  await using p = await product()
  await seed(p, (admin, site) =>
    storeCheck(admin, site, 1, 'Partner', [
      { target: 'partner.example', traffic: 5000, authority, spam: 40 },
    ]),
  )
  const table = await checks(p)
  await table.getByRole('button', { name: 'Punktwolke', exact: true }).click()
  await table.getByRole('option', { name: /^partner\.example/ }).waitFor()
  return await table.locator('.dc-side-empty').innerText()
}

await test('Nur der Spam-Wert verhindert die Empfehlung', async () => {
  assert.doesNotMatch(
    await noSuggestion(40),
    /keine Domain mit Autorität ab 40 und 5\.000 Besuchern/,
    'Die Domain erreicht beide Schwellen, der Leertext darf das nicht bestreiten',
  )
})

await test('Der Leertext erklärt die Kriterien bei niedriger Autorität', async () => {
  assert.match(
    await noSuggestion(20),
    /Autorität|Vorschlag|Kriterien|Spam/,
    'Der Leertext erklärt die Auswahl',
  )
})

async function footer(mixed: boolean) {
  await using p = await product()
  await seed(p, async (admin, site) => {
    await storeCheck(admin, site, 1, 'Partner', [{ target: 'a.example', traffic: 5000 }])
    await storeCheck(admin, site, 2, 'Partner', [{ target: 'b.example', traffic: 6000 }])
    if (mixed) {
      await admin.query(
        `UPDATE data.target_check SET market='US',language='en' WHERE workspace_id=$1 AND number=2`,
        [site],
      )
      await admin.query(
        `UPDATE data.target_value SET market='US',language='en'
         WHERE workspace_id=$1 AND target='b.example' AND figure='search'`,
        [site],
      )
    }
  })
  const table = await checks(p)
  const rows = table.locator('tbody')
  assert.match(await rows.innerText(), /5\.000/)
  assert.match(await rows.innerText(), /6\.000/)
  if (mixed) {
    await rows
      .locator('tr')
      .filter({ hasText: 'a.example' })
      .getByText(/Deutschland, Deutsch/)
      .waitFor()
    await rows
      .locator('tr')
      .filter({ hasText: 'b.example' })
      .getByText(/Vereinigte Staaten/)
      .waitFor()
  }
  return await table.locator('.pager-range').innerText()
}

await test('Gemischte Besuchermärkte in einer Liste', async () => {
  const text = await footer(true)
  assert.equal(
    text.includes('Vereinigte Staaten'),
    text.includes('Deutschland'),
    'Die Fußzeile darf bei gemischten Märkten kein einzelnes Land für alle Besucher nennen',
  )
})

await test('Ein gemeinsamer Besuchermarkt steht unter der Tabelle', async () => {
  assert.match(await footer(false), /Deutschland, Deutsch/, 'Beide Werte stammen aus Deutschland')
})

const domain = 'garten.example'

async function card(p: Browser, tab: string, title: string) {
  const { page, site } = p
  await seedProfiles(site.urls.migrate, site.fixture.a, [
    { domain, scale: 1, seed: 7, ages: {}, opened: ['domainOverview'] },
  ])
  const query = new URLSearchParams({
    site: site.fixture.a,
    kwMarket: 'DE',
    kwLanguage: 'de',
    zeit: '480',
    term: domain,
    doTab: tab,
  })
  await page.goto(site.origin + '/#/domain?' + query.toString())
  const heading = page.getByRole('heading', { name: title, exact: true })
  return page.locator('.dv-card').filter({ has: heading })
}

async function brand(traffic: number | undefined) {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const row = { ...keyword('garten schuhe', 4, 5), traffic }
  await seed(p, async (admin, site) => {
    await save({ admin }, site, 'domainSnapshot', 1, ranked([row]))
  })
  const view = await card(p, 'opportunities', 'Marke und Themen')
  const share = await view.locator('.dv-lead .dv-num').innerText()
  const group = view.locator('.dv-bars li').filter({ hasText: 'Marken-Keywords' })
  return [share, await group.locator('.dv-num').innerText()]
}

await test('Marken-Traffic ohne Messung', async () => {
  assert.deepEqual(await brand(undefined), ['–', '–'], 'Ohne Schätzung bleiben Anteil und Summe offen')
})

await test('Gemessener Marken-Traffic zählt zum Anteil', async () => {
  assert.deepEqual(await brand(5), ['100,0 %', '5'], 'Alle fünf Besuche entfallen auf die Marke')
})

await test('Bei gemessenen null Besuchen ist nur der Anteil offen', async () => {
  assert.deepEqual(await brand(0), ['–', '0'])
})

async function authorityFilter(range: boolean) {
  await using p = await product()
  await seed(p, (admin, site) =>
    storeCheck(admin, site, 1, 'Partner', [
      { target: 'klein.example', authority: 20 },
      { target: 'mittel.example', authority: 50 },
      { target: 'gross.example', authority: 80 },
    ]),
  )
  const table = await checks(p)
  const rows = table.locator('tbody tr')
  await rows.filter({ hasText: 'klein.example' }).waitFor()
  await rows.filter({ hasText: 'gross.example' }).waitFor()
  await table.getByRole('button', { name: 'Filter', exact: true }).click()
  const form = p.page.locator('.table-filter-form')
  const field = form.locator('fieldset').filter({ hasText: 'Autorität' })
  await field.getByLabel('von', { exact: true }).fill('40')
  const upper = field.getByLabel('bis', { exact: true })
  const offered = range && (await upper.isVisible()) && (await upper.isEnabled())
  if (offered) await upper.fill('60')
  await form.locator('button[type=submit]').click()
  await rows.filter({ hasText: 'klein.example' }).waitFor({ state: 'detached' })
  await rows.filter({ hasText: 'mittel.example' }).waitFor()
  assert.equal(
    await rows.filter({ hasText: 'gross.example' }).count(),
    offered ? 0 : 1,
    'Autorität 80 gehört ab 40 dazu, bei angebotener Obergrenze 60 muss sie entfallen',
  )
}

await test('Angebotene Obergrenze wirkt auf die Tabelle', () => authorityFilter(true))
await test('Eine reine Untergrenze schließt höhere Werte ein', () => authorityFilter(false))

async function comparison() {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const year = new Date().getUTCFullYear() - 1
  const rows = Array.from({ length: 18 }, (_, i) => ({
    month: new Date(Date.UTC(year - 1, 6 + i, 1)).toISOString().slice(0, 10),
    organic: { traffic: i + 1 },
  }))
  await seed(p, async (admin, site) => {
    await save({ admin }, site, 'domainReport', 0, {
      delivery: 'purchase',
      report: { type: 'history', rows },
    })
  })
  const view = await card(p, 'history', 'Jahresvergleich')
  const plot = view.getByRole('img', { name: 'Jahresvergleich' })
  await plot.hover({ position: { x: 5, y: 40 } })
  const tip = p.page.locator('.dv-tip')
  await tip.getByText('Juli ' + year, { exact: true }).waitFor()
  return {
    labels: [await view.locator('.dv-legend').innerText(), await tip.innerText()].join(' '),
    values: await tip.locator('span b').allTextContents(),
  }
}

await test('Rollender Jahresvergleich', async () => {
  assert.doesNotMatch(
    (await comparison()).labels,
    /Dieses Jahr/,
    'Der Juli des Vorjahres darf weder in der Legende noch am Balken als dieses Jahr erscheinen',
  )
})

await test('Der Jahresvergleich paart die beiden Juliwerte', async () => {
  assert.deepEqual((await comparison()).values, ['13', '1'], 'Der Vergleich verbindet beide Juliwerte')
})
