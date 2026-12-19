import assert from 'node:assert/strict'
import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { startMarketSource } from '../../tools/market-source.ts'
import { product } from './product.ts'

await test('confirm each licensed module separately and open the stored result without another external read', async () => {
  const root = resolve('.agent-work/staging')
  await mkdir(root, { recursive: true })
  await using home = await mkdtempDisposable(join(root, 'licensed-market-'))
  await using server = await startMarketSource(home.path, 'test'.repeat(10))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  let reads = 0
  await using p = await product(undefined, undefined, undefined, {
    marketGateway: async (req) => {
      assert.equal(req.url, 'https://licensed.example/v1/market/latest')
      reads++
      const response = await fetch('http://127.0.0.1:' + address.port + '/v1/market/latest', {
        method: 'POST',
        headers: req.headers ?? {},
        body: req.body ?? '',
      })
      assert.equal(response.status, 200)
      return response.text()
    },
  })
  const domain = 'shop.example'
  const info = {
    domain,
    market: { engine: 'google', market: 'AT', language: 'de', device: 'mobile', location: 'Wien' },
    origin: 'snapshot',
    partial: false,
    source: 'Marktarchiv',
    date: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
  }
  const data = {
    ...info,
    kind: 'domainSnapshot',
    depth: 20,
    rows: [{ phrase: 'Steingarten', organic: [{ position: 8, url: 'https://shop.example/garten' }] }],
  }
  const links = {
    ...info,
    kind: 'marketLinks',
    links: [
      {
        from: 'https://magazin.example/garten',
        to: 'https://shop.example/garten',
        follow: true,
        anchor: 'Blumen',
        first: null,
        lost: null,
      },
    ],
  }
  const { site, page, dialog, click, accept, visible } = p
  const region =
    '?site=' +
    site.fixture.a +
    '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=60'
  await page.goto(site.origin + '/#/domains' + region)
  await click('Domain-Daten abrufen')
  await dialog.getByText(/licensed\.example/).waitFor()
  await p.screens('market-consent')
  assert.equal(reads, 0)
  await writeFile(join(home.path, domain + '.json'), JSON.stringify([data, links]))
  await accept('Domain-Daten für 0 € abrufen und speichern')
  await page.waitForURL(/marketDoc=/)
  await visible('Vom Betreiber bereitgestellt und ohne Zusatzkosten für diese Website gespeichert.')
  assert.equal(reads, 1)
  const receipt = page.url()
  await page.goto(site.origin + '/#/domains' + region)
  await click('Domain-Daten abrufen')
  const reuse = dialog.getByRole('combobox', {
    name: 'Gespeicherte Messstände ohne erneuten Abruf öffnen',
  })
  await reuse.selectOption({ index: 1 })
  await page.waitForURL(receipt)
  assert.equal(reads, 1)
  await page.goto(site.origin + '/#/backlinks' + region)
  await click('Linkdaten abrufen')
  assert.equal(reads, 1)
  await accept('Linkdaten für 0 € abrufen und speichern')
  // The saved analysis has its readable address (ADR 0010).
  await page.waitForURL(/\/backlinks\/analyses\/\d+/)
  await visible('1 von 1 Links')
  await page.reload()
  await visible('1 von 1 Links')
  assert.equal(reads, 2)
  p.clean()
})
