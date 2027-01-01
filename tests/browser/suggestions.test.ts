// The guided review of suggestions: one after the other, each with its measurement, its steps
// and its evidence, and every decision is taken back right where it was made.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { errorRules, problemBody, type ErrorCode } from '@crawlfoundry/contracts/errors'
import {
  ReviewArchive,
  ReviewCard,
  ReviewChoice,
  ReviewCount,
  ReviewList,
  ReviewResult,
  type ReviewEntry,
} from '@crawlfoundry/contracts/task-work'
import { createDataWork, suggestionArchive } from '@crawlfoundry/core'
import { createTask } from '@crawlfoundry/core/task-work'
import { Client } from 'pg'
import { featureClient } from '../features.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'

const day = 86_400_000
const now = Date.now()
const site = 'https://garten.example'
const weeks = (values: number[]) =>
  values.map((clicks, i) => ({
    week: new Date(now - (values.length - i) * 7 * day).toISOString().slice(0, 10),
    clicks,
  }))
const proof = (source: string, fact: object, age = 2) => ({ source, checkedAt: now - age * day, fact })
const long =
  '/ratgeber/garten/hochbeete/' + 'sehr-langer-seitenname-ohne-ende-'.repeat(5) + 'fuer-anfaenger/'
const ref = (digit: string) => digit.repeat(64)
const refs = { recover: ref('a'), improve: ref('b'), fix: ref('c'), redirect: ref('d') }
const loss = {
  code: 'reviewLoss',
  clicks: 34,
  before: 112,
  from: '2026-03-01',
  to: '2026-03-28',
  previousFrom: '2026-02-01',
  previousTo: '2026-02-28',
}
const cards = {
  recover: {
    ...{ ref: refs.recover, action: 'recover', pages: [site + '/rosen/'] },
    statement: loss,
    steps: [{ code: 'reviewCover', term: 'rosen schneiden' }, { code: 'reviewRecheck' }],
    ...{ benefit: 'high', reason: { code: 'reviewRecoverWhy' } },
    evidence: [
      proof('search', loss),
      proof('rankings', { code: 'reviewPosition', term: 'rosen schneiden', position: 9 }),
    ],
    chart: { pageWeeks: weeks([31, 29, 28, 24, 13, 9, 7, 5]) },
  },
  improve: {
    ...{ ref: refs.improve, action: 'improve', pages: [site + long, site + '/beete/'] },
    statement: {
      code: 'reviewPosition',
      term: 'hochbeet selber bauen mit wenig geld und ohne bohrmaschine im kleinen garten',
      position: 12,
    },
    steps: [{ code: 'reviewCover', term: 'hochbeet selber bauen' }, { code: 'reviewRecheck' }],
    ...{ benefit: 'medium', reason: { code: 'reviewImproveWhy' } },
    evidence: [
      proof('search', { code: 'reviewPosition', term: 'hochbeet selber bauen', position: 12 }),
      proof('competition', { code: 'reviewGap', term: 'hochbeet selber bauen', volume: 5400 }, 9),
      proof('backlinks', { code: 'reviewStrength', own: 12, average: 31.4 }, 20),
    ],
  },
  fix: {
    ...{ ref: refs.fix, action: 'fix', pages: [site + '/'] },
    statement: { code: 'reviewIssue', rule: 'title_missing', pages: 1 },
    steps: [{ code: 'reviewFix', rule: 'title_missing' }, { code: 'reviewRecheck' }],
    ...{ benefit: 'high', reason: { code: 'reviewFixWhy' } },
    evidence: [proof('crawl', { code: 'reviewIssue', rule: 'title_missing', pages: 1 })],
  },
  redirect: {
    ...{ ref: refs.redirect, action: 'redirect', pages: [site + '/alt/'] },
    statement: { code: 'reviewBroken', links: 7, status: 404 },
    steps: [{ code: 'reviewForward' }],
    ...{ benefit: 'low', reason: { code: 'reviewRedirectWhy' } },
    evidence: [proof('backlinks', { code: 'reviewBroken', links: 7, status: 404 })],
    chart: {
      websites: [
        { domain: 'gartenwelt.example', links: 5 },
        { domain: 'rosenhof.example', links: 1 },
      ],
    },
  },
}
const sources = (on: Partial<Record<string, number>>) =>
  ['crawl', 'search', 'rankings', 'competition', 'backlinks', 'content'].map((source) => ({
    source,
    connected: on[source] !== undefined,
    quantity: on[source] ?? 0,
    checkedAt: on[source] === undefined ? null : now - 3 * day,
  }))
