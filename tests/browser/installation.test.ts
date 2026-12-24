import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { AuditId } from '@crawlfoundry/contracts/access'
import { issueCode } from '@crawlfoundry/database/operator'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'

await test('mobile first owner, no URL or saved ticket, explicit sample audit and operator diagnostics', async () => {
  await using t = await blankInstallation({ web: true })
  const code = await issueCode(t.urls.migrate, t.epoch)
  const password = secret()
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 375, height: 820 } })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const urls: string[] = []
    page.on('request', (req) => urls.push(req.url()))
    await page.goto(t.origin)
    const first = page.getByRole('heading', { name: 'Crawl Foundry einrichten' })
    await first.waitFor()
    await page.screenshot({ path: '.agent-work/staging/browser/setup.png', fullPage: true })
    await page.getByLabel('Einmalcode').fill(code)
    await page.getByLabel('Dein Name oder deine Firma').fill('Meine Agentur')
    await page.locator('input[type=email]').fill('linden@owner.example')
    await page.getByLabel(/Passwort/).fill(password)
    await page.getByRole('button', { name: 'Inhaberkonto anlegen' }).click()
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor()
    assert.equal(await page.locator('input[type=password]').count(), 0)
    assert.ok(
      urls.every(
        (url) => url.startsWith(t.origin + '/') && !url.includes(code) && !url.includes(password),
      ),
    )
    const storage = await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, document.body.innerText]),
    )
    assert.ok(!storage.includes(code) && !storage.includes(password))
    assert.ok(!urls.some((url) => url.endsWith('/audits')))
    await page.getByRole('button', { name: 'garten.example', exact: true }).first().click()
    // The overview of a website without data starts its first audit itself.
    await page.getByRole('button', { name: 'Beispiel prüfen', exact: true }).click()
    const dialog = page.getByRole('dialog')
    for (const text of ['Seitenlimit', '100', 'Aus · nur HTML', 'Einige Sekunden', 'Kostenfrei'])
      await dialog.getByText(text, { exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    assert.ok(!urls.some((url) => url.endsWith('/audits')))
    await page.getByRole('button', { name: 'Beispiel prüfen', exact: true }).click()
    await page.getByRole('button', { name: 'Prüfung starten' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Zum Site Audit', exact: true }).click()
    await page.waitForURL(/\/audit/)
    await page.getByRole('heading', { name: 'Health Score', exact: true }).waitFor()
    assert.equal(urls.filter((url) => url.endsWith('/audits')).length, 1)
    const run = page.getByRole('combobox', { name: /^Angezeigter Lauf/ })
    const auditId = AuditId.parse(await run.inputValue())
    assert.ok(
      urls.some((url) => {
        const { pathname, searchParams } = new URL(url)
        return pathname.endsWith('/audit-stats') && searchParams.get('auditId') === auditId
      }),
    )
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.locator('.top .avatar').click()
    await dialog.getByRole('link', { name: 'Admin-Bereich', exact: true }).click()
    await page.getByText('Inhaberkonto erstellt').waitFor()
    await page.locator('aside').getByRole('link', { name: 'System', exact: true }).click()
    await page.getByText('Letzte erfolgreiche Wiederherstellungsprüfung').waitFor()
    await page.getByText('Bereit', { exact: true }).first().waitFor()
    assert.equal(await page.getByText('Ausstehend', { exact: true }).count(), 2)
    await page.getByText('Keine Sicherung', { exact: true }).waitFor()
    await page.getByText('Letztes Signal vom Worker').waitFor()
    await verifyLayout(page, 'Admin system')
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/diagnostics.png', fullPage: true })
    const admin = new Client({ connectionString: t.urls.migrate })
    await admin.connect()
    try {
      const now = Date.now() - 4000
      await admin.query('UPDATE app.installation SET recovered_at=$1,source_backup_at=$2', [
        now - 5000,
        now - 9000,
      ])
      await page.goto(t.origin + '/admin/system')
      await page.getByText('Übernommener Sicherungsstand').waitFor()
      await page.getByText('Wiederanlauf freigegeben am').waitFor()
      await page.getByText('Keine Sicherung', { exact: true }).waitFor()
      const refresh = page.getByRole('button', { name: 'Neu prüfen', exact: true })
      await admin.query('UPDATE app.installation SET backup_at=$1,verified_at=$2', [now, now - 1000])
      await refresh.click()
      await page.getByText('Prüfung fehlt', { exact: true }).waitFor()
      await admin.query("INSERT INTO app.system_event(event,at) VALUES ('backup_failed',$1)", [now + 1])
      await refresh.click()
      await page.getByText('Fehlgeschlagen', { exact: true }).waitFor()
      await admin.query('UPDATE app.installation SET verified_at=$1', [now + 2])
      await refresh.click()
      await page.getByText('Geprüft', { exact: true }).waitFor()
      await page.setViewportSize({ width: 375, height: 820 })
      await page.getByText('Datensicherung', { exact: true }).click()
      await page.getByText('Befehle für den Server').click()
      await page.locator('code').filter({ hasText: 'verify-backup' }).waitFor()
      await verifyLayout(page, 'Operator recovery')
      await accessibility(page)
      await page.screenshot({ path: '.agent-work/staging/browser/diagnostics-375.png', fullPage: true })
      await page.route('**/api/v1/operator', (route) =>
        route.fulfill({ status: 503, body: 'Unavailable' }),
      )
      await refresh.click()
      await page.getByText('Der Status konnte nicht aktualisiert werden.').waitFor()
      assert.equal(await page.getByText('Geprüft', { exact: true }).count(), 0)
      await page.unroute('**/api/v1/operator')
      await refresh.click()
      await page.getByText('Geprüft', { exact: true }).waitFor()
    } finally {
      await admin.end()
    }
  } finally {
    await browser.close()
  }
})
