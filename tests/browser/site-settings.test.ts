import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerSite } from '@crawlfoundry/core'
import { OrganizationCommand, type OrganizationChange } from '@crawlfoundry/contracts/organization'
import { readHeaders } from '../client.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const settingsAddress = (origin: string, id: string) => origin + '/#/einstellungen?site=' + id

await test('website defaults and customer access use independent confirmations, scoped notifications and read permissions', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { page, context, site, click, accept, dialog, visible, screens } = app
  const root = page.locator('.site-settings')
  const client = root.getByRole('group', { name: 'Kunde', exact: true })
  const line = root.getByRole('form', { name: 'Kunde', exact: true })
  const choice = line.getByRole('combobox', { name: 'Kunde', exact: true })
  const save = line.getByRole('button', { name: 'Speichern' })
  const cancel = line.getByRole('button', { name: 'Abbrechen' })
  const selection = dialog.getByRole('combobox', { name: 'Kunde', exact: true })
  const change = client.getByRole('button', { name: 'Kunde ändern' })
  const target = settingsAddress(site.origin, site.fixture.a)
  const endpoint = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/context'
  const read = () => context.request.get(endpoint, { headers: readHeaders(site.fixture.apiKey) })
  const changes: OrganizationChange[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/change'))
      changes.push(OrganizationCommand.parse(request.postDataJSON()).change)
  })
  await page.goto(target + '&s=allgemein')
  await visible('Noch keine Kunden angelegt')
  const edit = root.getByRole('button', { name: 'Name ändern' })
  const naming = root.getByRole('form', { name: 'Name', exact: true })
  const name = naming.getByLabel('Name')
  // Only an empty site offers a correction, never a migration of history.
  assert.equal(await root.getByRole('button', { name: 'Domain ändern' }).count(), 0)
  const correct = root.getByRole('button', { name: 'Domain korrigieren' })
  await edit.click()
  await name.fill('  ')
  assert.equal(await naming.getByRole('button', { name: 'Speichern' }).isDisabled(), true)
  await screens('site-settings-edit')
  await naming.getByRole('button', { name: 'Abbrechen' }).click()
  await edit.click()
  assert.equal(await name.inputValue(), 'garten.example')
  await naming.getByRole('button', { name: 'Abbrechen' }).click()
  await click('Kunde anlegen')
  await dialog.getByLabel('Kundenname').fill('Pflanzen & Garten')
  await accept('Kunde anlegen')
  await change.waitFor()
  await client.getByText('Kein Kunde', { exact: true }).waitFor()
  await screens('site-settings-general')
  await change.click()
  assert.equal(await choice.inputValue(), '')
  assert.equal(await save.isDisabled(), true)
  const [customerId] = await choice.selectOption({ label: 'Pflanzen & Garten' })
  assert.ok(customerId)
  await line.getByText('Der Zugriff auf diese Website kann sich ändern').waitFor()
  await line.getByText(/Bisherige Leseschlüssel/).waitFor()
  await line.getByText(/gespeicherte Google-URL-Prüfungen/).waitFor()
  // One effect at a time.
  const effects = line.getByRole('region', { name: 'Weitere Folgen des Wechsels' })
  const onward = effects.getByRole('button', { name: 'Nächste Seite' })
  const offers = effects.getByText(/Offene Keyword-Angebote/)
  while (!(await offers.isVisible()) && (await onward.isEnabled())) await onward.click()
  await offers.waitFor()
  const preview = line.getByRole('region', { name: 'Zugriff nach der Änderung' })
  await preview.getByText(/Bisheriger Zugriff unklar/).waitFor()
  await preview.getByText('Jana Wolf').waitFor()
  await preview.getByText(/Behalten Zugriff/).waitFor()
  await preview.getByText('Eli Bach').waitFor()
  await screens('site-settings-customer')
  await cancel.click()
  assert.deepEqual(
    changes.map((item) => item.action),
    ['addCustomer'],
  )
  assert.equal((await read()).status(), 200)
  await change.click()
  await choice.selectOption(customerId)
  await save.click()
  await client.getByText('Pflanzen & Garten', { exact: true }).waitFor()
  await page.reload()
  await client.getByText('Pflanzen & Garten', { exact: true }).waitFor()
  assert.deepEqual(changes.at(-1), { action: 'assign', workspaceId: site.fixture.a, customerId })
  assert.equal((await read()).status(), 401)
  await change.click()
  assert.equal(await choice.inputValue(), customerId)
  await choice.selectOption('')
  await save.click()
  await client.getByText('Kein Kunde', { exact: true }).waitFor()
  await page.reload()
  await client.getByText('Kein Kunde', { exact: true }).waitFor()
  assert.equal((await read()).status(), 401)
  // The pages about notices and approvals went away. Their addresses open what took over.
  const place = '/o/studio-nord/w/garten-example/settings/'
  await page.goto(target + '&s=benachrichtigungen')
  await page.waitForURL((u) => u.pathname === place + 'crawler')
  await visible('Prüfhinweise')
  await page.goto(target + '&s=agenten')
  await page.waitForURL((u) => u.pathname === place + 'access')
  await visible('Zugriff auf garten.example')
  // The jobs of this website only, failed ones first: the path carries the
  // readable slugs of organization and website instead of their ids.
  await page.goto(
    `${site.origin}/#/dashboard?ansicht=jobs&org=${site.fixture.org}&filter=${site.fixture.a}&status=failed`,
  )
  await page.waitForURL((u) => u.pathname === '/jobs' && u.searchParams.get('status') === 'failed')
  const jobs = new URL(page.url()).searchParams
  assert.equal(jobs.get('org'), 'studio-nord')
  assert.equal(jobs.get('ws'), 'studio-nord/garten-example')
  assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'failed')
  await page.goto(target + '&s=verbindungen')
  await visible('Verbindungen der Organisation')
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  await click('Beispiel prüfen')
  const started = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/audits'),
  )
  await accept('Prüfung starten')
  assert.equal((await started).status(), 202)
  await page.goto(target)
  await change.click()
  await choice.selectOption(customerId)
  await line.getByText(/Warte mit der Zuordnung/).waitFor()
  assert.equal(await save.isDisabled(), true)
  await cancel.click()
  await client.getByText('Kein Kunde', { exact: true }).waitFor()
  // The dashboard assigns websites without a client and warns the same way.
  await page.goto(site.origin + '/#/org/kunden?org=' + site.fixture.org)
  const next = dialog.getByRole('button', { name: 'Weiter' })
  const unassigned = page.getByRole('main').getByRole('button', { name: 'Kunden zuordnen' })
  const garden = dialog.getByRole('combobox', { name: 'Website', exact: true })
  await unassigned.click()
  await garden.selectOption(site.fixture.a)
  await selection.selectOption(customerId)
  await dialog.getByText(/Warte mit der Zuordnung/).waitFor()
  assert.equal(await next.isDisabled(), true)
  await accept('Abbrechen')
  await unassigned.click()
  await garden.selectOption(site.fixture.a)
  await selection.selectOption(customerId)
  await accept('Aufträge ansehen')
  // The running jobs of this website, again addressed by readable slugs.
  await page.waitForURL((u) => u.pathname === '/jobs')
  const running = new URL(page.url()).searchParams
  assert.equal(running.get('org'), 'studio-nord')
  assert.equal(running.get('ws'), 'studio-nord/garten-example')
  assert.deepEqual(
    changes.map((item) => item.action),
    ['addCustomer', 'assign', 'assign'],
  )
  await page.goto(target)
  await switchTheme(page, 'dark')
  await switchLanguage(page, 'EN')
  await root.getByRole('group', { name: 'Name', exact: true }).waitFor()
  await root.getByText('Click the pencil to change a detail.').waitFor()
  await screens('site-settings-dark')
  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.reload()
  await root.getByRole('group', { name: 'Name', exact: true }).waitFor()
  assert.equal(await edit.count(), 0)
  assert.equal(await correct.count(), 0)
  await switchLanguage(page, 'EN')
  await root.getByText(/You can view these settings/).waitFor()
  assert.equal(await root.getByRole('group', { name: 'Client' }).count(), 0)
  assert.equal(await root.getByRole('button', { name: /^(Change .*|Save)$/ }).count(), 0)
  // Whoever only reads gets no way to hand over, archive or delete the website.
  assert.equal(await root.getByText('Hand over or close the website').count(), 0)
  await page.goto(target + '&s=zugriff')
  await visible('Only owners see who has access')
  assert.equal(await page.getByText('This destination is unavailable').count(), 0)
  assert.equal(await root.getByLabel('Client name').count(), 0)
  app.clean()
})

