import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowFits } from './checks.ts'
import { journey } from './journey-work.ts'

await test('a mobile market for one website carries through to two saved keywords', async () => {
  await using p = await journey({ simulateKeywords: true })
  const { page, dialog, click, accept, visible, site } = p
  const base = site.origin + '/o/studio-nord/w/garten-example'
  const form = (name: string) => page.getByRole('form', { name, exact: true })
  await page.goto(base + '/settings/tracking')
  await click('Ort ändern')
  const place = form('Ort').getByLabel('Ort')
  const save = form('Ort').getByRole('button', { name: 'Speichern' })
  await place.fill('Bremen')
  assert.ok(await save.isDisabled())
  await place.fill('Bremen, Bremen, Deutschland')
  await save.click()
  await form('Ort').waitFor({ state: 'hidden' })
  await click('Gerät ändern')
  await form('Gerät').getByRole('button', { name: 'Mobil', exact: true }).click()
  await form('Gerät').getByRole('button', { name: 'Speichern' }).click()
  await form('Gerät').waitFor({ state: 'hidden' })
  await page.reload()
  await page
    .getByRole('group', { name: 'Ort', exact: true })
    .getByText('Bremen, Bremen, Deutschland')
    .waitFor()
  await page
    .getByRole('group', { name: 'Gerät', exact: true })
    .getByText('Mobil', { exact: true })
    .waitFor()

  await page.goto(base + '/keywords/library')
  await click('Keywords hinzufügen')
  await dialog.getByRole('button', { name: 'Mobil', pressed: true }).waitFor()
  assert.equal(
    await dialog.getByRole('textbox', { name: 'Ort', exact: true }).inputValue(),
    'Bremen,Bremen,Deutschland',
  )
  const phrases = ['obstbaum kaufen', 'birnbaum pflanzen']
  await dialog.getByRole('textbox', { name: 'Keywords, eins je Zeile' }).fill(phrases.join('\n'))
  await dialog.getByRole('button', { name: '2 neu' }).waitFor()
  await windowFits(page, 'Local mobile keywords')
  await accept('2 Keywords speichern')
  await visible('2 Keywords wurden gespeichert.')
  await page.reload()
  for (const phrase of phrases) await visible(phrase)
  p.clean()
})
