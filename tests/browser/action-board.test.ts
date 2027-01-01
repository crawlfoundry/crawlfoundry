import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { AgentsView, type AgentWork, type Lane } from '@crawlfoundry/contracts/agents'
import { TaskBoard, type FreeTask } from '@crawlfoundry/contracts/task-work'
import { createTask } from '@crawlfoundry/core/task-work'
import { product } from './product.ts'

const minute = 60_000
const goals = [
  'Ratgeber zum Kompost schreiben',
  'Öffnungszeiten auf der Startseite ergänzen',
  'Seitentitel der Staudenseite kürzen',
  'Interne Links zu den Hochbeeten setzen',
  'Meta-Beschreibung für Gartenplanung schreiben',
  'Bilder der Baumschule beschreiben',
]
type Card = {
  packageId: string
  goal: string
  lane: Lane
  state?: FreeTask['state']
  work?: Partial<AgentWork>
}
const page = (i: number) => 'https://garten.example/' + ['kompost', 'stauden', 'hochbeet'][i % 3]! + '/'

// The real product. Only the answers about the tasks are played, because a full board needs many.
async function setUp(cards: Card[]) {
  const p = await product(undefined, undefined, undefined, { open: false })
  const { a, org } = p.site.fixture
  const agent = randomUUID()
  const played = async (path: string | RegExp, json: () => unknown) =>
    p.page.route(path, async (route) => {
      await route.fulfill({
        response: await route.fetch({ method: 'GET', postData: '' }),
        status: 200,
        contentType: 'application/json',
        json: json(),
      })
    })
  await played(/\/workspaces\/[^/]+\/tasks(\?offset=\d+)?$/, () =>
    TaskBoard.parse({
      workspaceId: a,
      tasks: cards.map(({ packageId, lane, work }, i) => ({
        packageId,
        requester: i % 2 ? { kind: 'user', mine: true } : { kind: 'source', source: 'site_audit' },
        assignment: { agent, provider: 'crawlfoundry', model: 'probe', chosenBy: 'strategist' },
        briefVersion: 1,
        steps: { count: 1, handedBack: 0 },
        lane,
        ...work,
      })),
      free: cards.map(({ packageId, goal, state = 'open' }, i) => ({
        packageId,
        createdAt: Date.now() - i * minute,
        decision: null,
        decidedAt: null,
        goal,
        rationale: null,
        pages: [page(i)],
        state,
      })),
    }),
  )
  await p.page.route('**/organizations/' + org + '/agents', async (route) => {
    const response = await route.fetch()
    const view = AgentsView.parse(await response.json())
    await route.fulfill({
      response,
      json: AgentsView.parse({
        ...view,
        agents: [
          {
            agentId: agent,
            organizationId: org,
            workspaceId: a,
            type: 'content_maker',
            role: 'maker',
            name: null,
            instructions: '',
            workTypes: [],
            pace: 'daily',
            state: 'active',
            pausedBy: null,
            budgetCents: 500,
            model: { policy: 'auto' },
            revision: 1,
            createdAt: 1,
            removedAt: null,
            monthUsedCents: 12,
            lastRunAt: 1,
            nextStartAt: null,
          },
        ],
      }),
    })
  })
  await played(/\/agents\/readiness$/, () => ({
    organizationId: org,
    reason: null,
    checks: [{ agentId: agent, reason: null }],
    source: { kind: 'own_key', options: [{ kind: 'own_key', ready: true, blockedBy: [] }] },
    place: { kind: 'crawlfoundry', blockedBy: [], lastSeenAt: Date.now(), slots: 2, busy: 0 },
  }))
  return {
    ...p,
    address: p.site.origin + '/#/action?site=' + a,
    async [Symbol.asyncDispose]() {
      await p.page.unrouteAll({ behavior: 'ignoreErrors' })
      await p[Symbol.asyncDispose]()
    },
  }
}
const some = (count: number, lane: Lane, more: Omit<Partial<Card>, 'packageId'> = {}): Card[] =>
  Array.from({ length: count }, (_, i) => ({
    packageId: randomUUID(),
    goal: goals[i % goals.length]! + (i < goals.length ? '' : ' ' + String(i + 1)),
    lane,
    ...more,
  }))
const picture = async (page: Page, name: string) => {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const)
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height })
      await page.evaluate((dark) => {
        document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      }, scheme === 'dark')
      await page.screenshot({
        path: `.agent-work/staging/browser/board-${name}-${width}-${scheme}.png`,
      })
    }
  await page.setViewportSize({ width: 1440, height: 900 })
}

