import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { readiness } from './agent-readiness.ts'
import { Client } from 'pg'
import type { Page } from 'playwright'
import type { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import { problemBody } from '@crawlfoundry/contracts/errors'
import { PaymentView } from '@crawlfoundry/contracts/payments'
import {
  AgentSchedule,
  AgentsView,
  RunsView,
  StartQuote,
  StartTask,
  TaskDetail,
  type AgentRun,
  type StartOutcome,
} from '@crawlfoundry/contracts/agents'
import { TaskBoard } from '@crawlfoundry/contracts/task-work'
import { setSiteCap } from '@crawlfoundry/core/agents'
import { createTask } from '@crawlfoundry/core/task-work'
import { agents } from '@crawlfoundry/database'
import { agent } from '../db/action-agent-fixture.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { switchTheme } from './language.ts'

// Whether the team can work, in the same words in the plan, the start window, the agents and
// the settings. The server part is answered here, because each case needs its own outage.

const topic = 'Ratgeber zum Kompost schreiben'
const minute = 60_000

async function setUp() {
  const p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const { a, org, owner } = site.fixture
  const maker = agent('content_maker', 1500)
  const helper = agent('reviewer', 1000)
  for (const row of [maker, helper])
    await site.db.write(owner, (tx) => agents.configureAgent(tx, org, row))
  const { packageId } = await createTask(site.db, owner, a, {
    from: 'free',
    task: {
      subject: 'page:kompost',
      goal: topic,
      rationale: 'Viele fragen danach.',
      pages: ['https://garten.example/kompost/'],
      acceptance: ['Die Seite erklärt den Aufbau.'],
    },
  })
  const state = {
    reason: null as AgentStartReason | null,
    checks: {} as Record<string, AgentStartReason>,
    slots: 2,
    busy: 0,
    lastSeenAt: Date.now(),
  }
  const reply = async (path: string, json: () => unknown, status = 200) =>
    page.route('**' + path, async (route) => {
      await route.fulfill({
        response: await route.fetch({ method: 'GET', postData: '' }),
        status,
        contentType: 'application/json',
        json: json(),
      })
    })
  await reply('/agents/readiness', () =>
    readiness(org, {
      reason: state.reason,
      checks: [maker, helper].map(({ agentId }) => ({
        agentId,
        reason: state.checks[agentId] ?? null,
      })),
      lastSeenAt: state.lastSeenAt,
      slots: state.slots,
      busy: state.busy,
    }),
  )
  let quoted = 0
  const offer = (patch: Partial<StartQuote> = {}) =>
    StartQuote.parse({
      agentId: maker.agentId,
      plannedAt: null,
      maximumCents: 500,
      availableCents: 1500,
      direct: {
        proof: 'a'.repeat(64),
        expiresAt: Date.now() + 10 * minute,
        model: 'openai/gross',
        eurPerUsd: '0.9',
        inputUsdPer1M: '2',
        outputUsdPer1M: '8',
      },
      ...patch,
    })
  let quote = () => offer()
  await reply('/tasks/' + packageId + '/start', () => {
    quoted++
    return quote()
  })
  const address = (action?: string) =>
    site.origin + '/#/action?site=' + a + (action ? '&action=' + action : '')
  return {
    ...p,
    state,
    maker,
    helper,
    packageId,
    offer,
    reply,
    address,
    setQuote: (next: typeof quote) => (quote = next),
    quotes: () => quoted,
    async asOperator() {
      const pg = new Client({ connectionString: site.urls.migrate })
      await pg.connect()
      await pg.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      await pg.end()
    },
    // Somebody who works on the tasks of this website but runs neither team nor installation.
    async asMember() {
      await p.grant(site.fixture.editor.subject, {
        role: 'member',
        scope: 'site',
        level: 'edit',
        billing: false,
        targets: [a],
      })
      const login = await page.request.post(site.origin + '/api/v1/demo', {
        headers: { origin: site.origin },
        data: { profile: 'editor' },
      })
      assert.equal(login.status(), 200)
    },
    async openStart() {
      // A task of a person is free. Its start stands in the menu.
      await page
        .locator('.task-card')
        .getByRole('button', { name: /^Weitere Aktionen/ })
        .click()
      await page.getByRole('menuitem', { name: 'Agent starten', exact: true }).click()
      await p.dialog.getByRole('heading', { name: 'Jetzt starten?' }).waitFor()
    },
    // The page keeps asking for the readiness, also while it closes.
    async [Symbol.asyncDispose]() {
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await p[Symbol.asyncDispose]()
    },
  }
}

async function dark(page: Page, name: string) {
  await switchTheme(page, 'dark')
  if (pictures)
    await page.screenshot({ path: '.agent-work/staging/browser/' + name + '-dark.png', fullPage: true })
  await switchTheme(page, 'light')
}

// Light and dark at the two usual widths, for people.
async function looks(page: Page, name: string) {
  if (!pictures) return
  for (const theme of ['light', 'dark'])
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
      await page.screenshot({
        path: `.agent-work/staging/browser/${name}-${String(width)}-${theme}.png`,
      })
    }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.setViewportSize({ width: 1440, height: 940 })
}

