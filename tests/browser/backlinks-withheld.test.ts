import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { product } from './product.ts'
import { backlinkWorkspace } from './backlinks-seed.ts'

await test('a stored list without a release is explained and only bought on purpose', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own } = await backlinkWorkspace(p)
  const foreign = 'rivale.example'
  // Only the names of the closed lists are played, everything else is the real answer.
  await page.route('**/backlinks/prices*', async (route) => {
    const response = await route.fetch()
    const json: unknown = await response.json()
    assert.ok(json && typeof json === 'object')
    return route.fulfill({
      response,
      json: BacklinkPrices.parse({ ...json, withheld: ['referrers', 'anchors'] }),
    })
  })
  const asked: string[] = []
  page.on('request', (request) => {
    if (!request.url().endsWith('/quote-market')) return
    const { report } = QuoteMarket.parse(request.postDataJSON())
    asked.push(report?.type ?? 'links')
  })
  const note = page.getByText(
    'Verweisende Domains, Ankertexte: gespeichert, die Anzeige ist aber gerade nicht freigegeben. Der Betreiber kann das klären. Ein neuer Abruf kostet noch einmal.',
  )
  const cents = async (label: RegExp) => {
    const text = (await page.getByRole('button', { name: label }).first().textContent()) ?? ''
    const price = /(\d+),(\d\d)\s€/.exec(text)
    assert.ok(price, text)
    return Number(price[1]) * 100 + Number(price[2])
  }

  // The entry: the closed sources are not chosen and not part of the price.
  await page.goto(site.origin + '/#/backlinks?site=' + ws)
  await note.waitFor()
  const tile = (name: string) => page.getByRole('checkbox', { name, exact: true })
  assert.equal(await tile('Verweisende Domains').isChecked(), false)
  assert.equal(await tile('Anker und Seiten').isChecked(), false)
  assert.equal(await tile('Einzelne Links').isChecked(), true)
  const before = await cents(/^Prüfen · /)
  // Chosen on purpose the list can be bought.
  await tile('Verweisende Domains').check()
  assert.ok((await cents(/^Prüfen · /)) > before)
  await page
    .getByRole('button', { name: /^Prüfen · / })
    .first()
    .click()
  await dialog.getByRole('columnheader', { name: 'Baustein' }).waitFor()
  await dialog.getByRole('rowheader', { name: /^Verweisende Domains/ }).waitFor()
  assert.ok(asked.includes('referrers') && !asked.includes('anchors'))
  await page.keyboard.press('Escape')

  // The choice belongs to one domain. The next one starts without its closed lists.
  const input = page.locator('.bl3-domain input')
  const closed = (checked: boolean) =>
    page.getByRole('checkbox', { name: 'Verweisende Domains', exact: true, checked }).waitFor()
  for (const name of [foreign, 'zweite.example']) {
    const answer = page.waitForResponse(
      (r) => r.url().includes('/backlinks/prices') && !!r.request().postData()?.includes(name),
    )
    await input.fill(name)
    await answer
    await note.waitFor()
    await closed(false)
    await tile('Verweisende Domains').check()
    await closed(true)
  }

  // The situation of a domain and its list say the same.
  for (const target of [own.domain, foreign]) {
    await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + target)
    await note.waitFor()
    assert.equal(await tile('Verweisende Domains').isChecked(), false, target)
    // A stored list is named, so nothing says that none is stored.
    assert.equal(await page.getByText('Noch kein gespeicherter Stand').count(), 0, target)
  }
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + foreign + '&blTable=domains')
  await page
    .getByText(
      'Diese Liste ist gespeichert, ihre Anzeige ist aber gerade nicht freigegeben. Der Betreiber kann das klären. Ein neuer Abruf kostet noch einmal.',
      { exact: true },
    )
    .waitFor()
  assert.equal(await page.getByText('Diese Liste ist noch nicht abgerufen').count(), 0)
  // A list that was never bought keeps its own text.
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + foreign + '&blTable=links')
  await page.getByText('Diese Liste ist noch nicht abgerufen').waitFor()
  // The referring domains of a folder come from the links, so the closed list does not matter.
  await page.goto(
    site.origin +
      '/#/backlinks?site=' +
      ws +
      '&blDomain=' +
      foreign +
      '&blTable=domains&tgScope=folder&tgPath=/magazin',
  )
  await page
    .getByText('Für Ordner und Seiten braucht diese Liste gespeicherte Links der Domain.')
    .waitFor()
  p.clean()
})