const lane = (page: Page, name: Lane) => page.locator('.ac-board > [data-lane="' + name + '"]')
const view = (page: Page, name: 'Board' | 'Liste') =>
  page.getByRole('group', { name: 'Darstellung' }).getByRole('button', { name, exact: true })

await test('the plan opens as a board of equal columns, and the list stays a choice that is kept', async () => {
  await using p = await setUp([
    ...some(1, 'review', { work: { proposed: true } }),
    ...some(46, 'review'),
    ...some(4, 'planned', { work: { plannedAt: Date.now() + 90 * minute } }),
    ...some(2, 'working'),
    ...some(24, 'done', { state: 'done' }),
  ])
  const { page, screens } = p
  const review = lane(page, 'review')
  const cards = review.locator('.task-card')
  await page.goto(p.address)
  await cards.nth(19).waitFor()
  assert.deepEqual(await page.locator('.ac-board h2').allInnerTexts(), [
    'Zu prüfen',
    'Geplant',
    'In Arbeit',
    'Live schalten',
    'Erledigt',
  ])
  // An empty column says so and is as high as the full ones. The page itself never scrolls.
  await lane(page, 'live').getByText('Verbinde GitHub, damit fertige Änderungen').waitFor()
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ] as const) {
    await page.setViewportSize({ width, height })
    const boxes = await page.locator('.ac-board > section').evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, bottom, left } = node.getBoundingClientRect()
        return { top, bottom, left }
      }),
    )
    assert.equal(new Set(boxes.map(({ top }) => top)).size, 1, String(width))
    assert.equal(new Set(boxes.map(({ bottom }) => bottom)).size, 1, String(width))
    assert.equal(new Set(boxes.map(({ left }) => left)).size, 5, String(width))
    assert.ok(boxes[0]!.bottom <= height, String(width))
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
      'The page scrolls at ' + String(width),
    )
  }
  await picture(page, 'voll')
  await screens('action-board')

  // A long column brings the next cards while it scrolls and never jumps back.
  assert.equal(await review.locator('header .sub').innerText(), '47')
  assert.equal(await cards.count(), 20)
  const list = review.locator('ul')
  const at = await list.evaluate((node) => (node.scrollTop = node.scrollHeight - node.clientHeight))
  await cards.nth(39).waitFor()
  assert.ok(Math.abs((await list.evaluate((node) => node.scrollTop)) - at) <= 1)
  // Without a mouse a button at its end does the same and leads on to the first new card.
  const more = review.getByRole('button', { name: 'Weitere 7 zeigen', exact: true })
  await more.focus()
  await page.keyboard.press('Enter')
  await cards.nth(46).waitFor()
  await more.waitFor({ state: 'detached' })
  assert.ok(
    await cards
      .nth(40)
      .locator('.ac-open')
      .evaluate((node) => node === document.activeElement),
  )

  // The list names itself in the address. Both the reload and the next visit keep the choice.
  assert.ok(!new URL(page.url()).search.includes('view='))
  await view(page, 'Liste').click()
  await page.locator('.ac-list').waitFor()
  assert.match(new URL(page.url()).search, /[?&]view=list(&|$)/)
  await picture(page, 'liste')
  await page.reload()
  await page.locator('.ac-list .task-card').first().waitFor()
  await page.goto(p.address)
  await page.waitForURL(/[?&]view=list(&|$)/)
  await page.locator('.ac-list .task-card').first().waitFor()
  assert.equal(await page.locator('.ac-board').count(), 0)
  await view(page, 'Board').click()
  await page.locator('.ac-board').waitFor()
  assert.ok(!new URL(page.url()).search.includes('view='))
  await page.reload()
  await cards.first().waitFor()
  assert.equal(await page.locator('.ac-list').count(), 0)
  p.clean()
})

