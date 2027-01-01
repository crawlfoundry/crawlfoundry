// Every area opened by its own address, as from a bookmark or a link in an e-mail. The
// other tests change the address of a running application (visit.ts), where the code and
// the styles of an area may still be there from the page before. Here nothing is: each
// address gets a new page, loads the document and has to bring everything it shows.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { starterPath } from '@crawlfoundry/contracts/computer'
import type { PairRequest } from '@crawlfoundry/contracts/connect-link'
import { pathTable } from '../../apps/web/src/paths.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

const org = '/o/studio-nord'
const ws = org + '/w/garten-example'
const request = '3f0f6a52-7d0e-4c55-9a51-6d1c2f4b8e10'
const settings = 'Einstellungen'
const actions = 'Action Center'
const tools = 'Werkzeuge'

// The heading each address opens with. A new area belongs into this list.
const areas: [address: string, heading: string | RegExp][] = [
  ['/', 'Dashboard'],
  ['/services', 'Dashboard'],
  ['/new', 'Dashboard'],
  ['/jobs', 'Alle Aufträge'],
  ['/jobs/schedules', 'Alle Aufträge'],
  // Whoever has a website already lands on the dashboard.
  ['/start', 'Dashboard'],
  // Once an installation is set up, its tiles are in the overview of the operator.
  ['/setup', 'Übersicht'],
  ['/account', settings],
  ['/admin', 'Übersicht'],
  ['/operator', 'Übersicht'],
  ['/betreiber', 'Übersicht'],
  ['/admin/figures', 'Umsatz und Einkauf'],
  ['/admin/runs', 'Läufe und Fehler'],
  ['/admin/sales', 'Verkauf und Grenzen'],
  ['/admin/users', 'Nutzer'],
  ['/admin/organizations', 'Organisationen'],
  ['/admin/registration', 'Registrierung'],
  ['/admin/providers', 'Anbieter'],
  ['/admin/payments', 'Zahlungen'],
  ['/admin/system', 'System'],
  ['/admin/connect', 'Crawl Foundry Connect'],
  ['/connect/' + request, 'Installation verbinden'],
  // A page for people without an account. It follows the language of the browser.
  ['/github/share', /^(Dieser Link gilt nicht mehr|This link is no longer valid)$/],
  ['/tools', tools],
  ['/tools/check', tools],
  ['/tools/prompts', tools],
  ['/tools/links', tools],
  ['/tools/keywords', tools],
  [org, 'Dashboard'],
  [org + '/clients', 'Dashboard'],
  [org + '/activity', 'Team und Guthaben'],
  [org + '/team', 'Team und Guthaben'],
  [org + '/funds', 'Team und Guthaben'],
  [org + '/invoices', 'Team und Guthaben'],
  [org + '/reports', 'Berichte'],
  [org + '/trash', 'Papierkorb'],
  [org + '/settings', settings],
  [org + '/settings/agents/keys', settings],
  [org + '/jobs', 'Alle Aufträge'],
  [org + '/schedules', 'Alle Aufträge'],
  [ws, 'Übersicht'],
  [ws + '/audit', 'Site Audit'],
  [ws + '/actions', actions],
  [ws + '/actions/suggestions', actions],
  [ws + '/actions/impact', actions],
  [ws + '/actions/runs', actions],
  [ws + '/actions/agents', actions],
  [ws + '/actions/setup', 'Agenten einrichten'],
  [ws + '/keywords', 'Keyword-Recherche'],
  [ws + '/keywords/results', 'Keyword-Recherche'],
  [ws + '/keywords/trends', 'Keyword-Recherche'],
  [ws + '/keywords/library', 'Keyword-Datenbank'],
  [ws + '/rankings', 'Rankings'],
  [ws + '/rankings/losses', 'Rankings'],
  [ws + '/local', 'Lokale Rankings'],
  [ws + '/local/maps', 'Lokale Rankings'],
  [ws + '/backlinks', 'Backlinks'],
  [ws + '/backlinks/links', 'Backlinks'],
  [ws + '/backlinks/opportunities', 'Backlinks'],
  [ws + '/knowledge', 'Wissen'],
  [ws + '/content', 'Content'],
  [ws + '/content/planning', 'Content'],
  [ws + '/content/compare', 'Text mit Wissen vergleichen'],
  [ws + '/reports', 'Berichte'],
  [ws + '/trash', 'Papierkorb'],
  [ws + '/approvals', 'Käufe freigeben'],
  [ws + '/domain', 'Domain-Übersicht'],
  [ws + '/competitors', 'Wettbewerbsanalyse'],
  [ws + '/competitors/studies', 'Wettbewerbsanalyse'],
  [ws + '/ai/prompts', 'KI-Sichtbarkeit'],
  [ws + '/content/comparisons', /Content/],
  [ws + '/ai/lab', /Content/],
  [ws + '/ai/lab/17', /Content/],
  [ws + '/ai/prompts/find', 'KI-Sichtbarkeit'],
  // Both moved to the tools.
  [ws + '/ai/explorer', tools],
  [ws + '/ai/checker', tools],
  [ws + '/ai/citations', 'KI-Sichtbarkeit'],
  [ws + '/ai/citations/domains', 'KI-Sichtbarkeit'],
  [ws + '/ai/tracking', 'KI-Sichtbarkeit'],
  [ws + '/ai/tracking/topics', 'KI-Sichtbarkeit'],
  [ws + '/chat', 'Fragen'],
  [ws + '/settings', settings],
]
// Links from an e-mail and the consent page of a connected program. They need a key that only
// their own flow issues (invitations, admin-users and email-change tests).
const documents = ['/invite', '/reset', '/email', '/oauth/consent']

