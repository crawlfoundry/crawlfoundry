// New models for the agents: the operator sees what a test covers and costs, starts it
// once, and the agent list points there as long as only the built-in models apply.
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
import { product } from './product.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
function send({ url }: { url: string }) {
  const key = (['models', 'endpoints', 'providers'] as const).find((k) => catalogSources[k] === url)
  if (key) return Promise.resolve(JSON.stringify(data[key]))
  const rows = (data.reviewed as { data: { model_id: string }[] }).data
  const endpoints = rows.filter((e) => reviewedSource(e.model_id) === url)
  return Promise.resolve(JSON.stringify({ data: { endpoints } }))
}
const call = (name: string, input: unknown) => ({
  content: '',
  tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(input) } }],
})
const replies = [
  call('read_page', { path: '/werkstatt' }),
  call('propose_title', { path: '/werkstatt', title: 'Fahrradwerkstatt Rosenheim' }),
  { content: 'Saved.' },
]
function chat({ body }: { body?: string }) {
  const { messages } = JSON.parse(body!) as { messages: { role: string }[] }
  const message = replies[messages.filter((m) => m.role === 'assistant').length]
  return Promise.resolve(
    JSON.stringify({
      choices: [{ message, finish_reason: 'stop' }],
      usage: { prompt_tokens: 500, completion_tokens: 50, cost: 0.0002 },
    }),
  )
}

await test('the operator tests new models and agents start from cards and the list', async () => {
  await using p = await product(undefined, undefined, undefined, {
    open: false,
    models: { send, chat, interval: 300 },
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
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  const { operationId } = Accepted.parse(await startAudit(site.db, owner, a, randomUUID(), standard))
  await processAudit(worker, sampleSource, operationId)
  const { auditId } = await getOperation(site.db, owner, a, operationId)
  const report = await getAuditDetails(site.db, owner, { workspaceId: a, auditId: auditId! })
  const finding = report.pages.flatMap((x) => x.findings).find((f) => f.rule === 'title_missing')!
  await createPackage(site.db, owner, a, { auditId: auditId!, urlId: finding.urlId, rule: finding.rule })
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
  await main
    .getByRole('button', { name: /^Jetzt starten/ })
    .first()
    .waitFor()
  await visible('Es sind neuere Modelle verfügbar')
  await screens('agent-start-list')
  await click('Modelle testen')
  await page.waitForURL(/\/admin\/providers$/)
  await visible('Richte OpenRouter ein, damit deine Agenten aktuelle Modelle nutzen.')

  const session = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  ).identity.session
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': session },
    data: {
      kind: 'openrouter',
      version: 0,
      secret: 'local-synthetic-key',
      settings: { models: ['maker/any'], eurPerUsd: '0.92', monthlyLimitCents: 5000 },
    },
  })
  assert.equal(saved.status(), 200)
  await page.reload()
  await visible('Es gelten noch die fest eingebauten Modelle')
  await screens('agent-models-panel')
  await click('Modelle testen')
  await dialog.getByText('Deinem OpenRouter-Konto, direkt und ohne Aufschlag').waitFor()
  await screens('agent-models-test')
  await dialog.getByRole('button', { name: /^Für höchstens .* testen$/ }).click()
  await main.getByText(/^\d+ geprüfte Modelle zur Auswahl$/).waitFor()
  await main.getByText('Letzter Test').click()
  await main.getByText('Bestanden', { exact: true }).first().waitFor()
  await screens('agent-models-done')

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
  await main
    .getByRole('button', { name: /^Jetzt starten/ })
    .first()
    .waitFor()
  assert.equal(await page.getByText('Es sind neuere Modelle verfügbar').count(), 0)
  p.clean()
})
