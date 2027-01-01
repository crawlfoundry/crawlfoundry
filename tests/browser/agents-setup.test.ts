import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { readiness } from './agent-readiness.ts'
import type { Page } from 'playwright'
import { SetModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import { AgentsView, RunsView } from '@crawlfoundry/contracts/agents'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { CompanyOverview } from '@crawlfoundry/contracts/company'
import { policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { product } from './product.ts'
import { back } from './shell.ts'

const modelsLoading = 'Die Liste der KI-Modelle wird noch geladen'
const option = (model: string, name: string, tier: string, cost: number) => ({
  model,
  name,
  maker: 'Probe',
  tier,
  state: 'offered',
  successor: null as string | null,
  storage: { kind: 'none' } as { kind: string; days?: number },
  typicalRunMilliCents: cost,
  place: { kind: 'seat', countries: ['DE'], complete: true },
})
const modelList = (organizationId: string) => ({
  organizationId,
  canManage: true,
  revision: 0,
  selection: { policy: 'auto' } as SetModelSelection['selection'],
  checkedAt: null,
  options: [
    option('openai/gross', 'Probe Groß', 'strong', 9000),
    option('openai/mittel', 'Probe Mittel', 'balanced', 3000),
    option('openai/klein', 'Probe Klein', 'cheap', 400),
  ],
})

await test('a team is set up in three steps, survives a failure and starts within its limit', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, dialog, screens } = p
  const { a, org } = site.fixture
  const root = site.origin + '/#/action?site=' + a
  const main = page.getByRole('main')
  const step = (name: string) => main.locator('.ac-steps-bar').getByRole('button', { name })
  const agentsReply = page.waitForResponse((r) => r.url().endsWith('/organizations/' + org + '/agents'))
  await page.goto(root)
  const headers = (await agentsReply).request().headers()
  const team = async () => {
    const reply = await page.request.get(site.origin + '/api/v1/organizations/' + org + '/agents', {
      headers: {
        'X-Crawl-Session': headers['x-crawl-session'] ?? '',
        'X-Crawl-Access': headers['x-crawl-access'] ?? '',
      },
    })
    return AgentsView.parse(await reply.json())
  }
  await visible('Richte zuerst dein Agententeam ein')
  await click('Agenten einrichten')

  // Step 1 asks one question. Without an AI it says so and still lets the team be saved.
  await visible('Wo arbeitet dein Team?')
  const masked = 'Der KI-Zugang dieser Installation ist gerade nicht bereit'
  await visible(masked)
  assert.equal(await main.getByText('Es ist noch kein KI-Zugang hinterlegt').count(), 0)
  await main.getByText(/Das behebt der Betreiber dieser Installation/).waitFor()
  await main.getByText('Dein Computer', { exact: true }).click()
  await visible('Dein Computer lässt sich hier noch nicht verbinden')
  await screens('agents-setup-computer')
  await main.getByText('Crawl Foundry', { exact: true }).first().click()
  await visible(masked)
  assert.equal(await main.getByText('Es ist noch kein KI-Zugang hinterlegt').count(), 0)
  await screens('agents-setup-place')
  assert.equal((await team()).agents.length, 0)

  // Step 2: the suggested limit is split evenly and stays the person's choice.
  await click('Weiter')
  await visible('Wer arbeitet mit und was darf es kosten?')
  assert.equal(await main.locator('.as-team li').count(), 5)
  assert.equal(await main.getByText('bis 5,00 €', { exact: true }).count(), 5)
  assert.ok(await main.getByRole('checkbox', { name: 'Stratege' }).isDisabled())
  await main.getByRole('checkbox', { name: 'Technik-Macher' }).uncheck()
  assert.equal(await main.getByText('bis 6,25 €', { exact: true }).count(), 4)
  await click('Content-Macher ändern')
  await dialog.getByLabel('Budget je Agent und Monat in €').fill('10')
  await dialog.getByLabel('Anweisungen (optional)').fill('Wir duzen unsere Kunden.')
  await dialog.getByRole('button', { name: 'Übernehmen' }).click()
  await main.getByText('Zusammen sind es 28,75 €.').waitFor()
  await click('Agent hinzufügen')
  assert.equal(await dialog.getByText('Beobachter', { exact: true }).count(), 0)
  await dialog.getByText('Linkaufbau', { exact: true }).click()
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  await dialog.getByRole('button', { name: 'Agent hinzufügen', exact: true }).click()
  await main.getByRole('checkbox', { name: 'Linkaufbau' }).waitFor()
  await screens('agents-setup-team')
  await click('Anderer Betrag')
  const amount = main.getByLabel('Betrag in €')
  await amount.fill('viel')
  await main.getByRole('alert').waitFor()
  assert.ok(await main.getByRole('button', { name: 'Weiter', exact: true }).isDisabled())
  await amount.fill('30')
  assert.equal(await main.getByText('bis 6,00 €', { exact: true }).count(), 5)

  // Another page and a reload keep the setup.
  await back(page, 'Action Center')
  await visible('Deine Einrichtung wartet auf dich')
  await page.reload()
  await visible('Deine Einrichtung wartet auf dich')
  await screens('agents-setup-continue')
  // Once the server reports a ready place the last step starts the team.
  let reason: string | null = null
  await page.route('**/agents/readiness', async (route) =>
    route.fulfill({
      response: await route.fetch(),
      status: 200,
      contentType: 'application/json',
      json: readiness(org, { reason }),
    }),
  )
  await page.reload()
  await click('Einrichtung fortsetzen')
  await step('Bestätigen').click()
  await visible('Passt alles so?')
  // Without the list of models nothing can start, but the team can be saved.
  await main.getByRole('button', { name: 'Team speichern', exact: true }).waitFor()
  assert.equal(await main.getByText(modelsLoading, { exact: true }).count(), 2)
  const list = '/organizations/' + org + '/agent-models'
  await answer(page, list, () => modelList(org))
  await page.reload()
  await step('Bestätigen').click()
  await main.getByRole('button', { name: 'Team starten', exact: true }).waitFor()
  assert.equal(await main.locator('.as-problem').count(), 0)
  await main.getByRole('definition').getByText('Höchstens 30,00 € im Monat').waitFor()

  // Optional words about the company and text files only. Other files are refused in place.
  await visible('Das weiß dein Team über deine Firma')
  await main.getByLabel('Was macht deine Firma?').fill('Mehr Anfragen aus der Region')
  await main.getByRole('button', { name: 'Unterlage', exact: true }).click()
  const upload = main.locator('input[type=file]')
  await upload.setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') })
  await main.getByRole('alert').waitFor()
  await upload.setInputFiles({
    name: 'angebot.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Wir pflegen Gärten.'),
  })
  await visible('angebot.md')
  await screens('agents-setup-confirm')

  // A failure in the middle keeps what is saved and sends only the rest again.
  let writes = 0
  await page.route('**/organizations/' + org + '/agents', (route) => {
    if (route.request().method() === 'POST' && ++writes === 3) return route.abort()
    return route.fallback()
  })
  await click('Team starten')
  await main.getByRole('alert').waitFor()
  assert.equal((await team()).agents.length, 2)
  await main.getByRole('button', { name: /^Team (starten|speichern)$/ }).click()
  await page.waitForURL(/\/actions$/)
  const saved = (await team()).agents
  assert.deepEqual(saved.map((agent) => agent.type).sort(), [
    'content_maker',
    'link_builder',
    'reviewer',
    'strategist',
    'watcher',
  ])
  assert.deepEqual(
    saved.map((agent) => agent.budgetCents),
    [600, 600, 600, 600, 600],
  )
  assert.equal(
    saved.find((agent) => agent.type === 'content_maker')?.instructions,
    'Wir duzen unsere Kunden.',
  )
  assert.equal(saved.find((agent) => agent.type === 'strategist')?.model.policy, 'auto')

  await visible('Noch keine Vorschläge')
  await screens('agents-setup-done')
  reason = 'catalog_missing'
  await page.reload()
  await visible(modelsLoading)
  await page.goto(site.origin + '/#/wissen?site=' + a + '&status=note')
  await main.getByRole('button', { name: 'angebot', exact: true }).waitFor()
  assert.equal(await page.getByText('angebot', { exact: true }).count(), 1)
  // Starting the team confirmed exactly the words on screen as the company profile.
  await main.getByRole('link', { name: 'Unternehmen', exact: true }).click()
  await visible('Mehr Anfragen aus der Region')
  await main.getByRole('button', { name: 'Firmenprofil bearbeiten' }).waitFor()

  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  await main.locator('.ac-agents-table tbody tr').nth(4).waitFor()
  await screens('agents-tab')
  await wideAgents(p)
  await narrowAgents(p)
  p.clean()
})

