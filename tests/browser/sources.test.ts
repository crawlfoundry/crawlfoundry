import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import type { Locator } from 'playwright'
import { Attach, SourceState } from '@crawlfoundry/contracts/sources'
import { analyticsFixture } from '../tracking.ts'
import { verifyLayout, windowFits } from './checks.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

const connect = { domain: 'garten.example', origin: 'https://metrics.example', location: 'Helsinki' }

async function announce(connectionString: string, workspaceId: string) {
  const change = new Client({ connectionString })
  await change.connect()
  try {
    await change.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [workspaceId])
    await change.query("SELECT pg_notify('cf_changes','')")
  } finally {
    await change.end()
  }
}

async function consentExamples(dialog: Locator) {
  const consent = await dialog.locator('code').allTextContents()
  assert.equal(consent.length, 3)
  for (const [index, flag] of ['true', 'false'].entries())
    assert.equal(
      consent[index + 1],
      'window.crawlFoundryConsent = ' +
        flag +
        "\nwindow.dispatchEvent(new CustomEvent('crawl-foundry-consent', { detail: " +
        flag +
        ' }))',
    )
  for (const name of ['Code für Zustimmung kopieren', 'Code für Widerruf kopieren'])
    await dialog.getByRole('button', { name, exact: true }).waitFor()
  await dialog.getByText(/pageshow/).waitFor()
}

await test('Connect alone offers visitor measurement and sends the displayed terms once', async () => {
  await using p = await product()
  const { page, site, visible, click, accept, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  const headers = { 'X-Crawl-Release': release ?? '' }
  const workspaceId = site.fixture.a
  const id = randomUUID()
  const websiteId = randomUUID()
  const sent: Attach[] = []
  const reply = Promise.withResolvers<void>()
  const base = '**/workspaces/' + workspaceId + '/sources/'
  let state = SourceState.parse({
    workspaceId,
    feature: 'monitoring',
    providers: [],
    canManage: true,
    canRefresh: false,
    source: null,
    install: null,
    connect,
  })
  await page.route(base + 'monitoring', (route) => route.fulfill({ headers, json: state }))
  await page.route(base + 'connect', async (route) => {
    sent.push(Attach.parse(route.request().postDataJSON()))
    state = SourceState.parse({
      ...state,
      canRefresh: true,
      source: {
        id,
        label: connect.domain,
        provider: 'tracking',
        target: 'connect',
        createdAt: Date.now(),
        attemptedAt: Date.now(),
        fetchedAt: null,
        receivedAt: null,
        restored: false,
        loading: false,
        failure: null,
        snapshot: null,
      },
      install: {
        url: connect.origin + '/api/website-analytics/script',
        websiteId,
        proof: 'a'.repeat(64),
        local: false,
      },
    })
    // The change can reach another query before the command answers.
    await announce(site.urls.migrate, workspaceId)
    await reply.promise
    await route.fulfill({ headers, json: { ok: true, state } })
  })
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + workspaceId)
  await click('Monitoring einrichten')
  const guide = guided(page, 'connect-besucher')
  await guide.title('Wer zählt deine Besucher?')
  const option = guide.window.getByRole('radio', { name: /Über Connect messen/ })
  assert.ok(await option.isChecked())
  assert.equal(await guide.window.getByRole('radio').count(), 1)
  await guide.window.getByText(/Scrolltiefe von garten\.example/).waitFor()
  await guide.window.getByText(/IP-Adresse und Browserdaten/).waitFor()
  await guide.window.getByText('Speicherort Helsinki · https://metrics.example').waitFor()
  await guide.looks('angebot')
  await page.setViewportSize({ width: 375, height: 812 })
  await windowFits(page, 'connect-375')
  assert.equal(sent.length, 0)
  await guide.window.getByRole('button', { name: 'Bestätigen' }).press('Enter')
  try {
    await guide.title('Es fehlt noch der erste Besuch')
  } finally {
    reply.resolve()
  }
  await visible('Skript kopieren')
  assert.deepEqual(
    sent.map((request) => request.input),
    [{ provider: 'tracking', connect }],
  )
  const snippet = await dialog.locator('code').first().innerText()
  assert.ok(snippet.includes('data-website-id="' + websiteId + '"'))
  assert.ok(snippet.includes('src="' + connect.origin + '/api/website-analytics/script"'))
  assert.ok(!snippet.includes(id))
  await consentExamples(dialog)
  await verifyLayout(page, 'connect-skript-375')
  await page.setViewportSize({ width: 1440, height: 940 })
  await accept('Fertig')
  // Reopen the stored connection with a fresh query and no guide state.
  await dialog.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByRole('button', { name: /^Verbindung · Crawl Foundry Tracking/ }).click()
  await dialog.getByText('Speicherort Helsinki · https://metrics.example').waitFor()
  await dialog.getByText(/50\.000/).waitFor()
  await accept('Verwalten')
  await guide.title('Es fehlt noch der erste Besuch')
  assert.equal(await guide.window.getByRole('radio').count(), 0)
  assert.equal(sent.length, 1)
  p.clean()
})

