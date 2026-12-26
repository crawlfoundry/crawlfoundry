import assert from 'node:assert/strict'
import { test } from 'node:test'
import { auditExceptions } from '@crawlfoundry/core'
import { listScopes } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { auditPage } from './audit-page.ts'
import { accessibility } from './checks.ts'

const text = 'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(20)
const pages: Record<string, string> = {
  '/': `<html lang="de"><title>Start</title><main><h1>Start</h1><p>${text}<a href="/b/">B</a></p></main>`,
  '/b/': `<html lang="de"><main><h1>B</h1><p>${text}<a href="/">Start</a></p></main>`,
}

await test('rules hidden in the browser become exceptions of the team once', async () => {
  await using t = await local({ worker: false, web: true })
  await using cleanup = new AsyncDisposableStack()
  const { a, auditId, page, errors } = await auditPage(t, cleanup, pages)
  const [scope] = await t.db.read(t.fixture.owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const actor = { ...t.fixture.owner, expectedAccess: scope.stamp }
  const stored = async () =>
    (await auditExceptions(t.db, actor, a)).exceptions.map(({ rule, scope, path, reason }) => [
      ...[rule, scope, path, reason],
    ])
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true }).first()
  const list = t.origin + '/#/audit?site=' + a + '&report=' + auditId + '&ansicht=findings'

  await page.goto(list)
  await button('Demo öffnen').click()
  await button(/Betroffene URLs/).waitFor()
  assert.equal(await button(/^Ausnahmen einblenden/).count(), 0)

  // What an earlier version kept in this browser: one saved view and one hidden rule.
  const key = ['cf.audit', actor.subject, a, scope.stamp].join('.')
  const views = [{ name: 'Fehler', filters: {} }]
  await page.evaluate(([name, value]) => localStorage.setItem(name, value), [
    key,
    JSON.stringify({ views, hidden: ['title_missing'] }),
  ] as const)
  await page.reload()
  await button('Ausnahmen einblenden (1)').click()
  await button('Ausnahmen verbergen (1)').waitFor()
  assert.deepEqual(await stored(), [['title_missing', 'site', null, 'Vorher im Browser ausgeblendet']])
  assert.deepEqual(
    JSON.parse((await page.evaluate((name) => localStorage.getItem(name), key)) ?? '{}'),
    { views },
  )

  await page.goto(list + '&rule=title_missing')
  await button('Ausnahmen (1)').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Vorher im Browser ausgeblendet').waitFor()
  await accessibility(page)
  await dialog.getByRole('button', { name: 'Ausnahme entfernen · Ganze Website' }).click()
  await dialog.getByText('Vorher im Browser ausgeblendet').waitFor({ state: 'detached' })
  assert.deepEqual(await stored(), [])

  // Forgotten in the browser, a removed exception never comes back.
  await page.goto(list)
  await page.reload()
  await button(/Betroffene URLs/).waitFor()
  assert.equal(await button(/^Ausnahmen einblenden/).count(), 0)

  await page.goto(list + '&rule=title_missing')
  await button('Ausnahmen').click()
  const add = dialog.getByRole('button', { name: 'Ausnahme anlegen' })
  assert.equal(await add.isDisabled(), true)
  await dialog.getByText('Ordner', { exact: true }).click()
  await dialog.getByLabel('Pfad des Ordners').fill('/b')
  await dialog.getByLabel('Grund').fill('Altes Archiv')
  await add.click()
  await dialog.getByText('Altes Archiv').waitFor()
  assert.deepEqual(await stored(), [['title_missing', 'folder', '/b/', 'Altes Archiv']])
  assert.deepEqual(errors, [])
})