// The stylesheets that belong to single screens. Those of @crawlfoundry/ui are always there.
async function screenStyles() {
  const folder = new URL('../../apps/web/src/', import.meta.url)
  const files = (await readdir(folder)).filter((name) => name.endsWith('.css'))
  assert.ok(files.length > 15, 'stylesheets of the screens: ' + files.length)
  return Promise.all(files.map((name) => readFile(new URL(name, folder), 'utf8')))
}

// Which classes on the page have rules in some screen's stylesheet that did not arrive.
const unstyled = (page: Page, sources: string[]) =>
  page.evaluate((sources) => {
    const rules = (list: CSSRuleList): CSSStyleRule[] =>
      [...list].flatMap((rule) => [
        ...(rule instanceof CSSStyleRule ? [rule] : []),
        ...('cssRules' in rule ? rules((rule as CSSGroupingRule).cssRules) : []),
      ])
    // Selector lists are read part by part, and an excluded class needs no rule.
    const parts = (rule: CSSStyleRule) => rule.selectorText.split(/,(?![^(]*\))/)
    const classes = (selector: string) =>
      selector.replace(/:not\([^)]*\)/g, '').match(/\.[a-zA-Z_][\w-]*/g) ?? []
    const loaded = new Set(
      [...document.styleSheets].flatMap((sheet) =>
        rules(sheet.cssRules).flatMap(parts).flatMap(classes),
      ),
    )
    const missing = new Set<string>()
    let absent = 0
    for (const source of sources) {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(source)
      for (const part of rules(sheet.cssRules).flatMap(parts)) {
        const without = classes(part).filter((name) => !loaded.has(name))
        if (!without.length) continue
        absent++
        if (document.querySelector(part)) for (const name of without) missing.add(name)
      }
    }
    return { missing: [...missing], absent }
  }, sources)

await test('the list of areas names every address without an object', () => {
  const opened = areas.map(([address]) =>
    address.replace('/w/garten-example', '/w/$ws').replace('/o/studio-nord', '/o/$org'),
  )
  const without = pathTable.filter((path) => !path.replace('$org', '').replace('$ws', '').includes('$'))
  assert.deepEqual(
    without.filter((path) => !opened.includes(path) && !documents.includes(path)),
    [],
  )
})

await test('every area opens on its own with its heading, its layout and its styles', async () => {
  const sources = await screenStyles()
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = p
  // The download is a public file, outside the browser's page table.
  const starter = await fetch(new URL(starterPath, site.origin), { redirect: 'error' })
  assert.equal(starter.status, 200)
  assert.equal(starter.headers.get('content-type'), 'application/gzip')
  assert.equal(starter.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(starter.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  const archive = Buffer.from(await starter.arrayBuffer())
  assert.equal(archive.readUInt16BE(), 0x1f8b)
  const dist = process.env.CF_WEB_DIST || join(import.meta.dirname, '../../apps/web/dist')
  assert.deepEqual(archive, await readFile(join(dist, starterPath.slice(1))))
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  try {
    await admin.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await admin.end()
  }
  const problems: string[] = []
  const check = async (address: string, heading: string | RegExp) => {
    const page = await context.newPage()
    try {
      page.setDefaultTimeout(20_000)
      page.on('pageerror', (error) => problems.push(address + ': ' + error.message))
      page.on('response', (response) => {
        const { pathname } = new URL(response.url())
        if (pathname.startsWith('/assets/') && !response.ok())
          problems.push(address + ': ' + response.status() + ' ' + pathname)
      })
      // Other screens fetched in an idle moment would bring their styles along and hide
      // what this one forgot.
      await page.addInitScript(() => {
        window.requestIdleCallback = () => 0
      })
      if (address.startsWith('/connect/'))
        await page.route('**/api/v1/connect-requests/' + request, async (route) => {
          // An answer without it comes from another release, and the page asks to be reloaded.
          const release = await page.locator('meta[name=cf-release]').getAttribute('content')
          await route.fulfill({
            headers: { 'X-Crawl-Release': release ?? '' },
            json: {
              id: request,
              origin: 'https://seo.example',
              createdAt: Date.now(),
              expiresAt: Date.now() + 600_000,
              state: 'open',
              renews: null,
            } satisfies PairRequest,
          })
        })
      const response = await page.goto(site.origin + address, { waitUntil: 'load' })
      assert.equal(response?.status(), 200, address)
      const title = typeof heading === 'string' ? new RegExp('^' + heading + '$') : heading
      await page.locator('h1').filter({ hasText: title }).first().waitFor()
      if (address.startsWith(ws + '/ai/lab'))
        await page.waitForURL(site.origin + ws + '/content/comparisons')
      await page.waitForFunction(() => !document.querySelector('.loading'))
      for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 940 })
        await verifyLayout(page, address + ' ' + width)
      }
      const { missing, absent } = await unstyled(page, sources)
      assert.ok(absent, address + ': the styles of all screens are there, so nothing is proven')
      assert.deepEqual(missing, [], address + ': classes without their styles')
    } catch (error) {
      problems.push(address + ': ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      await page.close()
    }
  }
  // Each page keeps one connection for events open, and a browser has six per server.
  const queue = areas.values()
  await Promise.all(
    [1, 2, 3].map(async () => {
      for (const [address, heading] of queue) await check(address, heading)
    }),
  )
  assert.deepEqual(problems, [])
})