// Every window fits without scrolling on the smallest screens it has to serve.
async function fits(page: Page, name: string) {
  const dialog = page.getByRole('dialog')
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    const over = await dialog.evaluate((box) => box.scrollHeight - box.clientHeight)
    assert.ok(over <= 1, `${name} scrolls by ${over} px at ${width}×${height}`)
    if (pictures) await page.screenshot({ path: `.agent-work/staging/browser/${name}-${width}.png` })
  }
  await page.setViewportSize({ width: 1440, height: 940 })
}

await test('the operator sees the missing access before a start and settles it on the spot', async () => {
  await using p = await setUp()
  const { page, dialog, visible, state } = p
  await p.asOperator()
  state.reason = 'key_missing'
  const main = page.getByRole('main')
  const reason = 'Es ist noch kein KI-Zugang hinterlegt'

  await page.goto(p.address())
  await visible(reason)
  assert.equal(await main.getByText(reason, { exact: true }).count(), 1)
  await p.screens('agent-state-operator-plan')
  await dark(page, 'agent-state-operator-plan')
  await main.getByRole('button', { name: 'KI-Zugang einrichten', exact: true }).click()
  await dialog.getByRole('heading', { name: /OpenRouter/ }).waitFor()
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).first().click()

  // The window names it before the confirmation, and nothing can be confirmed.
  await p.openStart()
  await dialog.getByText(reason, { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'KI-Zugang einrichten', exact: true }).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Jetzt starten' }).isDisabled())
  assert.equal(await dialog.getByText(/Nichts (wurde )?berechnet/).count(), 0)
  await fits(page, 'agent-state-operator-start')
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()

  // Said once for the whole team, not once per agent.
  await page.goto(p.address('agenten'))
  await visible(reason)
  assert.equal(await main.getByText(reason, { exact: true }).count(), 1)
  assert.equal(await main.getByText('Startet noch nicht', { exact: true }).count(), 2)
  assert.equal(await main.getByText('Nicht verbunden').count(), 0)
  assert.equal(await main.getByRole('button', { name: /starten$/ }).count(), 0)
  await p.screens('agent-state-operator-agents')
  await dark(page, 'agent-state-operator-agents')

  // The notice leaves by itself once the access works.
  state.reason = null
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await main.getByText(reason, { exact: true }).waitFor({ state: 'detached' })
  p.clean()
})

await test('a member reads who settles it and gets no button that leads nowhere', async () => {
  await using p = await setUp()
  const { page, visible, state } = p
  await p.asMember()
  state.reason = 'payer'
  const main = page.getByRole('main')
  for (const [action, name] of [
    [undefined, 'plan'],
    ['agenten', 'agents'],
  ] as const) {
    await page.goto(p.address(action))
    await page.reload()
    await visible('Der KI-Zugang dieser Installation ist gerade nicht bereit')
    await main.getByText('Das behebt der Betreiber dieser Installation.').waitFor()
    const words = await main.innerText()
    assert.doesNotMatch(words, /Guthaben|Schlüssel|OpenRouter|Nicht verbunden/)
    const notice = main.locator('.notice').filter({ hasText: 'KI-Zugang' })
    assert.equal(await notice.getByRole('button').count(), 0)
    assert.equal(await notice.getByRole('link').count(), 0)
    await p.screens('agent-state-member-' + name)
  }
  p.clean()
})

