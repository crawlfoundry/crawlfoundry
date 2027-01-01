import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { issueCode } from '@crawlfoundry/database/operator'
import { Dashboard, SiteImport } from '@crawlfoundry/contracts/audit'
import { ActionPackage, WorkPackage } from '@crawlfoundry/contracts/evidence'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { launch } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'

await test('an owner audits a local folder, verifies a corrected page and reopens its private report without Google', async () => {
  await using t = await blankInstallation({ web: true })
  const code = await issueCode(t.urls.migrate, t.epoch)
  const browser = await launch({
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => browser.close())
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 },
    serviceWorkers: 'block',
  })
  await context.route(
    (url) => url.origin !== t.origin && !['blob:', 'data:'].includes(url.protocol),
    (route) => route.abort('blockedbyclient'),
  )
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const root = await mkdtemp(resolve('.agent-work/staging/website-'))
  cleanup.defer(() => rm(root, { recursive: true, force: true }))
  const home = resolve(root, 'index.html')
  const template =
    '<html lang="de"><head><meta name="description" content="Auswahl"></head><body><h1>Blumen</h1><a href="/news/">News</a><script>document.title="raw-markup"</script><a href="https://elsewhere.test/">Link</a></body></html>'
  await mkdir(resolve(root, 'news'))
  await writeFile(home, template)
  await writeFile(
    resolve(root, 'news/index.html'),
    '<html lang="de"><title>Neuigkeiten</title><meta name="description" content="Im Garten"><h1>Garten</h1></html>',
  )
  await writeFile(resolve(root, '.env'), 'raw-markup')
  const issues: string[] = []
  let sent = 0
  page.on('pageerror', (err) => issues.push(err.message))
  page.on('request', (req) => {
    if (!req.url().startsWith(t.origin + '/')) issues.push('Non-local request')
    const path = new URL(req.url()).pathname
    if (
      /\/(google|sources\/connect|sources\/googleSearch)(\/|$)/.test(path) ||
      // Reading the answers of recipients releases nothing.
      (req.method() === 'POST' &&
        path.includes('/report-release') &&
        !path.endsWith('/report-release/answers'))
    )
      issues.push('Unexpected source or release request: ' + path)
    if (req.url().endsWith('/imports')) sent++
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const modal = page.getByRole('dialog')
  const shot = (name: string) =>
    page.screenshot({
      path: '.agent-work/staging/browser/' + name + '.png',
      fullPage: true,
      animations: 'disabled',
    })
  // Setting up with a website that has no server. The form itself is in installation.test.ts.
  const setup = await page.request.post(t.origin + '/api/v1/setup', {
    headers: { origin: t.origin },
    data: {
      code,
      email: 'owner@blumen.test',
      password: secret(),
      language: 'de',
      organization: 'Studio',
      domain: 'blumen.test',
    },
  })
  assert.equal(setup.status(), 200)
  await page.goto(t.origin)
  await button('Website hinzufügen').waitFor()
  assert.equal(await page.getByText('garten.example', { exact: true }).count(), 0)
  await button('Website hinzufügen').click()
  await modal.getByLabel('Adresse der Website', { exact: true }).fill('https://localhost/path')
  const create = modal.getByRole('button', { name: 'Website hinzufügen' })
  assert.ok(await create.isDisabled())
  await modal.getByLabel('Adresse der Website', { exact: true }).fill('katalog.test')
  await shot('site-add')
  await verifyLayout(page, 'Add a website')
  await create.click()
  // A new site opens its audit at once.
  await page.getByRole('heading', { name: 'Site Audit' }).waitFor()
  await page.getByText('katalog.test', { exact: true }).first().waitFor()
  await modal.waitFor({ state: 'detached' })
  assert.equal(sent, 0)
  const auditUrl = page.url()
  const audit = async (packageId?: string) => {
    const again = !!packageId
    // The first export starts from the audit's empty state through a new crawl
    // with uploaded HTML. The recheck starts on the task page.
    const start = again ? 'Nachprüfung starten' : 'Crawl starten'
    await button(again ? start : 'Neuer Crawl').click()
    const confirm = modal.getByRole('button', { name: start })
    // The recheck chooses its files in a step of its own.
    const leads = again ? modal.getByRole('button', { name: 'Weiter', exact: true }) : confirm
    assert.ok(await leads.isDisabled())
    await modal.locator('input[type=file]').setInputFiles(root)
    await modal.getByText(/2 Seiten ausgewählt/).waitFor()
    assert.equal(sent, Number(again))
    await modal.getByText('/news/', { exact: true }).waitFor()
    if (again) {
      await button('Seitenauswahl ändern').click()
      await button('Nur Startseite').click()
      await button('Auswahl prüfen').click()
      await modal.getByText(/Der ursprüngliche Lauf war vollständig/).waitFor()
      assert.ok(await leads.isDisabled())
      assert.equal(sent, 1)
      await button('Seitenauswahl ändern').click()
      await button('Alle Treffer').click()
      await button('Auswahl prüfen').click()
      await modal.getByText(/2 Seiten ausgewählt/).waitFor()
      await leads.click()
      await confirm.click({ trial: true })
    }
    if (!again) {
      for (const width of [375, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 920 })
        await verifyLayout(page, 'HTML ' + width)
        if (width === 375 || width === 1440) await shot('site-upload-' + width)
      }
      await accessibility(page)
    }
    const accepted = page.waitForResponse((r) => r.url().endsWith('/imports'))
    await confirm.click()
    const response = await accepted
    assert.equal(response.status(), 202)
    assert.equal(SiteImport.parse(response.request().postDataJSON()).packageId, packageId)
  }
  await audit()
  // The finding opens in the audit with its affected pages and the button for a work package.
  const findings = new URL(page.url())
  findings.pathname = findings.pathname.replace(/\/audit(\/.*)?$/, '/audit/findings/title_missing')
  findings.search = ''
  await page.goto(findings.href)
  const createTask = page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ })
  await createTask.waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /HTTP 200|raw-markup|Beispiel bearbeiten/)
  await shot('site-findings')
  const created = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/work-packages'),
  )
  await createTask.click()
  const task = WorkPackage.parse(await (await created).json())
  assert.ok(task.before.state === 'retained' && task.before.snapshot)
  const before = task.before.snapshot
  assert.deepEqual(
    [before.source, before.domain, before.path, before.rule],
    ['export', 'katalog.test', '/', 'title_missing'],
  )
  // The task opens on its own page under a readable address.
  await page.waitForURL(/\/actions\/packages\/\d+$/)
  await page.getByText('Seitentitel fehlt', { exact: true }).first().waitFor()
  await button('Manuell umgesetzt').click()
  await page.locator('.ac-status').getByText('Wartet auf den nächsten Crawl').waitFor()
  assert.equal(await button('Nachprüfung im Bericht öffnen').count(), 0)
  await writeFile(home, template.replace('<head>', '<head><title>Blumen im Dezember</title>'))
  await audit(task.packageId)
  await page.getByText('Behoben', { exact: true }).first().waitFor()
  await page.getByText('Blumen im Dezember', { exact: true }).waitFor()
  await shot('site-proof')
  await page.reload()
  await page.getByText('Behoben', { exact: true }).first().waitFor()
  assert.equal(sent, 2)

  // Follow the package link in the real UI. The customer-facing text must
  // distinguish a local correction and keep the private evidence in the task.
  await button('Nachprüfung im Bericht öffnen').click()
  const report = page.getByRole('main').getByRole('article')
  const checkReport = async () => {
    await report.getByText('Im HTML-Export nachgeprüft', { exact: true }).waitFor()
    // The letter design shows the first two figures. The ledger lists them all.
    // A saved report keeps the ledger and has no design choice.
    const design = page.getByRole('combobox', { name: 'Design' })
    if ((await design.count()) && (await design.inputValue()) !== 'ledger')
      await design.selectOption('ledger')
    await report.getByText('Im HTML-Export behoben', { exact: true }).waitFor()
    const body = await report.innerText()
    assert.match(body, /Im HTML-Export nachgeprüft\s+1/)
    assert.match(body, /Im HTML-Export behoben\s+1/)
    assert.match(body, /keine Änderung an der veröffentlichten Website/)
    assert.doesNotMatch(body, /Blumen im Dezember|Seitentitel fehlt|raw-markup|blumen\.test|Google/)
    assert.ok(!body.includes(task.packageId))
  }
  await checkReport()
  // The report names the task by its readable number, never by its internal ID.
  assert.match(new URLSearchParams(page.url().split('?').at(-1)).get('task') ?? '', /^\d+$/)
  assert.ok(!page.url().includes(task.packageId))
  const evidenceUrl =
    t.origin + '/api/v1/workspaces/' + task.workspaceId + '/work-packages/' + task.packageId
  // Ignore responses from the previous document while it is being unloaded.
  const evidence = page
    .waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
    .then(() => page.waitForResponse(evidenceUrl))
  await page.reload()
  const linked = ActionPackage.parse(await (await evidence).json())
  assert.ok(linked.kind !== 'search' && linked.after?.state === 'retained' && linked.after.snapshot)
  assert.deepEqual(linked.before, task.before)
  assert.equal(linked.packageId, task.packageId)
  assert.equal(linked.workspaceId, task.workspaceId)
  assert.notEqual(linked.after.evidenceId, task.before.evidenceId)
  assert.notEqual(linked.after.auditId, task.before.auditId)
  assert.equal(linked.after.outcome, 'fixed')
  assert.equal(linked.after.snapshot.domain, before.domain)
  assert.equal(linked.after.snapshot.source, before.source)
  assert.equal(linked.after.snapshot.urlId, before.urlId)
  assert.equal(linked.after.snapshot.path, before.path)
  assert.equal(linked.after.snapshot.rule, before.rule)
  assert.equal(linked.after.snapshot.excerpt, 'Blumen im Dezember')
  await checkReport()
  const title = 'Nachprüfung · Katalog'
  await page.getByLabel('Titel des Berichts').fill(title)
  await button('Bericht speichern').click()
  await page.waitForURL((url) => /\/reports\/\d+$/.test(url.pathname))
  await report.getByRole('heading', { name: title, level: 2 }).waitFor()
  const savedReport = page.url()
  await checkReport()
  // An export site reruns through a new crawl with uploaded HTML.
  const upload = async () => {
    await page.goto(auditUrl)
    await button('Neuer Crawl').click()
  }
  await upload()
  const input = modal.locator('input[type=file]')
  const submit = modal.getByRole('button', { name: 'Crawl starten' })
  const check = modal.getByRole('button', { name: 'Auswahl prüfen' })
  await modal.getByLabel('Pfade vor dem Einlesen auswählen').check()
  await input.setInputFiles(root)
  await check.waitFor()
  assert.ok(await submit.isDisabled())
  await check.click()
  await modal.getByText(/2 Seiten ausgewählt/).waitFor()
  await button('Auswahl entfernen').click()
  await modal.getByLabel('Pfade vor dem Einlesen auswählen').uncheck()
  await mkdir(resolve(root, 'shop'))
  await Promise.all(
    Array.from({ length: 38 }, (_, i) =>
      writeFile(
        resolve(root, 'shop/' + i + '.html'),
        i === 1 ? Buffer.from([255]) : '<title>Sortiment</title>',
      ),
    ),
  )
  await input.setInputFiles(root)
  await modal.getByText(/40 von 40 HTML-Seiten/).waitFor()
  assert.ok((await check.isDisabled()) && (await submit.isDisabled()))
  await button('Nur Startseite').click()
  await modal.getByText(/1 von 40 HTML-Seiten/).waitFor()
  await button('Alle Treffer').click()
  const include = modal.getByLabel('Einschließen', { exact: true })
  const exclude = modal.getByLabel('Ausschließen', { exact: true })
  await include.fill('/shop/**')
  await modal
    .getByRole('alert')
    .getByText(/Beginne jeden Pfad/)
    .waitFor()
  assert.ok(await submit.isDisabled())
  await include.fill('/shop/1*, /news/')
  await exclude.fill('/shop/1.html')
  await modal.getByText(/12 von 40 HTML-Seiten/).waitFor()
  // The list shows its matches in pages.
  const listed = async (path: string) => {
    const entry = modal.getByRole('checkbox', { name: path, exact: true })
    const onward = modal.getByRole('button', { name: 'Nächste Seite' })
    while (!(await entry.isVisible()) && (await onward.isEnabled())) await onward.click()
    return entry
  }
  await (await listed('/shop/12.html')).uncheck()
  await modal.getByText(/11 von 40 HTML-Seiten/).waitFor()
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 920 })
    await verifyLayout(page, 'Choose pages ' + width)
    if (width === 1440 || width === 375) await shot('site-selection-' + width)
  }
  await accessibility(page)
  await check.click()
  await modal.getByText(/11 Seiten ausgewählt/).waitFor()
  await modal.getByText(/Dieser Lauf prüft eine Auswahl/).waitFor()
  await button('Seitenauswahl ändern').click()
  assert.ok(await submit.isDisabled())
  assert.equal(await include.inputValue(), '/shop/1*, /news/')
  assert.equal(await (await listed('/shop/12.html')).isChecked(), false)
  await check.click()
  await modal.getByText(/11 Seiten ausgewählt/).waitFor()
  assert.equal(sent, 2)
  const pending = page.waitForResponse((r) => r.url().endsWith('/imports'))
  await submit.click()
  const response = await pending
  assert.equal(response.status(), 202)
  const payload = response.request().postData() ?? ''
  assert.match(payload, /"subset":true/)
  assert.match(payload, /shop\/10.html/)
  assert.doesNotMatch(payload, /shop\/(1|12|23)\.html|\.env|include|exclude|webkitRelativePath/)
  assert.equal(sent, 3)
  await page
    .getByText(/^Ausschnitt\b/)
    .first()
    .waitFor()
  // A folder has no server, so nothing about its answers reads like a measurement.
  const reason = 'Beim Import gibt es keine Serverantworten'
  await page.getByText(reason, { exact: true }).waitFor()
  const rows = page.locator('.as-breakdown li').and(page.getByTitle(reason))
  assert.equal(await rows.count(), 8)
  for (const row of await rows.allInnerTexts()) assert.match(row, /\D\s*–$/)
  assert.match(await page.locator('.ahc-part').first().innerText(), /^Ohne HTTP-Fehler\s*–$/)
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'Overview of an import ' + width)
    // Made narrower while it is open, a title still breaks between words.
    const trend = await page.getByRole('heading', { name: 'Fehler und Warnungen je Lauf' }).boundingBox()
    assert.ok(trend && trend.height < 70, 'Trend title is ' + trend?.height + ' px high at ' + width)
    await shot('site-import-overview-' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  const tabs = page.locator('.audit-screen nav.tabs')
  await tabs.getByRole('button', { name: 'Statistiken', exact: true }).click()
  const codes = page
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'HTTP-Statuscodes' }) })
  await codes.getByText('Ohne Messung').first().waitFor()
  assert.equal(await codes.locator('.as-donut-figure strong').innerText(), '–')
  assert.equal(await codes.getByText('2xx', { exact: false }).count(), 1)
  await tabs.getByRole('button', { name: 'Übersicht', exact: true }).click()
  const endpoint = t.origin + '/api/v1/dashboard'
  const latest = (body: unknown) =>
    Dashboard.parse(body).sites.find((s) => s.domain === 'katalog.test')?.latest?.auditId
  async function repeat(skip: string) {
    await upload()
    await input.setInputFiles(root)
    await include.fill('/shop/1*, /news/')
    await exclude.fill('/shop/1.html')
    await modal.getByText(/12 von 40 HTML-Seiten/).waitFor()
    await (await listed(skip)).uncheck()
    await modal.getByText(/11 von 40 HTML-Seiten/).waitFor()
    await check.click()
    const last = latest(await (await page.request.get(endpoint)).json())
    assert.ok(last)
    const published = page.waitForResponse(
      async (r) => r.url() === endpoint && r.ok() && latest(await r.json()) !== last,
    )
    await submit.click()
    const next = latest(await (await published).json())
    assert.ok(next)
    // The run history compares the new run with the one before it.
    await page.goto(
      t.origin +
        '/#/audit?site=' +
        task.workspaceId +
        '&ansicht=history&entry=' +
        last +
        '&report=' +
        next,
    )
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await repeat('/shop/12.html')
  await page.getByText('Beide Teilprüfungen umfassen dieselben 11 URLs.').waitFor()
  await verifyLayout(page, 'Same partial selection')
  await repeat('/shop/13.html')
  await page.getByText('Die Seitenauswahl hat sich geändert').waitFor()
  await page.getByText(/10 gemeinsame URLs/).waitFor()
  await page.getByText('Abweichende URLs anzeigen').click()
  const delta = page.locator('.audit-selection-diff')
  await delta.getByText('/shop/12.html', { exact: true }).waitFor()
  await delta.getByText('/shop/13.html', { exact: true }).waitFor()
  await page
    .locator('.audit-comparison')
    .getByText('Nicht vergleichbar', { exact: true })
    .first()
    .waitFor()
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'Changed export selection ' + width)
    await shot('site-selection-diff-' + width)
  }
  await accessibility(page)
  await delta.getByRole('button', { name: '/shop/13.html' }).click()
  await page
    .getByRole('heading', { name: 'Sortiment', exact: true })
    .getByTitle('/shop/13.html', { exact: true })
    .waitFor()
  assert.equal(sent, 5)
  await page.goto(savedReport)
  await report.getByRole('heading', { name: title, level: 2 }).waitFor()
  await checkReport()
  assert.deepEqual(issues, [])
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /raw-markup|Blumen im Dezember/,
  )
})
