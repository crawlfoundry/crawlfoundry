// The menu at the top right: who I am, where I am and what I can set, each once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Organization } from '@crawlfoundry/contracts/organization'
import { accessibility, verifyLayout, windowSizes } from './checks.ts'
import { product } from './product.ts'

// The open menu lies within the screen and never scrolls.
async function everywhere(page: Page, name: string) {
  const before = page.viewportSize()!
  const menu = page.locator('.account-menu:popover-open')
  for (const [width, height] of windowSizes) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, name + ' ' + width)
    const { box, more } = await menu.evaluate((pop) => ({
      box: pop.getBoundingClientRect().toJSON() as DOMRect,
      more: pop.scrollHeight - pop.clientHeight,
    }))
    const where = `${name} ${width}: ${JSON.stringify(box)}`
    assert.ok(box.top >= 0 && box.left >= 0 && box.right <= width && box.bottom <= height, where)
    assert.ok(more <= 1, name + ' scrolls by ' + more)
    if (!process.env.CF_SHOTS) continue
    const theme = await page.evaluate(() => document.documentElement.dataset.theme)
    for (const look of ['dark', 'light']) {
      await page.evaluate((next) => (document.documentElement.dataset.theme = next), look)
      await page.screenshot({
        path: `.agent-work/staging/browser/fenster-${name}-${width}-${look === 'dark' ? 'dunkel' : 'hell'}.png`,
        animations: 'disabled',
      })
    }
    await page.evaluate((next) => (document.documentElement.dataset.theme = next), theme)
  }
  await page.setViewportSize(before)
}
const focused = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement
    return at?.getAttribute('aria-label') ?? at?.querySelector('.truncate')?.textContent ?? ''
  })

await test('the menu names the person and holds every setting of the account once', async () => {
  await using p = await product()
  const { page, site, clean } = p
  const button = page.locator('.top .avatar')
  const menu = page.locator('.account-menu')
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true })
  const choice = (name: string) => menu.getByRole('menuitemradio', { name, exact: true })
  // The top bar keeps neither the language nor the colours, and the account page has no copy.
  assert.equal(
    await page
      .locator('.top')
      .getByRole('button', { name: /Darstellung|Sprache/ })
      .count(),
    0,
  )

  await button.focus()
  await page.keyboard.press('Enter')
  await menu.waitFor()
  await menu.getByText('Robin Keller', { exact: true }).waitFor()
  await menu.getByText('owner@demo.example', { exact: true }).waitFor()
  await menu.getByText('Studio Nord', { exact: true }).waitFor()
  assert.equal(await item('Betreiber').count(), 0)
  await accessibility(page)
  await everywhere(page, 'konto')

  // Down, up, to the end and back: every entry is reachable without a mouse.
  await page.keyboard.press('Home')
  assert.equal(await focused(page), 'Mein Konto')
  await page.keyboard.press('ArrowDown')
  assert.equal(await focused(page), 'Team und Guthaben')
  await page.keyboard.press('End')
  assert.equal(await focused(page), 'Abmelden')
  await page.keyboard.press('ArrowUp')
  assert.equal(await focused(page), 'English')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await button.evaluate((element) => element === document.activeElement))

  // A choice applies at once, stays visible in the open menu and is stored for every browser.
  await button.click()
  await choice('Dunkel').click()
  await page.locator('html[data-theme=dark]').waitFor()
  assert.equal(await choice('Dunkel').getAttribute('aria-checked'), 'true')
  await choice('English').click()
  await page.locator('html[lang=en]').waitFor()
  await menu.getByRole('menuitem', { name: 'My account' }).waitFor()
  const stored = async () =>
    Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json()).appearance
      ?.choice
  for (let i = 0; i < 50 && (await stored())?.locale !== 'en'; i++) await page.waitForTimeout(50)
  assert.partialDeepStrictEqual(await stored(), { locale: 'en', theme: 'dark' })
  // Following the device is a choice of its own.
  await choice('Same as device').click()
  await page.locator('html[data-theme=light]').waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html[data-theme=dark]').waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.reload()
  await page.locator('html[lang=en][data-theme=light]').waitFor()

  // Without the server the page keeps the choice and the menu says that the account does not.
  await button.click()
  assert.equal(await choice('Same as device').getAttribute('aria-checked'), 'true')
  const height = (await menu.boundingBox())?.height
  await page.route('**/api/v1/account', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  )
  await choice('Deutsch').click()
  await menu.getByRole('alert').getByText('Nicht gespeichert').waitFor()
  assert.equal((await menu.boundingBox())?.height, height)
  await everywhere(page, 'konto-fehler')
  await page.unroute('**/api/v1/account')
  await choice('Deutsch').click()
  await menu.getByRole('alert').waitFor({ state: 'detached' })

  // Each entry leads to its page and closes the menu.
  await item('Mein Konto').click()
  await page.waitForURL(/\/account$/)
  await menu.waitFor({ state: 'hidden' })
  const main = page.getByRole('main')
  await main.getByText('owner@demo.example', { exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: /^(?:English|Dunkel|Hell)$/ }).count(), 0)
  await button.click()
  await item('Abmelden').click()
  await page.getByRole('button', { name: 'Demo öffnen' }).waitFor()
  // Before the sign-in only the language is a choice.
  assert.equal(await page.getByRole('button', { name: 'English', exact: true }).count(), 1)
  assert.equal(
    await page.getByRole('button', { name: /^(?:Dunkel|Hell|Dunkle Darstellung)$/ }).count(),
    0,
  )
  await verifyLayout(page, 'sign-in')
  await accessibility(page)
  if (process.env.CF_SHOTS)
    await page.screenshot({ path: '.agent-work/staging/browser/fenster-anmeldung-1440-hell.png' })
  clean()
})