await test('a silent service and an empty provider account lead to where they are settled', async () => {
  await using p = await setUp()
  const { page, visible, click, state } = p
  await p.asOperator()
  const main = page.getByRole('main')
  state.reason = 'service_silent'
  state.lastSeenAt = Date.now() - 20 * minute
  await page.goto(p.address('agenten'))
  await visible('Der Agentendienst meldet sich nicht')
  await main.getByText(/Zuletzt gemeldet: /).waitFor()
  await p.screens('agent-state-service')
  await click('Systemstatus öffnen')
  await page.waitForURL(/\/admin\/system/)

  state.reason = 'provider_balance'
  await page.goto(p.address('agenten'))
  await visible('Das Guthaben beim KI-Anbieter ist aufgebraucht')
  const link = main.getByRole('link', { name: /Guthaben aufladen/ })
  assert.match((await link.getAttribute('href')) ?? '', /^https:\/\/openrouter\.ai\//)
  await p.screens('agent-state-balance')
  p.clean()
})

await test('an expired price is read again in the same window', async () => {
  await using p = await setUp()
  const { page, dialog } = p
  const first = Date.now() + 1500
  p.setQuote(() =>
    p.offer({
      direct: { ...p.offer().direct!, expiresAt: p.quotes() > 1 ? Date.now() + 10 * minute : first },
    }),
  )
  await page.goto(p.address())
  await p.openStart()
  await dialog.getByText('Die Preisanzeige ist abgelaufen', { exact: true }).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Jetzt starten' }).isDisabled())
  await fits(page, 'agent-state-expired')
  await dialog.getByRole('button', { name: 'Preis neu laden', exact: true }).click()
  await dialog.getByRole('button', { name: 'Jetzt starten', disabled: false }).waitFor()
  assert.equal(await dialog.getByText('Die Preisanzeige ist abgelaufen').count(), 0)
  assert.equal(p.quotes(), 2)
  await dialog.getByText(/bis zu 5,00|höchstens 5,00/).waitFor()
  p.clean()
})

await test('a simulated Cloud sale renews the price, returns from top-up and charges only the run', async () => {
  await using p = await setUp()
  const { page, dialog, packageId, maker, site } = p
  const { org, a } = site.fixture
  await page.route('**/organizations/' + org + '/agents', async (route) => {
    const response = await route.fetch()
    const view = AgentsView.parse(await response.json())
    await route.fulfill({ response, json: { ...view, channel: 'cloud' } })
  })
  await p.reply('/agents/readiness', () => ({
    ...readiness(org),
    source: {
      kind: 'cloud',
      recommended: 'cloud',
      revision: 1,
      canChange: false,
      options: [{ kind: 'cloud', ready: true, blockedBy: [] }],
    },
  }))
  await p.reply('/payments/page/1', () =>
    PaymentView.parse({
      organizationId: org,
      asOf: Date.now(),
      accounts: [{ id: randomUUID(), provider: 'polar', mode: 'test', seller: 'polar' }],
      quotes: [],
      quoteBlock: null,
      confirmed: false,
      privateBuyer: false,
      availableCents: 0,
      debtCents: 0,
      items: [],
      total: 0,
    }),
  )
  const keys = new Set<string>()
  let quotes = 0
  let proof = ''
  let expiresAt = 0
  await page.route('**/tasks/' + packageId + '/start', async (route) => {
    const input = StartTask.parse(route.request().postDataJSON())
    const response = await route.fetch({ method: 'GET', postData: '' })
    if ('quote' in input) {
      proof = String(++quotes).repeat(64)
      expiresAt = quotes === 1 ? Date.now() - 1000 : Date.now() + 5 * minute
      const json = p.offer({
        direct: undefined,
        availableCents: 500,
        wallet: {
          payer: 'wallet',
          model: 'test/gross',
          proof,
          expiresAt,
          markupPercent: 50,
          rates: {
            inputUsdPer1M: '2',
            outputUsdPer1M: '8',
            eurPerUsd: '0.9',
            fetchedAt: Date.now(),
            tariff: 'a'.repeat(64),
          },
        },
      })
      return route.fulfill({ response, status: 200, contentType: 'application/json', json })
    }
    assert.deepEqual(input, { key: input.key, maximumCents: 500, wallet: { proof, expiresAt } })
    assert.equal(await route.request().headerValue('Idempotency-Key'), input.key)
    assert.ok(!keys.has(input.key))
    keys.add(input.key)
    const reason = keys.size === 1 ? 'preview_outdated' : keys.size === 2 ? 'wallet_balance' : null
    const json = reason
      ? problemBody('conflict', randomUUID(), { reason })
      : { workspaceId: a, packageId, status: 'requested', agentId: maker.agentId, wakeId: randomUUID() }
    await route.fulfill({ response, status: reason ? 409 : 200, contentType: 'application/json', json })
  })
  async function check(name: string) {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      for (const theme of ['dark', 'light']) {
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
        assert.equal(await page.locator('dialog[open]').count(), 1)
        const overflow = await dialog.evaluate((box) =>
          Math.max(box.scrollHeight - box.clientHeight, box.scrollWidth - box.clientWidth),
        )
        assert.ok(overflow <= 1, `${name} at ${width} in ${theme} scrolls by ${overflow}px`)
        if (pictures)
          await page.screenshot({
            path: `.agent-work/staging/browser/agent-wallet-${name}-${width}-${theme}.png`,
          })
      }
    }
  }
  await page.goto(p.address() + '&ansicht=list')
  await p.openStart()
  const start = dialog.getByRole('button', { name: /Starten · max\. 5,00\s€/ })
  await dialog.getByText('Die Preisanzeige ist abgelaufen').waitFor()
  await check('expired')
  assert.equal(keys.size, 0)
  await dialog.getByRole('button', { name: 'Preis neu laden' }).click()
  await start.waitFor()
  await dialog
    .getByText(/Höchstens 5,00\s€ aus deinem Guthaben\. Du zahlst nur den Verbrauch\./)
    .waitFor()
  assert.equal(await dialog.getByText(/ohne gespeicherte Arbeit kostet 0 €/).count(), 1)
  await check('offer')
  await dialog.getByText('Guthaben', { exact: true }).hover()
  const tip = page.getByRole('tooltip')
  await tip.getByText('test/gross').waitFor()
  assert.match(await tip.innerText(), /2,00 USD.*8,00 USD/)
  await start.click()
  await dialog.getByText('Preis oder Aufgabe haben sich geändert').waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Jetzt starten' }).isDisabled())
  await check('outdated')
  await dialog.getByRole('button', { name: 'Neuen Preis ansehen' }).click()
  await start.click()
  await dialog.getByRole('heading', { name: 'Guthaben aufladen' }).waitFor()
  assert.equal(await dialog.getByRole('heading', { name: 'Jetzt starten?' }).count(), 0)
  await check('top-up')
  await dialog.getByRole('button', { name: 'Zurück', exact: true }).click()
  await start.waitFor()
  await dialog.getByText(topic, { exact: true }).waitFor()
  assert.equal(keys.size, 2)
  await start.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(keys.size, 3)
  await page.route('**/tasks/' + packageId, async (route) => {
    const response = await route.fetch()
    const detail = TaskDetail.parse(await response.json())
    const now = Date.now()
    const run = {
      runId: randomUUID(),
      agentId: maker.agentId,
      packageId,
      state: 'completed',
      runner: 'platform',
      provider: 'crawlfoundry',
      model: 'test/gross',
      chosenBy: 'strategist',
      maximumCents: 500,
      chargedCents: 17,
      tokensIn: 100,
      tokensOut: 200,
      failure: null,
      createdAt: now - 1000,
      startedAt: now - 900,
      finishedAt: now,
    }
    await route.fulfill({ response, json: TaskDetail.parse({ ...detail, runs: [run] }) })
  })
  await page.locator('.task-card .ac-open').click()
  await page.getByText(/Letzter Lauf 0,17\s€ aus dem Guthaben/).waitFor()
  p.clean()
})

