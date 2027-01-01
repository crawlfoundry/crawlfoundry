import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Accepted, PublicAudit } from '@crawlfoundry/contracts/audit'
import { AuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { publicSite } from '../public-https.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('Audit profiles require fresh consent and preserve the site and schedule alert rules', async () => {
  await using p = await product()
  await using handles = new AsyncDisposableStack()
  const { site, page, click, accept, dialog } = p
  const domain = 'garten.auditfixture'
  const { fileGrant, worker } = await publicSite(handles, site, { domain, origin: 'https://' + domain })
  const grant = await fileGrant()
  const base = site.origin + '/api/v1/workspaces/' + site.fixture.a
  const start = base + '/sources/public-https/start'
  const starts: string[] = []
  page.on('request', (request) => {
    if (request.url() === start) starts.push(request.url())
  })
  const save = async (label: string) => {
    const saved = page.waitForResponse(
      (r) => r.url() === base + '/audit-preferences' && r.request().method() === 'POST',
    )
    await accept(label)
    const result = AuditPreferences.parse(await (await saved).json())
    assert.ok(result.settings)
    return result.settings
  }
  // A saved profile raises the site revision. The dialog locks its fields until it
  // has read the approval again, and a click in that moment is lost.
  const saveProfile = async (label: string) => {
    const reread = page.waitForResponse(
      (r) => r.url() === base + '/sources/public-https' && r.request().method() === 'GET',
    )
    const settings = await save(label)
    await reread
    return settings
  }
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a)
  const crawlerSettings = async () => {
    await page.getByRole('link', { name: 'Einstellungen', exact: true }).click()
    await page.getByRole('link', { name: 'Crawler', exact: true }).click()
  }
  await crawlerSettings()
  await click('Regeln bearbeiten')
  const website = dialog.getByRole('group', { name: 'Website-Regel' })
  await website.getByLabel('Hinweise anzeigen').check()
  await website.getByLabel('Wer sieht die Hinweise?').selectOption('editors')
  await website.getByLabel('Welche Befunde zählen?').selectOption('warning')
  const threshold = website.getByLabel(/Mindestanzahl pro Prüfung/)
  await threshold.fill('10001')
  assert.ok(await dialog.getByRole('button', { name: 'Weiter' }).isDisabled())
  await threshold.fill('1')
  await accept('Weiter')
  await dialog.getByLabel('Eigene Regel für geplante Prüfungen').check()
  await dialog
    .getByRole('group', { name: 'Geplante Prüfungen' })
    .getByLabel('Hinweise anzeigen')
    .uncheck()
  const rules = await save('Speichern')
  assert.equal(rules.alerts.recipients, 'editors')
  assert.equal(rules.seriesAlerts?.enabled, false)

  await page.getByRole('link', { name: 'Site Audit', exact: true }).click()
  await click('Website über HTTPS prüfen')
  const consent = dialog.getByRole('checkbox', { name: /Ich bin Inhaber/ })
  const limit = dialog.getByLabel('Seitenlimit für diese Prüfung')
  await limit.selectOption('50')
  await dialog.locator('summary').filter({ hasText: 'Klicktiefe und Pfade' }).click()
  await dialog.getByLabel('Maximale Klicktiefe').selectOption('1')
  await consent.check()
  await dialog.locator('summary').filter({ hasText: 'Prüfprofile' }).click()
  const name = dialog.getByLabel('Name für ein neues Profil')
  await name.fill('Artikel')
  assert.ok(!(await consent.isChecked()))
  const created = await saveProfile('Als neues Profil speichern')
  assert.deepEqual(created.profiles, [{ name: 'Artikel', pageLimit: 50, scope: { maxDepth: 1 } }])
  const pick = dialog.getByLabel('Prüfprofil auswählen')
  await pick.selectOption('Artikel')
  await name.fill(' artikel ')
  assert.ok(await dialog.getByRole('button', { name: 'Als neues Profil speichern' }).isDisabled())
  await name.fill('')
  await limit.selectOption('25')
  await accept('Profil ändern')
  const updated = await saveProfile('Profil überschreiben')
  assert.equal(updated.profiles[0]?.pageLimit, 25)
  await limit.selectOption('100')
  await pick.selectOption('Artikel')
  await consent.check()
  await accept('Profil übernehmen')
  assert.ok(!(await consent.isChecked()))
  assert.equal(await limit.inputValue(), '25')
  await accept('Profil löschen')
  const deleted = await saveProfile('Löschen bestätigen')
  assert.deepEqual(deleted.profiles, [])
  assert.deepEqual(deleted.alerts, rules.alerts)
  assert.deepEqual(deleted.seriesAlerts, rules.seriesAlerts)
  assert.deepEqual(starts, [])

  await consent.check()
  const response = page.waitForResponse(start)
  await accept('Prüfung starten')
  await grant.check()
  const accepted = await response
  const request = PublicAudit.parse(accepted.request().postDataJSON())
  assert.equal(request.pageLimit, 25)
  assert.equal(request.scope?.maxDepth, 1)
  const { operationId } = Accepted.parse(await accepted.json())
  await processAudit(worker, samples(undefined, grant.fetch), operationId)
  await crawlerSettings()
  await page.getByRole('button', { name: 'Ergebnis öffnen' }).first().waitFor()
  await switchLanguage(page, 'EN')
  await page.getByRole('heading', { name: 'Audit alerts' }).waitFor()
  assert.equal(starts.length, 1)
  p.clean()
})
