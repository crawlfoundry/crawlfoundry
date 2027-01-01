import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { analyticsFixture } from '../tracking.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'
import { savedId } from './saved.ts'
import { switchLanguage, switchTheme } from './language.ts'

await test('the shared period travels from audit to coverage and drafts, with explicit fetches per source and frozen exports', async () => {
  const google = googleFixture()
  google.state.daily = true
  const traffic = analyticsFixture()
  await using p = await product({ ...traffic.providers, ...google.providers })
  const { site, page, click, visible, screens } = p
  const owner = await featureClient(site, 'owner')
  const begin = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(begin.url).searchParams.get('state')
  assert.ok(state)
  const auth = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  const account = new URLSearchParams(auth.headers.get('location')?.split('?')[1]).get('google')
  for (const input of [
    { provider: 'tracking' },
    { login: { provider: 'gsc', account }, target: google.property },
  ]) {
    const result = ConnectResult.parse(
      await ok(await owner.call('sources/connect', { request: randomUUID(), input })),
    )
    assert.ok(result.ok && result.state.source?.snapshot)
  }
  const calls = () => [google.calls.length, traffic.calls.length]
  const baseline = calls()
  const main = page.getByRole('main')
  const range = periodPicker(page)
  const article = main.getByRole('article')
  const fetchTrend = main.getByRole('button', { name: 'Verlauf abrufen' })
  await page.goto(site.origin + '/#/audit?site=' + site.fixture.a + '&zeit=480')
  await page.getByRole('link', { name: 'Berichte', exact: true }).first().click()
  await click('Messstand prüfen')
  await visible('0 von 2 Quellen mit Messwerten für die Auswahl')
  assert.equal(await range.selected(), 480)
  assert.equal(await fetchTrend.count(), 2)
  assert.deepEqual(calls(), baseline)
  const search = main.locator('.rp-reading').filter({ hasText: 'Google Search Console' })
  await search.getByRole('button', { name: 'Verlauf abrufen' }).press('Enter')
  await visible('1 von 2 Quellen mit Messwerten für die Auswahl')
  const saved = calls()
  assert.ok(google.calls.length > baseline[0]!)
  assert.equal(traffic.calls.length, baseline[1])
  await click('Bericht für Auswahl erstellen')
  await main.getByRole('combobox', { name: 'Design', exact: true }).selectOption('cards')
  await article.getByText('Klicks', { exact: true }).waitFor()
  assert.equal(await range.selected(), 480)
  assert.deepEqual(calls(), saved)
  // Both sources use the same 480 complete UTC days before the fixture clock on 18 November.
  assert.match(await article.innerText(), /26\. Juli? 2025 bis 17\. Nov\. 2026/)
  assert.doesNotMatch(await article.innerText(), /Seitenaufrufe|rosen|private|fixture/i)
  await main.getByLabel('Titel des Berichts').fill('Website results')
  await fetchTrend.press('Enter')
  await article.getByText('Seitenaufrufe', { exact: true }).waitFor()
  assert.equal(google.calls.length, saved[0])
  assert.ok(traffic.calls.length > saved[1]!)
  const both = calls()
  assert.equal(await main.getByLabel('Titel des Berichts').inputValue(), 'Website results')
  assert.deepEqual(
    (
      await article
        .locator('section')
        .filter({ hasText: 'Klicks' })
        .locator('dd strong')
        .allTextContents()
    ).map((value) => value.replace(/\s/g, '')),
    ['19', '210', '9,05%', '4,7'],
  )
  await switchTheme(page, 'dark')
  await switchLanguage(page, 'EN')
  await screens('reports-shared-period')
  const id = await savedId(page, () => click('Save report'))
  await page.waitForURL((url) => /\/reports\/\d+$/.test(url.pathname))
  await article.getByRole('heading', { name: 'Website results', level: 2 }).waitFor()
  const stored = Stored.parse(await ok(await owner.call('documents/report/' + id)))
  assert.equal(stored.body.kind, 'report')
  assert.deepEqual(stored.body.period, { from: '2025-07-26', to: '2026-11-17' })
  assert.equal(stored.body.sections.length, 2)
  const content = await article.innerText()
  const shorter = new URL(page.url())
  shorter.searchParams.set('period', '7')
  await page.goto(shorter.href)
  assert.equal(new URL(page.url()).searchParams.get('period'), '7')
  await article.getByRole('heading', { name: 'Website results', level: 2 }).waitFor()
  assert.equal(await range.group.count(), 0)
  assert.equal(await article.innerText(), content)
  assert.deepEqual(calls(), both)
  p.clean()
})