await test('taken places are waiting time and a ready team shows nothing at all', async () => {
  await using p = await setUp()
  const { page, dialog, state, maker } = p
  const main = page.getByRole('main')
  state.busy = state.slots
  await page.goto(p.address())
  await p.openStart()
  await dialog.getByText('Alle Plätze sind belegt', { exact: true }).waitFor()
  // Ready once the step was in sight for a moment.
  await dialog.getByRole('button', { name: 'Jetzt starten', disabled: false }).waitFor()
  await fits(page, 'agent-state-busy')
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()

  state.busy = 0
  await page.reload()
  await main.locator('.task-card').waitFor()
  assert.equal(await main.locator('.notice').count(), 0)
  await p.screens('agent-state-ready-plan')
  await p.reply('/organizations/' + p.site.fixture.org + '/agent-models', () => ({
    organizationId: p.site.fixture.org,
    canManage: true,
    revision: 0,
    selection: { policy: 'auto' },
    checkedAt: null,
    options: [
      {
        ...{ model: 'openai/gross', name: 'Probe Groß', maker: 'Probe', tier: 'strong' },
        ...{ state: 'offered', successor: null, storage: { kind: 'none' } },
        ...{ typicalRunMilliCents: 9000 },
        place: { kind: 'seat', countries: ['DE'], complete: true },
      },
    ],
  }))
  await p.openStart()
  // The model by its name, the identifier only in the tip.
  const model = dialog.getByText('Probe Groß', { exact: true })
  await model.waitFor()
  assert.equal(await dialog.getByText('openai/gross').count(), 0)
  await model.hover()
  await page.getByRole('tooltip').getByText('openai/gross', { exact: true }).waitFor()
  await page.mouse.move(0, 0)
  // What this run may cost stands once. Every row has one line, and the terms follow them.
  assert.equal(await dialog.getByText(/5,00\s€/).count(), 1)
  await dialog.getByText(/^höchstens 5,00\s€ für diesen Lauf$/).waitFor()
  const { heights, gap } = await dialog.locator('.ac-rows').evaluate((list) => ({
    heights: [...list.children].map((row) => Math.round(row.getBoundingClientRect().height)),
    gap: list.nextElementSibling!.getBoundingClientRect().top - list.getBoundingClientRect().bottom,
  }))
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, heights.join(', '))
  assert.ok(gap <= 10, String(gap))
  assert.equal(await dialog.locator('.notice').count(), 0)
  await looks(page, 'agent-state-ready-start')
  await fits(page, 'agent-state-ready-start')
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()

  // One agent that cannot work says so in its own row. The other one stays ready.
  state.checks = { [maker.agentId]: 'model_missing' }
  await page.goto(p.address('agenten'))
  const row = main.getByRole('row', { name: /Content-Macher/ })
  await row.getByText('Das gewählte KI-Modell gibt es nicht mehr', { exact: true }).waitFor()
  await row.getByRole('button', { name: 'Modell wechseln', exact: true }).waitFor()
  assert.equal(await main.locator('.aw-common').count(), 0)
  await main
    .getByRole('row', { name: /Prüfer/ })
    .getByText('Nur auf Knopfdruck')
    .waitFor()
  await p.screens('agent-state-one-agent')
  await dark(page, 'agent-state-one-agent')
  p.clean()
})

