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
  await page.goto(site.origin + '/admin/system')
  await title('Einstellungen')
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
  await page.goto(site.origin + '/admin/system')
  await change()
  assert.ok(await allowed.isChecked())
  // The former address opens the dialog now.
  await page.goto(root + 'organisation/neu')
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await dialog.waitFor({ state: 'detached' })
  await click(switcher)
  const search = dialog.getByRole('searchbox')
  assert.equal(await search.evaluate((element) => element === document.activeElement), true)
  await page.mouse.click(1170, 530)
  await dialog.waitFor({ state: 'detached' })
  await click(switcher)
  await dialog.getByRole('button', { name: /^Weitere Organisation anlegen/ }).click()
  const field = dialog.getByLabel('Name der Organisation', { exact: true })
  assert.equal(await field.evaluate((element) => element === document.activeElement), true)
  const name = main.getByLabel('Name der Organisation', { exact: true })
  const domain = dialog.getByLabel('Erste Website')
  const submit = dialog.getByRole('button', { name: create })
  await field.fill('Studio Süd')
  await domain.fill('http://')
  assert.ok(await submit.isDisabled())
  await domain.fill('garten-sued.example')
  await screens('organization-create')
  await submit.click()
  // The first website of the new organization opens under its own readable address.
  await page.waitForURL((url) => /^\/o\/studio-sued\/w\/garten-sued-example\/audit$/.test(url.pathname))
  await title('Site Audit')
  assert.equal(await dialog.count(), 0)
  const lookup = new Client({ connectionString: site.urls.migrate })
  await lookup.connect()
  const org = await lookup
    .query<{ id: string }>("SELECT id FROM app.organization WHERE slug='studio-sued'")
    .then((result) => result.rows[0]?.id)
    .finally(() => lookup.end())
  assert.ok(org && org !== site.fixture.org)
  assert.doesNotMatch(await main.innerText(), /garten\.example|Studio Nord/)
  await page.locator('aside').getByRole('link', { name: 'Einstellungen', exact: true }).click()
  await title('Einstellungen')
  await main
    .getByRole('group', { name: 'Organisation Studio Süd' })
    .getByRole('link', { name: 'Allgemein', exact: true })
    .click()
  await main
    .getByRole('region', { name: 'Organisation', exact: true })
    .getByRole('button', { name: 'Name ändern', exact: true })
    .click()
  assert.equal(await name.inputValue(), 'Studio Süd')
  await name.fill('Studio Süd und Partner')
  await action('Speichern').click()
  await main.getByText('Änderungen gespeichert.', { exact: true }).waitFor()
  await screens('organization-settings')
  await page.locator('aside').getByRole('link', { name: 'Team und Guthaben' }).click()
  await action('Aktivität').click()
  await title('Team und Guthaben')
  const history = page.locator('.org-history')
  await history
    .getByRole('listitem')
    .filter({ hasText: 'Organisation umbenannt' })
    .getByText('Studio Süd → Studio Süd und Partner', { exact: true })
    .waitFor()
  await screens('organization-activity')
  // Two hours ago, or just after midnight still today.
  const midnight = new Date().setHours(0, 0, 0, 0)
  const earlier = Math.max(midnight + 1, Date.now() - 7_200_000)
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query(
      `INSERT INTO app.organization_event(organization_id,at,action,actor,target)
    SELECT $1,$3::bigint,'addCustomer',$2,CASE WHEN n=1 THEN '=MÜLLER()' ELSE 'Kunde '||n END FROM generate_series(1,61)n`,
      [org, site.fixture.owner.subject, earlier],
    )
  } finally {
    await db.end()
  }
  await page.goto(page.url())
  // One day shows its newest fifty changes and says how many are missing.
  const more = history.getByText(/^Noch 1\d weitere Einträge an diesem Tag/)
  await more.waitFor()
  assert.equal(await history.locator('li.changes').count(), 50)
  await history.getByRole('searchbox').fill('müller')
  await more.waitFor({ state: 'detached' })
  await history.getByText('=MÜLLER()').waitFor()
  assert.equal(await history.locator('li.changes').count(), 1)
  const download = page.waitForEvent('download')
  await action('Verlauf als CSV herunterladen').click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.match(csv, /"'=MÜLLER\(\)"/)
  assert.doesNotMatch(csv, /Studio Süd|Kunde \d/)
  await history.getByRole('searchbox').fill('nicht-vorhanden')
  await history.getByText('Keine Treffer').waitFor()
  await action('Filter löschen').click()
  await more.waitFor()
  await click(switcher)
  await search.fill('radhaus.example')
  await dialog.getByRole('link', { name: 'radhaus.example' }).click()
  // The overview of the chosen website opens under its readable address.
  await page.waitForURL((url) => /^\/o\/[^/]+\/w\/radhaus-example$/.test(url.pathname))
  await click(switcher)
  await dialog
    .getByRole('link', { name: /garten-sued\.example/ })
    .first()
    .click()
  await page.waitForURL((url) => /^\/o\/studio-sued\/w\/garten-sued-example$/.test(url.pathname))
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await title('Dashboard')
  await page.reload()
  await title('Dashboard')
  const sidebar = page.locator('aside')
  await sidebar.getByText('Organisation Studio Süd und Partner', { exact: true }).waitFor()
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
