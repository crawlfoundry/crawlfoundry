import assert from 'node:assert/strict'
import { test } from 'node:test'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'

await test('slow loads reserve a status, the user can retry a proxy or network failure, and a new release clears the old view', async () => {
  await using demo = await local({ web: true, worker: false })
  const browser = await launch()
  const resume = Promise.withResolvers<void>()
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 820 } })
    page.setDefaultTimeout(20_000)
    let mode: 'paused' | 'invalid' | 'network' | 'normal' | 'upgrade' = 'paused'
    let commands = 0
    page.on('request', (req) => {
      if (req.url().endsWith('/audits') && req.method() === 'POST') commands++
    })
    await page.route('**/api/v1/dashboard', async (route) => {
      if (mode === 'paused') await resume.promise
      if (mode === 'invalid')
        return route.fulfill({ status: 502, contentType: 'text/html', body: '<p>private failure</p>' })
      if (mode === 'network') return route.abort()
      if (mode === 'upgrade') {
        const response = await route.fetch()
        return route.fulfill({
          response,
          headers: { ...response.headers(), 'x-crawl-release': 'other-build' },
        })
      }
      return route.continue()
    })
    await page.goto(demo.origin)
    await page.getByRole('status').filter({ hasText: 'Wird geladen' }).waitFor()
    assert.equal(await page.getByText('garten.example').count(), 0)
    mode = 'invalid'
    resume.resolve()
    await page.getByText(/keine gültige Antwort/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(), /private failure/)
    const retry = page.getByRole('button', { name: 'Erneut versuchen' })
    mode = 'network'
    await retry.click()
    await page.getByText(/Server antwortet nicht/).waitFor()
    mode = 'normal'
    await retry.click()
    await page.getByRole('button', { name: 'Demo öffnen' }).click()
    await page.getByText('garten.example', { exact: true }).filter({ visible: true }).first().waitFor()
    mode = 'upgrade'
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByText(/Eine neue Version ist verfügbar/).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(), /example|Studio Nord/)
    mode = 'normal'
    await page.getByRole('button', { name: /neu laden/i }).click()
    await page.getByText('garten.example', { exact: true }).filter({ visible: true }).first().waitFor()
    assert.equal(commands, 0)
  } finally {
    resume.resolve()
    await browser.close()
  }
})

await test('an expired module for a previously unopened tab gives one explicit reload and never repeats a command', async () => {
  await using demo = await local({ web: true, worker: false })
  const browser = await launch()
  try {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 940 } })
    tab.setDefaultTimeout(20_000)
    let attempts = 0
    let delivered = 0
    let commands = 0
    let navigation = 0
    tab.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/audits')) commands++
      if (req.isNavigationRequest()) navigation++
    })
    await tab.route('**/assets/settings-*.js', async (route) => {
      attempts++
      // Its file is gone until the page is loaded again, however often it is asked for.
      if (navigation > 1) {
        delivered++
        return route.continue()
      }
      const expired = await route.fetch({ url: demo.origin + '/assets/expired-module.js' })
      assert.equal(expired.status(), 404)
      await route.fulfill({ response: expired })
    })
    await tab.goto(demo.origin)
    await tab.getByRole('button', { name: 'Demo öffnen' }).click()
    const link = tab.getByRole('link', { name: 'Einstellungen', exact: true }).first()
    await link.waitFor()
    assert.equal(attempts, 0)
    await link.click()
    await tab.getByText(/Diese Ansicht konnte nicht geladen werden/).waitFor()
    const reload = tab.getByRole('button', { name: 'Neu laden' })
    assert.equal(await reload.count(), 1)
    assert.equal(navigation, 1)
    await reload.click()
    await tab.getByRole('group', { name: 'Domain', exact: true }).waitFor()
    assert.equal(navigation, 2)
    assert.equal(delivered, 1)
    assert.equal(commands, 0)
  } finally {
    await browser.close()
  }
})
