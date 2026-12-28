import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { type Feature, Modules } from '@crawlfoundry/contracts/modules'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('modules switch at once, say what rests and come back with one click', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { page, site, screens } = app
  const { a } = site.fixture
  const main = page.getByRole('main')
  const toggle = (name: string) => main.getByRole('switch', { name, exact: true })
  const state = async (name: string) => (await toggle(name).getAttribute('aria-checked')) === 'true'
  const row = (name: string) =>
    main.getByRole('listitem').filter({ has: page.getByRole('switch', { name, exact: true }) })
  const card = (name: RegExp) =>
    main.locator('.modules').filter({ has: page.getByRole('heading', { name }) })
  const owner = await featureClient(site, 'owner')
  const change = async (feature: Feature, enabled: boolean, level: 'installation' | 'organization') => {
    const now = Modules.parse(await ok(await owner.call('settings/modules')))
    const version = level === 'installation' ? now.installationVersion : now.organizationVersion
    await ok(await owner.call('settings/modules', { feature, enabled, level, version }))
  }

  await page.goto(site.origin + '/#/einstellungen?site=' + a + '&s=modules')
  await toggle('Backlinks').waitFor()
  assert.deepEqual(await main.locator('.modules h2').allInnerTexts(), [
    'Recherche\nFinden, was sich lohnt.',
    'Messen\nSehen, was sich verändert.',
    'Arbeiten\nUmsetzen und zeigen.',
  ])
  await card(/^Recherche/)
    .getByText('3 von 3 an')
    .waitFor()
  await row('Backlinks').getByText('Wer auf dich verlinkt und welche Links verloren gehen.').waitFor()
  await screens('modules-on')

  // One click switches and says what rests. Nothing asks first, one click brings it back.
  await toggle('Backlinks').click()
  const toast = page.locator('.closure-toast')
  await toast.getByText(/^Backlinks ist aus\. .* Alle Daten bleiben\.$/).waitFor()
  await row('Backlinks').getByText('Ruht.').waitFor()
  await card(/^Recherche/)
    .getByText('2 von 3 an')
    .waitFor()
  assert.equal(await page.getByRole('navigation').getByRole('link', { name: 'Backlinks' }).count(), 0)
  await screens('modules-off')
  await toast.getByRole('button', { name: 'Rückgängig' }).click()
  await toast.getByText('Backlinks ist an.').waitFor()
  assert.ok(await state('Backlinks'))
  assert.ok(
    Modules.parse(await ok(await owner.call('settings/modules'))).organization.includes('backlinks'),
  )

  // Visits of the time in between are lost, the numbers of Google are not.
  await toggle('Besucher').click()
  await row('Besucher')
    .getByText(/Bei Connect gilt die Pause, sobald sie dort ankommt\. Entferne das Skript/)
    .waitFor()
  await toggle('Google-Suche').click()
  await row('Google-Suche')
    .getByText(/lässt sich später füllen/)
    .waitFor()
  await toast.getByRole('button', { name: 'Schließen' }).click()
  await toast.waitFor({ state: 'detached' })
  // The keyboard reaches a switch as well.
  await toggle('Besucher').focus()
  await page.keyboard.press('Space')
  await toast.getByText('Besucher ist an.').waitFor()

  // Somebody else changed the modules, and this page has not heard of it yet: the switch stays
  // honest and one click repeats it.
  await page.route('**/api/v1/events', () => undefined)
  await page.reload()
  await toggle('Wissen').waitFor()
  await change('googleSearch', true, 'organization')
  // The tip under the pointer describes the switch and never takes its name. Scrolling closes a
  // tip, so the switch has to be in view before the pointer comes.
  await toggle('Wissen').scrollIntoViewIfNeeded()
  await toggle('Berichte').hover()
  await toggle('Wissen').hover()
  await page.getByRole('tooltip').filter({ hasText: 'Gilt sofort für alle Websites.' }).waitFor()
  assert.equal(await toggle('Wissen').count(), 1)
  await toggle('Wissen').click()
  await row('Wissen').getByText('Nicht gespeichert.').waitFor()
  assert.ok(await state('Wissen'))
  await verifyLayout(page, 'module not saved')
  await accessibility(page)
  await row('Wissen').getByRole('button', { name: 'Nochmal' }).click()
  await toast.getByText(/^Wissen ist aus/).waitFor()
  await toast.getByRole('button', { name: 'Schließen' }).click()

  // What the operator turned off stays visible and leads the operator to the place.
  await page.unroute('**/api/v1/events')
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  await change('visibility', false, 'installation')
  await page.reload()
  await row('KI-Sichtbarkeit').getByText('Vom Betreiber ausgeschaltet').waitFor()
  assert.ok(await toggle('KI-Sichtbarkeit').isDisabled())
  assert.equal(await state('KI-Sichtbarkeit'), false)
  await screens('modules-locked')
  await page.emulateMedia({ colorScheme: 'dark' })
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    await verifyLayout(page, 'modules ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await row('KI-Sichtbarkeit').getByRole('link', { name: 'Für alle einschalten' }).click()
  await page.waitForURL((url) => url.pathname === '/admin/system')
  app.clean()
})
