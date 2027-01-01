import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir } from 'node:fs/promises'
import type { Page } from 'playwright'
import { Accepted, Operation } from '@crawlfoundry/contracts/audit'
import { startAudit } from '@crawlfoundry/core'
import { standard } from '../setup.ts'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { back } from './shell.ts'

const navigate = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true }).first().click()

async function openRun(page: Page, origin: string, expected: Accepted) {
  // The detail shows the run number and date. Its own response identifies the exact job.
  const [response] = await Promise.all([
    page.waitForResponse(origin + expected.statusPath),
    page.getByRole('button', { name: 'Lauf öffnen', exact: true }).first().click(),
  ])
  const job = Operation.parse(await response.json())
  assert.equal(job.operationId, expected.operationId)
  await page.getByRole('heading', { name: /^Prüflauf · /, level: 1 }).waitFor()
  assert.match(new URL(page.url()).pathname, /^\/o\/studio-nord\/jobs\/\d+$/)
  return job
}

await test('large histories preserve the current page and filters through a run detail', async () => {
  await using demo = await local({ web: true, worker: false })
  const { a, owner } = demo.fixture
  const created = []
  const start = Date.now() - 60000
  for (let n = 0; n < 53; n++)
    created.push(
      await startAudit(demo.db, owner, a, crypto.randomUUID(), standard, undefined, () => start + n),
    )
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
    page.setDefaultTimeout(20_000)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
    await page.goto(demo.origin)
    await click('Demo öffnen')
    await navigate(page, 'Alle Aufträge')
    await page.getByText('53 Aufträge', { exact: true }).waitFor()
    await page.getByRole('combobox', { name: 'Status' }).selectOption('queued')
    await page.getByRole('searchbox').fill('garten')
    await click('Weiter')
    await click('Weiter')
    // The rows before stay until the last 13 are here.
    await page.getByRole('button', { name: 'Lauf öffnen' }).nth(13).waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Weiter', exact: true, disabled: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Lauf öffnen' }).count(), 13)
    const last = page.url()
    const row = created[12]
    assert.ok(row)
    assert.equal((await openRun(page, demo.origin, row)).status, 'queued')
    await page.getByRole('status').getByText('Wartet', { exact: true }).waitFor()
    await back(page, 'Alle Aufträge')
    await page.getByRole('button', { name: 'Weiter', exact: true, disabled: true }).waitFor()
    assert.equal(page.url(), last)
    assert.equal(await page.getByRole('searchbox').inputValue(), 'garten')
    assert.equal(await page.getByRole('combobox', { name: 'Status' }).inputValue(), 'queued')
    await click('Erste Seite')
    await page.getByRole('button', { name: 'Weiter', exact: true, disabled: false }).waitFor()
    assert.ok(!page.url().includes('garten'))
    assert.equal(await page.getByRole('button', { name: 'Lauf öffnen' }).count(), 20)
    await navigate(page, 'Site Audit')
    // The active run replaces the start action while the worker is stopped.
    await page.getByRole('button', { name: 'Wartet', exact: true }).waitFor()
    assert.equal(
      await page.getByRole('button', { name: /^(Beispiel prüfen|Läuft)$/, disabled: false }).count(),
      0,
    )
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
  const browser = await launch()
  try {
    await mkdir(snapshots, { recursive: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
    const issues: string[] = []
    page.setDefaultTimeout(20_000)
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
      // The overview starts the first check itself. The Site Audit offers the same start.
      const start = page.getByRole('main').getByRole('button', { name: 'Beispiel prüfen', exact: true })
      await start.waitFor()
      await navigate(page, 'Site Audit')
      await page.locator('.audit-screen').waitFor()
      await start.click()
      const [created] = await Promise.all([
        page.waitForResponse(demo.origin + '/api/v1/workspaces/' + demo.fixture.a + '/audits'),
        click('Prüfung starten'),
      ])
      const accepted = Accepted.parse(await created.json())
      await page.getByRole('heading', { name: 'Health Score' }).waitFor()
      const id = await page.getByRole('combobox', { name: /Angezeigter Lauf/ }).inputValue()
      assert.match(id, /^[a-f0-9-]{36}$/)
      assert.equal(await page.evaluate(() => performance.timeOrigin), navigation)
      await shot(page, 'completed')
      await navigate(page, 'Alle Aufträge')
      await page.getByRole('searchbox').fill('garten')
      await page.getByRole('combobox', { name: 'Status' }).selectOption('completed')
      const job = await openRun(page, demo.origin, accepted)
      assert.equal(job.status, 'completed')
      assert.equal(job.auditId, id)
      await page.getByText('Für diesen Lauf gibt es kein Crawl-Protokoll.').waitFor()
      await back(page, 'Alle Aufträge')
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
