import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ImpactView } from '@crawlfoundry/contracts/agents'
import { ActionList } from '@crawlfoundry/contracts/evidence'
import { periodWindow, windowEnding } from '@crawlfoundry/contracts/monitoring'
import { createTask, finishTask } from '@crawlfoundry/core/task-work'
import { product } from './product.ts'

type Browser = Awaited<ReturnType<typeof product>>
const waiting = 'Wartet auf den nächsten Crawl'
const tile = ({ page }: Browser, label: string) =>
  page.locator('.ac-kpi').filter({ hasText: label }).locator('strong')

// One applied task, with either a search observation or an audit finding.
async function observation(p: Browser, state: 'search' | 'audit' | 'fixed') {
  const { page, site } = p
  const workspaceId = site.fixture.a
  const now = Date.now()
  const day = 86_400_000
  const applied = {
    packageId: randomUUID(),
    workspaceId,
    revision: 1,
    createdAt: now - day,
    decision: 'applied',
    decidedAt: now - 1,
    state: 'waiting',
    after: null,
  }
  const before = {
    evidenceId: randomUUID(),
    expiresAt: now + 90 * day,
    state: 'retained',
    checkedAt: now - day,
    outcome: 'baseline',
  }
  const { current, previous } = periodWindow(7, before.checkedAt)
  const search = {
    ...applied,
    kind: 'search',
    assignment: { name: 'Anna', approvedBy: 'Anna', approvedAt: now - 1000, mine: true },
    before: {
      ...before,
      snapshot: {
        url: 'https://garten.example/garten/',
        query: null,
        criterion: 'clicks',
        span: 7,
        period: current,
        values: { clicks: 4, impressions: 80, position: 3 },
        previous: { period: previous, values: { clicks: 9, impressions: 90, position: 2 } },
      },
    },
  }
  const audit = {
    ...applied,
    before: {
      ...before,
      auditId: randomUUID(),
      snapshot: {
        rule: 'title_missing',
        severity: 'warning',
        urlId: randomUUID(),
        path: '/garten/',
        domain: 'garten.example',
        source: 'sample',
        coverage: 'complete',
        ruleVersion: 1,
        normalization: 1,
        pageLimit: 500,
        criterion: 'rule_passes',
        status: 200,
        from: null,
        placement: null,
        count: 1,
        excerpt: null,
      },
    },
  }
  const fixed = {
    ...audit,
    state: 'fixed',
    after: {
      ...before,
      evidenceId: randomUUID(),
      auditId: randomUUID(),
      checkedAt: now,
      outcome: 'fixed',
      snapshot: null,
    },
  }
  const task = { audit, search, fixed }[state]
  const json = ActionList.parse({ workspaceId, revision: 1, packages: [task] })
  await page.route('**/workspaces/' + workspaceId + '/work-packages', async (route) => {
    await route.fulfill({ response: await route.fetch(), json })
  })
  return {
    packageId: applied.packageId,
    source: 'manual',
    changedAt: applied.decidedAt,
    liveAt: applied.decidedAt,
    dueAt: now + 31 * day,
    pages: [search.before.snapshot.url],
    state: 'measuring',
    reason: null,
    windows: {
      before: windowEnding(now - 3 * day, 28).current,
      after: windowEnding(now + 28 * day, 28).current,
    },
    days: { before: 0, after: 0 },
    before: null,
    after: null,
    beforeReadAt: null,
    readAt: null,
    failure: null,
    context: { site: null, lastYear: null, others: [] },
    terms: null,
  }
}

async function impact(p: Browser, state: 'search' | 'audit' | 'fixed', hold?: Promise<void>) {
  const { page, site } = p
  const measurement = await observation(p, state)
  await page.route('**/workspaces/' + site.fixture.a + '/impact', async (route) => {
    const response = await route.fetch()
    const view = ImpactView.parse(await response.json())
    const months = view.months.map((row) => ({ ...row, live: row === view.months.at(-1) ? 1 : 0 }))
    const json = ImpactView.parse({
      ...view,
      connection: 'ready',
      months,
      measurements: [measurement],
      fixes: { live: 1, measuring: 1 },
    })
    if (hold) await hold
    await route.fulfill({ response, json })
  })
  await page.goto(site.origin + '/#/action?site=' + site.fixture.a + '&action=wirkung')
  await page.locator(hold ? '.ac-impact[aria-busy=true]' : '.ac-impact:not([aria-busy=true])').waitFor()
}

for (const control of [true, false]) {
  await test(
    control ? 'Eine Aufgabe ohne Seite braucht keinen Crawl' : 'Freie Aufgabe wartet auf den Crawl',
    async () => {
      await using p = await product(undefined, undefined, undefined, { open: false })
      const { site, page } = p
      const { a, owner } = site.fixture
      const goal = 'Hinweise zur Gartenpflege ergänzen'
      const { packageId } = await createTask(site.db, owner, a, {
        from: 'free',
        task: {
          goal,
          rationale: 'Fragen klären',
          pages: control ? [] : ['https://garten.example/garten/'],
        },
      })
      await finishTask(site.db, owner, a, packageId, true)
      await page.goto(site.origin + '/#/action?site=' + a)
      await page.locator('.task-card').filter({ hasText: goal }).waitFor()
      await page.getByRole('link', { name: 'Wirkung', exact: true }).first().click()
      assert.equal(
        await tile(p, waiting).innerText(),
        control ? '0' : '1',
        'Eine umgesetzte freie Aufgabe mit Seite wartet auf den Crawl, ohne Seite ist sie fertig.',
      )
    },
  )

  await test(
    control ? 'Ein Auditbefund wartet auf den Crawl' : 'Suchmessung wartet auf Daten',
    async () => {
      await using p = await product(undefined, undefined, undefined, { open: false })
      await impact(p, control ? 'audit' : 'search')
      assert.equal(
        await tile(p, waiting).innerText(),
        control ? '1' : '0',
        'Nur der Auditbefund wartet auf einen Crawl. Die Suchaufgabe braucht neue Suchdaten.',
      )
    },
  )

  await test(
    control ? 'Nach der Antwort zählt die Veröffentlichung einmal' : 'Eine Reparatur zählt nur einmal',
    async () => {
      await using p = await product(undefined, undefined, undefined, { open: false })
      const response = Promise.withResolvers<void>()
      const value = tile(p, 'Behoben im')
      let preview: string[]
      try {
        await impact(p, 'fixed', control ? undefined : response.promise)
        preview = await value.allInnerTexts()
      } finally {
        response.resolve()
      }
      await p.page.locator('.ac-impact:not([aria-busy=true])').waitFor()
      assert.equal(await value.innerText(), '1', 'Die Monatszahl muss genau eine Reparatur zeigen.')
      assert.ok(
        preview.every((text) => !/\d/.test(text) || text === '1'),
        'Vor der Antwort darf eine einzige umgesetzte und bestätigte Aufgabe höchstens einmal zählen.',
      )
    },
  )
}
