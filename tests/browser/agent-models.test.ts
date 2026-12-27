// The public catalog opens without an inference request.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard, Accepted } from '@crawlfoundry/contracts/audit'
import { createPackage, getAuditDetails, getOperation, policy, startAudit } from '@crawlfoundry/core'
import {
  catalogSources,
  reviewedSource,
  type CatalogData,
} from '@crawlfoundry/core/agent-model-catalog-source'
import { processAudit } from '@crawlfoundry/core/worker'
import { agents, openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { agent } from '../db/action-agent-fixture.ts'
import { standard } from '../setup.ts'
import { modelProbe } from '../visibility-model.ts'
import { product } from './product.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
const requests: string[] = []
function send({
  url,
  method,
  headers,
}: {
  url: string
  method?: string
  headers?: Record<string, string>
}) {
  requests.push(url)
  assert.equal(method, 'GET')
  assert.deepEqual(headers, { accept: 'application/json' })
  const key = (['models', 'endpoints', 'providers'] as const).find((k) => catalogSources[k] === url)
  if (key) return Promise.resolve(JSON.stringify(data[key]))
  const rows = (data.reviewed as { data: { model_id: string }[] }).data
  const endpoints = rows.filter((e) => reviewedSource(e.model_id) === url)
  return Promise.resolve(JSON.stringify({ data: { endpoints } }))
}
await test('connecting OpenRouter loads the public list and keeps agent starts gated', async () => {
  await using p = await product({ externalSend: modelProbe }, undefined, undefined, {
    open: false,
    models: { send, interval: 300 },
  })
  const { site, page, click, visible, dialog, screens } = p
  const { a, org, owner } = site.fixture
  const main = page.getByRole('main')
  await using cleanup = new AsyncDisposableStack()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  cleanup.defer(() => pg.end())
  await pg.query('UPDATE app.installation SET operator_id=$1', [owner.subject])

  // A task and a team, so that an agent has something to start with.
  const worker = await openDatabase({
    url: site.urls.worker,
    role: 'worker',
    epoch: site.epoch,
    policy,
  })
  cleanup.defer(() => worker.close())
  const { operationId } = Accepted.parse(await startAudit(site.db, owner, a, randomUUID(), standard))
  await processAudit(worker, sampleSource, operationId)
  const { auditId } = await getOperation(site.db, owner, a, operationId)
  const report = await getAuditDetails(site.db, owner, { workspaceId: a, auditId: auditId! })
  const finding = report.pages.flatMap((x) => x.findings).find((f) => f.rule === 'title_missing')!
  await createPackage(site.db, owner, a, {
    auditId: auditId!,
    urlId: finding.urlId,
    rule: finding.rule,
  })
  for (const type of ['strategist', 'content_maker'] as const)
    await site.db.write(owner, (tx) => agents.configureAgent(tx, org, agent(type, 500, a)))

  // The card offers the agent first. The dialog says what is missing instead of starting.
  await page.goto(site.origin + '/#/action?site=' + a)
  const card = page.locator('.task-card').filter({ hasText: 'Seitentitel fehlt' })
  await card.getByRole('button', { name: /^Agent starten/ }).waitFor()
  assert.equal(await page.getByText('Du bist dran', { exact: true }).count(), 0)
  await screens('agent-start-card')
  await card.getByRole('button', { name: /^Agent starten/ }).click()
  await dialog.waitFor()
  await dialog
    .getByRole('button', { name: /starten/ })
    .last()
    .waitFor()
  assert.ok(
    await dialog
      .getByRole('button', { name: /starten/ })
      .last()
      .isDisabled(),
  )
  await screens('agent-start-blocked')
  await page.keyboard.press('Escape')

  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  await visible('Es ist noch kein KI-Zugang hinterlegt')
  assert.equal(await main.getByRole('button', { name: /^Jetzt starten/ }).count(), 0)
  assert.equal(await main.getByText('Nicht verbunden', { exact: true }).count(), 0)
  await screens('agent-start-list')
  // The access is set up right there. All providers stay in the area of the operator.
  await click('KI-Zugang einrichten')
  await dialog.getByRole('heading', { name: /OpenRouter/ }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.goto(site.origin + '/admin/providers')
  await visible('Richte OpenRouter ein, damit deine Agenten aktuelle Modelle nutzen.')

  assert.deepEqual(requests, [])
  const session = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  ).identity.session
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': session },
    data: {
      kind: 'openrouter',
      version: 0,
      secret: 'local-synthetic-key',
      settings: { models: ['openai/gpt-5.2'], eurPerUsd: '0.92', monthlyLimitCents: 5000 },
    },
  })
  assert.equal(saved.status(), 200)
  await page.reload()
  await main.getByText(/^\d+ Modelle zur Auswahl$/).waitFor()
  assert.equal(await main.getByText('Modelle testen').count(), 0)
  assert.equal(requests.length, 5)
  await screens('agent-models-panel')

  const maker = main.getByRole('combobox', { name: 'Erstellen', exact: true })
  await maker.waitFor()
  const path = '/api/v1/operator/agent-models'
  await page.route('**' + path, (route) => route.abort(), { times: 1 })
  const refreshed = page.waitForResponse(
    (response) => response.url().endsWith(path) && response.request().method() === 'GET',
  )
  await maker.selectOption({ index: 1 })
  assert.ok((await refreshed).ok())
  assert.equal(await maker.inputValue(), '')

  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  await visible('Der Agentendienst ist noch nicht eingerichtet')
  const untested = 'Die Prüfung des KI-Zugangs steht noch aus'
  assert.equal(await main.getByText(untested).count(), 0)
  // Older accounts still need their first free check.
  await pg.query(
    "UPDATE app.provider_setting SET tested_at=NULL,test_outcome=NULL WHERE kind='openrouter'",
  )
  await page.reload()
  await visible(untested)
  assert.equal(await main.getByText('Nicht verbunden', { exact: true }).count(), 0)
  const blocked = await page.request.put(site.origin + path, {
    headers: { origin: site.origin, 'X-Crawl-Session': session },
    data: { revision: 0, allowStorage: false, blocked: [], maximumRunCents: null },
  })
  assert.equal(blocked.status(), 200)
  await page.goto(site.origin + '/#/action?site=' + a + '&action=einrichtung')
  await main.getByText('Modelle selbst wählen', { exact: true }).click()
  const opus = main.getByRole('checkbox', { name: /Opus 5\.6/ })
  await visible(
    'Modelle mit Speicherung sind für alle Teams gesperrt. Nach der Freigabe entscheidet jedes Team selbst.',
  )
  assert.equal(await opus.count(), 0)
  await click('Für alle Teams freigeben')
  assert.equal(await opus.isChecked(), false)
  await main.getByText(/Anthropic.*30 Tage gespeichert/).waitFor()
  assert.equal(await main.getByRole('checkbox', { name: /Opus 5\.5/ }).count(), 0)
  await opus.check()
  assert.equal(await opus.isChecked(), true)
  assert.equal(requests.length, 5)
  p.clean()
})
