import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { MarketLink, MarketLinks } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('domain activity opens the matching inventory, exact anchor and referrer evidence, and comparable domains', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, click } = p
  const owner = await featureClient(site, 'owner')
  const now = Date.now()
  const date = (ago: number) => new Date(now - ago * 86400000).toISOString().slice(0, 10)
  const source = 'https://magazin.example/ausgabe'
  const link: MarketLink = {
    from: source,
    to: 'https://shop.example/rosen',
    anchor: 'Rosen',
    follow: true,
    first: null,
    lost: null,
  }
  async function save(ago: number, links: MarketLink[]) {
    const body: MarketLinks = {
      kind: 'marketLinks',
      domain: 'shop.example',
      market: { market: 'DE', language: 'de', device: 'mobile', engine: 'google', location: 'Berlin' },
      source: 'Linkarchiv',
      sourceVersion: 'v1',
      origin: 'snapshot',
      partial: false,
      date: date(ago),
      links,
    }
    const id = randomUUID()
    await ok(
      await owner.call('documents/save', {
        id,
        title: 'Linkarchiv ' + date(ago),
        body,
        maximumCents: 0,
        version: null,
      }),
    )
    return id
  }
  const lost = 'https://archiv.example/seite'
  await save(5, [{ ...link, from: lost }])
  const id = await save(1, [
    { ...link, first: date(2), status: 404 },
    { ...link, from: 'https://magazin.example/alt', anchor: 'Rosen kaufen', first: date(7) },
    { ...link, from: lost, lost: date(3) },
    { ...link, from: 'https://archiv.example/frueher', lost: date(7) },
  ])
  const domain =
    site.origin +
    '/#/backlinks?site=' +
    site.fixture.a +
    '&term=shop.example&kwMarket=DE&kwLanguage=de&kwDevice=mobile&kwLocation=Berlin&zeit=7&linkDoc=' +
    id
  await page.goto(domain)
  const counts = page.locator('.bl-counts')
  await counts.getByRole('button', { name: /Zuerst gesehen.*1$/ }).click()
  await visible('1 von 3 Links')
  // The saved link stand has its readable address (ADR 0010).
  assert.match(page.url(), /\/backlinks\/analyses\/\d+\?/)
  for (const part of ['kwDevice=mobile', 'kwLocation=Berlin', 'status=new'])
    assert.ok(page.url().includes(part))
  await click(source)
  await click('Nur dieser Linktext')
  await visible('2 von 3 Links')
  await page.locator('.bl-focus').getByText('Rosen', { exact: true }).waitFor()
  await click(source)
  await click('Nur diese verweisende Domain')
  await page.locator('.bl-focus').getByText('magazin.example', { exact: true }).waitFor()
  await visible('https://magazin.example/alt')
  assert.doesNotMatch(page.url(), /magazin|Rosen/)
  // Back to the whole saved link stand.
  await page.goto(domain)
  await counts.getByRole('button', { name: /Verloren.*1$/ }).click()
  await visible('1 von 3 Links')
  await visible(lost)
  await click('Verweisende Domains vergleichen')
  await click('Domains nur im neueren Stand · 1')
  const changes = page.locator('.bl-changes')
  await changes.getByRole('button', { name: 'magazin.example', exact: true }).click()
  await changes.getByRole('button', { name: source, exact: true }).click()
  await changes.getByRole('link', { name: link.to, exact: true }).waitFor()
  await page.setViewportSize({ width: 375, height: 900 })
  await verifyLayout(page, 'referring domain evidence')
  await switchLanguage(page, 'EN')
  await visible('Compare referring domains')
  await page.goto(domain)
  await page.getByRole('button', { name: /Links to 404 or 410.*1$/ }).click()
  await visible('1 of 3 links')
  await click(source)
  await visible('HTTP 404')
  p.clean()
})