// The longest pace and the longest reason fit into their columns without a cut word.
async function wideAgents({ page }: Awaited<ReturnType<typeof product>>) {
  const table = page.getByRole('main').locator('.ac-agents-table')
  const room = await table
    .locator('td.col-pace select')
    .first()
    .evaluate((select: HTMLSelectElement) => {
      const style = getComputedStyle(select)
      const text = document.createElement('canvas').getContext('2d')!
      text.font = style.font
      const labels = [...select.options].map((option) => text.measureText(option.text).width)
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      return select.clientWidth - padding - Math.max(...labels)
    })
  assert.ok(room >= 0, `the longest pace lacks ${-room} px`)
  const cut = await table
    .locator('td.col-next')
    .first()
    .evaluate((cell) => {
      const line = cell.querySelector('strong,.sub')!
      const before = line.textContent
      line.textContent = 'Technik-Macher hat das Monatsbudget aufgebraucht'
      const result = [getComputedStyle(cell).overflowWrap, cell.scrollWidth - cell.clientWidth]
      line.textContent = before
      return result
    })
  assert.deepEqual(cut, ['normal', 0])
}

// On a phone the table names, pauses and removes an agent like on a wide screen.
async function narrowAgents({ page, dialog }: Awaited<ReturnType<typeof product>>) {
  const table = page.getByRole('main').locator('.ac-agents-table')
  const row = table.locator('tbody tr').filter({ hasText: 'Linkaufbau' })
  const cell = (id: string) => row.locator('td.col-' + id)
  await cell('actions').waitFor()
  assert.equal(await table.locator('thead th').last().innerText(), 'Aktionen')
  assert.equal(await row.locator('.ac-cell-name:visible').count(), 0)
  await page.setViewportSize({ width: 375, height: 900 })
  await cell('actions').waitFor({ timeout: 5000 })
  assert.deepEqual(await row.locator('.ac-cell-name:visible').allInnerTexts(), [
    'Darf',
    'Wie oft',
    'Modell',
    'Budget',
    'Nächster Start',
  ])
  const place = async (id: string) => {
    const box = await cell(id).boundingBox()
    assert.ok(box)
    return box
  }
  const [pace, next] = [await place('pace'), await place('next')]
  assert.ok(next.y >= pace.y + pace.height && Math.abs(next.x - pace.x) < 1)
  // The longest choice of the pace needs the whole line.
  assert.ok(pace.width >= 250)
  assert.deepEqual(await row.evaluate((e) => [e.scrollWidth - e.clientWidth]), [0])

  await row.getByRole('button', { name: 'Linkaufbau pausieren' }).click()
  const resume = row.getByRole('button', { name: 'Linkaufbau fortsetzen' })
  await resume.waitFor()
  await cell('next').getByText('Linkaufbau ist pausiert', { exact: true }).waitFor()
  await resume.click()
  await row.getByRole('button', { name: 'Linkaufbau pausieren' }).waitFor()
  await row.getByRole('button', { name: 'Linkaufbau entfernen' }).click()
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await row.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1440, height: 940 })
}

