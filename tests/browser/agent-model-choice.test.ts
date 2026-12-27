// The model of one agent changes from its row, with one window and one button.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Client } from 'pg'
import { AgentsView, type ModelPolicy } from '@crawlfoundry/contracts/agents'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import {
  catalogSources,
  reviewedSource,
  type CatalogData,
} from '@crawlfoundry/core/agent-model-catalog-source'
import { agentModels, agents } from '@crawlfoundry/database'
import { agent } from '../db/action-agent-fixture.ts'
import { modelProbe } from '../visibility-model.ts'
import { windowEverywhere } from './checks.ts'
import { product } from './product.ts'

const file = new URL('../fast/agent-model-catalog-fixture.json', import.meta.url)
const data = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
// The stored answers of the public list. Nothing leaves the machine.
function send({ url }: { url: string }) {
  const key = (['models', 'endpoints', 'providers'] as const).find((k) => catalogSources[k] === url)
  if (key) return Promise.resolve(JSON.stringify(data[key]))
  const rows = (data.reviewed as { data: { model_id: string }[] }).data
  const endpoints = rows.filter((e) => reviewedSource(e.model_id) === url)
  return Promise.resolve(JSON.stringify({ data: { endpoints } }))
}
const [old, next] = ['anthropic/claude-opus-5.5', 'anthropic/claude-opus-5.6']
const fixed = (model: string) => ({
  ...{ policy: 'fixed' as const, fixedModel: { provider: 'crawlfoundry' as const, model } },
})

// The whole name and what is new about it can be read, and nothing leaves the row.
async function readable(page: Page, name: string, news: string) {
  const line = page.locator('.ac-agents-table .am-line', { hasText: name }).first()
  for (const width of [1440, 1280, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await line.scrollIntoViewIfNeeded()
    assert.ok((await line.innerText()).includes(news))
    const cut = await line.evaluate((node) =>
      [
        node,
        ...node.querySelectorAll(':scope > span:not(.sr)'),
        node.closest('button')!,
        node.closest('td')!,
      ]
        .filter(
          (part) =>
            part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).display !== 'inline',
        )
        .map((part) => part.className + ' ' + String(part.scrollWidth - part.clientWidth)),
    )
    assert.deepEqual(cut, [], name + ' at ' + String(width))
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      'the page scrolls sideways at ' + String(width),
    )
    if (process.env.CF_SHOTS && (width === 1280 || width === 390))
      for (const theme of ['dark', 'light']) {
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
        await page.locator('.ac-agents-table').screenshot({
          path: `.agent-work/staging/browser/fenster-agent-modell-tabelle-${name.replaceAll(' ', '-')}-${String(width)}-${theme}.png`,
        })
      }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}

