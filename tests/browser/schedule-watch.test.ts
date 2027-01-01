// Watching in the schedule dialog: one row per limit, nothing to pay, and dates in the time
// zone of the schedule, wherever the browser is.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { SaveSchedule, SchedulePreviewInput } from '@crawlfoundry/contracts/schedules'
import { accessibility, stepsFit, verifyLayout, windowEverywhere } from './checks.ts'
import { product } from './product.ts'

// Written only with CF_SHOTS.
const folder = '.agent-work/staging/browser/'

await test('a scheduled list needs valid paths and the saved list matches the preview', async () => {
  await using p = await product()
  const { page, site, dialog, accept, click, clean } = p
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query(
      "UPDATE app.workspace SET offline=true,origin=NULL,domain='garten.auditfixture' WHERE id=$1",
      [site.fixture.a],
    )
  } finally {
    await db.end()
  }
  await page.goto(site.origin + '/jobs/schedules')
  await click('Neuer Zeitplan')
  await dialog.getByRole('combobox', { name: 'Website', exact: true }).selectOption(site.fixture.a)
  await dialog
    .getByRole('combobox', { name: 'Werkzeug', exact: true })
    .selectOption({ label: 'Site Audit' })
  await dialog.getByLabel('Name des Zeitplans').fill('Meine Liste')
  await accept('Weiter')
  await windowEverywhere(page, 'zeitplan-ordner')
  await dialog.getByRole('combobox', { name: 'Prüfmodus' }).selectOption('list')
  await dialog.getByLabel('Seitenlimit', { exact: true }).fill('2')
  const urls = dialog.getByLabel('Bis zu 200 Pfade, einer pro Zeile')
  await urls.fill('/eins\n/zwei\n/drei')
  await dialog.getByRole('button', { name: 'Weiter', disabled: true }).waitFor()
  // The list takes the whole width of its window.
  const wide = await dialog.locator('.auto-fields', { has: page.locator('textarea') }).boundingBox()
  assert.equal((await urls.boundingBox())?.width, wide?.width)
  await windowEverywhere(page, 'zeitplan-liste-limit')
  await urls.fill('/eins\n/zwei')
  await accessibility(page)
  const preview = page.waitForRequest((request) => {
    if (!request.url().endsWith('/automation/preview')) return false
    const { scope } = SchedulePreviewInput.parse(request.postDataJSON())
    return scope?.kind === 'audit' && scope.mode === 'list' && scope.assets === false
  })
  await dialog.getByLabel('Bis zu 500 Dateien je Lauf prüfen').uncheck()
  const choice = SchedulePreviewInput.parse((await preview).postDataJSON()).scope
  assert.deepEqual(choice, {
    kind: 'audit',
    mode: 'list',
    urls: ['/eins', '/zwei'],
    maxPages: 2,
    assets: false,
  })
  await accept('Weiter')
  const sent = page.waitForRequest((request) => request.url().endsWith('/automation/save'))
  await dialog.getByRole('button', { name: /^Zeitplan aktivieren/, disabled: false }).click()
  assert.partialDeepStrictEqual(SaveSchedule.parse((await sent).postDataJSON()), { scope: choice })
  await dialog.waitFor({ state: 'detached' })

  // Earlier clients could store the default sitemap choice explicitly.
  const legacy = new Client({ connectionString: site.urls.migrate })
  await legacy.connect()
  try {
    await legacy.query(
      `UPDATE jobs.automation_schedule
       SET scope='{"kind":"audit","mode":"standard","maxPages":2,"sitemap":true,"assets":false}'
       WHERE workspace_id=$1 AND name='Meine Liste'`,
      [site.fixture.a],
    )
  } finally {
    await legacy.end()
  }
  await page.reload()
  const row = page.getByRole('row').filter({ hasText: 'Meine Liste' })
  await row.getByRole('button', { name: 'Zeitplan bearbeiten' }).click()
  await accept('Weiter')
  await dialog.getByLabel('Seitenlimit', { exact: true }).fill('1')
  await accept('Weiter')
  await dialog.getByLabel('Seitenlimit', { exact: true }).waitFor({ state: 'hidden' })
  clean()
})

