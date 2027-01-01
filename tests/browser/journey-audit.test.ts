import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerSite } from '@crawlfoundry/core'
import { watchJourney, windowFits } from './checks.ts'
import { readPages } from './content-site.ts'
import { product } from './product.ts'

await test('the same number of missing titles hides a move to another page, then both pages are scheduled', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog, visible } = p
  const verify = watchJourney(p.context)
  const { owner, org, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain: 'blumenbeet.example',
    organizationId: org,
    confirmed: true,
  })
  const files = (missing: string) => [
    {
      path: '/',
      html: '<html lang="de"><title>Blumen</title><main><a href="/rosen/">Rosen</a><a href="/tulpen/">Tulpen</a></main></html>',
    },
    ...['rosen', 'tulpen'].map((name) => ({
      path: '/' + name + '/',
      html:
        '<html lang="de"><head>' +
        (name === missing ? '' : '<title>' + name + '</title>') +
        '</head><body><h1>' +
        name +
        '</h1></body></html>',
    })),
  ]
  await readPages(site, workspaceId, files('rosen'))
  const audit = site.origin + '/#/audit?site=' + workspaceId
  await page.goto(audit + '&ansicht=vergleich')
  await visible('Für einen Vergleich braucht es mindestens zwei Läufe')
  await readPages(site, workspaceId, files('tulpen'))
  await page.reload()
  const general = page.getByRole('table', { name: 'Kennzahlen beider Läufe' })
  await general.getByRole('row', { name: 'Gecrawlte Seiten 3 3 0' }).waitFor()
  await page
    .getByRole('table', { name: 'Befunde nach Regel' })
    .getByRole('button', { name: 'Seitentitel fehlt' })
    .click()
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '/tulpen/', exact: true }).waitFor()
  await main.getByRole('button', { name: /^Behoben/ }).click()
  await main.getByRole('button', { name: '/rosen/', exact: true }).waitFor()
  assert.equal(await main.getByRole('button', { name: '/tulpen/', exact: true }).count(), 0)
  await main.getByRole('button', { name: '/rosen/', exact: true }).click()
  // The newer run found a title, and the page is headed by it. Its address stands behind the title.
  const heading = page.getByRole('heading', { name: 'rosen', level: 1, exact: true })
  await heading.waitFor()
  await page.reload()
  await heading.waitFor()
  assert.match((await heading.locator('span[title]').getAttribute('title')) ?? '', /\/rosen\/$/)

  await page.goto(audit)
  await click('Automatisierung: Automatisieren')
  const name = 'Titel der Blumenseiten'
  await dialog.getByLabel('Name des Zeitplans').fill(name)
  await dialog.getByRole('combobox', { name: 'Uhrzeit', exact: true }).selectOption('08:30')
  await windowFits(page, 'Wöchentliche Prüfung')
  await accept('Weiter')
  await dialog.getByRole('combobox', { name: 'Prüfmodus' }).selectOption('list')
  await dialog.getByLabel('Seitenlimit', { exact: true }).fill('2')
  await dialog.getByLabel('Bis zu 200 Pfade, einer pro Zeile').fill('/rosen/\n/tulpen/')
  await windowFits(page, 'Beide Blumenseiten')
  await accept('Weiter')
  const activate = dialog.getByRole('button', {
    name: /^Zeitplan aktivieren · 0,00\s€$/,
    disabled: false,
  })
  await activate.waitFor()
  await dialog.getByRole('heading', { name: /Monatskontingent/ }).waitFor()
  await windowFits(page, 'Kostenlose Prüfung')
  await activate.click()
  await dialog.waitFor({ state: 'hidden' })
  const row = page.getByRole('row').filter({ hasText: name })
  await row.getByText('2 Seiten · URL-Liste', { exact: true }).waitFor()
  assert.match(await row.innerText(), /08:30/)
  await row.getByRole('button', { name: 'Pausieren', exact: true }).click()
  await row.getByText('Pausiert', { exact: true }).waitFor()
  await page.goto(site.origin + '/jobs/schedules')
  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption('paused')
  await row.getByRole('button', { name: 'Fortsetzen', exact: true }).waitFor()
  assert.match(await row.innerText(), /Site Audit · 2 Seiten · URL-Liste/)
  await row.getByRole('button', { name: 'Zeitplan bearbeiten' }).click()
  await dialog.getByLabel('Name des Zeitplans').waitFor()
  assert.equal(await dialog.getByLabel('Name des Zeitplans').inputValue(), name)
  assert.equal(
    await dialog.getByRole('combobox', { name: 'Uhrzeit', exact: true }).inputValue(),
    '08:30',
  )
  await windowFits(page, 'Gespeicherter Zeitplan')
  await accept('Weiter')
  const paths = dialog.getByLabel('Bis zu 200 Pfade, einer pro Zeile')
  await paths.waitFor()
  assert.equal(await paths.inputValue(), '/rosen/\n/tulpen/')
  await windowFits(page, 'Gespeicherte Seitenauswahl')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  const confirmation = page.waitForEvent('dialog')
  const remove = row.getByRole('button', { name: 'Löschen', exact: true }).click()
  const prompt = await confirmation
  assert.match(prompt.message(), /^Zeitplan löschen\?/)
  await prompt.accept()
  await remove
  await visible('Noch kein Zeitplan eingerichtet')
  await page.goto(audit)
  await page.getByRole('heading', { name: 'Health Score' }).waitFor()
  await click('Automatisierung: Automatisieren')
  await dialog.getByLabel('Name des Zeitplans').waitFor()
  assert.notEqual(await dialog.getByLabel('Name des Zeitplans').inputValue(), name)
  await windowFits(page, 'Neuer Zeitplan nach dem Löschen')
  verify()
  p.clean()
})