await test('an agent moves to the successor of its model with one consent', async () => {
  await using p = await product({ externalSend: modelProbe }, undefined, undefined, {
    open: false,
    models: { send, interval: 300 },
  })
  const { site, page, visible } = p
  const { a, org, owner } = site.fixture
  const main = page.getByRole('main')
  const box = page.locator('dialog[open]')
  await using cleanup = new AsyncDisposableStack()
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  cleanup.defer(() => pg.end())
  await pg.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const lead = { ...agent('strategist', 500, a), model: fixed(old) }
  const writer = { ...agent('content_maker', 500, a), model: { policy: 'auto' as const } }
  for (const member of [lead, writer])
    await site.db.write(owner, (tx) => agents.configureAgent(tx, org, member))
  const { session } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  ).identity
  const headers = { origin: site.origin, 'X-Crawl-Session': session }
  const saved = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers,
    data: {
      ...{ kind: 'openrouter', version: 0, secret: 'local-synthetic-key' },
      settings: { models: ['openai/gpt-5.2'], eurPerUsd: '0.92', monthlyLimitCents: 5000 },
    },
  })
  assert.equal(saved.status(), 200)
  const choice = async () =>
    (
      await pg.query<{ models: string[] | null; stored: string[] }>(
        'SELECT models,stored FROM app.agent_model_selection WHERE organization_id=$1',
        [org],
      )
    ).rows[0]
  const modelOf = async (id: string) =>
    (
      await pg.query<{ policy: string; model: string | null }>(
        'SELECT model_policy AS policy,fixed_model AS model FROM app.agent WHERE id=$1',
        [id],
      )
    ).rows[0]

  // The row says what runs and what is new. Nothing has changed by itself.
  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  const row = (name: string) => main.getByRole('button', { name: 'Modell von ' + name })
  await row('Stratege').getByText('Neu: Claude Opus 5.6', { exact: true }).waitFor()
  assert.equal(await row('Stratege').getByText('Claude Opus 5.5', { exact: true }).count(), 1)
  // Only the strategist has one model on automatic. The others say no more than that.
  const plain = (text: string) => main.getByRole('button', { name: 'Modell von ' + text, exact: true })
  await plain('Content-Macher: Auto').waitFor()
  await readable(page, 'Claude Opus 5.5', 'Neu: Claude Opus 5.6')
  assert.deepEqual(await modelOf(lead.agentId), { policy: 'fixed', model: old })

  // Automatic first, then the successor with its price and note, then the model until now.
  await row('Stratege').click()
  await box.getByRole('heading', { name: 'Modell von Stratege', exact: true }).waitFor()
  const cards = box.locator('.choice-card')
  assert.deepEqual(await cards.locator('strong').allInnerTexts(), [
    'Auto · empfohlen',
    'Claude Opus 5.6',
    'Claude Opus 5.5',
  ])
  await cards
    .nth(0)
    .getByText(/Zurzeit Claude Sonnet 5\.6\./)
    .waitFor()
  const successor = await cards.nth(1).innerText()
  assert.match(successor, /Nachfolger von Claude Opus 5\.5 · ca\. \d+,\d\d\s€ je Lauf/)
  assert.match(successor, /30 Tage gespeichert\. Mit der Auswahl stimmst du zu\./)
  const save = box.getByRole('button', { name: 'Speichern', exact: true })
  assert.ok(await box.getByRole('radio', { name: /^Claude Opus 5\.5/ }).isChecked())
  assert.ok(await save.isDisabled())
  await windowEverywhere(page, 'agent-modell')

  // Somebody else was faster. The window stays, says so and saves with the next click.
  await box.getByRole('radio', { name: /^Claude Opus 5\.6/ }).check()
  await site.db.write(owner, (tx) =>
    agents.configureAgent(tx, org, { ...lead, budgetCents: 600, revision: 1 }),
  )
  await save.click()
  const problem = box.getByRole('alert')
  await problem.getByText(/Prüfe sie und speichere noch einmal/).waitFor()
  await windowEverywhere(page, 'agent-modell-fehler')
  assert.deepEqual(await modelOf(lead.agentId), { policy: 'fixed', model: old })
  assert.equal(await choice(), undefined)
  assert.ok(await box.getByRole('radio', { name: /^Claude Opus 5\.6/ }).isChecked())
  await save.click()
  await box.waitFor({ state: 'detached' })
  await row('Stratege').getByText('Claude Opus 5.6', { exact: true }).waitFor()
  await plain('Stratege: Claude Opus 5.6').waitFor()
  assert.deepEqual(await modelOf(lead.agentId), { policy: 'fixed', model: next })
  assert.deepEqual(await modelOf(writer.agentId), { policy: 'auto', model: null })
  assert.deepEqual(await choice(), { models: null, stored: [next] })

  // Any other model comes from the list, with its price and with its own note.
  await row('Content-Macher').click()
  const field = box.getByRole('button', { name: /^Anderes Modell/ })
  await field.click()
  const search = box.getByRole('combobox', { name: 'Anderes Modell' })
  await search.fill('opus')
  const entries = box.getByRole('option')
  assert.equal(await entries.count(), 1)
  assert.match(await entries.innerText(), /Anthropic · ca\. .+\s€ je Lauf · speichert bis zu 30 Tage/)
  await search.fill('gibt es nicht')
  await box.getByText('Kein Modell gefunden', { exact: true }).waitFor()
  await search.fill('')
  assert.ok((await entries.count()) > 5)
  if (process.env.CF_SHOTS)
    for (const [width, height] of [
      [1280, 720],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.screenshot({
        path: `.agent-work/staging/browser/fenster-agent-modell-liste-${String(width)}.png`,
      })
    }
  await page.setViewportSize({ width: 1440, height: 940 })
  await search.fill('gemini helium')
  await entries.first().click()
  await field.getByText('Gemini Helium').waitFor()
  await box
    .getByRole('status')
    .getByText(/zum Schutz vor Missbrauch/)
    .waitFor()
  await windowEverywhere(page, 'agent-modell-anderes')
  // Coming back to automatic leaves nothing to save.
  await box.getByRole('radio', { name: /^Auto/ }).check()
  assert.ok(await save.isDisabled())
  await box.getByRole('button', { name: 'Abbrechen', exact: true }).click()
  await box.waitFor({ state: 'detached' })
  assert.deepEqual(await choice(), { models: null, stored: [next] })

  // Without the permission of the operator the successor is no choice, with a way out here.
  const rules = (body: object) =>
    page.request.put(site.origin + '/api/v1/operator/agent-models', { headers, data: body })
  const strict = { revision: 0, allowStorage: false, blocked: [], maximumRunCents: null }
  assert.equal((await rules(strict)).status(), 200)
  await page.reload()
  await row('Stratege').getByText('Gesperrt', { exact: true }).waitFor()
  await row('Stratege').click()
  assert.ok(await box.getByRole('radio', { name: /^Claude Opus 5\.6/ }).isDisabled())
  await windowEverywhere(page, 'agent-modell-gesperrt')
  await box.getByRole('button', { name: 'Für alle Teams freigeben', exact: true }).click()
  await box.getByRole('radio', { name: /^Claude Opus 5\.6/, disabled: false }).waitFor()

  // Leaving the model takes the consent back.
  await box.getByRole('radio', { name: /^Auto/ }).check()
  await save.click()
  await box.waitFor({ state: 'detached' })
  await row('Stratege').getByText('Zurzeit Claude Sonnet 5.6', { exact: true }).waitFor()
  await readable(page, 'Auto', 'Zurzeit Claude Sonnet 5.6')
  assert.deepEqual(await choice(), { models: null, stored: [] })
  assert.deepEqual(await modelOf(lead.agentId), { policy: 'auto', model: null })

  // The consent is there, but somebody takes it back before the click. The first click says so.
  const elsewhere = (stored: string[], model: ModelPolicy) =>
    site.db.write(owner, async (tx) => {
      const desk = await agentModels.source(tx, org)
      const selection = { policy: 'auto' as const, ...(stored.length && { stored }) }
      assert.equal((await agentModels.select(tx, org, selection, desk!.revision)).status, 'changed')
      const { revision } = (await agents.overview(tx, org)).agents.find(
        (member) => member.agentId === lead.agentId,
      )!
      await agents.configureAgent(tx, org, { ...lead, budgetCents: 600, model, revision })
    })
  await elsewhere([next], fixed(next))
  await page.reload()
  await plain('Stratege: Claude Opus 5.6').waitFor()
  await row('Content-Macher').click()
  await field.click()
  await search.fill('opus')
  await entries.first().click()
  const note = box.getByRole('status').getByText(/30 Tage gespeichert\. Mit der Auswahl stimmst du zu\./)
  await note.waitFor()
  await elsewhere([], { policy: 'auto' })
  await save.click()
  await problem.getByText(/Prüfe sie und speichere noch einmal/).waitFor()
  assert.deepEqual(await modelOf(writer.agentId), { policy: 'auto', model: null })
  assert.deepEqual(await choice(), { models: null, stored: [] })
  await note.waitFor()
  await save.click()
  await box.waitFor({ state: 'detached' })
  assert.deepEqual(await modelOf(writer.agentId), { policy: 'fixed', model: next })
  assert.deepEqual(await choice(), { models: null, stored: [next] })

  // Connect and Cloud open the same window. The setup of the team stays one click away.
  await page.route('**/organizations/' + org + '/agents', async (route) => {
    const response = await route.fetch()
    const team = AgentsView.parse(await response.json())
    await route.fulfill({ response, json: { ...team, channel: 'connect' } })
  })
  await page.reload()
  await row('Stratege').click()
  await box.getByRole('button', { name: /^Anderes Modell/ }).waitFor()
  await box.getByRole('button', { name: 'Agententeam ändern', exact: true }).click()
  await visible('Wo arbeitet dein Team?')
  p.clean()
})
