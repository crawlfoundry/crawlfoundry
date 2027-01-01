import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { chromium, firefox, webkit } from 'playwright'
import { launch } from './browser.ts'
import { verifyLayout, accessibility } from './checks.ts'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { local } from '../../tools/local.ts'
import { standard } from '../setup.ts'
import { switchLanguage, switchTheme } from './language.ts'
import { back } from './shell.ts'

await test('live layout, navigation, blocked-job return, keyboard, themes and translations', async (suite) => {
  await using demo = await local({ web: true, worker: false })
  const longDomain = ['long-website-name'.repeat(3), 'an-even-longer-section'.repeat(2), 'example'].join(
    '.',
  )
  const admin = new Client({ connectionString: demo.urls.migrate })
  let orderId: string
  const worker = await openDatabase({ url: demo.urls.worker, role: 'worker', epoch: demo.epoch, policy })
  try {
    await admin.connect()
    await admin.query('UPDATE app.workspace SET domain=$1 WHERE id=$2', [longDomain, demo.fixture.b])
    const order = await startAudit(demo.db, demo.fixture.editor, demo.fixture.a, randomUUID(), standard)
    orderId = order.operationId
    await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
      demo.fixture.editor.subject,
    ])
    await processAudit(
      worker,
      { run: () => assert.fail(), lookup: () => assert.fail() },
      order.operationId,
    )
  } finally {
    await admin.end()
    await worker.close()
  }
  for (const engine of [chromium, firefox, webkit]) {
    await suite.test(engine.name(), async (ctx) => {
      const browser = await launch({}, engine)
      ctx.diagnostic(engine.name() + ' ' + browser.version())
      try {
        const context = await browser.newContext()
        context.setDefaultTimeout(20_000)
        const page = await context.newPage()
        const issues: string[] = []
        page.on('pageerror', (error) => issues.push(error.message))
        const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
        const click = (name: string) => button(name).click()
        // The sidebar on wide windows, the bottom bar on narrow ones.
        const nav = (name: string | RegExp) =>
          page.getByRole('link', { name, exact: true }).locator('visible=true').first().click()
        const openRun = async () => {
          const receipt = page.getByRole('dialog')
          await receipt.getByText(orderId, { exact: true }).waitFor()
          await receipt.getByRole('button', { name: 'Lauf öffnen', exact: true }).click()
          await page.waitForURL((url) => /\/jobs\/\d+$/.test(url.pathname))
        }
        await page.goto(demo.origin)
        await click('Demo öffnen')
        const heading = page.getByRole('heading', { name: 'Dashboard', exact: true })
        await heading.waitFor()
        for (const width of [375, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: 860 })
          await verifyLayout(page, 'Dashboard ' + width)
          if (engine === chromium)
            await page.screenshot({ path: '.agent-work/staging/browser/size-' + width + '.png' })
          await nav(/^(Alle )?Aufträge$/)
          await page.getByRole('combobox', { name: 'Status' }).selectOption('blocked')
          await page.getByRole('searchbox').fill('garten')
          const link = page
            .getByRole('row', { name: /Site Audit.*garten/ })
            .getByRole('button', { name: /^Site Audit/ })
            .first()
          await link.click()
          await openRun()
          assert.ok(!page.url().includes('garten'))
          await page.getByRole('heading', { name: /^Prüflauf · / }).waitFor()
          await page.getByText('Die Berechtigung oder Zuordnung hat sich geändert.').waitFor()
          await verifyLayout(page, 'Run ' + width)
          await back(page, 'Alle Aufträge')
          assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'blocked')
          assert.equal(await page.getByRole('searchbox').inputValue(), 'garten')
          await nav('Dashboard')
          await page.getByRole('combobox', { name: 'Website filtern' }).selectOption(demo.fixture.b)
          if (width >= 900)
            assert.equal(await page.locator('aside .active-site strong').innerText(), 'garten.example')
          await verifyLayout(page, 'Filter ' + width)
          await page.getByRole('button', { name: longDomain, exact: true }).first().click()
          await page.getByRole('heading', { name: 'Übersicht' }).waitFor()
          await verifyLayout(page, 'Overview ' + width)
          // Without the side bar the switch waits in the menu.
          if (width < 1024) await page.locator('.bottom').getByRole('button', { name: 'Mehr' }).click()
          await page
            .getByRole('button', { name: 'Organisation und Website wechseln', exact: true })
            .filter({ visible: true })
            .click()
          await page.getByRole('dialog').getByRole('searchbox').fill('garten')
          await page
            .getByRole('dialog')
            .locator('a, button')
            .filter({ hasText: 'garten.example' })
            .first()
            .click()
          // The reworked overview shows sources, not single runs. The blocked run stays
          // in the job list above.
          await page.waitForURL((url) => url.pathname.endsWith('/w/garten-example'))
          await page.getByRole('heading', { name: 'Übersicht' }).waitFor()
          await nav('Dashboard')
          await heading.waitFor()
        }
        await button('Hilfe').focus()
        await page.keyboard.press('Enter')
        await page.getByRole('dialog').waitFor()
        await page.keyboard.press('Tab')
        assert.ok(await page.evaluate(() => document.activeElement?.closest('dialog') !== null))
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'detached' })
        assert.ok(await button('Hilfe').evaluate((e) => e === document.activeElement))
        if (engine === chromium) {
          // The job list of the organization moved into "Alle Aufträge".
          await page.goto(demo.origin + '/jobs?org=' + demo.fixture.org + '&status=blocked')
          await page.getByRole('searchbox').fill('garten')
          await page.route(
            '**/operations/*',
            (r) => r.fulfill({ status: 502, contentType: 'text/html', body: 'proxy failure' }),
            { times: 1 },
          )
          await page
            .getByRole('row', { name: /Site Audit.*garten/ })
            .getByRole('button', { name: /^Site Audit/ })
            .first()
            .click()
          await openRun()
          await click('Erneut versuchen')
          await page.getByRole('heading', { name: /^Prüflauf · / }).waitFor()
          await page.getByText('Die Berechtigung oder Zuordnung hat sich geändert.').waitFor()
          await back(page, 'Alle Aufträge')
          await page.getByRole('heading', { name: 'Alle Aufträge', exact: true }).waitFor()
          assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'blocked')
          assert.equal(await page.getByRole('searchbox').inputValue(), 'garten')
          assert.ok(!page.url().includes('garten'))
          await nav('Dashboard')
        }
        // Without email delivery the report still opens and says how it travels:
        // from the person's own mail program, or whom to contact without an address.
        const report = page.locator('.top [data-help="report"]')
        assert.equal(await report.getAttribute('aria-disabled'), null)
        await report.click()
        const reportDialog = page.getByRole('dialog')
        await reportDialog
          .getByText(/Diese Installation (versendet keine E-Mails|hat weder E-Mail-Versand)/)
          .waitFor()
        await page.keyboard.press('Escape')
        await reportDialog.waitFor({ state: 'detached' })
        if (engine === chromium) await accessibility(page)
        await switchTheme(page, 'dark')
        await switchLanguage(page, 'EN')
        await page.locator('html[lang=en]').waitFor({ state: 'attached' })
        await button('Websites').waitFor()
        assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
        await page.setViewportSize({ width: 375, height: 812 })
        await verifyLayout(page, 'Dark English')
        if (engine === chromium) {
          await page.screenshot({ path: '.agent-work/staging/browser/mobile-dark.png' })
          await accessibility(page)
        }
        await page.setViewportSize({ width: 1280, height: 960 })
        await page.evaluate(() => {
          document.documentElement.style.zoom = '2'
        })
        await page.screenshot({ path: '.agent-work/staging/browser/zoom-' + engine.name() + '.png' })
        await verifyLayout(page, '200 percent layout zoom')
        // The account keeps the choice, so the next browser needs German again.
        await page.evaluate(() => {
          document.documentElement.style.zoom = ''
        })
        await switchLanguage(page, 'DE')
        const saved = page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/v1/account') &&
            !!response.request().postData()?.includes('"light"'),
        )
        await switchTheme(page, 'light')
        await saved
        assert.deepEqual(issues, [])
      } finally {
        await browser.close()
      }
    })
  }
})
