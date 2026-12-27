import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { MarketLink } from '@crawlfoundry/contracts/documents'
import { CheckEntry, CheckPage, CheckPageQuery } from '@crawlfoundry/contracts/domain-checks'
import { product } from './product.ts'

// The single links of a backlink check: what stands around a link and where it sits on its page.
const day = '2026-12-20'
const domain = 'garten.example'
const number = 7
const market = { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' }
const base = { domain, date: day, market, partial: false, source: 'Links', delivery: 'purchase' }
const hosts = [
  'wiese',
  'balkonglueck',
  'landlust-forum',
  'gartenmagazin',
  'hochbeet-profi',
  'stadtgruen',
]
const links: MarketLink[] = Array.from({ length: 23 }, (_, i) => ({
  from: `https://${hosts[i % 6]}.example/ratgeber/beitrag-${i + 1}/`,
  to: `https://${domain}${['/', '/hochbeet/', '/alt/aktion-2023/'][i % 3]}`,
  anchor: i % 5 === 4 ? null : ['Garten Example', 'Hochbeet bauen', 'zur Anleitung'][i % 3]!,
  follow: i % 4 !== 1,
  first: i % 6 === 0 ? '2026-11-20' : '2024-03-11',
  lost: null,
  status: i % 3 === 2 ? 404 : 200,
  authority: { name: 'Seitenrang', value: 70 - i * 2, max: 100 },
  type: i % 5 === 4 ? 'image' : 'text',
  position: (['content', 'footer', 'sidebar'] as const)[i % 3]!,
  title: `Hochbeet richtig befüllen, Teil ${i + 1}`,
  before: 'Wer gleich loslegen will, findet eine gute Anleitung mit Maßen bei',
  after: 'und braucht dafür nur ein Wochenende.',
  domainRank: 640 - i * 11,
  seen: '2026-12-18',
}))
// One from a time before titles, words and places were stored.
links.push({
  from: 'https://alt.example/liste',
  to: `https://${domain}/`,
  anchor: 'Garten',
  follow: true,
  first: null,
  lost: null,
})
const rows = {
  linkTotals: [{ links: 840, domains: 96, rank: 412 }],
  referrers: hosts.map((host, i) => ({ domain: host + '.example', links: 4, rank: 640 - i * 11 })),
  links,
}
type Module = keyof typeof rows
const held = (module: Module, total: number) => ({
  ...{ day, rows: rows[module].length, total, pages: 1, next: false },
})
const modules = { linkTotals: held('linkTotals', 1), referrers: held('referrers', 96) }

await test('single links show their page, their words and their place beside the list', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, page, screens } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  let withLinks = true
  const entry = () =>
    CheckEntry.parse({
      ...{ number, kind: 'links', domain, market: 'global', state: 'complete', reason: null },
      ...{ asked: {}, simulated: true, createdAt: Date.parse(day), own: true, manages: true },
      wanted: [{ module: 'linkTotals', rows: 1 }],
      figures: [{ rank: 412, links: 840, domains: 96 }],
      modules: { ...modules, ...(withLinks && { links: held('links', 840) }) },
      cost: null,
    })
  await page.route(/\/checks\/entry$/, (route) => route.fulfill({ headers, json: entry() }))
  await page.route(/\/checks\/page$/, (route) => {
    const module = CheckPageQuery.parse(route.request().postDataJSON()).module as Module
    const body =
      module === 'links'
        ? { ...base, kind: 'marketLinks', origin: 'snapshot', total: 840, partial: true, links }
        : { ...base, kind: 'linkReport', report: { type: module, rows: rows[module] } }
    const json = CheckPage.parse({
      ...{ module, page: 1, day, rows: rows[module].length, total: held(module, 840).total },
      ...{ free: false, body, figures: null },
    })
    return route.fulfill({ headers, json })
  })
  const path = site.origin + '/o/studio-nord/checks/' + number
  await page.goto(path)
  const both = page.getByRole('group', { name: 'Domains oder einzelne Links' })
  await both.getByRole('button', { name: 'Einzelne Links' }).click()
  const card = page.locator('.tk-links')
  const list = card.locator('.ln-table tbody tr')
  await card.getByText('24 von 840 Links geladen').waitFor()
  await screens('check-links')

  // The words around the link, its place and the missing target open beside the list.
  const filter = card.getByRole('group', { name: 'Links filtern' })
  await filter.getByRole('button', { name: 'Ziel fehlt 7' }).click()
  assert.equal(await list.count(), 7)
  await list.first().getByRole('button', { name: 'Hochbeet richtig befüllen, Teil 3' }).click()
  const side = card.getByRole('region', { name: 'Hochbeet richtig befüllen, Teil 3' })
  await side.getByText('Wer gleich loslegen will').waitFor()
  await side.getByText('Seite fehlt').waitFor()
  assert.equal(
    await side.getByRole('link', { name: 'Seite öffnen' }).getAttribute('href'),
    'https://landlust-forum.example/ratgeber/beitrag-3/',
  )
  await screens('check-links-open')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await screens('check-links-open-dark')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  // The keyboard leads out of the pane and back to the row it came from.
  await page.keyboard.press('Escape')
  await side.waitFor({ state: 'detached' })
  await filter.getByRole('button', { name: /^Alle/ }).click()
  const saving = page.waitForEvent('download')
  await card.getByRole('button', { name: 'Exportieren', exact: true }).click()
  const file = (await readFile(await (await saving).path(), 'utf8')).trim().split(/\r?\n/)
  assert.equal(file.length, 25)
  // A link from before says what it knows and nothing else.
  await card.getByRole('button', { name: 'Nächste Seite' }).click()
  await card.getByRole('button', { name: 'Seite 3', exact: true }).click()
  await card.getByRole('button', { name: /alt\.example/ }).click()
  await card.locator('.ln-side').getByText('Garten', { exact: true }).first().waitFor()
  assert.equal(await card.locator('.ln-side').getByText('Seite fehlt').count(), 0)

  // A check without single links offers no switch to an empty list.
  withLinks = false
  await page.goto(path + '?again=1')
  await page.getByRole('heading', { name: 'Verweisende Domains' }).waitFor()
  assert.equal(await both.count(), 0)
  p.clean()
})