const all = sources({ crawl: 128, search: 41, rankings: 25, competition: 3, backlinks: 1, content: 1 })
const held = [
  { reason: 'small_sample', count: 9 },
  { reason: 'unverified', count: 4 },
  { reason: 'stale', count: 1 },
]
type Answer = { status: number; json: unknown }

// The real product. Only the review is played, with the same answers as the server.
async function setUp(items: object[] = Object.values(cards), list: object = { sources: all, held: [] }) {
  const p = await product(undefined, undefined, undefined, { open: false })
  const { page } = p
  const pg = new Client({ connectionString: p.site.urls.migrate })
  await pg.connect()
  const state = {
    items: items.map((item) => ReviewCard.parse(item)),
    archive: [] as ReviewEntry[],
    sent: [] as ReviewChoice[],
    // Answers the next decision instead of the server.
    next: undefined as ((choice: ReviewChoice) => Answer) | undefined,
    fails: false,
  }
  const review = () => ReviewList.parse({ ...list, items: state.items })
  function decide(choice: ReviewChoice): Answer {
    if (choice.kind === 'undo') {
      const entry = state.archive.find(({ decisionId }) => decisionId === choice.decisionId)
      assert.ok(entry?.ref)
      state.archive = state.archive.filter((row) => row !== entry)
      const card = Object.values(cards).find(({ ref }) => ref === entry.ref)
      if (!state.items.some(({ ref }) => ref === entry.ref)) state.items.push(ReviewCard.parse(card))
      return { status: 200, json: ReviewResult.parse({ status: 'undone', items: [] }) }
    }
    const ref = choice.kind === 'plan' ? choice.refs[0]! : choice.ref
    const card = state.items.find((item) => item.ref === ref)
    const entry = ReviewArchive.shape.items.element.parse({
      ...{ ref, decisionId: randomUUID(), at: Date.now(), action: card?.action },
      reason: choice.kind === 'plan' ? 'planned' : choice.reason,
      ...(ref === refs.improve && { subject: { path: long, term: 'hochbeet selber bauen' } }),
      ...(choice.kind === 'reject' && choice.reason === 'later' && { until: now + 28 * day }),
      ...(choice.kind === 'plan' && { packageId: randomUUID(), number: 7 }),
    })
    state.items = state.items.filter((item) => item.ref !== ref)
    state.archive = [entry, ...state.archive]
    return { status: 200, json: ReviewResult.parse({ status: 'saved', items: [entry] }) }
  }
  await page.route(/\/workspaces\/[^/]+\/suggestions(\/|\?|$)/, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.split('/suggestions')[1]
    let answer: Answer = { status: 200, json: null }
    if (path === '/decision') {
      const choice = ReviewChoice.parse(request.postDataJSON())
      state.sent.push(choice)
      const { next } = state
      state.next = undefined
      answer = (next ?? decide)(choice)
      // Every decision is a new state of the website, so the lists are read again.
      if (answer.status === 200)
        await pg.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [p.site.fixture.a])
    } else if (path === '/count')
      answer.json = ReviewCount.parse({ count: state.items.length, asOf: now })
    else if (path === '/archive') {
      const offset = Number(url.searchParams.get('offset'))
      // What is planned stands in the plan, not among the filed away.
      const filed = state.archive.filter(({ reason }) => reason !== 'planned')
      answer.json = ReviewArchive.parse({ items: filed.slice(offset, offset + 6), total: filed.length })
    } else answer = state.fails ? refused('unavailable') : { status: 200, json: review() }
    await route.fulfill({
      response: await route.fetch({
        url: p.site.origin + '/api/v1/dashboard',
        method: 'GET',
        postData: '',
      }),
      contentType: answer.status === 200 ? 'application/json' : 'application/problem+json',
      ...answer,
    })
  })
  const pane = page.locator('.sg-panes > .sg-pane:not([inert])')
  return {
    ...p,
    state,
    pane,
    heading: pane.locator('h2'),
    button: (name: string | RegExp) => pane.getByRole('button', { name }),
    tab: (name: string | RegExp) => page.locator('.sg-list').getByRole('tab', { name }),
    open: () => page.goto(p.site.origin + '/#/action?site=' + p.site.fixture.a + '&action=vorschlaege'),
    async [Symbol.asyncDispose]() {
      // Nothing asks any more when the server stops.
      await page.goto('about:blank')
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await pg.end()
      await p[Symbol.asyncDispose]()
    },
  }
}
const refused = (code: ErrorCode): Answer => ({
  status: errorRules[code].status,
  json: problemBody(code, randomUUID()),
})

