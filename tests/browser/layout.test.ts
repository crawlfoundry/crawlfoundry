import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { chromium, firefox, webkit } from 'playwright'
import { verifyLayout, accessibility } from './checks.ts'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { local } from '../../tools/local.ts'
import { standard } from '../setup.ts'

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
      const browser = await engine.launch()
      ctx.diagnostic(engine.name() + ' ' + browser.version())
      try {
        const context = await browser.newContext()
        context.setDefaultTimeout(7500)
        const page = await context.newPage()
        const issues: string[] = []
        page.on('pageerror', (error) => issues.push(error.message))
        const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
        const click = (name: string) => button(name).click()
        const openRun = async () => {
          const receipt = page.getByRole('dialog')
          await receipt.getByText(orderId, { exact: true }).waitFor()
          await receipt.getByRole('button', { name: 'Lauf öffnen', exact: true }).click()
          await page.waitForURL(/#\/lauf\?/)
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
          await click('Aufträge')
          await page.getByRole('combobox', { name: 'Status' }).selectOption('blocked')
          await page.getByRole('searchbox').fill('garten')
          const link = page.getByRole('button', { name: /Site Audit.*garten/ }).first()
          await link.click()
          await openRun()
          assert.ok(!page.url().includes('garten'))
          await page.getByText(orderId).waitFor()
          await verifyLayout(page, 'Run ' + width)
          await click('Zurück zu den Aufträgen')
          assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'blocked')
          assert.equal(await page.getByRole('searchbox').inputValue(), 'garten')
          await click('Dashboard')
          await page.getByRole('combobox', { name: 'Website filtern' }).selectOption(demo.fixture.b)
          if (width >= 900)
            assert.equal(await page.locator('aside .active-site strong').innerText(), 'garten.example')
          await verifyLayout(page, 'Filter ' + width)
          await page.getByRole('button', { name: longDomain, exact: true }).first().click()
          await page.getByRole('heading', { name: 'Übersicht' }).waitFor()
          await verifyLayout(page, 'Overview ' + width)
          await click('Organisation und Website wechseln')
          await page.getByRole('dialog').getByRole('searchbox').fill('garten')
          await page.getByRole('dialog').getByRole('button', { name: 'garten.example' }).click()
          await page
            .getByText('Die Berechtigung oder Zuordnung hat sich geändert.', { exact: false })
            .waitFor()
          await click('Dashboard')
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
          await page.goto(
            demo.origin + '/#/organisation?org=' + demo.fixture.org + '&ansicht=jobs&status=blocked',
          )
          await page.getByRole('searchbox').fill('garten')
          await page.route(
            '**/operations/*',
            (r) => r.fulfill({ status: 502, contentType: 'text/html', body: 'proxy failure' }),
            { times: 1 },
          )
          await page
            .getByRole('button', { name: /Site Audit.*garten/ })
            .first()
            .click()
          await openRun()
          await click('Erneut versuchen')
          await page.getByText(orderId).waitFor()
          await click('Zurück zu den Aufträgen')
          await page.getByRole('heading', { name: 'Studio Nord', exact: true }).waitFor()
          assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'blocked')
          assert.equal(await page.getByRole('searchbox').inputValue(), 'garten')
          assert.ok(!page.url().includes('garten'))
          await click('Dashboard')
        }
        await click('Problem melden')
        const text = await page.getByRole('dialog').locator('pre').innerText()
        assert.doesNotMatch(text, /garten|example|\?|#/i)
        await page.keyboard.press('Escape')
        if (engine === chromium) await accessibility(page)
        await click('Dunkle Darstellung')
        await click('Sprache wechseln · EN')
        await button('Websites').waitFor()
        assert.equal(await page.locator('html').getAttribute('lang'), 'en')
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
        assert.deepEqual(issues, [])
      } finally {
        await browser.close()
      }
    })
  }
})