await test('a card is pulled only where its button leads', async () => {
  await using p = await setUp([
    { ...some(1, 'review')[0]!, goal: 'Ergebnis prüfen', work: { proposed: true } },
    { ...some(1, 'planned')[0]!, goal: 'Agent starten', work: { plannedAt: Date.now() + minute } },
    { ...some(1, 'working')[0]!, goal: 'Läuft schon' },
    { ...some(1, 'done')[0]!, goal: 'Fertig', state: 'done' },
  ])
  const { page, dialog } = p
  await page.goto(p.address)
  const card = (goal: string) => page.locator('.task-card').filter({ hasText: goal })
  await card('Agent starten').waitFor()
  // Pulls a card over a column, says which columns would take it, and lets go.
  async function pull(goal: string, over: Lane) {
    await card(goal).locator('.ac-open strong').hover()
    await page.mouse.down()
    const target = (await lane(page, over).boundingBox())!
    const [x, y] = [target.x + target.width / 2, target.y + target.height / 2]
    await page.mouse.move(x, y, { steps: 6 })
    await page.mouse.move(x + 2, y + 2)
    const open = await page
      .locator('.ac-board > [data-drop]')
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.lane))
    if (goal === 'Agent starten' && over === 'working')
      await page.screenshot({ path: '.agent-work/staging/browser/board-ziehen-1440.png' })
    await page.mouse.up()
    await page.locator('.ac-board > [data-drop]').first().waitFor({ state: 'detached' })
    return open
  }
  // A planned task starts the agent. The price still comes first.
  assert.deepEqual(await pull('Agent starten', 'working'), ['working'])
  await dialog.getByRole('heading', { name: 'Jetzt starten?' }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  // No other column takes it, and nothing opens.
  await pull('Agent starten', 'done')
  assert.equal(await dialog.count(), 0)
  // A finished result opens its approval.
  assert.deepEqual(await pull('Ergebnis prüfen', 'done'), ['done'])
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  for (const goal of ['Läuft schon', 'Fertig'])
    assert.equal(await card(goal).getAttribute('draggable'), null, goal)
  p.clean()
})

await test('a card opens its page and leads back to its place, also without rights', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page } = p
  const { a, owner } = site.fixture
  for (let i = 1; i <= 26; i++)
    await createTask(site.db, owner, a, {
      from: 'free',
      task: { goal: 'Aufgabe Nummer ' + String(i), rationale: 'Die Seite ist veraltet.' },
    })
  const review = lane(page, 'review')
  const list = review.locator('ul')
  await page.goto(site.origin + '/#/action?site=' + a)
  await review.locator('.task-card').nth(19).waitFor()
  // Every other column is empty and still a column.
  assert.equal((await page.locator('.ac-board > section:not(:has(.task-card)) .sub').count()) > 3, true)
  await picture(page, 'leer')
  await list.evaluate((node) => (node.scrollTop = node.scrollHeight))
  const card = review.locator('.task-card').nth(24)
  await card.scrollIntoViewIfNeeded()
  const name = await card.locator('.ac-open strong').innerText()
  // The keyboard reaches the card, and the address belongs to the task.
  const link = card.getByRole('link')
  assert.match((await link.getAttribute('href')) ?? '', /\/actions/)
  await link.focus()
  const at = await list.evaluate((node) => node.scrollTop)
  await page.keyboard.press('Enter')
  await page.waitForURL(/\/actions\/(packages|tasks)\/\d+$/)
  await page.getByRole('heading', { name, exact: true }).waitFor()
  await page.goBack()
  await review.locator('.task-card').nth(25).waitFor()
  await page.waitForFunction(() => document.activeElement?.classList.contains('ac-open'))
  assert.equal(
    await page.evaluate(() => document.activeElement?.querySelector('strong')?.textContent),
    name,
  )
  assert.ok(Math.abs((await list.evaluate((node) => node.scrollTop)) - at) <= 1)

  // On a phone one column fills the width and the page scrolls, never a part of it.
  await page.setViewportSize({ width: 390, height: 844 })
  const lanes = page.getByRole('group', { name: 'Bereich im Plan' })
  await lanes.getByRole('button', { name: 'Zu prüfen 26', exact: true }).waitFor()
  assert.equal(await list.evaluate((node) => node.scrollHeight - node.clientHeight), 0)
  await lanes.getByRole('button', { name: 'Geplant 0', exact: true }).click()
  await review.waitFor({ state: 'hidden' })
  await lane(page, 'planned').getByText('Hier stehen ausstehende Nachprüfungen').waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })

  // Who may only read sees the same board, without steps, menus or anything to pull.
  const reader = await p.context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto(site.origin + '/#/action?site=' + a)
  await page.reload()
  await review.locator('.task-card').first().waitFor()
  assert.equal(await page.locator('.ac-board :is(.ac-more, .ac-next, [draggable="true"])').count(), 0)
  await review.locator('.ac-open').first().click()
  await page.waitForURL(/\/actions\/(packages|tasks)\/\d+$/)
  p.clean()
})