const sizes = [
  [1440, 900],
  [1024, 768],
  [768, 1024],
  [375, 812],
] as const
// Nothing is wider than the window, in every size and both colors. The pictures are for people.
async function looks(page: Page, name: string) {
  for (const [width, height] of sizes)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height })
      await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
      await page.evaluate(() => scrollTo(0, 0))
      const over = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      assert.ok(over <= 0, `${name} at ${width}: ${over} px too wide`)
      const wide = await page
        .locator('.sg-pane:not([inert]), .ac-needed')
        .evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).length)
      assert.equal(wide, 0, `${name} leaves its frame at ${width}`)
      await page.screenshot({
        path: `.agent-work/staging/browser/vorschlaege-${name}-${width}-${theme}.png`,
        fullPage: width === 375,
      })
    }
  await page.setViewportSize({ width: 1440, height: 900 })
}

await test('one suggestion after the other is planned, declined with one reason and taken back', async () => {
  await using p = await setUp()
  const { page, state, heading, button, tab, pane } = p
  await p.open()
  await heading.getByText('Du bekommst 34 Klicks statt 112.').waitFor()
  await pane
    .locator('.sg-proofs')
    .getByText(/2026 .*34 Klicks.*2026 .*112 Klicks/)
    .waitFor()
  // The tab says how many are open and lies beside the plan.
  const tabs = page.locator('.page-head, .page-bar').getByRole('link', { name: /^Vorschläge/ })
  assert.match(await tabs.first().innerText(), /4/)
  assert.equal(await page.getByText('Aus Daten einplanen').count(), 0)
  await looks(page, 'klicks')
  await tab(/^Seite verbessern/).click()
  await looks(page, 'lang')
  await tab(/^Seitentitel/).click()
  await looks(page, 'fehler')
  await tab(/^Adresse weiterleiten/).click()
  await looks(page, 'links')
  await tab(/^Klicks zurückholen/).click()

  // Planned: the next one is shown, and its heading has the focus.
  const places = async () => (await button('Übernehmen').boundingBox())!
  const before = await places()
  await button('Übernehmen').click()
  await heading.getByText(/^Für „hochbeet selber bauen/).waitFor()
  assert.equal(await heading.evaluate((node) => node === document.activeElement), true)
  assert.deepEqual(state.sent, [{ kind: 'plan', refs: [refs.recover] }])
  await tab('Klicks zurückholen, Steht im Plan').waitFor()
  await page.waitForFunction(() => !document.querySelector('.sg-foot .btn:disabled'))
  // The button stays under the pointer.
  const after = await places()
  assert.deepEqual([after.x, after.y], [before.x, before.y])

  // Each reason says what follows from it, and only one click sends it.
  await button('Ablehnen').click()
  await button(/^Passt nicht/).waitFor()
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('data-reason')),
    'not_relevant',
  )
  await pane.getByText('Dieses Thema schlagen wir nicht mehr vor.').waitFor()
  await pane.getByText('Kommt nur mit neuen Messwerten wieder.').waitFor()
  await pane.getByText('Kommt in vier Wochen wieder, wenn es dann noch stimmt.').waitFor()
  await looks(page, 'gruende')
  await page.keyboard.press('Escape')
  await button('Ablehnen').waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Ablehnen')
  await button('Ablehnen').click()
  await button(/^Passt nicht/).click()
  await heading.getByText('Seitentitel fehlt').waitFor()
  await button('Ablehnen').click()
  await button(/^Stimmt nicht/).click()
  await heading.getByText('7 Links führen ins Leere (404).').waitFor()
  await button('Ablehnen').click()
  await button(/^Später/).click()
  assert.deepEqual(state.sent.slice(1), [
    { kind: 'reject', ref: refs.improve, reason: 'not_relevant' },
    { kind: 'reject', ref: refs.fix, reason: 'wrong_finding' },
    { kind: 'reject', ref: refs.redirect, reason: 'later' },
  ])
  // After the last one it says what came of it. Without an open one the tab has no number.
  await heading.getByText('Eine neue Aufgabe steht im Plan').waitFor()
  await button('Plan öffnen').waitFor()
  await tabs.filter({ hasNotText: /\d/ }).first().waitFor()
  await looks(page, 'fertig')

  // The decision stands at its suggestion and is taken back there.
  await tab('Adresse weiterleiten, Abgelehnt').click()
  await pane.getByText('Abgelehnt: Später').waitFor()
  await pane.getByText(/^Kommt am .+ wieder/).waitFor()
  await looks(page, 'entschieden')
  await button('Rückgängig').click()
  await button('Übernehmen').waitFor()
  assert.equal(state.sent.at(-1)?.kind, 'undo')

  // The filed away ones say why and since when, and come back as well.
  await tab(/^Abgelegt/).click()
  await heading.getByText('Das haben wir weggelegt').waitFor()
  await pane.locator('.sg-archive > li').nth(1).waitFor()
  await pane
    .getByText('Dieses Thema schlagen wir nicht mehr vor.')
    .or(pane.getByText(/passt nicht/))
    .first()
    .waitFor()
  const subject = pane.locator('.sg-archive small[title]')
  assert.equal(await subject.getAttribute('title'), 'hochbeet selber bauen · ' + long)
  assert.ok(await subject.evaluate((node) => node.scrollWidth > node.clientWidth))
  await looks(page, 'ablage')
  await button('Zurückholen: Fehler beheben').click()
  await page.waitForFunction(() => document.querySelectorAll('.sg-archive > li').length === 1)
  await tab(/^Seitentitel fehlt, \//).click()
  await button('Übernehmen').waitFor()
  p.clean()
})

