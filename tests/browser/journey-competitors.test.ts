import assert from 'node:assert/strict'
import { test } from 'node:test'
import { featureClient } from '../features.ts'
import { overviewFixture } from './overview-fixture.ts'
import { garden, journey } from './journey-research.ts'

await test('the first rival keeps its name in rankings and can be removed there after a duel', async () => {
  await using p = await journey()
  const { page, main, dialog, fits } = p
  const data = overviewFixture(p.site, await featureClient(p.site, 'owner'))
  const [id] = await data.keywords([['rosen pflegen', 250]], true)
  await data.position(id)
  const start = main.getByRole('heading', { name: 'Mit wem willst du dich vergleichen?' })
  await p.visit(garden + '/competitors')
  await start.waitFor()
  await main.getByRole('button', { name: 'Wettbewerber hinzufügen', exact: true }).click()
  const field = dialog.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  await field.fill('shop.garten.example')
  await dialog.getByText('Das ist deine eigene Website.').waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Aufnehmen', exact: true }).isDisabled())
  await fits('Eigene Subdomain')
  await field.fill('stauden.example')
  await field.press('Enter')
  await dialog.getByText('stauden.example ist dabei').waitFor()
  await dialog.getByRole('button', { name: 'Name für stauden.example ändern' }).click()
  const name = dialog.getByRole('textbox', { name: 'Name für stauden.example' })
  await name.fill('Staudengärtnerei')
  await name.press('Enter')
  await dialog.getByText('Name für stauden.example geändert').waitFor()
  await fits('Erster Wettbewerber')
  await dialog.getByRole('button', { name: 'stauden.example vergleichen' }).click()
  await main.getByRole('table', { name: 'Paarvergleich' }).waitFor()
  await page.reload()
  await main.getByRole('table', { name: 'Paarvergleich' }).waitFor()
  await main.getByText('Staudengärtnerei', { exact: true }).first().waitFor()

  await p.visit(garden + '/rankings')
  // Beside the tools of the head the row has no room for every tab.
  const areas = main.getByRole('navigation', { name: 'Bereiche der Rankings' })
  await areas.getByRole('button', { name: 'Mehr' }).click()
  await page.getByRole('menuitem', { name: 'Wettbewerber', exact: true }).click()
  const rivals = main.getByRole('list', { name: 'Dabei' })
  await rivals.getByText('Staudengärtnerei').waitFor()
  await rivals.getByRole('button', { name: 'stauden.example entfernen' }).click()
  await rivals.getByText('Staudengärtnerei').waitFor({ state: 'hidden' })
  await p.visit(garden + '/competitors')
  await start.waitFor()
  await main.getByRole('button', { name: 'Wettbewerber 0/10' }).waitFor()
  p.clean()
})