await test('switching respects report access, billing access and the selected balance', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site } = p
  const other = randomUUID()
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch()
    const data = Dashboard.parse(await response.json())
    const first = data.directory?.organizations[0]
    assert.ok(first && data.directory)
    const member = { ...first, role: 'member', solo: false, billing: false, level: 'read' }
    data.directory.organizations.push(
      Organization.parse({
        ...member,
        organizationId: randomUUID(),
        slug: 'gast',
        name: 'Gast',
        level: 'customer',
      }),
      Organization.parse({
        ...member,
        organizationId: randomUUID(),
        slug: 'kasse',
        name: 'Kasse',
        scope: 'none',
        billing: true,
      }),
      Organization.parse({ ...member, organizationId: other, slug: 'ost', name: 'Studio Ost' }),
    )
    await route.fulfill({ response, json: data })
  })
  await page.goto(site.origin)
  await page.locator('.top .header-funds').waitFor()
  await page.locator('.top .avatar').click()
  const menu = page.locator('.account-menu')
  await menu.getByRole('menuitem', { name: /Studio Nord/ }).click()
  const choice = (name: RegExp) => menu.getByRole('menuitemradio', { name })
  assert.match((await choice(/Gast/).getAttribute('href')) ?? '', /\/o\/gast\/reports$/)
  assert.match((await choice(/Kasse/).getAttribute('href')) ?? '', /\/o\/kasse\/funds$/)
  await choice(/Studio Ost/).click()
  await page.waitForURL((url) => ['ost', other].includes(url.searchParams.get('org') ?? ''))
  await page.locator('.top .header-funds').waitFor({ state: 'detached' })
})

await test('many organizations fit the same menu, a field finds the others', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site } = p
  const names = [
    'Studio Nord',
    'Küste & Kanal',
    'Agentur mit einem ausgesprochen langen Namen GmbH & Co. KG',
  ]
  let extra = 2
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch()
    const data = (await response.json()) as {
      directory: { organizations: { organizationId: string; name: string; slug?: string }[] }
    }
    const [first] = data.directory.organizations
    for (let i = 1; first && i <= extra; i++)
      data.directory.organizations.push({
        ...first,
        organizationId: randomUUID(),
        name: names[i] ?? 'Agentur ' + String(i),
        ...(first.slug && { slug: 'agentur-' + String(i) }),
      })
    await route.fulfill({ response, json: data })
  })
  const button = page.locator('.top .avatar')
  const menu = page.locator('.account-menu')
  const list = menu.getByRole('menuitemradio')
  await page.goto(site.origin + '/account')
  await button.click()
  await menu.getByRole('menuitem', { name: /Studio Nord/ }).press('Enter')
  await menu.getByText('Organisation wechseln', { exact: true }).waitFor()
  assert.equal(await list.count(), 3)
  await accessibility(page)
  await everywhere(page, 'konto-wechseln')
  // Back with the arrow, on the entry that led here.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowLeft')
  await menu.getByRole('menuitem', { name: 'Mein Konto' }).waitFor()
  await page.keyboard.press('Escape')

  extra = 40
  await page.reload()
  await button.click()
  await menu.getByRole('menuitem', { name: /Studio Nord/ }).click()
  const find = menu.getByRole('textbox', { name: 'Organisation suchen' })
  await find.waitFor()
  assert.ok(await find.evaluate((field) => field === document.activeElement))
  await everywhere(page, 'konto-viele')
  const height = (await menu.boundingBox())?.height
  await find.fill('agentur 38')
  await list.filter({ hasText: 'Agentur 38' }).waitFor()
  assert.equal(await list.count(), 1)
  assert.equal((await menu.boundingBox())?.height, height)
  await find.fill('gibt es nicht')
  await menu.getByText('Keine Organisation mit diesem Namen').waitFor()
  assert.equal((await menu.boundingBox())?.height, height)
  await everywhere(page, 'konto-ohne-treffer')
  await find.fill('küste')
  await list.first().click()
  await menu.waitFor({ state: 'hidden' })
  await page.waitForURL(/agentur-1|org=/)
})