await test('a shared audit repair shows five pages and the remaining count', async () => {
  const statement = { code: 'reviewIssue', rule: 'viewport_missing', pages: 250 }
  const pages = ['/', '/garten/', '/kontakt/', '/pflege/', '/rosen/']
  await using p = await setUp([
    {
      ...cards.fix,
      pages,
      statement,
      evidence: [proof('crawl', statement)],
      steps: [{ code: 'reviewFix', rule: statement.rule }, { code: 'reviewRecheck' }],
    },
  ])
  await p.open()
  await p.heading.getByText('Viewport fehlt auf 250 Seiten').waitFor()
  assert.deepEqual(await p.pane.locator('.sg-proofs bdi').allTextContents(), pages)
  await p.pane.getByText('und 245 weitere').waitFor()
  await p.pane.getByText(/eine Aufgabe für alle Seiten/).waitFor()
  await p.button('Übernehmen').click()
  await p.heading.getByText('Eine neue Aufgabe steht im Plan').waitFor()
  assert.deepEqual(p.state.sent, [{ kind: 'plan', refs: [refs.fix] }])
  p.clean()
})

await test('the keyboard reaches every suggestion and a reader hears what happened', async () => {
  await using p = await setUp()
  const { page, heading, button } = p
  await p.open()
  await heading.waitFor()
  const first = page.locator('.sg-list [role=tab]').first()
  await first.focus()
  await page.keyboard.press('ArrowDown')
  await heading.getByText(/^Für „hochbeet/).waitFor()
  await page.keyboard.press('End')
  await heading.getByText('Das haben wir weggelegt').waitFor()
  await page.keyboard.press('Home')
  await heading.getByText(/^Du bekommst/).waitFor()
  // One stop in the list, then the suggestion itself.
  assert.equal(await page.locator('.sg-list [role=tab][tabindex="0"]').count(), 1)
  await button('Ablehnen').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await heading.getByText(/^Für „hochbeet/).waitFor()
  await page
    .locator('.sg-review [role=status]')
    .getByText('Abgelehnt: Stimmt nicht. Weiter mit: Seite verbessern')
    .waitFor()
  p.clean()
})

