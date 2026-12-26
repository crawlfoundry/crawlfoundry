// SE Ranking has a consent for programs of its own, in its window and with its own sentence. The
// one for DataForSEO never changes with it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Client } from 'pg'
import { exampleRates } from '../keyword-orders.ts'
import { seRankingKey } from '../seranking.ts'
import { looks, still } from './agents.ts'
import { product } from './product.ts'

const allow = 'Verbundene Programme dürfen gekaufte Daten lesen und einkaufen'
const confirm = 'Damit bestätigst du, dass dein Vertrag mit SE Ranking das erlaubt.'
const programs = '/api/v1/operator/providers/programs'

// Saving asks the supplier for the state of the account, which would leave the machine. The answer is
// stored as the server stores it.
const answered = (page: Page, origin: string, admin: Client) =>
  page.route('**/api/v1/operator/providers/test', async (route) => {
    await admin.query(
      "UPDATE app.provider_setting SET test_outcome='ok',tested_at=updated_at WHERE kind='seranking'",
    )
    const { 'x-crawl-session': session = '' } = route.request().headers()
    const response = await page.request.get(origin + '/api/v1/operator/providers', {
      headers: { 'X-Crawl-Session': session },
    })
    const settings = (await response.json()) as object
    await route.fulfill({ response, json: { outcome: 'ok', settings } })
  })

await test('the administrator allows programs for the account of SE Ranking', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const rates = exampleRates({ channel: 'selfhost' })
  const p = resources.use(await product({ keywordRates: rates }, undefined, undefined, { open: false }))
  const { site, page } = p
  const { owner } = site.fixture
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const consents = async () =>
    (
      await admin.query<{ supplier: string; wording: string; open: boolean }>(
        `SELECT supplier,wording,revoked_at IS NULL AS open FROM billing.supplier_agreement
         WHERE confirmed_by IS NOT NULL ORDER BY created_at,open`,
      )
    ).rows
  await answered(page, site.origin, admin)
  const sent: unknown[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === programs) sent.push(request.postDataJSON())
  })
  const main = page.getByRole('main')
  const window = page.getByRole('dialog', { name: 'SE Ranking' })
  const box = window.getByRole('checkbox', { name: new RegExp('^' + allow) })
  const key = window.getByLabel('API-Schlüssel')
  const save = window.getByRole('button', { name: 'Speichern' })
  const wording = `${allow}. ${confirm}`

  await suite.test('while connecting it, by keyboard', async () => {
    await page.goto(site.origin + '/admin/providers')
    await main.locator('details.ad-more > summary').click()
    await main.getByRole('listitem').filter({ hasText: 'SE Ranking' }).getByRole('button').click()
    await box.waitFor()
    assert.equal(await box.isChecked(), false)
    await window.getByText(confirm, { exact: true }).waitFor()
    await key.fill(seRankingKey)
    await looks(page, 'consent-second-new', 'dialog[open]')
    const shape = await still(page, ['dialog[open]', '.prv-programs'])
    await box.focus()
    await page.keyboard.press('Space')
    assert.equal(await box.isChecked(), true)
    await shape.check('the box is ticked')
    await save.focus()
    await page.keyboard.press('Enter')
    await window.getByText('Verbindung funktioniert').waitFor()
    assert.equal(await box.isChecked(), true)
    assert.deepEqual(await consents(), [{ supplier: 'seranking', wording, open: true }])
    assert.partialDeepStrictEqual(sent, [{ supplier: 'seranking', allowed: true, language: 'de' }])
    await looks(page, 'consent-second', 'dialog[open]')
  })
  await suite.test('withdrawn and given again without the key', async () => {
    await box.press('Space')
    await save.click()
    await window.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    assert.deepEqual(await consents(), [{ supplier: 'seranking', wording, open: false }])
    await box.press('Space')
    await save.click()
    await window.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
    assert.deepEqual(
      (await consents()).map(({ open }) => open),
      [false, true],
    )
  })
  await suite.test('another key may be another contract', async () => {
    await key.fill(seRankingKey + '1')
    assert.equal(await box.isChecked(), false)
    await key.fill('')
    assert.equal(await box.isChecked(), true)
    await key.fill(seRankingKey + '1')
    const before = sent.length
    await save.click()
    await window.getByText('Verbindung funktioniert').waitFor()
    assert.equal(await box.isChecked(), false)
    assert.ok((await consents()).every(({ open }) => !open))
    assert.deepEqual(
      sent.slice(before).map((body) => (body as { allowed: boolean }).allowed),
      [false],
    )
    // The window of the first supplier has its own box, which nobody ticked.
    await page.keyboard.press('Escape')
    await main.getByRole('row').filter({ hasText: 'DataForSEO' }).getByRole('button').first().click()
    const other = page.getByRole('dialog', { name: 'DataForSEO' })
    await other.getByText('Damit bestätigst du, dass dein Vertrag mit DataForSEO das erlaubt.').waitFor()
    assert.equal(await other.getByRole('checkbox', { name: new RegExp('^' + allow) }).isChecked(), false)
  })
  p.clean()
})