await test('Connect recovers an interrupted start, checks a visit and retires a revoked source', async () => {
  await using p = await product()
  const { page, site, visible, click, accept, dialog } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  const headers = { 'X-Crawl-Release': release ?? '' }
  const workspaceId = site.fixture.a
  const base = '**/workspaces/' + workspaceId + '/sources/'
  const id = randomUUID()
  const websiteId = randomUUID()
  let now = Date.now()
  await page.clock.install({ time: now })
  const advance = async () => {
    now += 31000
    await page.clock.fastForward(31000)
    // fastForward can fire only one timer. Let the newly mounted countdown
    // finish a complete tick, including after the retry replaced the dialog.
    await page.clock.runFor(1100)
  }
  const empty = SourceState.parse({
    workspaceId,
    feature: 'monitoring',
    providers: [],
    canManage: true,
    canRefresh: false,
    source: null,
    install: null,
    connect,
  })
  let state = empty
  let starts = 0
  const checks: unknown[] = []
  const removals: unknown[] = []
  await page.route(base + 'monitoring', (route) => route.fulfill({ headers, json: state }))
  await page.route(base + 'connect', (route) => {
    starts++
    state = SourceState.parse({
      ...empty,
      canRefresh: true,
      source: {
        id,
        label: connect.domain,
        provider: 'tracking',
        target: 'connect',
        createdAt: now,
        attemptedAt: now,
        fetchedAt: null,
        receivedAt: null,
        restored: false,
        loading: false,
        failure: 'unavailable',
        snapshot: null,
      },
    })
    return route.fulfill({ headers, json: { ok: true, state } })
  })
  await page.route(base + 'refresh', (route) => {
    checks.push(route.request().postDataJSON())
    state = SourceState.parse({
      ...state,
      source: {
        ...state.source,
        attemptedAt: now,
        receivedAt: checks.length === 3 ? state.source?.receivedAt : state.install ? now : null,
        failure: checks.length === 3 ? 'unavailable' : null,
      },
      install: {
        url: connect.origin + '/api/website-analytics/script',
        websiteId,
        proof: 'a'.repeat(64),
        local: false,
      },
    })
    return route.fulfill({ headers, json: state })
  })
  await page.route(base + 'behavior', (route) =>
    route.fulfill({ headers, json: { pages: [], events: [] } }),
  )
  await page.route(base + 'disconnect', (route) => {
    removals.push(route.request().postDataJSON())
    state = { ...empty, connect: undefined }
    return route.fulfill({ headers, json: state })
  })
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + workspaceId)
  await click('Sprache wechseln · EN')
  await page.setViewportSize({ width: 375, height: 812 })
  await click('Set up monitoring')
  const guide = guided(page, 'connect-retry')
  await guide.press('Confirm')
  await guide.title('Connect could not start measurement')
  assert.ok(await guide.window.getByRole('button', { name: /Refresh in \d+ s/ }).isDisabled())
  await windowFits(page, 'connect-retry-375')
  await advance()
  await guide.press('Try again')
  await visible('Copy script')
  assert.equal(starts, 1)
  assert.equal(checks.length, 1)
  assert.ok(await dialog.getByRole('button', { name: /Check in \d+ s/ }).isDisabled())
  await advance()
  await accept('Check installation')
  await dialog.getByText('Page view received', { exact: true }).waitFor()
  const expected = { feature: 'monitoring', id, automatic: false }
  assert.deepEqual(checks, [expected, expected])
  await advance()
  await accept('Check installation')
  await dialog.getByText('The service is unreachable. Please try again later.').waitFor()
  await dialog.getByText(/Latest script signal/).waitFor()
  assert.equal(await dialog.getByText('Page view received', { exact: true }).count(), 0)
  await advance()
  await accept('Check installation')
  await dialog.getByText('Page view received', { exact: true }).waitFor()
  assert.deepEqual(checks, [expected, expected, expected, expected])
  await accept('View visitors')
  // The fake HTTP command wrote no server revision. Reopen its reported state.
  await page.reload()
  await page.getByRole('button', { name: /^Connection · Crawl Foundry Tracking/ }).click()
  await accept('Manage')
  await guide.press('Show the code')
  await visible('Copy script')
  state = SourceState.parse({
    ...state,
    connect: undefined,
    canRefresh: false,
    install: null,
    source: { ...state.source, failure: 'access' },
  })
  // The link was removed in another tab. The open dialog must drop the code
  // when the installation announces that this site's access changed.
  await announce(site.urls.migrate, workspaceId)
  await guide.title('Connect is not sending new data')
  assert.equal(await dialog.locator('code').count(), 0)
  await guide.window.getByText(/This deletes its local history/).waitFor()
  assert.equal(await guide.window.getByRole('button', { name: 'Show the code' }).count(), 0)
  await guide.press('Disconnect')
  await dialog.getByText(/measurement may continue until the next successful contact/).waitFor()
  await accept('Disconnect source')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(removals, [{ feature: 'monitoring', id }])
  p.clean()
})