await test('somebody else, changed data and a full plan are said where it was pressed', async () => {
  await using p = await setUp()
  const { page, state, heading, button, pane, tab } = p
  await p.open()
  await heading.getByText(/^Du bekommst/).waitFor()
  // The data changed between reading and pressing. Nothing is decided and the same press works.
  state.next = () => refused('conflict')
  await button('Übernehmen').click()
  await pane.getByText('Gerade haben sich Daten geändert. Versuche es noch einmal.').waitFor()
  await looks(page, 'veraltet')
  // The plan is full.
  state.next = () => refused('limit_reached')
  await button('Übernehmen').click()
  await pane.locator('.sg-problem').getByText(/200/).waitFor()
  await pane.locator('.sg-problem').getByRole('button', { name: 'Plan öffnen' }).waitFor()
  await looks(page, 'grenze')
  // Two people at the same time: the first decision counts, and the second reads which.
  state.next = ({ kind }) => {
    assert.equal(kind, 'plan')
    const entry = { ref: refs.recover, decisionId: randomUUID(), reason: 'later', at: now }
    state.items = state.items.filter(({ ref }) => ref !== refs.recover)
    return { status: 200, json: ReviewResult.parse({ status: 'current', items: [entry] }) }
  }
  await button('Übernehmen').click()
  await pane.getByText('Jemand war schneller').waitFor()
  await pane.getByText('Der Vorschlag ist schon abgelehnt: Später.').waitFor()
  assert.equal(await button('Übernehmen').count(), 0)
  await looks(page, 'schneller')
  // The next open one is one press away.
  await button('Weiter').click()
  await heading.getByText(/^Für „hochbeet/).waitFor()
  // The one that is being read was settled elsewhere. It stays and says so.
  await tab(/^Seite verbessern/).click()
  state.items = state.items.filter(({ ref }) => ref !== refs.improve)
  await tab(/^Seitentitel/).click()
  await button('Übernehmen').click()
  await heading.getByText('7 Links führen ins Leere (404).').waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.sg-list [role=tab]').length === 4)
  // Somebody already works on the planned task, so it stays there.
  await tab('Seitentitel fehlt, Steht im Plan').click()
  state.next = () => ({ status: 200, json: ReviewResult.parse({ status: 'worked', items: [] }) })
  await button('Rückgängig').click()
  await pane.getByText('Daran wird schon gearbeitet. Die Aufgabe bleibt im Plan.').waitFor()
  assert.equal(await button('Rückgängig').count(), 0)
  p.clean()
})

