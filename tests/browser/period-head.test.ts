import assert from 'node:assert/strict'
import { test } from 'node:test'
import { product } from './product.ts'
import { daySteps, periodPicker } from './period.ts'

const short = ['7 T', '1 M', '3 M', '6 M', '12 M', '16 M']

await test('every page offers the same six period steps in its head, never in the top bar', async () => {
  // The worker runs the example crawl the Site Audit needs for its trend period.
  await using p = await product(undefined, undefined, undefined, { simulateKeywords: true })
  const { page, site, click, accept } = p
  const { a } = site.fixture
  const period = periodPicker(page)
  const placed = async (name: string, steps = daySteps, home = '.page-bar > .page-actions') => {
    await period.group.waitFor()
    assert.deepEqual(await period.options(), steps, name)
    assert.equal(await period.group.count(), 1, name)
    // Right in the page head, before its actions. The Site Audit keeps it in the trend card.
    assert.ok(
      await period.group.evaluate((node, place) => !!node.closest(place), home),
      name + ' keeps the period in ' + home,
    )
    assert.equal(await page.locator('header.top').locator('select, .period-picker').count(), 0, name)
  }
  const chooseSixMonths = async (name: string) => {
    assert.equal(await period.selected(), 30, name)
    await period.choose(180)
    await page.waitForURL(/[?&]period=180(?:&|$)/)
    assert.equal(await period.selected(), 180, name)
    // The address alone restores the choice.
    await page.reload()
    assert.equal(await period.selected(), 180, name)
  }
  // The head is ready to use even before the first measurement.
  await page.getByRole('heading', { name: 'Noch keine Messdaten' }).waitFor()
  await placed('dashboard')
  await chooseSixMonths('dashboard')
  // Every page names the same steps and opens on one month.
  for (const [name, path] of [
    ['domain overview', 'domain'],
    ['competitors', 'domains'],
    ['backlinks', 'backlinks'],
  ] as const) {
    await page.goto(site.origin + '/#/' + path + '?site=' + a)
    await placed(name)
    assert.deepEqual(
      await period.group.locator('.segment .btn > span:first-child').allInnerTexts(),
      short,
      name,
    )
    await chooseSixMonths(name)
    // An address from another page or an older version marks the nearest longer step.
    for (const [old, step] of [
      [28, 30],
      [30, 30],
      [60, 90],
      [84, 90],
      [90, 90],
    ] as const) {
      await page.goto(site.origin + '/#/' + path + '?site=' + a + '&zeit=' + old)
      assert.equal(await period.selected(), step, name + ' ' + old)
    }
  }
  // Without room the segments fold into one select with the same short names.
  await page.setViewportSize({ width: 375, height: 900 })
  const select = period.group.getByRole('combobox')
  await select.waitFor()
  assert.deepEqual(await select.locator('option').allInnerTexts(), short)
  await period.choose(7)
  await page.waitForURL(/[?&]period=7(?:&|$)/)
  await page.setViewportSize({ width: 1440, height: 940 })
  // The Site Audit keeps its trend period behind the same steps, in the trend card.
  await page.goto(site.origin + '/#/audit?site=' + a)
  await click('Beispiel prüfen')
  await accept('Prüfung starten')
  await period.group.waitFor({ timeout: 40000 })
  await placed('site audit', daySteps, '.as-runs > .panel-title')
  // In the card of the trend, not in the head: the head is the same on every tab.
  assert.equal(await page.locator('.page-bar .period-picker').count(), 0)
  assert.equal(await period.group.getAttribute('aria-label'), 'Zeitraum der Verläufe')
  assert.equal(await period.group.locator('[aria-pressed="true"]').getAttribute('title'), '16 Monate')
  await period.group.getByRole('button', { name: '3 Monate', exact: true }).click()
  await page.waitForURL(/[?&]span=90d(?:&|$)/)
  assert.equal(await period.group.locator('[aria-pressed="true"]').getAttribute('title'), '3 Monate')
  // Keyword research has no figures that follow a period.
  await page.goto(site.origin + '/#/keywords?site=' + a)
  await page.getByRole('heading', { level: 1 }).waitFor()
  await page.waitForLoadState('networkidle')
  assert.equal(await period.group.count(), 0)
  assert.equal(await page.locator('header.top').locator('select, .period-picker').count(), 0)
  p.clean()
})
