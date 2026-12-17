import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'

await test('contextual help highlights available controls, supports keyboard navigation and keeps diagnostics local', async () => {
  await using p = await product()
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
  async function open() {
    await help.focus()
    await page.keyboard.press('Enter')
    await card.waitFor()
    await checkPlacement()
  }
  async function closed() {
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await target.count(), 0)
    assert.ok(await help.evaluate((e) => document.activeElement === e))
  }
  await open()
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(() => document.activeElement?.closest('dialog') !== null))
  await page.keyboard.press('Escape')
  await closed()
  const routes = [
    ['dashboard', '.db-board .page-actions select', 'Über alle Organisationen'],
    ['uebersicht', '.ov-metric', 'Website im Überblick'],
    ['uebersicht?tab=besucher', '.monitor-metrics', 'Besucher verstehen'],
    ['uebersicht?tab=google', '.measure-table', 'Google-Suche verstehen'],
    ['einstellungen', '.settings-nav', 'Einstellungen finden'],
    ['action', '.ac-center', 'Von der Aufgabe zur Wirkung'],
    ['audit', '.audit-screen .tabs', 'Prüfung erkunden'],
    ['keywords', '.kd-search', 'Mit einem Thema beginnen'],
    ['datenbank', '.kl-table', 'Schnell finden'],
    ['berichte', '.rp-index tbody button.link', 'Bericht erstellen'],
    ['wissen', '.kn-blank', 'Wissen hinzufügen'],
  ] as const
  for (const [index, [route, ready, first]] of routes.entries()) {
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
  await page.locator('.kn-blank').waitFor()
  await page.evaluate(() => {
    document
      .querySelector<HTMLMetaElement>('meta[name="cf-release"]')
      ?.setAttribute('content', '1.2.3?private-release')
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          document.documentElement.dataset.copy = text
          return Promise.resolve()
        },
      },
    })
  })
  await click('Problem melden')
  const preview = dialog.locator('pre')
  assert.equal(await preview.innerText(), 'Crawl Foundry\nBereich · Wissen\nArt der Meldung · Fehler')
  await click('Wunsch')
  const report = await preview.innerText()
  assert.equal(report, 'Crawl Foundry\nBereich · Wissen\nArt der Meldung · Wunsch')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.copy), undefined)
  await click('Vorschau kopieren')
  await dialog.getByText('Kopiert', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.copy), report)
  await page.keyboard.press('Escape')
  await click('Sprache wechseln · EN')
  await click('Dark theme')
  await click('Report a problem')
  await screens('help-preview')
  assert.match(await preview.innerText(), /Section · Knowledge/)
  await page.keyboard.press('Escape')
  await click('Help')
  await dialog.getByText('Add knowledge', { exact: true }).waitFor()
  await screens('help-dark')
  await page.keyboard.press('Escape')
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.ok(reader.ok())
  await page.goto(url('wissen?site=' + site.fixture.a))
  await page.reload()
  await page.locator('.kn-blank').waitFor()
  assert.equal(await page.locator('.kn-blank button.primary').count(), 0)
  await page.locator('.top [data-help="guide"]').click()
  await checkPlacement()
  assert.doesNotMatch(await step.innerText(), /Wissen hinzufügen|Add knowledge/)
  await page.keyboard.press('Escape')
  p.clean()
})
