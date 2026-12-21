import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { readFile } from 'node:fs/promises'
import { product } from './product.ts'

await test('operator policy, creation, history and the active organization survive independent navigation', async () => {
  await using browser = await product()
  const { site, page, dialog, screens, clean, click } = browser
  const root = site.origin + '/#/'
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  const main = page.getByRole('main')
  const title = (name: string) => main.getByRole('heading', { name, level: 1, exact: true }).waitFor()
  // Navigation entries are real links, commands are buttons.
  const action = (name: string) =>
    main
      .getByRole('button', { name, exact: true })
      .or(main.getByRole('link', { name, exact: true }))
      .first()
  const create = 'Organisation anlegen'
  const switcher = 'Organisation und Website wechseln'
  await page.goto(root + 'betreiber')
  await page.reload()
  await title('Betreiber')
  const allowed = main.getByRole('checkbox', { name: 'Mitglieder dürfen eigene Organisationen anlegen' })
  await allowed.waitFor()
  assert.ok(await allowed.isChecked())
  await screens('operator-policy')
  const change = async () => {
    const saved = page.waitForResponse('**/operator/organizations')
    await allowed.click()
    assert.equal((await saved).status(), 200)
    await page.reload()
    await allowed.waitFor()
  }
  await change()
  assert.equal(await allowed.isChecked(), false)
  await page.goto(root + 'organisation/neu')
  await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.equal(await page.getByLabel('Name der Organisation').count(), 0)
  await page.goto(root + 'betreiber')
  await change()
  assert.ok(await allowed.isChecked())
  await click(switcher)
  const search = dialog.getByRole('searchbox')
  assert.equal(await search.evaluate((element) => element === document.activeElement), true)
  await page.mouse.click(1170, 530)
  await dialog.waitFor({ state: 'detached' })
  await click(switcher)
  await dialog.getByRole('link', { name: create }).click()
  await title(create)
  const name = main.getByLabel('Name der Organisation', { exact: true })
  const domain = main.getByLabel('Domain der ersten Website')
  await name.fill('Studio Süd')
  await domain.fill('http://')
  assert.ok(await action(create).isDisabled())
  await domain.fill('garten-sued.example')
  await screens('organization-create')
  await action(create).click()
  // The new organization opens under its own readable address.
  await page.waitForURL((url) => /^\/o\/studio-sued$/.test(url.pathname))
  await main.getByText('garten-sued.example', { exact: true }).first().waitFor()
  const lookup = new Client({ connectionString: site.urls.migrate })
  await lookup.connect()
  const org = await lookup
    .query<{ id: string }>("SELECT id FROM app.organization WHERE slug='studio-sued'")
    .then((result) => result.rows[0]?.id)
    .finally(() => lookup.end())
  assert.ok(org && org !== site.fixture.org)
  assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord/)
  await action('Einstellungen').click()
  await title('Einstellungen')
  assert.equal(await name.inputValue(), 'Studio Süd')
  await name.fill('Studio Süd und Partner')
  await action('Speichern').click()
  await main.getByText('Änderungen gespeichert.', { exact: true }).waitFor()
  await screens('organization-settings')
  await action('Aktivität').click()
  await title('Aktivität')
  const table = main.getByRole('table', { name: 'Aktivität' })
  const rename = table.getByRole('row').filter({ hasText: 'Organisation umbenannt' })
  await rename.locator('summary').click()
  assert.deepEqual(await rename.locator('dd').allTextContents(), [
    'Studio Süd',
    'Studio Süd und Partner',
  ])
  await screens('organization-activity')
  const history = page.locator('.org-history')
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query(
      `INSERT INTO app.organization_event(organization_id,at,action,actor,target)
    SELECT $1,1000,'renameCustomer',$2,CASE WHEN n=1 THEN '=MÜLLER()' ELSE 'Kunde '||n END FROM generate_series(1,41)n`,
      [org, site.fixture.owner.subject],
    )
  } finally {
    await db.end()
  }
  await page.reload()
  await history.getByText('40 von 44 Einträgen').waitFor()
  await action('Weitere laden').click()
  await history.getByText('44 von 44 Einträgen').waitFor()
  assert.equal(await table.getByRole('row').count(), 45)
  await history.getByRole('searchbox').fill('müller')
  await history.getByText('1 von 1 Einträgen').waitFor()
  assert.equal(await table.locator('tbody tr').count(), 1)
  await history.getByText('=MÜLLER()').waitFor()
  const download = page.waitForEvent('download')
  await action('Geladene Einträge als CSV').click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.match(csv, /"'=MÜLLER\(\)"/)
  assert.doesNotMatch(csv, /Studio Süd|Kunde \d/)
  await history.getByRole('searchbox').fill('nicht-vorhanden')
  await history.getByText('Keine Treffer').waitFor()
  await action('Filter löschen').click()
  await history.getByText('40 von 44 Einträgen').waitFor()
  await action('Websites').click()
  await page.reload()
  await main.getByText('garten-sued.example', { exact: true }).first().waitFor()
  await click(switcher)
  await search.fill('radhaus.example')
  await dialog.getByRole('link', { name: 'radhaus.example' }).click()
  // The overview of the chosen website opens under its readable address.
  await page.waitForURL((url) => /^\/o\/[^/]+\/w\/radhaus-example$/.test(url.pathname))
  await click(switcher)
  await dialog
    .getByRole('link', { name: /Studio Süd und Partner/ })
    .filter({ hasNot: page.locator('.site-option') })
    .first()
    .click()
  await main.getByText('garten-sued.example', { exact: true }).first().waitFor()
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await title('Dashboard')
  await page.reload()
  await title('Dashboard')
  const sidebar = page.locator('aside')
  await sidebar.getByText('Studio Süd und Partner', { exact: true }).first().waitFor()
  await sidebar.getByText('garten-sued.example', { exact: true }).first().waitFor()
  // The readable address of a foreign organization opens nothing of it.
  const foreign = new Client({ connectionString: site.urls.migrate })
  await foreign.connect()
  const slug = await foreign
    .query<{ slug: string }>('SELECT slug FROM app.organization WHERE id=$1', [site.fixture.foreignOrg])
    .then((result) => result.rows[0]?.slug)
    .finally(() => foreign.end())
  assert.ok(slug)
  await page.goto(site.origin + '/o/' + slug + '/activity')
  await page.getByText('Dieses Ziel ist nicht verfügbar', { exact: true }).waitFor()
  assert.equal(await page.getByRole('row').count(), 0)
  clean()
})