await test('a used up budget names the day the agent goes on, a pause by a person does not', async () => {
  await using p = await setUp()
  const { page, dialog, state, maker, helper, site } = p
  const main = page.getByRole('main')
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => pg.end())
  const pause = (agentId: string, by: 'user' | 'budget', until: number | null) =>
    pg.query("UPDATE app.agent SET state='paused',paused_by=$2,budget_pause_until=$3 WHERE id=$1", [
      agentId,
      by,
      until,
    ])
  // Noon, so it is the same day in every time zone a test may run in.
  await pause(maker.agentId, 'budget', Date.UTC(2030, 0, 1, 12))
  await pause(helper.agentId, 'user', null)
  state.reason = 'agent_budget'
  state.checks = { [maker.agentId]: 'agent_budget', [helper.agentId]: 'paused' }
  const reason = 'Budget erreicht, startet am 1. Januar wieder'
  const change = { name: 'Budget ändern', exact: true }
  await page.goto(p.address('agenten'))
  const row = main.getByRole('row', { name: /Content-Macher/ })
  await row.getByText(reason, { exact: true }).waitFor()
  assert.equal(await main.getByText(reason, { exact: true }).count(), 1)
  const other = main.getByRole('row', { name: /Prüfer/ })
  await other.getByText('Prüfer ist pausiert', { exact: true }).waitFor()
  assert.equal(await other.getByRole('button', change).count(), 0)
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'agent-state-budget-agents ' + String(width))
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await accessibility(page, '.ac-agents-table .aw-line')
  await looks(page, 'agent-state-budget-agents')
  await row.getByRole('button', change).click()
  await dialog.getByLabel('Budget je Agent und Monat in €').waitFor()
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click()

  // The task beside the plan and the start window say the same and name the agent.
  await page.route('**/tasks/' + p.packageId, async (route) => {
    const response = await route.fetch()
    const detail = TaskDetail.parse(await response.json())
    const worker = {
      ...{ agentId: maker.agentId, type: 'content_maker', name: null },
      ...{ provider: 'crawlfoundry', model: 'openai/gross', chosenBy: 'strategist' },
    }
    await route.fulfill({ response, json: { ...detail, worker, startReason: 'agent_budget' } })
  })
  p.setQuote(() => ({ ...p.offer(), reason: 'agent_budget' }))
  state.reason = null
  await page.goto(p.address() + '&ansicht=list')
  await main.locator('.task-card .ac-open').click()
  const pane = main.getByRole('complementary', { name: topic })
  await pane.getByText(reason, { exact: true }).waitFor()
  await pane
    .getByText(/^Content-Macher hat das Monatsbudget aufgebraucht\. Mit einem höheren /)
    .waitFor()
  await pane.getByRole('button', change).waitFor()
  await looks(page, 'agent-state-budget-pane')
  await page.keyboard.press('Escape')
  await p.openStart()
  await dialog.getByText(reason, { exact: true }).waitFor()
  await dialog.getByRole('button', change).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Jetzt starten' }).isDisabled())
  await fits(page, 'agent-state-budget-start')
  p.clean()
})

