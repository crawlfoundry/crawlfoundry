import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'
import { checkReportEvidence } from './report-evidence.ts'

await test('a Search Console loss enters the plan without an audit, requires approval and stays unverified without a later reading', async () => {
  const { providers, url, calls } = googleFixture()
  await using p = await product(providers, () => 'fixture-gsc')
  const { page, site, click, accept, dialog, visible, screens } = p
  const root = site.origin + '/#/action?site=' + site.fixture.a
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await click('Search Console verbinden')
  await dialog.getByLabel('Name für diesen Zugang').fill('Suchbeleg')
  await accept('Mit Google verbinden')
  await accept('Properties abrufen')
  await accept('Property verbinden')
  await dialog.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query(
      "UPDATE data.measurement_source SET snapshot=jsonb_set(snapshot,'{groups,page,0,previous,clicks}','31') WHERE workspace_id=$1 AND feature='googleSearch'",
      [site.fixture.a],
    )
  } finally {
    await pg.end()
  }
  await page.reload()
  const table = page.locator('.measure-table')
  await table.getByRole('button', { name: 'Seiten', exact: true }).click()
  await table.getByRole('button', { name: url, exact: true }).click()
  // The reload refreshes the connected property in the background. Count the
  // Google calls once that refresh is over, so later steps must add none.
  for (let seen = -1; seen !== calls.length;) {
    seen = calls.length
    await page.waitForTimeout(1500)
  }
  const count = calls.length
  const receipt = page.waitForResponse((response) => response.url().endsWith('/work-packages/search'))
  await accept('Suchchance einplanen')
  const task = SearchWorkPackage.parse(await (await receipt).json())
  await visible('Klickverlust prüfen')
  // The task opens by its number. Only the API names it by its ID.
  await page.waitForURL(/\/actions\/packages\/\d+(\?|$)/)
  assert.ok(!page.url().includes(task.packageId))
  // The address names the site, never the page or the search term of the task.
  const address = new URL(page.url())
  assert.doesNotMatch(address.pathname.replace(/^.*\/actions\//, '') + address.search, /rosen|garten/)
  await visible('Freigabe steht aus')
  assert.equal(await page.getByRole('button', { name: 'Manuell umgesetzt' }).count(), 0)
  await screens('search-work-approval')
  await click('Zur Umsetzung freigeben')
  await click('Manuell umgesetzt')
  await visible('Nachprüfung steht aus')
  await page.goto(root)
  const card = page.locator('.task-card')
  await card.getByText('Klickverlust prüfen').waitFor()
  await card.getByText(url).waitFor()
  assert.equal(await page.getByText('Behoben', { exact: true }).count(), 0)
  await card.locator('.ac-open').click()
  await visible('Nachprüfung steht aus')
  // The measurement is approved once on the task page, with its target and price.
  const commands: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/decision'))
      commands.push(request.postData() ?? '')
  })
  await click('Suchentwicklung nachprüfen')
  await dialog.getByText(url, { exact: true }).waitFor()
  await screens('agent-plans-search-consent')
  await accept('Abbrechen')
  assert.equal(commands.length, 0)
  await click('Suchentwicklung nachprüfen')
  await dialog.getByText('Kostenfrei', { exact: true }).waitFor()
  await accept('Einmalig freigeben')
  await page.getByText(/^Noch kein passender neuer Messwert/).waitFor()
  await screens('search-work-missing')
  assert.equal(commands.length, 1)
  assert.match(commands[0] ?? '', /"action":"measure"/)
  assert.equal(await page.getByRole('button', { name: 'Nachprüfung im Bericht öffnen' }).count(), 0)
  // Website reports cover complete days up to yesterday. The fixture moves this
  // work back by one day, as if it had been done yesterday.
  const shift = new Client({ connectionString: site.urls.migrate })
  await shift.connect()
  try {
    const values = [task.workspaceId, task.packageId, 86_400_000]
    await shift.query(
      'UPDATE data.work_package SET created_at=created_at-$3, decided_at=decided_at-$3, approved_at=approved_at-$3 WHERE workspace_id=$1 AND id=$2',
      values,
    )
    await shift.query(
      'UPDATE data.search_evidence SET checked_at=checked_at-$3 WHERE workspace_id=$1 AND package_id=$2',
      values,
    )
  } finally {
    await shift.end()
  }
  await checkReportEvidence(p, task)
  assert.equal(calls.length, count)
})
