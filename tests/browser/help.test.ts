import assert from 'node:assert/strict'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('contextual help highlights available controls, supports keyboard navigation and opens the problem report', async () => {
  await using p = await product(undefined, undefined, undefined, {
    supportAddress: 'support@operator.example',
  })
  const { site, page, dialog, click, screens } = p
  const help = page.getByRole('button', { name: 'Hilfe', exact: true })
  const card = dialog.locator('.hp-card')
  const target = page.locator('[data-guide-target]')
  const step = dialog.getByRole('heading', { level: 3 })
  const url = (route: string) => site.origin + '/#/' + route
  async function checkPlacement() {
    await page.waitForFunction(() => {
      const target = document.querySelector('[data-guide-target]')
      const rect = target?.getBoundingClientRect()
      const light = document.querySelector('.hp-spot')?.getBoundingClientRect()
      const card = document.querySelector('.hp-card')?.getBoundingClientRect()
      const overlaps = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
      return !!(
        rect &&
        light &&
        card &&
        rect.height > 0 &&
        rect.width > 0 &&
        !target?.matches(':disabled') &&
        light.left >= 0 &&
        light.top >= 0 &&
        light.bottom <= innerHeight + 1 &&
        light.right <= innerWidth + 1 &&
        card.left >= 0 &&
        card.top >= 0 &&
        card.right <= innerWidth + 1 &&
        card.bottom <= innerHeight + 1 &&
        overlaps(light, rect) &&
        !overlaps(light, card)
      )
    })
    assert.equal(await target.count(), 1)
  }
  // A phone has the help in its menu, every other screen in the top bar.
  const menu = page.locator('.bottom').getByRole('button', { name: 'Mehr', exact: true })
  const phone = () => menu.isVisible()
  async function open() {
    if (await phone()) {
      await menu.focus()
      await page.keyboard.press('Enter')
      await dialog.getByRole('button', { name: 'Hilfe', exact: true }).focus()
    } else await help.focus()
    await page.keyboard.press('Enter')
    await card.waitFor()
    await checkPlacement()
  }
  async function closed() {
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await target.count(), 0)
    const opener = (await phone()) ? menu : help
    assert.ok(await opener.evaluate((e) => document.activeElement === e))
  }
  await open()
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(() => document.activeElement?.closest('dialog') !== null))
  await page.keyboard.press('Escape')
  await closed()
  const routes = [
    ['dashboard', '.db-board .page-actions select', 'Über alle Organisationen'],
    ['uebersicht', '.ov-setup', 'Website im Überblick'],
    // Without connected data the analytics tabs show their empty state and the
    // shared tour of the page.
    ['uebersicht?tab=besucher', '.empty-state', 'Ansicht wechseln'],
    ['uebersicht?tab=google', '.empty-state', 'Ansicht wechseln'],
    ['einstellungen', '.settings-nav', 'Einstellungen finden'],
    ['action', '.ac-center', 'Von der Aufgabe zur Wirkung'],
    ['audit', '.audit-screen .tabs', 'Prüfung erkunden'],
    ['keywords', '.kd-search', 'Mit einem Thema beginnen'],
    ['datenbank', '.kr', 'Schnell finden'],
    // The button is there before the list. A tour keeps the steps it opened with.
    ['berichte', '.stack:has(> :is(.rp-index, .rs-first, .empty-state))', 'Bericht erstellen'],
    ['wissen', 'main .empty-state', 'Was Agenten über dich wissen'],
  ] as const
  for (const [index, [route, ready, first]] of routes.entries()) {
    // Without a keyword the database shows only its empty state and the shared tour.
    if (route === 'datenbank') {
      const owner = await featureClient(site, 'owner')
      await ok(
        await owner.call('keywords/import', {
          engine: 'google',
          market: 'DE',
          language: 'de',
          device: 'desktop',
          location: null,
          entries: [{ phrase: 'Rosen', topic: null }],
          list: null,
          maximumCents: 0,
          tracked: true,
          source: 'manual',
        }),
      )
    }
    const width = index % 2 ? 375 : 1440
    await page.setViewportSize({ width, height: 812 })
    await page.goto(url(route + (route.includes('?') ? '&' : '?') + 'site=' + site.fixture.a))
    await page.locator(ready).first().waitFor()
    const before = page.url()
    await open()
    assert.equal(await step.innerText(), first)
    const total = Number(await card.locator('progress').getAttribute('max'))
    assert.ok(total >= 2 && total <= 5, route + ' has ' + total + ' available steps')
    if (route === 'dashboard') {
      await page.keyboard.press('ArrowRight')
      await dialog.getByText('Ansicht wechseln', { exact: true }).waitFor()
      await page.keyboard.press('ArrowLeft')
      await dialog.getByText(first, { exact: true }).waitFor()
      await click('Weiter')
      await click('Zurück')
      assert.equal(await step.innerText(), first)
      await screens('help-dashboard')
    }
    const names = new Set<string>()
    for (let i = 1; i <= total; i++) {
      await checkPlacement()
      assert.equal(
        Number(await card.locator('progress').getAttribute('max')),
        total,
        route + ' changed its tour',
      )
      names.add(await step.innerText())
      assert.equal(await card.locator('progress').getAttribute('value'), String(i))
      await dialog.getByRole('button', { name: i === total ? 'Fertig' : 'Weiter', exact: true }).click()
    }
    assert.equal(names.size, total)
    await closed()
    assert.equal(page.url(), before)
  }

  await page.goto(url('wissen?site=' + site.fixture.a + '&term=private-topic&filter=private-filter'))
  await page.locator('main .empty-state').waitFor()
  // The report goes to the operator. The dialog only collects the type and the description.
  await click('Problem melden')
  await dialog.getByRole('heading', { name: 'Problem melden' }).waitFor()
  assert.ok(await dialog.getByRole('radio', { name: /Bug melden/ }).isChecked())
  await dialog.getByRole('radio', { name: /Hilfe anfordern/ }).check()
  await dialog.getByText('0/4000', { exact: true }).waitFor()
  // Without a mail server the report opens in the person's own mail program.
  await dialog
    .getByText(/Diese Installation versendet keine E-Mails\..*support@operator\.example/)
    .waitFor()
  await dialog.getByRole('button', { name: 'Im E-Mail-Programm öffnen', exact: true }).waitFor()
  assert.equal(await dialog.locator('pre').count(), 0)
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await click('Report a problem')
  await dialog.getByText('What can we help with?', { exact: true }).waitFor()
  await screens('help-report')
  await page.keyboard.press('Escape')
  await click('Help')
  await dialog.getByText('What agents know about you', { exact: true }).waitFor()
  await screens('help-dark')
  await page.keyboard.press('Escape')
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await page.goto(url('wissen?site=' + site.fixture.a))
  await page.locator('main .empty-state').waitFor()
  assert.equal(await page.locator('main .empty-state .btn.primary').count(), 0)
  await page.locator('.top [data-help="guide"]').click()
  await checkPlacement()
  assert.doesNotMatch(await step.innerText(), /Was Agenten über dich wissen|What agents know/)
  await page.keyboard.press('Escape')
  p.clean()
})
