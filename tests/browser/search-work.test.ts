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
  const count = calls.length
  const receipt = page.waitForResponse((response) => response.url().endsWith('/work-packages/search'))
  await accept('Suchchance einplanen')
  const task = SearchWorkPackage.parse(await (await receipt).json())
  await visible('Klickverlust prüfen')
  assert.ok(page.url().includes(task.packageId))
  assert.doesNotMatch(page.url(), /rosen|garten/)
  await visible('Freigabe steht aus')
  assert.equal(await page.getByRole('button', { name: 'Manuell umgesetzt' }).count(), 0)
  await screens('search-work-approval')
  await click('Zur Umsetzung freigeben')
  await click('Manuell umgesetzt')
  await visible('Nachprüfung steht aus')
  await click('Suchentwicklung nachprüfen')
  await page.getByText(/^Noch kein passender neuer Messwert/).waitFor()
  await screens('search-work-missing')
  await page.goto(root)
  const card = page.locator('.task-card')
  await card.getByText('Klickverlust prüfen').waitFor()
  await card.getByText(url).waitFor()
  assert.equal(await page.getByText('Behoben', { exact: true }).count(), 0)
  await card.click()
  await visible('Nachprüfung steht aus')
  await page.goto(root + '&action=agenten')
  await visible('Suchanalyse-Agent')
  await click('Zum Arbeitspaket')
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
  await accept('Einmalig freigeben')
  await page.getByText(/^Noch kein passender neuer Messwert/).waitFor()
  assert.equal(commands.length, 1)
  assert.match(commands[0] ?? '', /"action":"measure"/)
  assert.equal(await page.getByRole('button', { name: 'Nachprüfung im Bericht öffnen' }).count(), 0)
  await checkReportEvidence(p, task)
  assert.equal(calls.length, count)
})
