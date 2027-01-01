import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowFits } from './checks.ts'
import { journey } from './journey-work.ts'

await test('a filtered day counts and pauses only the selected schedules still in view', async () => {
  await using p = await journey()
  const { page, site, dialog, click, accept, visible } = p
  const row = (name: string) => page.getByRole('row').filter({ hasText: name })
  const first = 'Besucher im Shop'
  const second = 'Klicks im Ratgeber'
  await page.goto(site.origin + '/jobs/schedules')
  for (const name of [first, second]) {
    await click('Neuer Zeitplan')
    await dialog
      .getByRole('combobox', { name: 'Werkzeug', exact: true })
      .selectOption({ label: 'Beobachtung' })
    await dialog.getByLabel('Name des Zeitplans').fill(name)
    await windowFits(page, name)
    await accept('Weiter')
    const save = dialog.getByRole('button', { name: /^Zeitplan aktivieren · 0,00\s€$/, disabled: false })
    await save.waitFor()
    await windowFits(page, name + ' alerts')
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    await row(name).getByRole('button', { name: 'Pausieren' }).waitFor()
  }

  const calendar = page.getByRole('group', { name: 'Kalender', exact: true })
  await calendar.getByRole('button').last().click()
  await visible('2 Läufe · 0,00 € an diesem Tag')
  await row(second)
    .getByRole('button', { name: /^Klicks im Ratgeber/ })
    .click()
  await visible('Nächste Termine')
  for (const name of [first, second]) await row(name).getByRole('checkbox', { name }).check()
  const filter = page.getByRole('searchbox', { name: 'Zeitplan oder Website' })
  await filter.fill('Lager')
  await visible('Keine Treffer')
  assert.equal(await page.getByRole('region', { name: /ausgewählt/ }).count(), 0)
  await filter.fill('Ratgeber')
  await visible('1 Lauf · 0,00 € an diesem Tag')
  const selection = page.getByRole('region', { name: '1 ausgewählt' })
  await selection.getByText('1 von 1 Zeitplan · 0,00 €').waitFor()
  await selection.getByRole('button', { name: 'Pausieren' }).click()
  await visible('Zeitplan gespeichert.')
  await visible('0 Läufe · 0,00 € an diesem Tag')
  await page.reload()
  await row(second).getByText('Pausiert').waitFor()
  await row(first).getByRole('button', { name: 'Pausieren' }).waitFor()
  await row(second).getByRole('button', { name: 'Fortsetzen' }).click()
  await row(second).getByRole('button', { name: 'Pausieren' }).waitFor()
  p.clean()
})
