import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { featureClient } from '../features.ts'
import { overviewFixture } from './overview-fixture.ts'
import { garden, journey } from './journey-research.ts'

await test('a change in keyword detail drives the editorial queue and its filtered CSV', async () => {
  await using p = await journey()
  const { page, main, dialog } = p
  const data = overviewFixture(p.site, await featureClient(p.site, 'owner'))
  const phrase = 'rosen veredeln'
  const other = 'rosen umpflanzen'
  await data.keywords(
    [
      [phrase, 840],
      [other, 520],
    ],
    false,
  )
  const library = garden + '/keywords/library'
  await p.visit(library)
  const word = (name: string) => main.getByRole('button', { name, exact: true })
  await word(other).waitFor()
  const search = main.getByLabel('Keywords durchsuchen')
  await search.fill('hortensien')
  await main.getByText('Keine Treffer für diese Filter', { exact: true }).waitFor()
  await word('Filter zurücksetzen').click()
  await word(other).waitFor()
  await search.fill('veredeln')
  await word(other).waitFor({ state: 'hidden' })
  await word(phrase).click()
  await page.getByRole('heading', { name: phrase, exact: true }).waitFor()
  const stage = main.getByRole('combobox', { name: 'Status von ' + phrase })
  await stage.selectOption({ label: 'In Arbeit' })
  await stage.getByRole('option', { name: 'In Arbeit', selected: true }).waitFor({ state: 'attached' })
  await page.reload()
  await stage.waitFor()
  assert.equal(await stage.locator('option:checked').innerText(), 'In Arbeit')

  await p.visit(library)
  const queue = main.getByRole('navigation', { name: 'Listen, Tags und Status' })
  await word(other).waitFor()
  await queue.getByRole('button', { name: /In Arbeit\s*1$/ }).click()
  await word(other).waitFor({ state: 'hidden' })
  await page.reload()
  await word(phrase).waitFor()
  assert.equal(await word(other).count(), 0)
  await word('Exportieren').click()
  await dialog.locator('.choice-card').filter({ hasText: 'Daten' }).click()
  await p.accept('CSV')
  await p.fits('Gefilterte Keywords exportieren')
  const [file] = await Promise.all([page.waitForEvent('download'), p.accept('CSV laden')])
  const csv = await readFile(await file.path(), 'utf8')
  assert.ok(csv.includes(phrase))
  assert.ok(!csv.includes(other))
  p.clean()
})
