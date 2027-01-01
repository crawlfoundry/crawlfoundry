import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { claimWork, readTask, submitResult } from '@crawlfoundry/core/task-work'
import { watchJourney, windowFits } from './checks.ts'
import { product } from './product.ts'

await test('a new topic goes from an empty content plan through a draft to approval and cleanup', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, visible, dialog } = p
  const verify = watchJourney(p.context)
  const { a, owner } = site.fixture
  const content = site.origin + '/#/content?site=' + a
  const action = site.origin + '/#/action?site=' + a
  const topic = 'Rosen im Winter'
  const text = 'Schütze die Wurzeln deiner Rosen mit einer Schicht Laub.'
  const planning = page
    .getByRole('navigation', { name: 'Ansicht', exact: true })
    .getByText('Planung', { exact: true })
  await page.goto(content)
  await planning.click()
  await visible('Welche Seiten fehlen dir?')
  await click('Thema hinzufügen')
  const create = dialog.getByRole('button', { name: 'Briefing erstellen', exact: true })
  await create.waitFor()
  assert.ok(await create.isDisabled())
  await dialog.getByLabel('Wonach sollen Menschen dich finden?').fill(topic)
  await windowFits(page, 'Neues Thema')
  await create.click()
  await dialog.waitFor({ state: 'hidden' })
  const saved = page.getByRole('button', { name: /^Rosen im Winter/ })
  await saved.getByText('Briefing gespeichert').waitFor()
  await page.reload()
  await saved.click()
  await page.getByRole('group', { name: 'Briefing' }).getByRole('button', { name: 'Aufbau' }).click()
  const task = page.waitForResponse('**/content/tasks')
  await click('Agent beauftragen')
  await dialog.getByRole('button', { name: 'Agenten einrichten' }).waitFor()
  await windowFits(page, 'Kein Agent eingerichtet')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // An external writer takes the free task and returns a draft without a provider call.
  const { packageId } = TaskCreated.parse(await (await task).json())
  await claimWork(site.db, owner, a, packageId, { key: randomUUID() })
  const { detail } = await readTask(site.db, owner, a, packageId)
  await submitResult(site.db, owner, a, packageId, {
    kind: 'instruction',
    summary: 'Winterschutz für Rosen',
    key: randomUUID(),
    briefVersion: detail.briefVersion,
    body: {
      steps: ['Ergänze den Ratgeber.'],
      pages: [{ url: 'https://garten.example/rosen/', after: text }],
    },
  })
  await page.goto(action)
  await page
    .getByRole('combobox', { name: 'Quelle', exact: true })
    .selectOption({ label: 'Selbst angelegt' })
  const card = page.getByRole('article').filter({ hasText: topic })
  await card.getByText(/Seite erstellen – Rosen im Winter/).click()
  await page
    .getByRole('heading', { name: /Rosen im Winter/ })
    .first()
    .waitFor()
  await click('Freigeben')
  await dialog.getByText(text, { exact: true }).waitFor()
  await dialog.getByText('Nicht verglichen. Für diese Website ist noch kein Wissen bestätigt.').waitFor()
  await windowFits(page, 'Entwurf zur Freigabe')
  await accept('Freigeben')
  await dialog.waitFor({ state: 'hidden' })
  await visible('Freigegeben')
  await page.reload()
  await visible('Freigegeben')
  assert.equal(await page.getByRole('button', { name: 'Freigeben', exact: true }).count(), 0)

  await page.goto(content)
  await planning.click()
  await saved.click()
  await click('Briefing löschen')
  await visible('Welche Seiten fehlen dir?')
  await page.reload()
  await visible('Welche Seiten fehlen dir?')
  assert.equal(await saved.count(), 0)
  await page.goto(action)
  await card.getByText('Freigegeben', { exact: true }).waitFor()
  assert.equal(await card.count(), 1)
  verify()
  p.clean()
})