await test('an unsettled run is no running one and the week tells charged from reserved', async () => {
  await using p = await setUp()
  const { page, visible, state, maker, site } = p
  await p.asOperator()
  const main = page.getByRole('main')
  const runs = Array.from({ length: 60 }, (_, i): AgentRun => ({
    runId: randomUUID() as AgentRun['runId'],
    agentId: maker.agentId,
    packageId: null,
    state: i === 0 ? 'running' : i === 1 ? 'failed' : 'completed',
    runner: 'platform',
    provider: 'crawlfoundry',
    model: 'openai/gross',
    chosenBy: 'strategist',
    maximumCents: 500,
    chargedCents: i === 0 ? null : 12,
    tokensIn: null,
    tokensOut: null,
    failure: i === 0 ? 'acceptance_unknown' : i === 1 ? 'provider_busy' : null,
    ...(i === 0 ? { reason: 'acceptance_unknown' } : i === 1 ? { reason: 'provider_busy' } : {}),
    createdAt: Date.now() - (i + 1) * 60 * minute,
    startedAt: Date.now() - (i + 1) * 60 * minute,
    finishedAt: i === 0 ? null : Date.now() - i * 60 * minute,
  }))
  const asked: string[] = []
  await page.route('**/workspaces/' + site.fixture.a + '/runs?**', async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    asked.push(cursor ?? 'first')
    // The last run of the first part comes again with the next one.
    const part = cursor ? runs.slice(49) : runs.slice(0, 50)
    await route.fulfill({
      response: await route.fetch({ url: route.request().url().split('?')[0]! }),
      status: 200,
      contentType: 'application/json',
      json: RunsView.parse({
        workspaceId: site.fixture.a,
        costs: true,
        runs: part,
        week: [{ agentId: maker.agentId, cents: 1208, chargedCents: 708, reservedCents: 500, runs: 60 }],
        nextCursor: cursor ? null : 'weiter',
      }),
    })
  })
  state.reason = 'acceptance_unknown'
  await page.goto(p.address('laeufe'))
  const table = main.locator('.ac-agent-runs')
  await table.getByText('Ungeklärt', { exact: true }).waitFor()
  assert.equal(await table.getByText(/^(Läuft|Jetzt)$/).count(), 0)
  await table.getByText(runs[0]!.runId).waitFor()
  await table.getByText('Der KI-Anbieter ist gerade ausgelastet', { exact: true }).waitFor()
  const cost = main.locator('.ac-cost')
  await cost
    .getByText(/^7,08\s€$/)
    .first()
    .waitFor()
  await cost
    .getByText(/5,00\s€ reserviert/)
    .first()
    .waitFor()
  await p.screens('agent-state-runs')
  assert.equal(await table.locator('tbody tr').count(), 50)
  await table.getByRole('button', { name: 'Ältere laden', exact: true }).click()
  await table.locator('tbody tr').nth(59).waitFor()
  assert.equal(await table.locator('tbody tr').count(), 60)
  assert.equal(await table.getByRole('button', { name: 'Ältere laden' }).count(), 0)
  assert.ok(asked.includes('weiter'))

  // The plan says it too, and the button leads to the run.
  await page.goto(p.address())
  await visible('Bei einem Lauf ist unklar, ob er berechnet wurde')
  await p.screens('agent-state-unknown-plan')
  await main.getByRole('button', { name: 'Läufe ansehen', exact: true }).click()
  await table.getByText('Ungeklärt', { exact: true }).waitFor()
  p.clean()
})