await test('watching is set up with its limits and costs nothing', async () => {
  await using p = await product()
  const { page, site, dialog, accept, click, clean } = p
  const pictures = async (name: string) => {
    for (const [width, height] of [
      [1440, 940],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await verifyLayout(page, name + ' ' + width)
      await page.screenshot({ path: `${folder}${name}-${width}.png` })
    }
    await page.setViewportSize({ width: 1440, height: 940 })
  }
  const zone = await page.context().newCDPSession(page)
  await zone.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
  let sent: SaveSchedule | undefined
  let previews = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/automation/save')) sent = SaveSchedule.parse(request.postDataJSON())
    if (request.url().endsWith('/automation/preview')) previews++
  })
  const row = (name: string) => dialog.getByRole('checkbox', { name, exact: true })
  const clicks = dialog.getByLabel(/^Weniger Klicks bei Google, Prozent ab ./)
  const save = dialog.getByRole('button', {
    name: /^(Zeitplan aktivieren · 0,00\s€|Änderungen speichern)$/,
    disabled: false,
  })

  await page.goto(site.origin + '/jobs/schedules')
  await click('Neuer Zeitplan')
  await dialog
    .getByRole('combobox', { name: 'Werkzeug', exact: true })
    .selectOption({ label: 'Beobachtung' })
  await dialog.getByText('Kostenlos, aus gespeicherten Daten', { exact: true }).waitFor()
  // A silent source is noticed on the day somebody looks.
  await dialog.getByRole('button', { name: 'Täglich', exact: true, pressed: true }).waitFor()
  await accept('Weiter')
  assert.ok(await row('Weniger Klicks bei Google, Prozent ab').isChecked())
  assert.ok(await row('Weniger Besuche, Prozent ab').isChecked())
  assert.ok(await row('Tage ohne neue Messwerte ab').isChecked())
  const tasks = row('Aufgaben, die auf dich warten ab')
  assert.ok(!(await tasks.isChecked()))
  await tasks.check()
  await clicks.fill('30')
  // Nothing is bought, so nothing about money is asked.
  assert.equal(await dialog.getByLabel('Max. pro Monat (EUR)', { exact: true }).count(), 0)
  await accessibility(page)
  // Going back and forth keeps every limit.
  await accept('Zurück')
  await stepsFit(page, 'beobachtung-neu')
  assert.equal(await clicks.inputValue(), '30')
  await save.click()
  await dialog.waitFor({ state: 'detached' })
  assert.ok(sent && 'tool' in sent)
  const limits = (sent.alerts ?? []).flatMap(({ enabled, threshold }) =>
    enabled !== false && threshold ? [threshold] : [],
  )
  assert.equal(limits.length, 4)
  assert.equal(limits.find(({ metric }) => metric === 'clicks_drop')?.value, 30)

  // 06:00 in Berlin stays 06:00, also for a browser in New York.
  await page
    .getByRole('button', { name: /^Beobachtung/ })
    .first()
    .click()
  await page.getByText('Nächste Termine').first().waitFor()
  const dates = (await page.getByText(/\d{2}:\d{2}/).allInnerTexts()).join(' | ')
  assert.match(dates, /06:00/)
  assert.doesNotMatch(dates, /00:00/)
  await pictures('beobachtung-bestand')
  previews = 0
  await page.getByRole('button', { name: 'Bearbeiten' }).first().click()
  await stepsFit(page, 'beobachtung-aendern')
  await save.waitFor()
  assert.equal(await clicks.inputValue(), '30')
  assert.ok(await tasks.isChecked())
  // An open dialog asks once and not over and over.
  assert.ok(previews < 3, `${previews} previews`)
  clean()
})