await test('without anything to do it says what was checked, and never fills the page', async () => {
  {
    await using p = await setUp([], {
      sources: sources({ crawl: 128, rankings: 25, competition: 3 }),
      held,
    })
    const { page, heading, pane } = p
    await p.open()
    await heading.getByText('Gerade nichts zu tun').waitFor()
    await pane.getByText(/^14 Auffälligkeiten haben wir gesehen/).waitFor()
    await pane.getByText('Zu wenige Messungen').waitFor()
    await pane.getByText('128 Seiten').waitFor()
    // Missing data is never a zero.
    assert.equal(await pane.getByText(/^0/).count(), 0)
    await pane.getByText('Nicht verbunden').waitFor()
    await pane.getByText(/^.*Ohne Search Console sehen wir keine Klicks/).waitFor()
    assert.equal(await pane.locator('.sg-connect .btn').count(), 1)
    await looks(page, 'leer')
    p.clean()
  }
  await using p = await setUp([], { sources: sources({}), held: [] })
  await p.open()
  await p.page.getByRole('heading', { name: 'Noch keine Daten geprüft' }).waitFor()
  await looks(p.page, 'neu')
  // A failed read says so and never claims that nothing is to do.
  p.state.fails = true
  await p.page.reload()
  await p.page.locator('.empty-state, [role=alert]').first().waitFor()
  assert.equal(await p.page.getByText('Gerade nichts zu tun').count(), 0)
  await looks(p.page, 'ausfall')
})

await test('the audit refresh notice remains visible without any cards', async () => {
  await using p = await setUp([], {
    sources: sources({}),
    held: [{ reason: 'unverified', count: 1 }],
    needsAudit: true,
  })
  await p.open()
  await p.page.getByText('Starte einen neuen Crawl, um ältere Befunde erneut zu prüfen.').waitFor()
  await p.heading.getByText('Gerade nichts zu tun').waitFor()
})

await test('who may only read sees every suggestion and no button to decide', async () => {
  await using p = await setUp()
  const { page, site: server, heading, pane, tab } = p
  const { a } = server.fixture
  await p.grant(server.fixture.editor.subject, {
    ...{ role: 'member', scope: 'site', level: 'read', billing: false, targets: [a] },
  })
  const login = await page.request.post(server.origin + '/api/v1/demo', {
    headers: { origin: server.origin },
    data: { profile: 'editor' },
  })
  assert.equal(login.status(), 200)
  await p.open()
  await heading.getByText(/^Du bekommst/).waitFor()
  await pane.getByText('Du kannst hier nur lesen.').waitFor()
  for (const name of ['Übernehmen', 'Ablehnen'])
    assert.equal(await pane.getByRole('button', { name, exact: true }).count(), 0)
  await looks(page, 'lesen')
  await tab(/^Abgelegt/).click()
  assert.equal(await pane.getByRole('button', { name: /^Zurückholen/ }).count(), 0)
  p.clean()
})

await test('the stored data of a website is planned and taken back for real', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site: server } = p
  const fill = overviewFixture(server, await featureClient(server, 'owner'))
  await (
    await fill.audit(server.fixture.a)
  )()
  await page.goto(server.origin + '/#/action?site=' + server.fixture.a + '&action=vorschlaege')
  const pane = page.locator('.sg-panes > .sg-pane:not([inert])')
  await pane.getByRole('button', { name: 'Übernehmen' }).waitFor()
  const subject = await page.locator('.sg-list [role=tab]').first().locator('strong').innerText()
  await pane.getByRole('button', { name: 'Übernehmen' }).click()
  await page.locator('.sg-list [role=tab][data-state=planned]').waitFor()
  await page.locator('.sg-list [role=tab]').first().click()
  await looks(page, 'echt')
  // It is a task of the plan now, in the column the answer names.
  await page.getByRole('link', { name: /^Plan/ }).first().click()
  const planned = page.locator('.ac-board > [data-lane=planned] .task-card')
  await planned.first().waitFor()
  assert.equal(await planned.count(), 1, subject)
  await page.goBack()
  await page.getByRole('tab', { name: /^Abgelegt/ }).waitFor()
  p.clean()
})

