import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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
  await using cleanup = new AsyncDisposableStack()
  const browser = await launch()
  try {
    const context = await browser.newContext({ viewport: { width: 375, height: 820 } })
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const urls: string[] = []
    page.on('request', (req) => urls.push(req.url()))
    await page.goto(t.origin)
    await page.getByRole('heading', { name: 'Willkommen bei Crawl Foundry' }).waitFor()
    await page.screenshot({ path: '.agent-work/staging/browser/setup.png', fullPage: true })
    await page.getByLabel('Einmalcode').fill(code)
    await page.getByRole('button', { name: 'Weiter', exact: true }).click()
    await page.getByRole('heading', { name: 'Wer bist du?' }).waitFor()
    // The code waits in the memory of the page only.
    const waiting = await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, location.href, document.body.innerText]),
    )
    assert.ok(!waiting.includes(code))
    await page.getByLabel('Name', { exact: true }).fill('Lin Linden')
    await page.locator('input[type=email]').fill('linden@owner.example')
    await page.locator('input[type=password]').fill(password)
    await page.getByRole('button', { name: 'Konto anlegen', exact: true }).click()
    await page.getByRole('heading', { name: 'Wofür nutzt du Crawl Foundry?' }).waitFor()
    await verifyLayout(page, 'First page of the setup')
    // The start of everybody else stays reachable, the open setup does not stand in its way.
    await page.goto(t.origin + '/start')
    await page.getByRole('heading', { name: 'Deine erste Website' }).waitFor()
    await page.getByRole('button', { name: 'Erst mal umsehen' }).waitFor()
    await verifyLayout(page, 'First website')
    await accessibility(page)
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
    // The rest needs the sample website, which no form offers any more.
    const admin = new Client({ connectionString: t.urls.migrate })
    await admin.connect()
    cleanup.defer(() => admin.end())
    const client = randomUUID()
    const site = randomUUID()
    await admin.query(
      'INSERT INTO app.customer(id,organization_id) SELECT $1,id FROM app.organization',
      [client],
    )
    await admin.query(
      `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
       SELECT $1,organization_id,id,'garten.example' FROM app.customer WHERE id=$2`,
      [site, client],
    )
    await admin.query(
      `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
       VALUES(gen_random_uuid(),'workspace',$1,'jobs','parallel',1)`,
      [site],
    )
    await page.goto(t.origin)
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor()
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
    await page.getByRole('menuitem', { name: 'Betreiber', exact: true }).click()
    await page.locator('.settings-nav').getByRole('link', { name: 'System', exact: true }).click()
    await page.getByText('Inhaberkonto erstellt').waitFor()
    const jobs = page.getByRole('listitem').filter({ has: page.getByText('Aufträge', { exact: true }) })
    await jobs.getByText('Läuft', { exact: true }).waitFor()
    await jobs.locator('[title^="Letztes Signal: "]').waitFor()
    assert.equal(await page.getByText('Noch nie', { exact: true }).count(), 2)
    await page.getByText('Es gibt noch keine Sicherung', { exact: true }).waitFor()
    await verifyLayout(page, 'Admin system')
    await accessibility(page)
    await page.screenshot({ path: '.agent-work/staging/browser/diagnostics.png', fullPage: true })
    {
      const now = Date.now() - 4000
      await admin.query('UPDATE app.installation SET recovered_at=$1,source_backup_at=$2', [
        now - 5000,
        now - 9000,
      ])
      await page.goto(t.origin + '/admin/system')
      await page.getByText('Wiederhergestellt', { exact: true }).waitFor()
      await page.getByText(/^Stand der Sicherung: /).waitFor()
      await page.getByText('Es gibt noch keine Sicherung', { exact: true }).waitFor()
      const refresh = page.getByRole('button', { name: 'Neu prüfen', exact: true })
      await admin.query('UPDATE app.installation SET backup_at=$1,verified_at=$2', [now, now - 1000])
      await refresh.click()
      await page.getByText('Die neueste Sicherung ist ungeprüft', { exact: true }).waitFor()
      await admin.query("INSERT INTO app.system_event(event,at) VALUES ('backup_failed',$1)", [now + 1])
      await refresh.click()
      await page.getByText('Die letzte Sicherung ist fehlgeschlagen', { exact: true }).waitFor()
      await admin.query('UPDATE app.installation SET verified_at=$1', [now + 2])
      await refresh.click()
      const verified = page.getByText('Von Hand gesichert und geprüft', { exact: true })
      await verified.waitFor()
      await page.setViewportSize({ width: 375, height: 820 })
      await page
        .getByRole('link', { name: 'Anleitung' })
        .and(page.locator('[href$="installation.md#sichern-und-aktualisieren"]'))
        .waitFor()
      await verifyLayout(page, 'Operator recovery')
      await accessibility(page)
      await page.screenshot({ path: '.agent-work/staging/browser/diagnostics-375.png', fullPage: true })
      await page.route('**/api/v1/operator', (route) =>
        route.fulfill({ status: 503, body: 'Unavailable' }),
      )
      await refresh.click()
      await page.getByText('Der Status konnte nicht aktualisiert werden.').waitFor()
      assert.equal(await verified.count(), 0)
      await page.unroute('**/api/v1/operator')
      await refresh.click()
      await verified.waitFor()
    }
  } finally {
    await browser.close()
  }
})