await test('the schedule tells the last attempt, its result and the next start of each agent', async () => {
  await using p = await setUp()
  const { page, dialog, click, maker, helper, site } = p
  const { a, org, owner } = site.fixture
  await setSiteCap(site.db, owner, a, { monthlyCents: 12345 })
  const main = page.getByRole('main')
  const start = (
    agentId: AgentSchedule['starts'][number]['agentId'],
    outcome: StartOutcome,
    reason: AgentStartReason | null,
    last: AgentStartReason | null,
  ) => ({
    agentId,
    workspaceId: a,
    reason,
    blockedBy: null,
    nextStartAt: reason ? null : Date.now() + 26 * 60 * minute,
    last: {
      plannedAt: Date.now() - 24 * 60 * minute,
      checkedAt: Date.now() - 24 * 60 * minute,
      outcome,
      reason: last,
      packageId: null,
      runId: null,
    },
  })
  await p.reply('/organizations/' + org + '/agents/schedule', () =>
    AgentSchedule.parse({
      reason: null,
      organizationId: org,
      revision: 1,
      active: true,
      approvedAt: Date.now() - 48 * 60 * minute,
      approvedByMe: true,
      canConfirm: true,
      place: 'crawlfoundry',
      source: 'own_key',
      blockedBy: null,
      monthCents: 2500,
      stamp: 'b'.repeat(64),
      starts: [
        start(maker.agentId, 'nothing_to_do', null, 'nothing_to_do'),
        start(helper.agentId, 'refused', 'site_cap', 'provider_busy'),
      ],
    }),
  )
  await page.goto(p.address('agenten'))
  const row = (name: RegExp) => main.getByRole('row', { name })
  await row(/Content-Macher/)
    .getByText(/^Zuletzt .+: Gerade ist keine passende Aufgabe offen$/)
    .waitFor()
  await row(/Prüfer/)
    .getByText('Die monatliche Kostengrenze dieser Website ist erreicht', { exact: true })
    .waitFor()
  await row(/Prüfer/)
    .getByText(/^Zuletzt .+: Der KI-Anbieter ist gerade ausgelastet$/)
    .waitFor()
  await p.screens('agent-state-schedule-table')
  await click('Zeitplan der Agenten')
  await dialog.getByText(/Nächster Start /).waitFor()
  await fits(page, 'agent-state-schedule')
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).first().click()

  // The limit of the website is changed right there.
  await row(/Prüfer/)
    .getByRole('button', { name: 'Grenze ändern', exact: true })
    .click()
  await dialog.getByRole('heading', { name: 'Kostengrenze dieser Website' }).waitFor()
  assert.equal(await dialog.getByRole('textbox').inputValue(), '123,45')
  await fits(page, 'agent-state-cap')
  p.clean()
})

