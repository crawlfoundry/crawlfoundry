import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir } from 'node:fs/promises'
import { chromium, type Page } from 'playwright'
import { startAudit } from '@crawlfoundry/core'
import { standard } from '../setup.ts'
import { local } from '../../tools/local.ts'

await test('large histories preserve the current page and filters through a run detail', async () => {
  await using demo = await local({ web: true, worker: false })
  const { a, owner } = demo.fixture
  const created = []
  const start = Date.now() - 60000
  for (let n = 0; n < 53; n++)
    created.push(
      await startAudit(demo.db, owner, a, crypto.randomUUID(), standard, undefined, () => start + n),
    )
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
    page.setDefaultTimeout(9500)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    await page.goto(demo.origin)
    await click('Demo öffnen')
    await click('Alle Aufträge')
    await page.getByText('53 Aufträge', { exact: true }).waitFor()
    await page.getByRole('combobox', { name: 'Status' }).selectOption('queued')
    await page.getByRole('searchbox').fill('garten')
    await click('Weiter')
    await click('Weiter')
    await page.getByRole('button', { name: 'Weiter', exact: true, disabled: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Lauf öffnen' }).count(), 13)
    const last = page.url()
    await click('Lauf öffnen')
    const row = created[12]
    assert.ok(row)
    await page.getByText(row.operationId).waitFor()
    await click('Zurück zu den Aufträgen')
    await page.getByRole('button', { name: 'Weiter', exact: true, disabled: true }).waitFor()
    assert.equal(page.url(), last)
    await click('Erste Seite')
    await page.getByRole('button', { name: 'Weiter', exact: true, disabled: false }).waitFor()
    assert.ok(!page.url().includes('garten'))
    assert.equal(await page.getByRole('button', { name: 'Lauf öffnen' }).count(), 20)
    await click('Site Audit')
    assert.ok(await page.getByRole('button', { name: 'Läuft', exact: true }).first().isDisabled())
  } finally {
    await browser.close()
  }
})

const snapshots = '.agent-work/staging/browser'
async function shot(page: Page, name: string) {
  await page.screenshot({ path: snapshots + '/' + name + '.png', animations: 'disabled' })
}

await test('sign in, check a website and reopen the same result from the live jobs list', async () => {
  await using demo = await local({ web: true })
  const browser = await chromium.launch()
  try {
    await mkdir(snapshots, { recursive: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
    const issues: string[] = []
    page.setDefaultTimeout(7500)
    page.on('pageerror', (e) => issues.push(e.message))
    page.on('request', (req) => {
      if (!req.url().startsWith(demo.origin + '/')) issues.push('Non-local request')
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    try {
      await page.goto(demo.origin)
      await page.getByText('Demo öffnen').waitFor()
      await shot(page, 'entry')
      await click('Demo öffnen')
      await page.getByRole('heading', { name: 'Dashboard' }).waitFor()
      await shot(page, 'dashboard')
      await click('garten.example')
      await page.getByRole('heading', { name: 'Übersicht' }).waitFor()
      await shot(page, 'overview')
      const navigation = await page.evaluate(() => performance.timeOrigin)
      await click('Beispiel prüfen')
      await click('Prüfung starten')
      await page.getByText('Ergebnis-ID').waitFor()
      const id = await page.locator('code').first().innerText()
      assert.match(id, /^[a-f0-9-]{36}$/)
      assert.equal(await page.evaluate(() => performance.timeOrigin), navigation)
      await shot(page, 'completed')
      await click('Alle Aufträge')
      await page.getByRole('searchbox').fill('garten')
      await page.getByRole('combobox', { name: 'Status' }).selectOption('completed')
      await click('Lauf öffnen')
      await page.getByText(id).waitFor()
      await click('Zurück zu den Aufträgen')
      assert.equal(await page.getByRole('searchbox').inputValue(), 'garten')
      assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'completed')
      await shot(page, 'jobs')
      assert.deepEqual(issues, [])
    } catch (error) {
      await shot(page, 'failure')
      console.error('Browser errors', issues.slice(0, 4))
      console.error('Visible page', (await page.locator('body').innerText()).slice(0, 400))
      throw error
    }
  } finally {
    await browser.close()
  }
})
