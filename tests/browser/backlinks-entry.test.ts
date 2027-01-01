import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  BacklinkChecks,
  BacklinkMerged,
  BacklinkPrices,
  SearchLinkReceipt,
} from '@crawlfoundry/contracts/backlinks'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

const today = new Date().toISOString().slice(0, 10)
const euro = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')

await test('backlinks: empty start, own sources, Search Console import, earlier checks and missing parts', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own, headers, confirmRivals } = await backlinkWorkspace(p)
  const start = site.origin + '/#/backlinks?site=' + ws
  const api = (path: string, body: unknown, workspace = ws) =>
    page.request.post(site.origin + '/api/v1/workspaces/' + workspace + '/backlinks/' + path, {
      headers,
      data: body,
    })
  const answer = () =>
    page
      .waitForResponse((r) => r.url().endsWith('/backlinks/prices') && r.ok())
      .then(async (r) => BacklinkPrices.parse(await r.json()))
  const pack = (name: string) => dialog.locator('.ln-pack').filter({ hasText: name })

  // Empty: one question and one button. The page above offers no second one.
  const first = answer()
  // An earlier failure speaks for itself.
  first.catch(() => undefined)
  await page.goto(start)
  await visible('Wer verlinkt ' + own.domain + '?')
  const fetch = page.getByRole('button', { name: 'Daten holen' })
  // It comes with the prices.
  await fetch.first().waitFor()
  assert.equal(await fetch.count(), 1)
  await verifyLayout(page, 'backlinks empty')
  await accessibility(page)
  const { packages = [] } = await first
  await fetch.click()
  await dialog.locator('.ln-pack').first().waitFor()
  // Every price in the window is the one the server names.
  const titles = { overview: 'Linkstärke', links: 'Zielseiten', competition: 'Wettbewerb' }
  for (const { id, maximumCents, unavailable, selected } of packages) {
    const row = pack(titles[id])
    assert.equal(await row.getByRole('checkbox').isChecked(), selected, id)
    if (unavailable) assert.ok(await row.getByRole('checkbox').isDisabled())
    else assert.ok((await row.innerText()).includes(euro(maximumCents ?? 0)), id)
  }
  // Nobody to compare with yet.
  await pack('Wettbewerb').getByText('Erst Wettbewerber anlegen').waitFor()
  const sum = packages.reduce((n, item) => n + (item.selected ? (item.maximumCents ?? 0) : 0), 0)
  assert.ok(sum > 0)
  assert.ok((await dialog.locator('.ln-sum').innerText()).includes(euro(sum)))
  await verifyLayout(page, 'choice of packages')
  await accessibility(page, 'dialog[open]')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  const rivals = ['gartenwelt.example', 'rosenhof.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals)

  // The server lists every saved fetch and merges the own sources.
  const checks = BacklinkChecks.parse(await (await api('checks', {})).json())
  assert.ok(checks.checks.length >= 2)
  assert.ok(checks.checks.some((c) => c.own && c.latest && c.score !== null && c.domains !== null))
  const before = BacklinkMerged.parse(await (await api('merged', { size: 100 })).json())
  assert.ok(before.overlap.merged > 100)
  assert.equal(before.sources.search.date, null)
  // Another workspace sees neither the list nor the merge.
  assert.notEqual((await api('checks', {}, site.fixture.b)).status(), 200)
  assert.notEqual((await api('merged', {}, site.fixture.b)).status(), 200)

  // Search Console files: two known domains, two new ones, a foreign site is refused.
  const known = before.rows.slice(0, 2).map((r) => r.domain)
  const sites =
    'Website,Verweisende Seiten,Zielseiten\n' +
    [...known, 'neu-eins.example', 'www.Neu-Zwei.example.']
      .map((d, i) => `${d},${12 - i},${3 - (i % 2)}`)
      .join('\n')
  const latest =
    'Verweisende Seite,Zuletzt gecrawlt\n' +
    `https://blog.neu-eins.example/artikel,${today}\nhttps://neu-drei.example/,12.12.2026\n`
  const pagesFile =
    'Zielseite,Eingehende Links,Verweisende Websites\n' + `https://${own.domain}/,"1.204",31\n`
  const foreign = await api('search-import', {
    date: today,
    preview: true,
    sites: [],
    links: [],
    pages: [{ url: 'https://fremd.example/', links: 3, domains: 1 }],
  })
  assert.equal(foreign.status(), 400)

  await page.goto(start)
  const sources = page.getByRole('region', { name: 'Aus deinen Quellen' })
  await sources.getByText('Noch keine Datei').waitFor()
  await page
    .locator('.page-actions')
    .getByRole('button', { name: 'Datei aus der Search Console importieren' })
    .click()
  await dialog.getByText('Top verweisende Websites').waitFor()
  await dialog
    .locator('.bl3-drop input')
    .first()
    .setInputFiles({
      name: 'large.csv',
      mimeType: 'text/csv',
      buffer: Buffer.alloc(4_000_001),
    })
  await dialog.getByText(/Größer als 4 MB – large.csv/).waitFor()
  // One file per slot, each recognised by its columns.
  for (const [part, text] of [
    ['-Top-verweisende-Websites-', sites],
    ['-Neueste-Links-', latest + 'bad address,12.12.2026\n'],
    ['-Top-verlinkte-Seiten-', pagesFile],
  ] as const) {
    const count = await dialog.locator('.bl3-file').count()
    await dialog
      .locator('.bl3-drop input')
      .first()
      .setInputFiles({
        name: own.domain + part + today + '.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(text),
      })
    await dialog.locator('.bl3-file').nth(count).waitFor()
  }
  await dialog.getByText(/2 übernommen · 1 ausgelassen/).waitFor()
  await dialog.getByText(/4 übernommen · 0 ausgelassen/).waitFor()
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await dialog.getByText('passt').waitFor()
  await dialog.getByText(/\+\d+ neue Domains/).waitFor()
  await dialog.getByText('Neue Domain').first().waitFor()
  await dialog.getByRole('button', { name: 'Importieren · gratis' }).click()
  await dialog.waitFor({ state: 'detached' })
  // The card and the line below the page follow at once.
  await sources.getByText('Datei vom').waitFor()
  await page
    .locator('.page-stand')
    .getByText(/Search Console vom/)
    .waitFor()

  const after = BacklinkMerged.parse(await (await api('merged', { size: 100, filter: 'multi' })).json())
  assert.equal(after.sources.search.date, today)
  assert.ok(after.rows.some((r) => known.includes(r.domain) && r.origins.includes('search')))
  const fresh = BacklinkMerged.parse(await (await api('merged', { text: 'neu-zwei' })).json())
  assert.deepEqual(
    fresh.rows.map((r) => [r.domain, r.origins, r.authority, r.linksFrom]),
    [['neu-zwei.example', ['search'], null, 'search']],
  )
  // A second file replaces only its own part of the day.
  const again = SearchLinkReceipt.parse(
    await (
      await api('search-import', {
        date: today,
        preview: true,
        sites: [{ domain: 'neu-eins.example', pages: 1, targets: 1 }],
        links: [],
        pages: [],
      })
    ).json(),
  )
  assert.equal(again.added, 0)
  assert.equal(again.domains, 2)
  const onlyPages = SearchLinkReceipt.parse(
    await (
      await api('search-import', {
        date: today,
        preview: false,
        sites: [],
        links: [],
        pages: [{ url: 'https://' + own.domain + '/new', links: 1, domains: 1 }],
      })
    ).json(),
  )
  assert.equal(onlyPages.domains, known.length + 3)
  assert.equal(onlyPages.links, 2)

  // The list knows the source of every domain. The bar of a source filters it.
  await page.getByRole('navigation', { name: 'Backlinks' }).getByText('Links', { exact: true }).click()
  await page.waitForURL(/\/backlinks\/links/)
  const strip = page.getByRole('region', { name: 'Was die Liste ausmacht' })
  await strip.getByRole('button', { name: /^Search Console/ }).click()
  await page.waitForURL(/known=search/)
  await page.getByRole('searchbox', { name: 'Suchen' }).fill('neu-')
  await page.waitForURL(/find=neu-/)
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  await rows.filter({ hasText: 'neu-zwei.example' }).getByText('nur aus der Search Console').waitFor()
  // Nothing to buy for a domain the supplier does not know.
  assert.equal(await rows.getByRole('button', { name: /Links holen/ }).count(), 0)
  await rows.filter({ hasText: 'neu-zwei.example' }).click()
  const side = page.locator('.ln-side')
  await side.getByText(/Google zählt \d+ Links?\./).waitFor()
  await side.getByRole('link', { name: 'Website öffnen' }).first().waitFor()
  await page.keyboard.press('Escape')
  await side.waitFor({ state: 'detached' })
  for (const width of [1440, 1024, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'own sources in the list ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })

  // An earlier check of another domain opens from the window for other domains, with the way back.
  await seedBacklinks(site.urls.migrate, ws, rivals[0]!, [], {
    only: (title) => title === 'Verweisende Domains' || title === 'Linkprofil',
  })
  await page.goto(start)
  const other = page.getByRole('button', { name: 'Andere Domain ansehen' })
  await other.click()
  await dialog.locator('.dw-pick').filter({ hasText: rivals[0]! }).first().click()
  await dialog.locator('.dw-who').getByText(rivals[0]!, { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Ansehen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.waitForURL(/[?&]of=gartenwelt\.example/)
  // The title names the whole domain, one icon leads home.
  await page.getByRole('heading', { level: 1, name: 'Backlinks ' + rivals[0]!, exact: true }).waitFor()
  const back = page.getByRole('button', { name: 'Zurück zu ' + own.domain, exact: true })
  await back.waitFor()
  // Its own chances belong to the own website, and its lists are one click away.
  await page.getByRole('navigation', { name: 'Backlinks' }).getByText('Chancen', { exact: true }).click()
  await visible('Chancen gibt es für die eigene Website')
  await page.getByRole('navigation', { name: 'Backlinks' }).getByText('Links', { exact: true }).click()
  await rows.first().waitFor()
  await back.click()
  await page.waitForURL((url) => !/[?&]of=/.test(url.search))
  await sources.waitFor()

  // A partial fetch: the daily trend is missing. The chart names it, the window names its price.
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await db.query(
    `DELETE FROM data.document WHERE workspace_id=$1 AND body->>'domain'=$2
       AND body#>>'{report,type}' IN ('linkDays','linkChanges','linkHistory')`,
    [ws, own.domain],
  )
  await db.end()
  const partial = answer()
  await page.goto(start)
  await page.reload()
  const course = page.locator('.bl2-course')
  await course.getByText('Der Verlauf fehlt noch').waitFor()
  const missing = (await partial).packages?.find(({ id }) => id === 'overview')
  assert.ok(missing?.maximumCents && missing.selected)
  await course.getByRole('button', { name: 'Daten holen' }).click()
  await dialog.locator('.ln-pack').first().waitFor()
  assert.ok(await pack('Linkstärke').getByRole('checkbox').isChecked())
  assert.equal(await pack('Zielseiten').getByRole('checkbox').isChecked(), false)
  assert.ok((await dialog.locator('.ln-sum').innerText()).includes(euro(missing.maximumCents)))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Deleting a check moves its documents to the trash.
  const count = BacklinkChecks.parse(await (await api('checks', {})).json()).checks.length
  await other.click()
  await dialog
    .getByRole('button', { name: /^Prüfung von .* löschen$/ })
    .last()
    .click()
  await page.getByRole('button', { name: 'Rückgängig' }).waitFor()
  const left = BacklinkChecks.parse(await (await api('checks', {})).json())
  assert.equal(left.checks.length, count - 1)
  p.clean()
})