await test('a plan of more than 300 tasks arrives whole and names no task twice', async () => {
  await using p = await setUp()
  const { page, site } = p
  const { a } = site.fixture
  const main = page.getByRole('main')
  const free = Array.from({ length: 340 }, (_, i) => ({
    packageId: randomUUID(),
    createdAt: Date.now() - i * minute,
    decision: null,
    decidedAt: null,
    goal: 'Aufgabe ' + String(i + 1),
    rationale: null,
    pages: [],
    state: 'open',
  }))
  await page.route(/\/tasks(\?offset=\d+)?$/, async (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? 0)
    await route.fulfill({
      response: await route.fetch(),
      contentType: 'application/json',
      // A task moved while the parts were read, so the second one repeats the last of the first.
      json: TaskBoard.parse({
        workspaceId: a,
        tasks: [],
        free: offset ? free.slice(299) : free.slice(0, 300),
        more: !offset,
      }),
    })
  })
  await page.goto(p.address() + '&ansicht=list')
  await main.getByRole('button', { name: 'Alle 340', exact: true }).waitFor()
  // The list stays short until somebody asks for all of a group.
  assert.equal(await main.locator('.task-card').count(), 20)
  await main.getByRole('button', { name: 'Alle 340 zeigen', exact: true }).click()
  await main.locator('.task-card').nth(49).waitFor()
  const names = await main.locator('.task-card .ac-open strong').allInnerTexts()
  assert.equal(new Set(names).size, names.length)
  await p.screens('agent-state-long-plan')
  p.clean()
})

await test('a task opens beside the list and closes without a jump', async () => {
  await using p = await setUp()
  const { page } = p
  const main = page.getByRole('main')
  await page.goto(p.address() + '&ansicht=list')
  const card = main.locator('.task-card')
  await card.locator('.ac-open').click()
  const pane = main.getByRole('complementary', { name: topic })
  await pane.getByText('Die Seite erklärt den Aufbau.').waitFor()
  const address = new URL(page.url())
  assert.match(address.pathname, /\/actions\/packages\/\d+$/)
  assert.ok(!address.href.includes(p.packageId))
  await page.goBack()
  await pane.waitFor({ state: 'detached' })
  await page.goForward()
  await pane.waitFor()
  await page.reload()
  await pane.getByText('Die Seite erklärt den Aufbau.').waitFor()
  const [list, side] = [await card.boundingBox(), await pane.boundingBox()]
  assert.ok(list && side && side.x >= list.x + list.width - 1)
  await p.screens('agent-state-pane')
  await dark(page, 'agent-state-pane')
  await page.keyboard.press('Escape')
  await pane.waitFor({ state: 'detached' })

  // On a phone the task takes the place of the list and leads back to it.
  await page.setViewportSize({ width: 390, height: 844 })
  await card.locator('.ac-open').click()
  await pane.waitFor()
  assert.equal(await card.isVisible(), false)
  await main.getByRole('button', { name: 'Zurück zur Liste', exact: true }).click()
  await card.waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await card.locator('.ac-open').click()
  await pane.getByRole('button', { name: 'Aufgabe öffnen', exact: true }).click()
  await page.waitForURL(/\/actions\/(packages|tasks)\/\d+/)
  await pane.waitFor({ state: 'detached' })
  await page.goBack()
  await card.waitFor()
  p.clean()
})
