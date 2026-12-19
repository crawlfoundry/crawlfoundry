import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { BacklinkChecks, BacklinkMerged, SearchLinkReceipt } from '@crawlfoundry/contracts/backlinks'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { seedBacklinks } from './backlinks-seed.ts'

const shots = '.agent-work/staging/backlinks-default-build/shots/'
const today = new Date().toISOString().slice(0, 10)

await test('backlink entry: empty start, earlier checks, merged sources, Search Console import, purchase and the way back', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  await mkdir(shots, { recursive: true })
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  const headers = {
    origin: site.origin,
    'X-Crawl-Session': data.identity.session,
    'X-Crawl-Access': own.accessRevision,
  }
  const api = (path: string, body: unknown, workspace = ws) =>
    page.request.post(site.origin + '/api/v1/workspaces/' + workspace + '/backlinks/' + path, {
      headers,
      data: body,
    })
  const pageDark = async (name: string) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await page.screenshot({ path: shots + name, fullPage: true })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    await page.emulateMedia({ colorScheme: 'light' })
  }

  // Empty: the price of a first fetch and the own sources without data.
  await page.goto(site.origin + '/#/backlinks?site=' + ws)
  await visible('Noch keine Prüfung')
  await visible('Aus deinen Quellen')
  const check = page.getByRole('button', { name: /^Prüfen · / }).first()
  await check.waitFor()
  assert.match((await check.textContent()) ?? '', /\d,\d\d\s€/)
  await verifyLayout(page, 'backlink entry empty')
  await page.screenshot({ path: shots + 'leer-hell.png', fullPage: true })

  const rivals = ['gartenwelt.example', 'rosenhof.example']
  for (const domain of rivals)
    assert.equal(
      (
        await page.request.put(site.origin + '/api/v1/workspaces/' + ws + '/competitors/pool', {
          headers,
          data: { domain, state: 'confirmed' },
        })
      ).status(),
      200,
    )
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

  await page.reload()
  await visible('Frühere Prüfungen')
  await visible('Zusammengeführte Domains')
  await page.getByRole('button', { name: /^Search-Console-Datei importieren/ }).click()
  await dialog.getByText('Top verweisende Websites').waitFor()
  // One file per slot, each recognised by its columns.
  const files = [
    ['-Top-verweisende-Websites-', sites, 'Website · Verweisende Seiten'],
    ['-Neueste-Links-', latest, 'Verweisende Seite · Zuletzt'],
    ['-Top-verlinkte-Seiten-', pagesFile, 'Zielseite · Eingehende'],
  ] as const
  for (const [part, text] of files) {
    const before = await dialog.locator('.bl3-file').count()
    await dialog
      .locator('.bl3-drop input')
      .first()
      .setInputFiles({
        name: own.domain + part + today + '.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(text),
      })
    await dialog.locator('.bl3-file').nth(before).waitFor()
  }
  await dialog.getByText('passt').waitFor()
  await dialog.getByText(/\+\d+ neue Domains/).waitFor()
  await dialog.getByText('Neue Domain').first().waitFor()
  await page.screenshot({ path: shots + 'import-hell.png' })
  await dialog.getByRole('button', { name: 'Importieren · gratis' }).click()
  await dialog.waitFor({ state: 'detached' })

  const after = BacklinkMerged.parse(await (await api('merged', { size: 100, filter: 'multi' })).json())
  assert.equal(after.sources.search.date, today)
  assert.ok(after.rows.some((r) => known.includes(r.domain) && r.origins.includes('search')))
  const fresh = BacklinkMerged.parse(await (await api('merged', { text: 'neu-zwei' })).json())
  assert.deepEqual(
    fresh.rows.map((r) => [r.domain, r.origins, r.authority, r.linksFrom]),
    [['neu-zwei.example', ['search'], null, 'search']],
  )
  // A repeated import of the same day replaces the state.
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

  // Entry with data: list filters live in the address, light and dark.
  await page.reload()
  await visible('Nur Search Console')
  const mergedList = page.locator('.bl3-merged')
  await mergedList.getByRole('button', { name: /^Mehrere Quellen/ }).click()
  await page.waitForURL(/filter=multi/)
  await mergedList.getByRole('button', { name: /^Alle/ }).first().click()
  for (const width of [1440, 1024, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'backlink entry ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.screenshot({ path: shots + 'einstieg-hell.png', fullPage: true })
  await pageDark('einstieg-dunkel.png')

  // The own situation stays below the merged list, also when the address names the domain.
  await visible('Linkkarte')
  await visible('Ankertexte')
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + own.domain)
  await visible('Domains nach dem Zusammenführen')
  await visible('Linkkarte')
  assert.equal(await page.getByText('Quellen für den Abruf').count(), 0)
  await page.screenshot({ path: shots + 'eigene-website-hell.png', fullPage: true })
  await pageDark('eigene-website-dunkel.png')

  // Competitors are only fetched when ticked, and their tile names the domains.
  const rivalTile = page.locator('.bl3-tile').filter({ hasText: 'Wettbewerber' })
  assert.equal(await rivalTile.getByRole('checkbox').isChecked(), false)
  await rivalTile.getByText(/gartenwelt\.example|rosenhof\.example/).waitFor()

  // A purchase from 0,10 € shows one line per part first.
  await page
    .getByRole('button', { name: /^Prüfen · / })
    .first()
    .click()
  await dialog.getByRole('columnheader', { name: 'Baustein' }).waitFor()
  assert.equal(await dialog.getByText('Wettbewerber').count(), 0)
  await page.screenshot({ path: shots + 'kauf-hell.png' })
  await page.keyboard.press('Escape')

  // An earlier check of another domain opens its situation with the way back.
  await page.locator('.bl3-check.btn').filter({ hasText: rivals[0]! }).first().click()
  await page.waitForURL(/[?&]of=/)
  await page.getByRole('button', { name: 'Backlinks' }).first().waitFor()
  await page.goto(
    site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + own.domain + '&blTable=domains',
  )
  await page.locator('.bl3-origins').first().waitFor()
  // Back from a list leads to the entry with the own situation.
  await page.getByRole('button', { name: 'Backlinks' }).first().click()
  await visible('Domains nach dem Zusammenführen')

  // A partial fetch: the daily trend is missing. The trend and the next steps name it with a price.
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await db.query(
    `DELETE FROM data.document WHERE workspace_id=$1 AND body->>'domain'=$2
       AND body#>>'{report,type}' IN ('linkDays','linkChanges')`,
    [ws, own.domain],
  )
  await db.end()
  await page.reload()
  await visible('Nur Monatswerte · Tagesverlauf und Neu/Verloren fehlen')
  await page.getByRole('button', { name: /^Tagesverlauf abrufen · \d/ }).waitFor()
  await visible('Fehlende Bausteine nachholen')
  await page.locator('.bl2-fill').scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots + 'teilabruf-hell.png', fullPage: true })

  // Deleting a fetch asks first and removes its documents.
  const count = checks.checks.length
  await page
    .getByRole('button', { name: /^Prüfung von .* löschen$/ })
    .last()
    .click()
  await dialog.getByRole('button', { name: 'Endgültig löschen' }).click()
  await dialog.waitFor({ state: 'detached' })
  const left = BacklinkChecks.parse(await (await api('checks', {})).json())
  assert.equal(left.checks.length, count - 1)
  p.clean()
})