await test('other options keep existing Umami and local tracking separate from Connect', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers)
  const { page, site, click, visible } = p
  const sent: Attach[] = []
  await page.route('**/sources/monitoring', async (route) => {
    const response = await route.fetch()
    const state = SourceState.parse(await response.json())
    await route.fulfill({ response, json: state.source ? state : { ...state, connect } })
  })
  page.on('request', (request) => {
    if (request.url().endsWith('/sources/connect')) sent.push(Attach.parse(request.postDataJSON()))
  })
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
  await click('Sprache wechseln · EN')
  await click('Set up monitoring')
  const guide = guided(page, 'connect-besucher')
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  const headers = { 'X-Crawl-Release': release ?? '' }
  await page.route(
    '**/sources/connect',
    (route) => route.fulfill({ headers, json: { ok: false, issue: 'setup' } }),
    { times: 2 },
  )
  await guide.press('Confirm')
  await guide.says('This installation is not configured for this connection.')
  await guide.press('Other options')
  await guide.window.getByRole('radio', { name: /Umami/ }).check({ force: true })
  await guide.press('Back')
  assert.ok(await guide.window.getByRole('radio', { name: /Measure with Connect/ }).isChecked())
  await guide.press('Confirm')
  await guide.says('This installation is not configured for this connection.')
  assert.deepEqual(sent[0], sent[1])
  await guide.press('Other options')
  await guide.window.getByRole('radio', { name: /Crawl Foundry Tracking/ }).check({ force: true })
  assert.equal(sent.length, 2)
  await guide.press('Next')
  await visible('Copy script')
  assert.notEqual(sent[2]?.request, sent[0]?.request)
  assert.deepEqual(
    sent.map((request) => request.input),
    [{ provider: 'tracking', connect }, { provider: 'tracking', connect }, { provider: 'tracking' }],
  )
  await visible('Local testing only')
  p.clean()
})

await test('only the assigned Umami site can be connected without entering credentials', async () => {
  const { providers, remote, calls } = analyticsFixture()
  await using p = await product({ ...providers, external: false }, undefined, undefined, {
    linkedSite: remote,
  })
  const { page, site, visible, click } = p
  const open = async (id: string) => {
    await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + id)
    await visible('Noch keine Besucherdaten')
    await click('Monitoring einrichten')
  }
  await open(site.fixture.a)
  const choice = guided(page, 'besucher')
  await choice.window.getByRole('radio', { name: /Umami/ }).check({ force: true })
  await choice.next()
  const umami = guided(page, 'umami')
  await umami.title('Vorhandene Website verbinden')
  assert.equal(await umami.window.getByRole('radio').count(), 1)
  assert.ok(await umami.window.getByRole('radio', { name: /Vom Betreiber eingerichtet/ }).isChecked())
  await umami.looks('verknuepft')
  await umami.press('Verbinden')
  await umami.title('Umami ist verbunden')
  await umami.press('Zahlen ansehen')
  await visible('Letzte Besuche')
  assert.ok(calls.includes('websites/' + remote + '/stats'))
  assert.ok(!calls.includes('websites'))
  await open(site.fixture.b)
  await choice.title('Wer zählt deine Besucher?')
  assert.equal(await choice.window.getByRole('radio', { name: /Umami/ }).count(), 0)
  p.clean()
})