// Simulate the changing model and computer state behind the real route.
async function answer(page: Page, path: string, reply: (method: string, body: unknown) => unknown) {
  await page.route('**' + path, async (route) => {
    const request = route.request()
    const body: unknown = request.postData() ? request.postDataJSON() : undefined
    const response = await route.fetch({ method: 'GET', postData: '' })
    try {
      await route.fulfill({
        response,
        status: 200,
        contentType: 'application/json',
        json: reply(request.method(), body),
      })
    } finally {
      await response.dispose()
    }
  })
}

await test('one readiness notice explains the limit, service outage and missing list', async () => {
  await using p = await product()
  const { site, page, visible } = p
  const { org, a } = site.fixture
  const main = page.getByRole('main')
  const confirm = main.locator('.ac-steps-bar').getByRole('button', { name: 'Bestätigen' })
  let key = ['key_missing']
  let service = ['service_silent']
  // As the server answers: the first thing in the way is also the reason of the whole team.
  await answer(page, '/agents/readiness', () =>
    readiness(org, { key, service, reason: key[0] ?? service[0] ?? null }),
  )
  await page.goto(site.origin + '/#/action?site=' + a + '&action=einrichtung')
  await visible('Es ist noch kein KI-Zugang hinterlegt')
  key = ['key_limit']
  await page.reload()
  await visible('Die Monatsgrenze für den KI-Zugang ist erreicht')
  assert.equal(await main.getByText('Der Agentendienst meldet sich nicht').count(), 0)
  // An account that exists is never called missing.
  await confirm.click()
  assert.equal(await main.getByText('Die Monatsgrenze für den KI-Zugang ist erreicht').count(), 2)
  key = ['key_untested']
  await page.reload()
  await visible('Die Prüfung des KI-Zugangs steht noch aus')
  key = ['operator_only']
  await page.reload()
  await visible('Nur der Betreiber dieser Installation startet Agenten')
  assert.equal(await main.getByText(/keine KI eingerichtet/).count(), 0)
  key = []
  await page.reload()
  await visible('Der Agentendienst meldet sich nicht')
  // Only the operator can settle it, so nobody else gets a button. It clears by itself.
  await main.getByText(/Das behebt der Betreiber dieser Installation/).waitFor()
  assert.equal(await main.locator('.as-problem').getByRole('button').count(), 0)
  service = []
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await visible(modelsLoading)
  await main.getByText(/höchstens eine Stunde/).waitFor()
  assert.equal(await main.getByText(/Opus|Sonnet|Nicht verbunden/).count(), 0)
  p.clean()
})

