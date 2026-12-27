import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

await test('a stored list without a release is explained and only bought on purpose', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own } = await backlinkWorkspace(p)
  const foreign = 'rivale.example'
  // Only the names of the closed lists are played, everything else is the real answer.
  await page.route('**/backlinks/prices', async (route) => {
    const response = await route.fetch()
    const json: unknown = await response.json()
    assert.ok(json && typeof json === 'object')
    return route.fulfill({
      response,
      json: BacklinkPrices.parse({ ...json, withheld: ['referrers', 'anchors'] }),
    })
  })
  const asked: unknown[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/backlinks/preview')) asked.push(request.postDataJSON())
  })
  const start = site.origin + '/#/backlinks?site=' + ws
  const note =
    'Sie sind gespeichert. Der Betreiber kann die Anzeige klären. Ein neuer Abruf kostet noch einmal.'
  const cents = async () => {
    const text = await dialog.locator('.ln-sum').innerText()
    const price = /(\d+),(\d\d)\s€/.exec(text)
    assert.ok(price, text)
    return Number(price[1]) * 100 + Number(price[2])
  }
  const fetch = page.getByRole('button', { name: 'Daten holen' })
  const links = dialog.locator('.ln-pack').filter({ hasText: 'Zielseiten' })

  // The start says why nothing shows. The closed package is not chosen and not part of the price.
  await page.goto(start)
  await visible(note)
  await fetch.click()
  await links.getByText('Gespeichert, hier nicht freigegeben. Ein neuer Abruf kostet noch').waitFor()
  assert.equal(await links.getByRole('checkbox').isChecked(), false)
  const before = await cents()
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await dialog.getByRole('button', { name: /^Holen · / }).waitFor()
  assert.deepEqual(asked, [{ domain: own.domain, packages: ['overview'] }])
  // Chosen on purpose it can be bought.
  await dialog.getByRole('button', { name: 'Zurück' }).click()
  await links.locator('label').click()
  assert.ok((await cents()) > before)
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await dialog.getByRole('button', { name: /^Holen · / }).waitFor()
  assert.deepEqual(asked.at(-1), { domain: own.domain, packages: ['overview', 'links'] })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Verwerfen' }).click()
  await dialog.waitFor({ state: 'detached' })

  // The choice belongs to one domain. The next one starts without its closed package.
  await page.goto(start + '&blDomain=' + foreign)
  await visible(note)
  await fetch.click()
  await links.waitFor()
  assert.equal(await links.getByRole('checkbox').isChecked(), false)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // The lists of the domain say the same, and only the closed ones.
  const closed = page.getByText('Diese Daten sind hier nicht freigegeben')
  await page.goto(start + '&blDomain=' + foreign + '&blTable=domains')
  await closed.waitFor()
  await visible(note)
  assert.equal(await page.getByText('Die Links fehlen noch').count(), 0)
  // The same button leads to the package, ticked because a person asked for it.
  await page.getByRole('button', { name: 'Links holen' }).click()
  await links.waitFor()
  assert.ok(await links.getByRole('checkbox').isChecked())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.goto(start + '&blDomain=' + foreign + '&blTable=links')
  await page.getByText('Die Links fehlen noch').waitFor()
  assert.equal(await closed.count(), 0)
  // The referring domains of a folder come from the links, so the closed list does not matter.
  await page.goto(start + '&blDomain=' + foreign + '&blTable=domains&tgScope=folder&tgPath=/magazin')
  await page
    .getByText('Für Ordner und Seiten braucht diese Liste gespeicherte Links der Domain.')
    .waitFor()

  // With figures of the domain at hand the page itself stays open.
  await seedBacklinks(site.urls.migrate, ws, own.domain, [], {
    only: (title) => title === 'Linkprofil' || title.startsWith('Linkverlauf'),
  })
  await page.goto(start)
  await page.reload()
  await page.getByRole('region', { name: 'Neu und verloren' }).getByText(note).waitFor()
  p.clean()
})