await test('a written down task is open, and nobody has to approve it', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site: server, dialog } = p
  const { a, owner } = server.fixture
  for (const goal of ['Öffnungszeiten ergänzen', 'Fotos vom Beet machen'])
    await createTask(server.db, owner, a, {
      from: 'free',
      task: { goal, rationale: 'Das hilft beim Besuch.' },
    })
  await page.goto(server.origin + '/#/action?site=' + a)
  const card = page.locator('.task-card').filter({ hasText: 'Öffnungszeiten' })
  await card.getByText('Offen', { exact: true }).waitFor()
  assert.equal(await page.getByText('Wartet auf den Start').count(), 0)
  assert.equal(await card.getByRole('button', { name: /^Agent starten/ }).count(), 0)
  assert.equal(await page.getByRole('button', { name: /Freigaben? prüfen/ }).count(), 0)
  await looks(page, 'offen')
  // The agent stays in the menu.
  await card.getByRole('button', { name: /^Weitere Aktionen/ }).click()
  await page.getByRole('menuitem', { name: 'Agent starten' }).click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  p.clean()
})

await test('a task whose reason is gone asks one question until a person answers', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site: server } = p
  const { a, owner } = server.fixture
  const pg = new Client({ connectionString: server.urls.migrate })
  await pg.connect()
  const words = ['Gartenpflege', 'Wiesenpflege'].map((word) => ({ word, id: randomUUID() }))
  const read = (id: string, ago: number, position: number) =>
    pg.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
       VALUES ($1,$2,'serp',$3,'manual','{}'::jsonb,100,$4,$5)`,
      [a, id, Date.now() - ago * day, position, `${site}/${id}`],
    )
  for (const { word, id } of words) {
    await pg.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,$3,lower($3),'DE','de','desktop','google','','manual',true,'{}',$4,$4)`,
      [a, id, word, Date.now() - 30 * day],
    )
    await read(id, 3, 7)
  }
  const { suggestions = [] } = await createDataWork(server.db, owner, a, {})
  await createDataWork(server.db, owner, a, { refs: suggestions.map((row) => row.ref) })
  // Somebody works on both, and then the reason is gone.
  await pg.query("UPDATE data.work_package SET priority='high' WHERE workspace_id=$1", [a])
  for (const { id } of words) await read(id, 1, 2)
  await pg.end()
  await page.goto(server.origin + '/#/action?site=' + a)
  const asked = page.locator('.task-card').filter({ hasText: 'Nicht mehr nötig?' })
  await asked.nth(1).waitFor()
  // Nothing but the question: no start and no check.
  const choices = await asked.first().locator('.ac-needed .btn').allInnerTexts()
  assert.deepEqual(choices, ['Behalten', 'Ablegen'])
  assert.equal(await asked.getByRole('button', { name: /^Agent starten/ }).count(), 0)
  await looks(page, 'nicht-mehr-noetig')
  const kept = await asked.first().locator('.ac-open strong').innerText()
  const subject = await asked.first().innerText()
  const keep = asked.first().getByRole('button', { name: /^Behalten/ })
  assert.match((await keep.getAttribute('aria-label')) ?? '', new RegExp('^Behalten: '))
  await keep.click()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.task-card')].filter((node) =>
        node.textContent?.includes('Nicht mehr nötig?'),
      ).length === 1,
  )
  assert.equal(await page.locator('.task-card').count(), 2, kept + subject)
  // The answer is kept with the task and not in this window.
  await page.reload()
  await asked.first().waitFor()
  assert.equal(await asked.count(), 1)
  await asked.getByRole('button', { name: /^Ablegen/ }).click()
  await asked.waitFor({ state: 'detached' })
  // It left the work and stands among the finished ones.
  await page.locator('.ac-board > [data-lane=done] .task-card').waitFor()
  assert.equal((await suggestionArchive(server.db, owner, a)).items[0]?.reason, 'already_done')
  p.clean()
})