await test('an empty website permits a typo correction with a warning about grants', async () => {
  await using app = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = app
  const { org, owner, a } = site.fixture
  const { workspaceId } = await registerSite(site.db, owner, a, {
    domain: 'beipsiel.example',
    organizationId: org,
    confirmed: true,
  })
  await page.goto(settingsAddress(site.origin, workspaceId))
  const root = page.locator('.site-settings')
  const correct = root.getByRole('button', { name: 'Domain korrigieren' })
  await correct.click()
  const correction = root.getByRole('form', { name: 'Domain korrigieren' })
  await correction.getByLabel('Domain korrigieren').fill('nicht gültig')
  assert.equal(await correction.getByRole('button', { name: 'Speichern' }).isDisabled(), true)
  await correction.getByLabel('Domain korrigieren').fill('beispiel.example')
  assert.equal(await correction.getByRole('button', { name: 'Speichern' }).isEnabled(), true)

  await correction.getByText(/verlieren verbundene Programme/).waitFor()
  await correction.getByRole('button', { name: 'Speichern' }).click()
  await correction.waitFor({ state: 'hidden' })
  await root.getByText('beispiel.example', { exact: true }).first().waitFor()
  await page.reload()
  await root.getByText('beispiel.example', { exact: true }).first().waitFor()
  app.clean()
})