await test('models per agent and the own computer fit into the same three steps', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, dialog, screens } = p
  const { a, org } = site.fixture
  const main = page.getByRole('main')
  const setup = site.origin + '/#/action?site=' + a + '&action=einrichtung'
  const models = modelList(org)
  const saved: SetModelSelection[] = []
  await answer(page, '/organizations/' + org + '/agent-models', (method, body) => {
    if (method === 'PUT') {
      const next = SetModelSelection.parse(body)
      assert.equal(next.revision, models.revision)
      saved.push(next)
      models.selection = next.selection
      models.revision++
    }
    return models
  })
  let computer: Record<string, unknown> | null = null
  await answer(page, '/organizations/' + org + '/computer', () => ({
    organizationId: org,
    canManage: true,
    subscription: true,
    commands: { start: 'probe start', login: 'probe login', remove: 'probe remove' },
    computer,
  }))
  await answer(page, '/organizations/' + org + '/computer/code', () => ({
    command: 'probe connect ABCD',
    expiresAt: Date.now() + 600_000,
  }))

  // Choosing yourself needs at least one model before it goes on.
  await page.goto(setup)
  await main.getByText('Modelle selbst wählen', { exact: true }).click()
  const next = main.getByRole('button', { name: 'Weiter', exact: true })
  assert.ok(await next.isDisabled())
  await main.getByRole('checkbox', { name: 'Probe Groß' }).check()
  await main.getByRole('checkbox', { name: 'Probe Klein' }).check()
  await screens('agents-setup-models')
  await next.click()
  await main.getByLabel('Modell für alle Agenten').selectOption({ label: 'Probe Klein' })
  await main.getByLabel('Modell für Stratege').selectOption({ label: 'Automatisch' })
  assert.equal(await main.getByLabel('Modell für alle Agenten').inputValue(), 'mixed')
  await screens('agents-setup-team-models')
  await next.click()
  await main.getByText('2 Modelle zur Auswahl', { exact: true }).waitFor()
  const configured = page.waitForRequest(
    (r) => r.method() !== 'GET' && !!r.postData()?.includes('"type":"strategist"'),
  )
  await click('Team speichern')
  const sent = (await configured).postDataJSON() as { model: unknown }
  assert.deepEqual(sent.model, { policy: 'auto' })
  await page.waitForURL(/\/actions$/)
  assert.deepEqual(saved, [
    {
      selection: { policy: 'chosen', models: ['openai/gross', 'openai/klein'] },
      revision: 0,
      agents: [],
    },
  ])

  // The strategist stays on automatic, also on the server and in the tab.
  await page.goto(site.origin + '/#/action?site=' + a + '&action=agenten')
  await main.getByRole('button', { name: 'Modell von Stratege: Auto', exact: true }).waitFor()
  await main.getByRole('button', { name: 'Modell von Prüfer: Probe Klein', exact: true }).waitFor()
  await screens('agents-tab-models')

  // Taking a model away moves its agents with the selection in one command.
  await main.getByRole('button', { name: 'Ändern', exact: true }).first().click()
  await main.getByRole('checkbox', { name: 'Probe Klein' }).uncheck()
  await main.getByText(/nutzen jetzt „Automatisch“/).waitFor()
  await main.locator('.ac-steps-bar').getByRole('button', { name: 'Bestätigen' }).click()
  await click('Team speichern')
  await page.waitForURL(/\/actions$/)
  assert.equal(saved.length, 2)
  assert.equal(saved[1]?.agents.length, 4)
  assert.ok(saved[1]?.agents.every((agent) => agent.model.policy === 'auto'))

  // The own computer: connect in place, the state follows on its own.
  await page.goto(setup)
  await main.getByText('Dein Computer', { exact: true }).first().click()
  await visible('Welches KI-Programm nutzt du?')
  assert.equal(await main.getByText('Modelle selbst wählen').count(), 0)
  await screens('agents-setup-connect')
  await visible('Von Anthropic. Mit deinem Abo oder einem API-Schlüssel.')
  await click('Computer verbinden')
  const consent = dialog.getByRole('checkbox', { name: /Darf nach Zeitplan laufen/ })
  assert.equal(await consent.isChecked(), false)
  await consent.check()
  const pairing = page.waitForRequest((r) => r.url().endsWith('/computer/code') && r.method() === 'POST')
  await dialog.getByRole('button', { name: 'Befehl anzeigen' }).click()
  const request = (await pairing).postDataJSON() as { allowScheduled?: boolean }
  assert.equal(request.allowScheduled, true)
  await dialog.getByText('probe connect ABCD').waitFor()
  const poll = page.waitForResponse(
    (r) => r.request().method() === 'GET' && r.url().endsWith('/organizations/' + org + '/computer'),
  )
  computer = {
    computerId: '0b0e7a53-3f0e-4c52-9f0e-111111111111',
    platform: 'windows',
    owner: { name: 'Rosa', me: true },
    program: 'claude',
    version: '2.1.0',
    signIn: { state: 'in', method: 'key' },
    models: [],
    until: null,
    unsuited: 0,
    lastSeenAt: Date.now(),
    state: 'ready',
  }
  assert.equal((await poll).status(), 200)
  await dialog.getByText('Dein Computer ist verbunden').waitFor()
  await dialog.getByRole('button', { name: 'Fertig' }).click()
  await next.click()
  await visible('Keine KI-Kosten bei Crawl Foundry. Dein Team nutzt die KI auf deinem eigenen Gerät.')
  await next.click()
  await main.locator('dl').getByText('Dein Computer', { exact: true }).waitFor()
  await screens('agents-setup-computer-ready')
  await click('Team speichern')
  await page.waitForURL(/\/actions$/)
  await visible('Noch keine Vorschläge')

  // A silent computer is named with its reason and the way out.
  computer = { ...computer, state: 'silent' }
  await page.goto(setup)
  await main.getByRole('alert').getByText('Dein Computer meldet sich nicht').waitFor()
  await screens('agents-setup-silent')

  // After a stop to protect the sign-in the way on is to sign in again.
  computer = { ...computer, state: 'blocked' }
  await page.reload()
  const stopped = main.getByRole('alert')
  await stopped.getByText('Ein Lauf wurde zum Schutz deiner Anmeldung gestoppt').waitFor()
  await stopped.getByRole('button', { name: 'Neu anmelden' }).waitFor()

  // A failed run says why and what to do, each reason in its own words.
  const reasons = ['signed_out', 'limit', 'outdated', 'blocked', 'preview', 'silent', 'error'].map(
    (reason) => 'device_' + reason,
  )
  await answer(page, '/workspaces/' + a + '/runs?**', () =>
    RunsView.parse({
      workspaceId: a,
      costs: false,
      week: [],
      runs: [undefined, ...reasons].map((reason) => ({
        runId: randomUUID(),
        agentId: randomUUID(),
        packageId: null,
        state: 'failed',
        runner: 'platform',
        provider: 'anthropic',
        model: 'auto',
        chosenBy: 'fallback',
        maximumCents: null,
        chargedCents: null,
        tokensIn: null,
        tokensOut: null,
        failure: reason ?? 'unknown_code',
        ...(reason && { reason }),
        createdAt: Date.now(),
        startedAt: null,
        finishedAt: Date.now(),
      })),
    }),
  )
  await page.goto(site.origin + '/#/action?site=' + a + '&action=laeufe')
  await main.getByText(/^Du bist bei .+ nicht mehr angemeldet$/).waitFor()
  const why = await main.locator('.ac-agent-runs .cell-label .sub').allTextContents()
  assert.equal(new Set(why).size, reasons.length + 1)
  await screens('action-runs-computer')
  p.clean()
})

