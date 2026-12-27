// Watching in the schedule dialog: one row per limit, nothing to pay, and dates in the time
// zone of the schedule, wherever the browser is.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SaveSchedule } from '@crawlfoundry/contracts/schedules'
import { accessibility, stepsFit, verifyLayout } from './checks.ts'
import { product } from './product.ts'

// Written only with CF_SHOTS.
const folder = '.agent-work/staging/browser/'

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
