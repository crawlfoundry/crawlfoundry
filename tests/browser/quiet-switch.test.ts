// A person who changes what they may see keeps the page they are on. In the dark look no picture
// of it is light, not even while a document loads.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { addClient } from './clients.ts'
import { product } from './product.ts'
import { switchTheme } from './language.ts'

// The share of light pixels in every picture the browser draws meanwhile.
async function light(page: Page, act: () => Promise<unknown>) {
  const session = await page.context().newCDPSession(page)
  const pictures: string[] = []
  session.on('Page.screencastFrame', ({ data, sessionId }) => {
    pictures.push(data)
    session.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
  })
  await session.send('Page.startScreencast', { format: 'png', maxWidth: 480, maxHeight: 480 })
  await act()
  await delay(300)
  await session.send('Page.stopScreencast')
  await session.detach()
  assert.ok(pictures.length > 1, 'The browser drew ' + pictures.length + ' pictures')
  const reader = await page.context().newPage()
  try {
    return await reader.evaluate(async (all) => {
      const shares: number[] = []
      for (const data of all) {
        const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')
        if (!canvas) throw new Error('No canvas')
        canvas.drawImage(image, 0, 0)
        const pixels = canvas.getImageData(0, 0, image.width, image.height).data
        let bright = 0
        for (let at = 0; at < pixels.length; at += 4)
          if ((pixels[at] ?? 0) + (pixels[at + 1] ?? 0) + (pixels[at + 2] ?? 0) > 600) bright++
        shares.push((bright * 4) / pixels.length)
      }
      return shares
    }, pictures)
  } finally {
    await reader.close()
  }
}
// Text and marks stay far below this, a light surface far above.
const dark = (shares: number[], what: string) =>
  assert.ok(Math.max(...shares) < 0.1, what + ': ' + shares.map((share) => share.toFixed(2)).join(' '))

// Notes every change of the document, also those between two pictures.
async function watch(page: Page) {
  await page.evaluate(() => {
    const main = document.querySelector('main')
    const seen = { loading: 0, light: 0, left: 0 }
    Object.assign(window, { seen })
    new MutationObserver(() => {
      if (document.querySelector('#root > .entry > .loading')) seen.loading++
      if (document.documentElement.dataset.theme !== 'dark') seen.light++
      if (document.querySelector('main') !== main) seen.left++
    }).observe(document, { subtree: true, childList: true, attributes: true })
  })
  return () => page.evaluate(() => Reflect.get(window, 'seen') as Record<string, number>)
}

await test('the switches of the operator change the page in place, and a dark page stays dark', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { page, site, dialog, accept } = app
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  await page.setViewportSize({ width: 1440, height: 520 })
  await page.goto(site.origin + '/admin/system')
  const main = page.getByRole('main')
  const heading = page.getByRole('heading', { name: 'System', level: 1 })
  const modules = main.locator('details').filter({ hasText: 'Verfügbare Module' })
  await modules.locator('summary').click()
  const link = page.getByRole('navigation').getByRole('link', { name: 'Backlinks' })
  await link.waitFor()
  await switchTheme(page, 'dark')
  await page.locator('html[data-theme=dark]').waitFor()

  // The new access takes its time, so nothing hides behind a fast answer.
  await page.route('**/api/v1/dashboard', async (route) => {
    await delay(400)
    await route.continue().catch(() => undefined)
  })
  const module = (name: string) => modules.getByRole('button', { name: name + ': Backlinks' })
  const place = () => page.evaluate(() => window.scrollY)
  const focused = (what: ReturnType<typeof module>) =>
    what.evaluate((element) => element === document.activeElement)
  await module('Deaktivieren').scrollIntoViewIfNeeded()
  const top = await place()
  assert.ok(top > 0)
  const seen = await watch(page)
  for (const [now, next] of [
    ['Deaktivieren', 'Aktivieren'],
    ['Aktivieren', 'Deaktivieren'],
  ] as const) {
    const shares = await light(page, async () => {
      await module(now).click()
      await accept(now)
      await dialog.locator('.spin').waitFor()
      await dialog.waitFor({ state: 'detached' })
      await module(next).waitFor()
    })
    dark(shares, now)
    assert.ok(await focused(module(next)), 'the focus stays on the switch')
    assert.equal(await link.count(), next === 'Aktivieren' ? 0 : 1)
    assert.ok(await modules.evaluate((element) => (element as HTMLDetailsElement).open))
    assert.equal(await place(), top)
  }

  const allowed = main.getByRole('checkbox', { name: 'Mitglieder dürfen eigene Organisationen anlegen' })
  await allowed.scrollIntoViewIfNeeded()
  const there = await place()
  for (const next of [false, true]) {
    const shares = await light(page, async () => {
      await allowed.click()
      await main.getByText('Wird gespeichert …', { exact: true }).waitFor()
      // It shows the new value at once and does not fall back meanwhile.
      assert.equal(await allowed.isChecked(), next)
      await main.getByText('Wird gespeichert …', { exact: true }).waitFor({ state: 'detached' })
    })
    dark(shares, 'own organizations')
    assert.equal(await allowed.isChecked(), next)
    assert.ok(await focused(allowed), 'the focus stays on the box')
    assert.equal(await place(), there)
  }
  assert.deepEqual(await seen(), { loading: 0, light: 0, left: 0 })
  await page.screenshot({ path: '.agent-work/staging/browser/quiet-switch.png' })

  // A new document knows the look before the session answers.
  dark(
    await light(page, async () => {
      await page.reload()
      await heading.waitFor()
    }),
    'reload',
  )
  // So does the sign-in after it.
  dark(
    await light(page, async () => {
      await page.getByRole('button', { name: 'Konto · RK' }).click()
      await page.getByRole('menuitem', { name: 'Abmelden' }).click()
      await page.locator('main.entry-page').waitFor()
      await page.reload()
      await page.getByRole('button', { name: 'Demo öffnen' }).waitFor()
    }),
    'sign-in',
  )
  app.clean()
})

