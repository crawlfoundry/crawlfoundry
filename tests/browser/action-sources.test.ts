import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { BacklinkTable } from '@crawlfoundry/contracts/backlinks'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { auditSuggestions, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { searchOn } from '../db/measured-fixture.ts'
import { standard } from '../setup.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'
import { product } from './product.ts'

async function redirectOffer(view: 'detail' | 'chances', status: 404 | 429 | 503) {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  const path = '/alt/aktion-2023/'
  const url = 'https://' + own.domain + path
  let supplied = false
  await page.route('**/backlinks/table', async (route) => {
    const request = route.request().postDataJSON() as { table: string }
    if (request.table !== 'pages') return route.continue()
    const response = await route.fetch()
    const table = BacklinkTable.parse(await response.json())
    assert.ok(table.table === 'pages')
    const target = table.rows.find((row) => row.url === url)
    if (target) {
      assert.equal(target.status, 404)
      target.status = status
      supplied = true
    }
    await route.fulfill({ response, json: table })
  })
  const tab = view === 'detail' ? '&blTable=pages' : '&blView=chances&blWin=pages'
  await page.goto(site.origin + '/#/backlinks?site=' + ws + tab)
  const row = page.locator('.ln-panel .ln-table tbody tr').filter({ hasText: path })
  await row.waitFor()
  assert.ok(supplied, 'Die verlinkte Seite muss aus dem Seitenbericht stammen')
  if (view === 'detail') await row.locator('[data-row]').click()
  const panel = view === 'detail' ? page.getByRole('region', { name: path, exact: true }) : row
  await panel.waitFor()
  if (status !== 404) assert.ok(await panel.getByRole('button', { name: /prüfen$/i }).count())
  const buttons = panel.getByRole('button', { name: /^Weiterleit/ })
  assert.equal(
    await buttons.count(),
    status === 404 ? 1 : 0,
    status === 404
      ? 'Für eine fehlende Seite darfst du eine Weiterleitung planen'
      : 'HTTP ' + status + ' allein rechtfertigt keine Weiterleitungsaufgabe',
  )
}

await test('Bei Wartung bietet das Seitendetail keine Weiterleitung an', () =>
  redirectOffer('detail', 503))
await test('Seitendetail bietet bei 404 die Weiterleitung an', () => redirectOffer('detail', 404))
await test('Bei zu vielen Anfragen empfehlen die Chancen keine Weiterleitung', () =>
  redirectOffer('chances', 429))
await test('Chancen bieten bei 404 die Weiterleitung an', () => redirectOffer('chances', 404))

async function goneTasks(by: 'page' | 'query', first: string, second: string) {
  await using p = await product()
  const { site, page } = p
  const workspaceId = site.fixture.a
  const now = Date.now()
  const snapshot = searchOn('garten.example')
  snapshot.gone = {
    [by]: [
      { name: first, clicks: 12, impressions: 100, position: 5 },
      { name: second, clicks: 7, impressions: 100, position: 5 },
    ],
  }
  const source = SourceState.parse({
    workspaceId,
    feature: 'googleSearch',
    canManage: false,
    canRefresh: false,
    providers: [],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garten.example',
      label: 'garten.example',
      restored: false,
      createdAt: now,
      attemptedAt: now,
      fetchedAt: now,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot,
    },
  })
  await page.route('**/sources/googleSearch', async (route) => {
    await route.fulfill({ response: await route.fetch(), json: source })
  })
  async function adopt(name: string) {
    await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + workspaceId)
    const card = page.locator('.measure-table')
    if (by === 'page') await card.getByRole('button', { name: 'Seiten', exact: true }).click()
    await card.getByRole('button', { name: 'Weggefallen', exact: true }).click()
    const receipt = page.waitForResponse(
      (r) => r.url().endsWith('/tasks') && r.request().method() === 'POST',
    )
    await card.getByRole('button', { name: 'Aufgabe anlegen: ' + name, exact: true }).click()
    return TaskCreated.parse(await (await receipt).json()).packageId
  }
  const earlier = await adopt(first)
  await page.waitForURL(/\/actions\/packages\/\d+(\?|$)/)
  const later = await adopt(second)
  assert.notEqual(later, earlier, 'Die Zeile mit 7 Klicks darf nicht die Aufgabe mit 12 Klicks öffnen')
}

await test('Weggefallene Seiten mit langem gemeinsamem Pfad bleiben getrennt', () => {
  const prefix = 'https://garten.example/' + 'rosen-und-stauden/'.repeat(9)
  return goneTasks('page', prefix + 'rot', prefix + 'blau')
})
await test('Kurze weggefallene Seiten bleiben getrennt', () =>
  goneTasks('page', 'https://garten.example/rot', 'https://garten.example/blau'))

await test('Weggefallene Suchanfragen mit gemeinsamem Anfang bleiben getrennt', () => {
  const prefix = '初心者でも簡単に育てられる庭植えにおすすめのバラの品種'
  return goneTasks('query', prefix + '東京', prefix + '大阪')
})
await test('Kurze weggefallene Suchanfragen bleiben getrennt', () =>
  goneTasks('query', 'rosen berlin', 'rosen hamburg'))

async function adoptTitle(button: RegExp) {
  await using p = await product()
  const { site, page } = p
  const { a, owner } = site.fixture
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  try {
    const { operationId } = await startAudit(site.db, owner, a, randomUUID(), standard)
    await processAudit(worker, sampleSource, operationId)
  } finally {
    await worker.close()
  }
  async function pending() {
    const result = await auditSuggestions(site.db, owner, owner, a)
    assert.ok('items' in result)
    return result.items.filter(({ finding }) => finding.rule === 'title_missing')
  }
  const before = await pending()
  assert.equal(before.length, 1)
  await page.goto(site.origin + '/#/audit?site=' + a + '&ansicht=findings&rule=title_missing')
  await page.getByRole('button', { name: button }).click()
  await page.waitForURL(/\/actions\/packages\/\d+(\?|$)/)
  assert.deepEqual(await pending(), [], 'Der übernommene Titelfehler darf nicht erneut angeboten werden')
}

await test('Eine Aufgabe aus der Regelansicht erledigt den einzelnen Vorschlag', () =>
  adoptTitle(/^Aufgabe anlegen$/))
await test('Die Übernahme an der Seite erledigt den Vorschlag', () =>
  adoptTitle(/Arbeitspaket anlegen · Seitentitel fehlt/))
