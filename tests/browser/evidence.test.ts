import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { chromium, webkit, firefox, type Page } from 'playwright'
import { Client as PgClient } from 'pg'
import { Accepted, Dashboard, Operation } from '@crawlfoundry/contracts/audit'
import { AuditStats } from '@crawlfoundry/contracts/audit-stats'
import { WorkPackage, AuditDetails } from '@crawlfoundry/contracts/evidence'
import { openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { connect, legacy, modern } from '../client.ts'
import { launch } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
const day = 86400000
const capture = (page: Page, name: string) =>
  page.screenshot({
    path: '.agent-work/staging/browser/' + name + '.png',
    fullPage: true,
    animations: 'disabled',
  })

// Example data exists only in the local demo. Its editor starts folded.
async function example(page: Page) {
  const details = page.locator('details.sample-details')
  await details.waitFor({ state: 'attached' })
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open)))
    await details.locator('summary').click()
  return page.getByLabel('Neuer Seitentitel')
}

await test('a manual edit, a separate decision and a verified comparison survive four daily runs in the UI, REST and MCP', async (suite) => {
  await using t = await local({ web: true, worker: false })
  await using resources = new AsyncDisposableStack()
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  resources.defer(() => worker.close())
  const browser = await launch()
  resources.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const issues: string[] = []
  page.on('pageerror', (e) => issues.push(e.message))
  page.on('request', (req) => {
    if (!req.url().startsWith(t.origin + '/')) issues.push('Non-local request')
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const click = (name: string) => button(name).click()
  const epoch = Date.now() - day * 3 - 1500
  const audit = async (offset: number) => {
    const response = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/audits'),
    )
    await click(offset ? 'Nachprüfung starten' : 'Beispiel prüfen')
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Kostenfrei').waitFor()
    const confirm = dialog.getByRole('button', {
      name: offset ? 'Nachprüfung starten' : 'Prüfung starten',
    })
    let requestKey: string | undefined
    if (offset === 2) {
      await page.route(
        '**/audits',
        async (route) => {
          requestKey = route.request().headers()['idempotency-key']
          await route.abort()
        },
        { times: 1 },
      )
      await confirm.click()
      const retry = dialog.getByRole('button', { name: 'Erneut versuchen' })
      await retry.waitFor()
      assert.ok(requestKey)
      const refresh = page.waitForResponse(
        (r) => r.request().method() === 'GET' && r.url().includes('/work-packages/'),
      )
      const edit = await context.request.post(
        t.origin + '/api/v1/workspaces/' + workspaceId + '/sample',
        {
          headers: { origin: t.origin, 'idempotency-key': randomUUID() },
          data: { field: 'description', value: 'Gartentipps für den Sommer' },
        },
      )
      assert.equal(edit.status(), 200)
      await refresh
      await retry.click()
    } else await confirm.click()
    const reply = await response
    if (requestKey) assert.equal(reply.request().headers()['idempotency-key'], requestKey)
    assert.equal(reply.status(), 202)
    const { operationId } = Accepted.parse(await reply.json())
    await processAudit(worker, sampleSource, operationId, () => epoch + day * offset)
    return operationId
  }
  let taskLink = ''
  let packageId = ''
  const workspaceId = t.fixture.a
  try {
    await page.goto(t.origin)
    await click('Demo öffnen')
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor()
    await page.getByRole('link', { name: 'Action Center', exact: true }).first().click()
    await page.getByText('Richte zuerst dein Agententeam ein').waitFor()
    await page.getByRole('link', { name: 'Site Audit', exact: true }).first().click()
    const navigation = await page.evaluate(() => performance.timeOrigin)
    const first = await audit(0)
    // The interface shows no audit ID. The API names it for the later comparisons.
    const run = await context.request.get(
      t.origin + '/api/v1/workspaces/' + workspaceId + '/operations/' + first,
    )
    const firstAudit = Operation.parse(await run.json()).auditId ?? ''
    assert.ok(firstAudit)
    // The health card names the finding to fix first and opens it in place.
    await page.locator('.ahc-foot').filter({ hasText: 'Seitentitel fehlt' }).click()
    await page.getByRole('heading', { name: 'Seitentitel fehlt' }).waitFor()
    await page.getByText('/garten/', { exact: true }).first().waitFor()
    await capture(page, 'findings')
    for (const width of [375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'Findings ' + width)
      if (width === 375) await capture(page, 'findings-mobile')
    }
    await accessibility(page)
    const created = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
    )
    const action = page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ })
    await action.focus()
    await page.keyboard.press('Enter')
    const original = WorkPackage.parse(await (await created).json())
    assert.equal(original.before.state, 'retained')
    assert.equal(original.before.auditId, firstAudit)
    await button('Manuell umgesetzt').waitFor()
    await page.evaluate(() => {
      let text = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: (s: string) => {
            text = s
            return Promise.resolve()
          },
          readText: () => Promise.resolve(text),
        },
      })
    })
    await click('Anleitung kopieren')
    const instructions = await page.evaluate(() => navigator.clipboard.readText())
    assert.match(instructions, /garten\.example/)
    assert.match(instructions, /HTTP 200/)
    assert.match(instructions, /Nachprüfung/)
    assert.match(instructions, /Seitentitel fehlt/)
    await capture(page, 'task-open')
    await accessibility(page)
    taskLink = page.url()
    packageId = original.packageId
    // The task opens by its number. Only the API names it by its ID.
    assert.match(new URL(taskLink).pathname, /\/actions\/packages\/\d+$/)
    assert.ok(!taskLink.includes(original.packageId))
    await suite.test(
      'an unsaved sample edit survives leaving the tab and a release reload without a write',
      async () => {
        const tab = await context.newPage()
        tab.setDefaultTimeout(20_000)
        let commands = 0
        tab.on('request', (req) => {
          if (req.method() === 'POST') commands++
        })
        const title = tab.getByLabel('Neuer Seitentitel')
        const pending = 'Plan für morgen'
        try {
          await tab.goto(taskLink)
          await example(tab)
          await title.fill(pending)
          await tab.evaluate(() => window.dispatchEvent(new Event('pagehide')))
          await title.waitFor({ state: 'detached' })
          await tab.evaluate(() => window.dispatchEvent(new Event('pageshow')))
          assert.equal(await title.inputValue(), pending)
          const originalVersion = await tab.locator('meta[name=cf-release]').getAttribute('content')
          assert.ok(originalVersion)
          let compatible = true
          await tab.route('**/api/v1/dashboard', async (route) => {
            const response = await route.fetch()
            await route.fulfill({
              response,
              headers: {
                ...response.headers(),
                'x-crawl-release': '9.0.0',
                'x-crawl-compatible': compatible ? originalVersion : '1.2.3',
              },
            })
          })
          const ready = tab.waitForResponse('**/api/v1/dashboard')
          await tab.evaluate(() => window.dispatchEvent(new Event('focus')))
          await ready
          await tab.getByRole('link', { name: 'Einstellungen', exact: true }).waitFor()
          assert.equal(await title.inputValue(), pending)
          compatible = false
          await tab.evaluate(() => window.dispatchEvent(new Event('focus')))
          await tab.getByText(/Eine neue Version ist verfügbar/).waitFor()
          assert.equal(await title.count(), 0)
          assert.ok(!(await tab.locator('body').innerText()).includes(pending))
          await tab.unroute('**/api/v1/dashboard')
          await tab.getByRole('button', { name: 'Neu laden' }).click()
          assert.equal(await title.inputValue(), pending)
          assert.ok(await tab.getByRole('button', { name: 'Manuell umgesetzt' }).isDisabled())
          assert.equal(
            await tab
              .evaluate(() => JSON.stringify(sessionStorage) + JSON.stringify(localStorage))
              .then((s) => s.includes(pending)),
            false,
          )
          await title.clear()
          assert.equal(commands, 0)
        } finally {
          await tab.close()
        }
      },
    )
    await suite.test(
      'a matching package ID from another site cannot restore the other draft',
      async () => {
        const tab = await context.newPage()
        tab.setDefaultTimeout(20_000)
        try {
          await tab.goto(taskLink)
          const title = await example(tab)
          await title.waitFor()
          const view = Dashboard.parse(
            await (await context.request.get(t.origin + '/api/v1/dashboard')).json(),
          )
          const other = view.sites.find((s) => s.workspaceId === t.fixture.b)
          assert.ok(other?.canStart)
          const value = {
            workspaceId: other.workspaceId,
            task: original.packageId,
            access: other.accessRevision,
            session: view.identity.session,
            value: 'Text for site B',
          }
          await tab.evaluate(
            (draft) =>
              sessionStorage.setItem(
                'cf.sample-edit',
                JSON.stringify({ until: Date.now() + 60000, values: [draft] }),
              ),
            value,
          )
          await tab.reload()
          assert.equal(await title.inputValue(), '')
        } finally {
          await tab.close()
        }
      },
    )
    await (await example(page)).fill('Entwurf')
    assert.ok(await button('Manuell umgesetzt').isDisabled())
    await page.getByLabel('Neuer Seitentitel').clear()
    await click('Manuell umgesetzt')
    // The status trail names the open recheck. The task carries no state capsule.
    await page.locator('.ac-status').getByText('Wartet auf den nächsten Crawl').waitFor()
    assert.equal(await page.getByText('Behoben', { exact: true }).count(), 0)
    await audit(1)
    await page.locator('.ac-status').getByText('Weiterhin auffällig', { exact: true }).waitFor()
    await audit(2)
    await page.locator('.ac-status').getByText('Weiterhin auffällig', { exact: true }).waitFor()
    await suite.test('a confirmed save while the tab is hidden cannot reappear as unsaved', async () => {
      const tab = await context.newPage()
      tab.setDefaultTimeout(20_000)
      const posted = Promise.withResolvers<void>(),
        ready = Promise.withResolvers<void>()
      try {
        await tab.goto(taskLink)
        const title = await example(tab)
        await title.fill('Sommer')
        await tab.route('**/sample', async (r) => {
          const response = await r.fetch()
          posted.resolve()
          await ready.promise
          await r.fulfill({ response })
        })
        const response = tab.waitForResponse('**/sample')
        await tab.getByRole('button', { name: 'Beispiel speichern' }).click()
        await posted.promise
        await tab.evaluate(() => window.dispatchEvent(new Event('pagehide')))
        await title.waitFor({ state: 'detached' })
        ready.resolve()
        assert.equal((await response).status(), 200)
        await tab.evaluate(() => window.dispatchEvent(new Event('pageshow')))
        // The saved example comes back folded and empty, never as an unsaved edit.
        await title.waitFor({ state: 'attached' })
        assert.equal(await title.inputValue(), '')
        assert.equal(await tab.getByRole('button', { name: 'Nachprüfung starten' }).isDisabled(), false)
      } finally {
        ready.resolve()
        await tab.close()
      }
    })
    await suite.test(
      'a switched cookie cannot send the previous user’s pending sample edit',
      async () => {
        const isolated = await browser.newContext()
        const tab = await isolated.newPage()
        tab.setDefaultTimeout(20_000)
        const change = async (profile: string) => {
          const login = await isolated.request.post(t.origin + '/api/v1/demo', {
            headers: { origin: t.origin },
            data: { profile },
          })
          assert.equal(login.status(), 200)
        }
        try {
          await change('owner')
          await tab.goto(taskLink)
          await (await example(tab)).fill('Vormerkung')
          const observed = Promise.withResolvers<number>()
          await tab.route('**/sample', async (route) => {
            const req = route.request()
            await change('editor')
            const headers = Object.fromEntries(
              Object.entries(req.headers()).filter(([k]) => k.startsWith('x-crawl-')),
            )
            const response = await isolated.request.post(req.url(), {
              headers: { ...headers, origin: t.origin, 'content-type': 'application/json' },
              data: req.postData() ?? '',
            })
            observed.resolve(response.status())
            await route.fulfill({ response })
          })
          await tab.getByRole('button', { name: 'Beispiel speichern' }).click()
          assert.equal(await observed.promise, 403)
          await tab.getByLabel('Neuer Seitentitel').waitFor({ state: 'attached' })
          await tab.waitForFunction(
            () => document.querySelector<HTMLInputElement>('.sample-edit input')?.value === '',
          )
        } finally {
          await isolated.close()
        }
      },
    )
    const unsaved = await context.newPage()
    unsaved.setDefaultTimeout(20_000)
    await unsaved.goto(taskLink)
    await (await example(unsaved)).fill('Nicht abgeschickt')
    const title = 'Gartenpflege im Juni'
    const hold = Promise.withResolvers<void>()
    const payloads: (string | null)[] = []
    await page.route(
      '**/sample',
      async (route) => {
        payloads.push(route.request().postData())
        if (payloads.length === 1) return route.abort()
        await hold.promise
        await route.continue()
      },
      { times: 2 },
    )
    await (await example(page)).fill(title)
    assert.ok(await button('Nachprüfung starten').isDisabled())
    await click('Beispiel speichern')
    const retried = page.waitForRequest('**/sample')
    await click('Erneut versuchen')
    await retried
    try {
      assert.ok(await button('Nachprüfung starten').isDisabled())
      assert.ok(await button('Beispiel speichern').isDisabled())
      assert.equal(payloads[0], payloads[1])
    } finally {
      hold.resolve()
    }
    await page.getByText('Beispiel gespeichert. Starte jetzt die Nachprüfung.').waitFor()
    assert.equal(await page.getByText('Behoben', { exact: true }).count(), 0)
    await audit(3)
    await page.getByText('Behoben', { exact: true }).first().waitFor()
    await suite.test(
      'another tab completing the work does not leave an invisible edit blocking a new check',
      async () => {
        try {
          await unsaved.getByText('Behoben', { exact: true }).first().waitFor()
          assert.equal(await unsaved.getByLabel('Neuer Seitentitel').count(), 0)
          assert.ok(await unsaved.getByRole('button', { name: 'Nachprüfung starten' }).isEnabled())
        } finally {
          await unsaved.close()
        }
      },
    )
    await page.getByText(title, { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => performance.timeOrigin), navigation)
    const report = t.origin + '/api/v1/workspaces/' + workspaceId
    // Retention tiers (ADR 0008): after four runs the first one keeps its pages.
    // Whether it also keeps single links depends on its stored tier.
    const kept = await context.request.get(report + '/audits/' + firstAudit + '/details')
    assert.equal(kept.status(), 200)
    assert.ok(AuditDetails.parse(await kept.json()).pages.length > 0)
    // Run history and link lists are browser session reads.
    const board = Dashboard.parse(
      await (await context.request.get(t.origin + '/api/v1/dashboard')).json(),
    )
    const session = {
      'X-Crawl-Session': board.identity.session,
      'X-Crawl-Access': board.sites.find((row) => row.workspaceId === workspaceId)?.accessRevision ?? '',
    }
    const series = AuditStats.parse(
      await (
        await context.request.get(report + '/audit-stats?part=series', { headers: session })
      ).json(),
    )
    assert.ok(series.part === 'series')
    const tier = series.runs.find((run) => run.auditId === firstAudit)?.retention
    assert.ok(tier === 'full' || tier === 'reduced')
    const links = await context.request.get(report + '/audits/' + firstAudit + '/insights?part=links', {
      headers: session,
    })
    if (tier === 'reduced') {
      assert.equal(links.status(), 410)
      assert.equal(((await links.json()) as { error?: string }).error, 'detail_expired')
    } else assert.equal(links.status(), 200)
    const current = WorkPackage.parse(
      await (await context.request.get(report + '/work-packages/' + original.packageId)).json(),
    )
    assert.equal(current.state, 'fixed')
    assert.deepEqual(current.before, original.before)
    assert.equal(current.after?.state, 'retained')
    assert.equal(current.after.snapshot?.excerpt, title)
    await capture(page, 'task-fixed')
    for (const toggle of await page.locator('summary').filter({ hasText: 'Details zum Beleg' }).all())
      await toggle.click()
    for (const proof of [original.before, current.after]) {
      await page.getByText(proof.auditId, { exact: true }).waitFor()
      await page.getByText(proof.evidenceId, { exact: true }).waitFor()
    }
    for (const version of [legacy, modern] as const) {
      const reader = await connect(t, version)
      try {
        const result = await reader.callTool({
          name: 'work_package',
          arguments: { workspaceId, packageId: original.packageId },
        })
        assert.deepEqual(result.structuredContent, current)
      } finally {
        await reader.close()
      }
    }
    await accessibility(page)
    await page.goto(t.origin + '/#/lauf?site=' + workspaceId + '&job=' + first)
    // Within ten runs the first run keeps its details (ADR 0008).
    await page.getByText(/^Prüflauf · /).waitFor()
    assert.equal(await page.getByText('Detail abgelaufen', { exact: true }).count(), 0)
    assert.equal(await page.getByText(title).count(), 0)
    // The fixed task waits in the Done lane and opens from its card.
    await page.goto(taskLink.replace(/\/packages\/\d+$/, ''))
    await page
      .locator('.task-card')
      .filter({ hasText: 'Seitentitel fehlt' })
      .filter({ hasText: 'Behoben' })
      .locator('.ac-open')
      .click()
    await page.getByRole('button', { name: 'Aufgabe öffnen', exact: true }).click()
    await page.getByText(title, { exact: true }).waitFor()
    assert.deepEqual(issues, [])
  } catch (e) {
    await capture(page, 'task-failure')
    console.error('Browser errors', issues.slice(0, 4))
    throw e
  }
  for (const engine of [chromium, firefox, webkit]) {
    await suite.test(engine.name() + ' comparison, read-only view, phone and zoom', async () => {
      const instance = await engine.launch()
      try {
        const ctx = await instance.newContext({ locale: 'de-DE' })
        ctx.setDefaultTimeout(20_000)
        const login = await ctx.request.post(t.origin + '/api/v1/demo', {
          headers: { origin: t.origin },
          data: { profile: 'reader' },
        })
        assert.equal(login.status(), 200)
        const tab = await ctx.newPage()
        await tab.goto(taskLink)
        await tab.getByText('Gartenpflege im Juni', { exact: true }).waitFor()
        assert.equal(await tab.getByRole('button', { name: 'Nachprüfung starten' }).count(), 0)
        await tab.getByRole('button', { name: 'Dunkle Darstellung' }).click()
        await tab.getByRole('button', { name: 'Sprache wechseln · EN' }).click()
        await tab.getByText('Fixed', { exact: true }).waitFor()
        for (const toggle of await tab.locator('summary').filter({ hasText: 'Evidence details' }).all())
          await toggle.click()
        for (const width of [375, 768, 1024, 1440]) {
          await tab.setViewportSize({ width, height: 850 })
          await verifyLayout(tab, 'Proof ' + width)
          if (engine === chromium && width === 375) {
            await capture(tab, 'task-mobile')
            await accessibility(tab)
          }
        }
        await tab.evaluate(() => {
          document.documentElement.style.zoom = '2'
        })
        await verifyLayout(tab, 'Proof zoom')
        // The package of site A asked for under site B, which the reader cannot
        // open, never shows. The address falls back to the start page.
        await tab.goto(t.origin + '/#/action?site=' + t.fixture.b + '&task=' + packageId)
        await tab.waitForURL((url) => url.pathname === '/' && url.hash === '', { timeout: 20_000 })
        assert.equal(await tab.getByText('Gartenpflege im Juni').count(), 0)
      } finally {
        await instance.close()
      }
    })
  }
  const admin = new PgClient({ connectionString: t.urls.migrate })
  await admin.connect()
  try {
    const second = await admin.query<{ id: string }>(
      'SELECT id FROM data.audit WHERE workspace_id=$1 ORDER BY checked_at LIMIT 1 OFFSET 1',
      [workspaceId],
    )
    const auditId = second.rows[0]?.id
    assert.ok(auditId)
    const site = t.origin + '/api/v1/workspaces/' + workspaceId
    const details = AuditDetails.parse(
      await (await context.request.get(site + '/audits/' + auditId + '/details')).json(),
    )
    const issue = details.pages.flatMap((p) => p.findings).find((f) => f.rule === 'description_missing')
    assert.ok(issue)
    const opened = await context.request.post(site + '/work-packages', {
      headers: { origin: t.origin, 'idempotency-key': randomUUID() },
      data: { auditId, urlId: issue.urlId, rule: issue.rule },
    })
    assert.equal(opened.status(), 200)
    const board = await context.newPage()
    board.setDefaultTimeout(20_000)
    await admin.query('UPDATE data.evidence SET expires_at=$2 WHERE workspace_id=$1', [
      workspaceId,
      Date.now() + 4300,
    ])
    await board.goto(t.origin + '/#/action?site=' + workspaceId)
    const column = (heading: string) =>
      board
        .locator('section')
        .filter({ has: board.getByRole('heading', { name: heading, exact: true }) })
    await column('Zu prüfen').locator('.task-card').waitFor()
    // Done also lists finished crawl jobs, so the expired task adds one card.
    const done = await column('Erledigt').locator('.task-card').count()
    assert.equal(
      await column('Erledigt').locator('.task-card').filter({ hasText: 'Seitentitel fehlt' }).count(),
      1,
    )
    await page.reload()
    await page.getByText('Gartenpflege im Juni', { exact: true }).waitFor()
    // Once the evidence expires the task names the expiry instead of its proofs.
    await page.getByText(/Die Aufbewahrungsfrist ist abgelaufen/).waitFor()
    assert.equal(await page.getByText('Details zum Beleg').count(), 0)
    assert.doesNotMatch(await page.locator('main').innerText(), /gartenpflege|\/garten\//i)
    await column('Zu prüfen').locator('.task-card').waitFor({ state: 'detached' })
    assert.equal(await column('Erledigt').locator('.task-card').count(), done + 1)
    assert.doesNotMatch(await board.locator('main').innerText(), /gartenpflege|\/garten\//i)
    await board.close()
  } finally {
    await admin.end()
  }
})