await test('a website the person closes leaves with its data, and nothing brings it back', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { page, site, dialog, accept } = app
  const main = page.getByRole('main')
  await page.goto(site.origin + '/o/studio-nord/w/garten-example/audit')
  await page.getByRole('heading', { name: 'Site Audit' }).waitFor()
  await page.locator('aside').getByRole('link', { name: 'Einstellungen', exact: true }).click()
  await switchTheme(page, 'dark')
  const remove = main.getByRole('button', { name: 'Löschen', exact: true })
  await remove.waitFor()
  const seen = await watch(page)
  dark(
    await light(page, async () => {
      await remove.click()
      await accept('Weiter')
      await dialog.getByLabel('Bestätigung').fill('garten.example')
      await accept('In den Papierkorb')
      await page
        .locator('.closure-toast')
        .getByText(/liegt im Papierkorb/)
        .waitFor()
      await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor()
      await main.locator('.db-registry').getByText('radhaus.example', { exact: true }).waitFor()
    }),
    'trash',
  )
  assert.equal((await seen()).loading, 0)
  const registry = main.locator('.db-registry')
  await registry.getByText('garten.example', { exact: true }).waitFor({ state: 'detached' })
  for (let step = 0; step < 2; step++) {
    await page.goBack()
    await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
    assert.equal(await main.getByText('garten.example').count(), 0)
  }
  app.clean()
})

await test('access withdrawn during an own command goes although the command still waits', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { site, context } = app
  const { editor, org } = site.fixture
  await app.grant(editor.subject, {
    role: 'admin',
    level: 'manage',
    scope: 'all',
    billing: true,
    targets: [],
  })
  await addClient(app.page, site.origin, org, 'Gartenbau', [])
  const browser = context.browser()
  assert.ok(browser)
  const other = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const login = await other.request.post(site.origin + '/api/v1/demo', {
      headers: { origin: site.origin },
      data: { profile: 'editor' },
    })
    assert.equal(login.status(), 200)
    const page = await other.newPage()
    page.setDefaultTimeout(20_000)
    await page.goto(site.origin)
    const command = Promise.withResolvers<void>()
    await page.route('**/organizations/*/change', async (route) => {
      await command.promise
      await route.continue().catch(() => undefined)
    })
    await page.getByRole('main').getByRole('button', { name: 'Kunden zuordnen' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Website' }).selectOption({ label: 'garten.example' })
    await dialog.getByRole('combobox', { name: 'Kunde' }).selectOption({ label: 'Gartenbau' })
    for (let step = 0; step < 2; step++) await dialog.getByRole('button', { name: 'Weiter' }).click()
    const sent = page.waitForRequest('**/organizations/*/change')
    await dialog.getByRole('button', { name: 'Kunden zuordnen' }).click()
    await sent
    try {
      await app.grant(editor.subject, {
        role: 'member',
        level: 'read',
        scope: 'none',
        billing: true,
        targets: [],
      })
      await page.waitForFunction(() => !/(garten|radhaus)\.example/.test(document.body.innerText))
    } finally {
      command.resolve()
    }
    await page.waitForLoadState('networkidle')
    assert.doesNotMatch(await page.locator('body').innerText(), /(garten|radhaus)\.example|Gartenbau/)
  } finally {
    await other.close()
  }
  app.clean()
})