await test('monitoring connects a managed site, checks its tag, disconnects, and selects a private Umami', async () => {
  const { providers, calls } = analyticsFixture()
  await using p = await product(providers)
  const { page, site, visible, screens, click, accept, dialog } = p
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
  await visible('Noch keine Besucherdaten')
  await click('Monitoring einrichten')
  const choice = guided(page, 'besucher')
  await choice.title('Wer zählt deine Besucher?')
  await choice.looks('auswahl')
  await choice.next()
  await visible('Skript kopieren')
  assert.match(await dialog.locator('code').first().innerText(), /data-cf-host="garten.example"/)
  await consentExamples(dialog)
  await screens('tracking-snippet')
  await accept('Installation prüfen')
  await dialog.getByText('Noch kein Seitenaufruf empfangen').waitFor()
  await accept('Fertig')
  await visible('Letzte Besuche')
  assert.equal(await page.getByText('Noch keine Besucherdaten').count(), 0)
  await visible('1,32 s')
  const measures = page.locator('.monitor-metrics')
  assert.deepEqual(
    (await measures.locator('.figure').allInnerTexts()).map((v) => v.replace(/\s/g, '')),
    ['1', '6', '50%', '1:15'],
  )
  const blocks = await page
    .locator('.monitor-metrics,.monitor-plot,.mv-table,.mv-grid,.vv-summary,.visitor-controls')
    .evaluateAll((nodes: Element[]) => nodes.map((node) => node.className))
  // Figures, the chart, pages, the share cards, then loading times. No bar at the end.
  assert.match(blocks[0] ?? '', /monitor-metrics/)
  assert.match(blocks[1] ?? '', /monitor-plot/)
  assert.match(blocks[2] ?? '', /mv-table/)
  assert.match(blocks[3] ?? '', /mv-grid/)
  assert.match(blocks.at(-1) ?? '', /vv-summary/)
  assert.equal(await page.getByRole('main').locator('details').count(), 0)
  const connection = (name: string) =>
    page.getByRole('button', { name: new RegExp('^Verbindung · ' + name) })
  await screens('visitors-connected')
  const before = calls.length
  await connection('Crawl Foundry Tracking').click()
  await dialog.getByText('Täglich · 00:30 UTC').waitFor()
  await dialog.getByText('Ausgeschaltet', { exact: true }).waitFor()
  await screens('visitors-daily-off')
  await accept('Tagesabruf aktivieren')
  await dialog.getByText('Nächster Termin').waitFor()
  await dialog.getByText('Noch kein Tagesabruf').waitFor()
  await screens('visitors-daily-on')
  await page.keyboard.press('Escape')
  await page.reload()
  await connection('Crawl Foundry Tracking').click()
  await dialog.getByText('Eingeschaltet', { exact: true }).waitFor()
  await accept('Tagesabruf anhalten')
  await dialog.getByText('Ausgeschaltet', { exact: true }).waitFor()
  assert.equal(calls.length, before)
  await accept('Verwalten')
  await choice.title('Es fehlt noch der erste Besuch')
  await choice.looks('wartet')
  await choice.press('Trennen')
  await dialog.last().getByRole('button', { name: 'Verbindung trennen', exact: true }).click()
  await visible('Noch keine Besucherdaten')
  await click('Monitoring einrichten')
  await choice.window.getByRole('radio', { name: /Umami/ }).check({ force: true })
  await choice.next()
  const umami = guided(page, 'umami')
  await umami.title('Wo läuft Umami?')
  await umami.window.getByRole('radio', { name: /Auf eigenem Server/ }).check({ force: true })
  await umami.field('address').fill('metrics.example')
  await umami.next()
  await umami.title('Zugang zu Umami einfügen')
  await umami.field('user').fill('manager')
  await umami.field('password').fill('synthetic')
  await umami.says('Die Zahlen kommen an.')
  await umami.next()
  await umami.title('Umami ist verbunden')
  await umami.press('Zahlen ansehen')
  await visible('Letzte Besuche')
  await connection('Umami').waitFor()
  assert.equal(await page.getByText('Snippet anzeigen').count(), 0)
  await page.clock.install()
  await page.reload()
  await connection('Umami').waitFor()
  const live = page.waitForResponse((response) => response.url().endsWith('/sources/live'), {
    timeout: 10000,
  })
  await page.clock.fastForward(31000)
  assert.equal((await live).status(), 200)
  await page.getByText(/^Live · /).waitFor()
  await visible('Besucher heute')
  await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.b)
  await visible('Noch keine Besucherdaten')
  p.clean()
})
