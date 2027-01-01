import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PublicStatus } from '@crawlfoundry/contracts/audit'
import { assetRequestLimit, publicInterval } from '@crawlfoundry/contracts/fetch'
import { publicSite } from '../public-https.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('The owner reviews a finite UTC schedule, sees missed slots and can stop it in either language', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  await using handles = new AsyncDisposableStack()
  const { site, page, dialog, click, accept, screens } = p
  const domain = 'garten.auditfixture'
  const { fileGrant, pg, pulse } = await publicSite(handles, site, {
    domain,
    origin: 'https://' + domain,
  })
  const grant = await fileGrant('weekly')
  const api = site.origin + '/api/v1/workspaces/' + site.fixture.a + '/sources/public-https/'
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  const create = 'Prüfungen planen'
  await click(create)
  await dialog.getByText('Wöchentlich', { exact: true }).waitFor()
  const submit = dialog.getByRole('button', { name: create })
  assert.equal(assetRequestLimit, 500)
  const confirmation = dialog.getByRole('checkbox', {
    name: `Ich bin Inhaber dieser Website und erlaube die öffentlichen Abrufe für alle hier geplanten Termine, einschließlich bis zu ${assetRequestLimit} Dateiabrufen je Termin.`,
    exact: true,
  })
  const start = dialog.getByLabel('Erster Termin in UTC')
  assert.ok(await submit.isDisabled())
  assert.equal(await confirmation.isChecked(), false)
  await confirmation.check()
  assert.ok(await submit.isEnabled())
  const initial = await start.inputValue()
  await start.fill('2020-01-01T10:00')
  assert.ok(await confirmation.isDisabled())
  assert.ok(!(await confirmation.isChecked()))
  await start.fill(initial)
  await dialog.getByRole('combobox', { name: 'Anzahl Prüfungen' }).selectOption('4')
  assert.ok(!(await confirmation.isChecked()))
  // The series selection starts unrestricted and is shown with its effect on all slots.
  await confirmation.check()
  await dialog.getByRole('combobox', { name: 'Seitenlimit je Termin' }).selectOption('3')
  assert.ok(!(await confirmation.isChecked()))
  await dialog.locator('summary', { hasText: 'Klicktiefe und Pfade' }).click()
  await dialog.getByLabel('Nur Seiten unter diesen Pfaden').fill('/blog')
  await dialog.getByRole('checkbox', { name: 'Bei Bedarf Seiten aus /sitemap.xml ergänzen' }).check()
  assert.ok(!(await confirmation.isChecked()))
  await dialog
    .getByText('4 Termine mit je höchstens 3 Seiten, insgesamt höchstens 12 Seiten.', { exact: false })
    .waitFor()
  await screens('public-plan')
  await confirmation.check()
  const scheduled = page.waitForResponse(api + 'schedule')
  await accept(create)
  const response = await scheduled
  assert.equal(response.status(), 200)
  const { approval } = PublicStatus.parse(await response.json())
  assert.deepEqual(approval?.schedule?.scope, { include: ['/blog'] })
  assert.equal(approval?.schedule?.sitemap, true)
  assert.equal(approval?.schedule?.pageLimit, 3)
  const firstAt = Date.parse(initial + 'Z')
  assert.deepEqual(
    approval?.schedule?.slots.map((s) => s.plannedAt),
    [0, 1, 2, 3].map((i) => firstAt + i * publicInterval.weekly),
  )
  await click('HTTPS-Prüfplan')
  assert.equal(await dialog.getByText('Geplant', { exact: true }).count(), 4)
  assert.ok(!(await dialog.innerText()).includes(grant.contents.file))
  await dialog.getByText('Schließen', { exact: true }).click()
  await pg.query(
    'UPDATE jobs.public_https_slot SET planned_at=$2 WHERE approval_id=$1 AND planned_at=$3',
    [grant.profile.approvalId, Date.now() - 400000, firstAt],
  )
  await pulse(grant.profile)
  await switchLanguage(page, 'EN')
  await click('HTTPS schedule')
  await dialog.getByText('Missed', { exact: true }).waitFor()
  await screens('public-plan-history')
  await accept('Stop schedule')
  const withdrawn = page.waitForResponse(api + 'revoke')
  await accept('Revoke')
  assert.equal((await withdrawn).status(), 200)
  await click('HTTPS schedule')
  await dialog.getByText('Approval was revoked.', { exact: true }).waitFor()
  assert.equal(await dialog.getByText('Stopped', { exact: true }).count(), 3)
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  assert.deepEqual(grant.received, [])
  p.clean()
})