await test('a new team reads the website first and plans after the company profile', async () => {
  await using p = await product()
  const { site, page, click, visible, accept, dialog, screens } = p
  const { a, org } = site.fixture
  const main = page.getByRole('main')
  const task = '5b1f6f0e-6f0a-4f5e-8f55-222222222222'
  const models = modelList(org)
  models.options.push({
    ...option('probe/speicher', 'Probe Speicher', 'strong', 9000),
    storage: { kind: 'kept', days: 30 },
  })
  await answer(page, '/organizations/' + org + '/agent-models', (method, body) => {
    if (method === 'PUT') models.selection = SetModelSelection.parse(body).selection
    return models
  })
  await answer(page, '/agents/readiness', () => readiness(org))
  const company = {
    workspaceId: a,
    canManage: true,
    stamp: null,
    accepted: null,
    outdated: [],
    profile: null as unknown,
    goal: null,
    proposal: null as unknown,
    rejectedAt: null,
    analysis: null as string | null,
  }
  await answer(page, '/workspaces/' + a + '/company', () => CompanyOverview.parse(company))
  await answer(page, '/workspaces/' + a + '/company/analysis', () => {
    company.analysis = task
    return { status: 'created', packageId: task }
  })
  let starts = 0
  await answer(page, '/tasks/' + task + '/start', (_, body) => {
    if (!(body as { quote?: true }).quote) starts++
    return { agentId: task, plannedAt: null, maximumCents: 40, availableCents: 2500 }
  })

  // A model that stores input is never picked on its own.
  await page.goto(site.origin + '/#/action?site=' + a + '&action=einrichtung')
  await main.getByText('Modelle selbst wählen', { exact: true }).click()
  await main.getByText(/Probe.*30 Tage gespeichert/).waitFor()
  await main.getByRole('checkbox', { name: 'Probe Speicher' }).check()
  await main.getByRole('button', { name: 'Weiter', exact: true }).click()
  await main.getByText(/brauchen ein festes Modell/).waitFor()
  await screens('agents-setup-storage')
  await main.locator('.ac-steps-bar').getByRole('button', { name: 'Bestätigen' }).click()
  await visible(
    'Dein Team liest garten.example nach dem ersten Site Audit selbst. Du kannst ihm schon etwas mitgeben.',
  )
  assert.ok(await main.getByRole('button', { name: 'Team starten' }).isDisabled())
  await main.locator('.ac-steps-bar').getByRole('button', { name: 'Team und Kosten' }).click()
  await main.getByLabel('Modell für alle Agenten').selectOption({ label: 'Probe Speicher' })
  assert.equal(await main.getByText(/brauchen ein festes Modell/).count(), 0)
  await main.getByRole('button', { name: 'Weiter', exact: true }).click()
  await screens('agents-setup-next')

  // The site audit gives the team something to read. The setup is kept meanwhile.
  await page.goto(site.origin + '/#/audit?site=' + a)
  await click('Beispiel prüfen')
  const accepted = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/audits'),
  )
  await accept('Prüfung starten')
  const { operationId } = Accepted.parse(await (await accepted).json())
  await using worker = {
    db: await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy }),
    [Symbol.asyncDispose]() {
      return this.db.close()
    },
  }
  await processAudit(worker.db, sampleSource, operationId, () => Date.now() - 60000)
  await page.goto(site.origin + '/#/action?site=' + a + '&action=einrichtung')
  await visible(
    'Dein Team liest garten.example nach dem Start selbst. Du kannst ihm schon etwas mitgeben.',
  )
  assert.equal(await main.getByText('nach dem ersten Site Audit').count(), 0)

  // Starting the team saves it and asks for the cost of the first reading.
  await click('Team starten')
  await dialog.getByText('Firmenprofil', { exact: true }).waitFor()
  await dialog.getByText(/0,40/).first().waitFor()
  await screens('agents-setup-reading')
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await page.waitForURL(/\/actions$/)
  assert.equal(starts, 0)
  assert.deepEqual(models.selection, {
    policy: 'chosen',
    models: ['probe/speicher'],
    stored: ['probe/speicher'],
  })
  await visible('Dein Stratege kennt deine Firma noch nicht')
  await screens('agents-plan-reading')

  // The waiting proposal is the one main action of the plan.
  company.analysis = null
  company.proposal = {
    id: task,
    packageId: task,
    createdAt: Date.now(),
    changedSince: false,
    body: {
      statements: [
        {
          field: 'offer',
          text: 'Pflegt Gärten',
          sources: [{ source: 'site_pages', ref: 'https://garten.example/', quote: 'Pflegt Gärten' }],
        },
      ],
      questions: [],
    },
  }
  await page.reload()
  await main.getByRole('button', { name: 'Firmenprofil prüfen' }).waitFor()
  assert.equal(await main.locator('.button.primary, button.primary').count(), 1)
  await screens('agents-plan-profile')
  await click('Firmenprofil prüfen')
  await page.waitForURL(/\/knowledge\/proposal$/)
  const pane = main.getByRole('region', { name: 'Vorschlag der Agenten' })
  await answer(page, '/workspaces/' + a + '/company/decision', () => {
    company.proposal = null
    company.profile = { id: task, version: 0, updatedAt: Date.now() }
    return { status: 'accepted', profileVersion: 0 }
  })
  await pane.getByLabel('Marke').fill('Garten')
  await pane.getByLabel('Zielgruppe').fill('Menschen mit Garten')
  await pane.getByRole('button', { name: 'Übernehmen' }).click()
  await visible('Das Firmenprofil gilt ab jetzt.')
  await pane.waitFor({ state: 'detached' })
  await page.waitForURL(/\/knowledge$/)
  await page.goto(site.origin + '/#/action?site=' + a)
  await main.locator('.ac-center').waitFor()
  assert.equal(await main.getByRole('button', { name: 'Firmenprofil prüfen' }).count(), 0)
  p.clean()
})
