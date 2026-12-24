// Readable addresses in the shell (ADR 0010, plan 8.17 F): the organization shows its
// address to its owner, and navigation is made of real links. A plain click stays in
// the app, a middle click opens the readable address in a new tab.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'

await test('organization address and real navigation links', async () => {
  await using browser = await product(undefined, undefined, undefined, { open: false })
  const { page, context, site, clean } = browser
  const main = page.getByRole('main')

  await page.goto(site.origin + '/o/studio-nord/settings')
  await main.getByRole('heading', { name: 'Adresse', exact: true }).waitFor()
  await main.getByText('studio-nord', { exact: false }).first().waitFor()

  await page.goto(site.origin + '/')
  await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
  const nav = page.getByRole('navigation', { name: 'Navigation' }).first()
  const overview = nav.getByRole('link', { name: 'Übersicht', exact: true })
  const address = await overview.getAttribute('href')
  assert.match(address ?? '', /^\/o\/studio-nord\/w\/[a-z0-9-]+$/)
  assert.equal(await nav.getByRole('link', { name: 'Dashboard', exact: true }).getAttribute('href'), '/')
  const before = page.url()
  const [tab] = await Promise.all([context.waitForEvent('page'), overview.click({ button: 'middle' })])
  await tab.waitForLoadState()
  assert.equal(new URL(tab.url()).pathname, address)
  await tab.close()
  assert.equal(page.url(), before)

  // A plain click navigates inside the running app without a reload.
  const origin = await page.evaluate(() => performance.timeOrigin)
  await overview.click()
  await page.waitForURL((url) => url.pathname === address)
  assert.equal(await page.evaluate(() => performance.timeOrigin), origin)
  assert.equal(await overview.getAttribute('aria-current'), 'page')

  // Organization tabs and its settings sections are links as well.
  await page.goto(site.origin + '/o/studio-nord/settings')
  const general = main
    .getByRole('group', { name: 'Organisation Studio Nord' })
    .getByRole('link', { name: 'Allgemein', exact: true })
  assert.equal(await general.getAttribute('href'), '/o/studio-nord/settings')
  await page.goto(site.origin + '/o/studio-nord/team')
  const tabs = page.locator('nav.tabs a.btn')
  await tabs.first().waitFor()
  assert.ok((await tabs.count()) > 1)
  for (const href of await tabs.evaluateAll((links) => links.map((a) => a.getAttribute('href'))))
    assert.match(href ?? '', /^\/o\/studio-nord(\/|$)/)
  clean()
})
