import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Accepted } from '@crawlfoundry/contracts/audit'
import { ContentGate } from '@crawlfoundry/contracts/agent/content'
import { AgentsView, AgentWork, TaskDetail } from '@crawlfoundry/contracts/agents'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { WorkList, WorkPackage } from '@crawlfoundry/contracts/evidence'
import {
  RepositoryAction,
  RepositoryPublications,
  RepositoryResult,
  RepositoryView,
} from '@crawlfoundry/contracts/repository'
import { openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { windowEverywhere } from './checks.ts'
import { product } from './product.ts'

// The real product and a real finding. Only the answers about GitHub are played.
async function answer(page: Page, path: string, reply: (body: unknown) => unknown) {
  await page.route('**' + path, async (route) => {
    const request = route.request()
    const body: unknown = request.postData() ? request.postDataJSON() : undefined
    await route.fulfill({
      response: await route.fetch({ method: 'GET', postData: '' }),
      status: 200,
      contentType: 'application/json',
      json: reply(body),
    })
  })
}

const now = Date.now()
const pull = { pullNumber: 7, pullUrl: 'https://github.com/garten/website/pull/7' }
const open = { pullNumber: null, pullUrl: null }
const stages = [
  { stage: 'merged', ...pull, mergedAt: now, summary: 'Alt-Texte ergänzt' },
  { stage: 'in_progress', ...pull, summary: 'Überschrift ergänzt' },
  { stage: 'not_live', ...pull, mergedAt: now, waits: true, summary: 'Canonical gesetzt' },
  { stage: 'stopped', reason: 'checks', ...pull, waits: true, summary: 'Interne Links ergänzt' },
  {
    stage: 'stopped',
    reason: 'expired',
    ...open,
    approve: true,
    waits: true,
    summary: 'Beschreibung ergänzt',
  },
  { stage: 'ready', ...open, approve: true, waits: true, summary: 'Seitentitel ergänzt' },
  { stage: 'live', ...pull, mergedAt: now, checkedAt: now, summary: 'Sprache gesetzt' },
] as const

await test('finished changes wait in their own column until they are live on the website', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible, accept, dialog, screens } = p
  const { a } = site.fixture
  const root = site.origin + '/#/action?site=' + a
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  await page.goto(site.origin + '/#/audit?site=' + a)
  await click('Beispiel prüfen')
  const started = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/audits'),
  )
  await accept('Prüfung starten')
  const { operationId } = Accepted.parse(await (await started).json())
  await processAudit(worker, sampleSource, operationId, Date.now)
  await page.goto(site.origin + '/#/audit?site=' + a + '&ansicht=findings&rule=title_missing')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/work-packages'),
  )
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).click()
  const finding = WorkPackage.parse(await (await created).json())
  await visible('Wer daran arbeitet')

  // The list names every group and keeps those without a task out until somebody picks them.
  await page.goto(root)
  const view = page.getByRole('group', { name: 'Darstellung' })
  await view.getByRole('button', { name: 'Liste', exact: true }).click()
  const list = page.locator('.ac-list')
  const lanes = page.getByRole('group', { name: 'Bereich im Plan' }).getByRole('button')
  await lanes.nth(5).waitFor()
  assert.deepEqual(
    (await lanes.allInnerTexts()).map((text) => text.replace(/ \d+$/, '')),
    ['Alle', 'Zu prüfen', 'Geplant', 'In Arbeit', 'Live schalten', 'Erledigt'],
  )
  assert.equal(await list.locator('[data-lane="live"]').count(), 0)
  await click('Live schalten 0')
  await list.getByText('Verbinde GitHub, damit fertige Änderungen').waitFor()

  // The board shows it as a column. Without GitHub the column says how to connect it.
  await view.getByRole('button', { name: 'Board', exact: true }).click()
  const board = page.locator('.ac-board')
  const column = board.locator('[data-lane="live"]')
  await column.getByRole('heading', { name: 'Live schalten', exact: true }).waitFor()
  await column
    .getByText('Verbinde GitHub, damit fertige Änderungen hier auf deine Freigabe warten.')
    .waitFor()
  const connect = column.getByRole('button', { name: 'Mit GitHub verbinden', exact: true })
  await connect.waitFor()
  await screens('action-live-connect')
  await connect.click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  // Each stage once. Only the server decides the column.
  const agent = randomUUID()
  let rows = stages.map((row) => ({ ...row, packageId: randomUUID(), proposalId: randomUUID() }))
  const ready = rows[5]!
  let canApprove = true
  const packages = () => rows.map(({ packageId }) => ({ ...finding, packageId }))
  const work = (row: (typeof rows)[number]) => ({
    requester: { kind: 'source', source: 'site_audit' },
    assignment: { agent, provider: 'crawlfoundry', model: 'probe', chosenBy: 'strategist' },
    briefVersion: 1,
    steps: { count: 1, handedBack: 0 },
    lane: row.stage === 'live' ? 'done' : 'live',
  })
  await answer(page, '/workspaces/' + a + '/work-packages', () =>
    WorkList.parse({ workspaceId: a, revision: 1, packages: packages() }),
  )
  await answer(page, '/workspaces/' + a + '/tasks', () => ({
    workspaceId: a,
    tasks: rows.map((row) => ({ packageId: row.packageId, ...AgentWork.parse(work(row)) })),
  }))
  await page.route('**/organizations/' + site.fixture.org + '/agents', async (route) => {
    const response = await route.fetch()
    const view = AgentsView.parse(await response.json())
    const row = {
      agentId: agent,
      organizationId: site.fixture.org,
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
      createdAt: now,
      removedAt: null,
      monthUsedCents: 12,
      lastRunAt: now,
      nextStartAt: null,
    }
    await route.fulfill({ response, json: AgentsView.parse({ ...view, agents: [row] }) })
  })
  await answer(page, '/workspaces/' + a + '/publications', () =>
    RepositoryPublications.parse({
      workspaceId: a,
      publications: rows.map((row) => ({
        packageId: row.packageId,
        proposalId: row.proposalId,
        stage: row.stage,
        ...('reason' in row && { reason: row.reason }),
        pullNumber: row.pullNumber,
        pullUrl: row.pullUrl,
        mergedAt: 'mergedAt' in row ? row.mergedAt : null,
        checkedAt: 'checkedAt' in row ? row.checkedAt : null,
        summary: row.summary,
        canApprove: canApprove && 'approve' in row,
        waitsForPerson: 'waits' in row,
        spentCents: 12,
      })),
    }),
  )
  await answer(page, '/workspaces/' + a + '/repository', () =>
    RepositoryView.parse({
      workspaceId: a,
      revision: 1,
      connection: {
        organizationId: site.fixture.org,
        workspaceId: a,
        installationId: 1,
        repositoryId: 2,
        owner: 'garten',
        repo: 'website',
        baseBranch: 'main',
        root: '',
        access: 'merge',
        revision: 1,
      },
      service: 'ready',
      canSetUp: true,
    }),
  )
  const sent: string[] = []
  let content: ContentGate = {
    ...{ state: 'clear', reason: null, conflicts: [], unproven: [], checksum: 'a'.repeat(64) },
  }
  await page.route('**/workspaces/' + a + '/tasks/*/repository', async (route) => {
    const id = route.request().url().split('/').at(-2)
    const row = rows.find(({ packageId }) => packageId === id)
    assert.ok(row)
    const { action } = RepositoryAction.parse(route.request().postDataJSON())
    sent.push(action)
    if (action === 'approve')
      rows = rows.map((r) =>
        r === row ? { ...stages[1], packageId: r.packageId, proposalId: r.proposalId } : r,
      )
    const { stage } = rows.find(({ packageId }) => packageId === id)!
    await route.fulfill({
      response: await route.fetch({ method: 'GET', postData: '' }),
      status: 200,
      contentType: 'application/json',
      json: RepositoryResult.parse({
        workspaceId: a,
        packageId: id,
        proposalId: row.proposalId,
        stage,
        state: action === 'review' ? 'review' : stage === 'ready' ? 'open' : 'draft',
        summary: row.summary,
        access: 'merge',
        files: 1,
        ...(stage === 'ready' ? open : pull),
        mergedAt: null,
        checkedAt: null,
        ...(action === 'review' && {
          review: {
            content,
            token: 'a'.repeat(43),
            expiresAt: Date.now() + 3600000,
            checks: true,
            preview: true,
            publishes: true,
            rest: [],
          },
        }),
      }),
    })
  })
  await answer(page, '/workspaces/' + a + '/tasks/*', () =>
    TaskDetail.parse({
      workspaceId: a,
      packageId: ready.packageId,
      revision: 1,
      requester: { kind: 'source', source: 'site_audit' },
      worker: null,
      briefVersion: 1,
      summary: null,
      steps: [],
      handedBack: 0,
      proposal: {
        proposalId: ready.proposalId,
        runId: randomUUID(),
        source: 'instruction',
        state: 'ready',
        briefVersion: 1,
        summary: ready.summary,
        instruction: {
          steps: ['Titel ersetzen'],
          pages: [
            { url: 'https://garten.example/garten/', before: '', after: 'Pflanzen im Sommer | Garten' },
          ],
        },
        createdAt: 1,
        approvedAt: null,
      },
      runs: [],
      wake: null,
      dismissal: null,
      lane: 'live',
    }),
  )
  await page.goto(page.url())
  const cards = column.locator('.task-card')
  await cards.nth(5).waitFor()
  // The cards come with the tasks, their stages with a request of its own.
  await cards.filter({ hasText: 'Beschreibung ergänzt' }).waitFor()
  // What waits for this person stands on top, what moves by itself at the end.
  const lines = async () =>
    (await cards.locator('.ac-open strong').allInnerTexts()).map((text, i) => [text, i] as const)
  assert.deepEqual(
    (await lines()).map(([text]) => text),
    [
      'Beschreibung ergänzt',
      'Seitentitel ergänzt',
      'Canonical gesetzt',
      'Interne Links ergänzt',
      'Alt-Texte ergänzt',
      'Überschrift ergänzt',
    ],
  )
  assert.deepEqual(await cards.locator('.ac-state').allInnerTexts(), [
    'Muss neu freigegeben werden',
    'Wartet auf deine Freigabe',
    'Zusammengeführt, noch nicht live',
    'Prüfung fehlgeschlagen',
    'Zusammengeführt, wird geprüft',
    'Freigegeben, GitHub prüft',
  ])
  assert.match(await cards.first().locator('.ac-by').innerText(), /Content-Macher · 0,12\s€/)
  // Only the change found on the website is done.
  const done = board.locator('[data-lane="done"] .task-card').filter({ hasText: 'Sprache gesetzt' })
  await done.getByText('Live und nachgeprüft', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Freigaben prüfen 2', exact: true }).waitFor()
  await screens('action-live')
  // Five columns beside each other or one list of full-width groups, without a sideways scroll.
  const places = async (part: typeof board, columns: number) => {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      const size = await part.evaluate((node) => [
        node.scrollWidth - node.clientWidth,
        new Set([...node.children].map((child) => child.getBoundingClientRect().left)).size,
        document.documentElement.scrollWidth - innerWidth,
      ])
      assert.deepEqual([size[0], size[1], Math.max(0, size[2]!)], [0, columns, 0], String(width))
    }
  }
  await places(board, 5)
  await view.getByRole('button', { name: 'Liste', exact: true }).click()
  await list.waitFor()
  await places(list, 1)
  await view.getByRole('button', { name: 'Board', exact: true }).click()
  await board.waitFor()
  const source = page.getByRole('combobox', { name: 'Quelle', exact: true })
  await source.selectOption('audit')
  await click('Freigaben prüfen 2')
  assert.equal(await source.inputValue(), 'all')
  assert.equal(await column.getAttribute('data-active'), 'true')
  // The phone keeps the choice of the column.
  await page.setViewportSize({ width: 375, height: 840 })
  await page.getByRole('button', { name: 'Live schalten 6', exact: true }).click()
  await cards.first().waitFor()
  await page.screenshot({
    path: '.agent-work/staging/browser/action-live-column-375.png',
    fullPage: true,
  })
  await page.setViewportSize({ width: 1440, height: 940 })

  // The keyboard opens the change. The card itself never approves.
  const card = cards.filter({ hasText: 'Seitentitel ergänzt' })
  assert.equal(await column.getByRole('button', { name: /Freigeben/ }).count(), 0)
  await card.locator('.ac-open').focus()
  await page.keyboard.press('Enter')
  await dialog.getByText('Pflanzen im Sommer | Garten').waitFor()
  assert.deepEqual(sent, ['status', 'review'])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.ok(await card.locator('.ac-open').evaluate((node) => node === document.activeElement))

  // A conflict goes back with its passages as an instruction, ready to be changed.
  const calm = content
  content = ContentGate.parse({
    ...{ ...calm, state: 'review', reason: 'conflict' },
    conflicts: [
      {
        ...{ page: 'https://garten.example/garten/', paragraph: 1, kind: 'number' },
        quote: 'Unser Team hat 20 Gärtner.',
        fact: {
          ...{ documentId: DocumentId.parse(randomUUID()), title: 'Teamgröße', updatedAt: now },
          quote: 'Unser Team hat 12 Gärtner.',
        },
      },
    ],
  })
  await card.locator('.ac-open').click()
  await dialog.getByText('Eine Stelle widerspricht deinem Wissen').waitFor()
  await dialog.getByRole('button', { name: 'Trotzdem live stellen', exact: true }).waitFor()
  await accept('Zurück an den Agenten')
  await dialog.getByRole('heading', { name: 'Zurück an den Agenten' }).waitFor()
  assert.match(
    await dialog.getByRole('textbox').inputValue(),
    /Unter \/garten\/ steht „Unser Team hat 20 Gärtner“\./,
  )
  await windowEverywhere(page, 'live-zurueck')
  await accept('Schließen')
  await dialog.waitFor({ state: 'detached' })
  content = calm

  // A single approval opens right from the head. The dialog outlives the move of its card.
  rows = rows.filter(({ stage }) => stage !== 'stopped')
  await page.goto(page.url())
  await click('Freigaben prüfen 1')
  await dialog.getByText('Pflanzen im Sommer | Garten').waitFor()
  await dialog.getByRole('heading', { name: 'Seitentitel ergänzt' }).waitFor()
  await page.screenshot({ path: '.agent-work/staging/browser/action-live-dialog-1440.png' })
  await dialog.getByRole('button', { name: 'Freigeben und live stellen', exact: true }).click()
  await dialog.getByText('Freigegeben, GitHub prüft noch', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Schließen', exact: true }).last().click()
  await page.getByRole('button', { name: /Freigaben? prüfen/ }).waitFor({ state: 'detached' })

  // Without the right to approve the state stays, the count and the button do not.
  rows = rows.map((row, i) => (i === 0 ? { ...row, ...stages[5] } : row))
  canApprove = false
  await page.goto(page.url())
  await column.getByText('Wartet auf Freigabe', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /Freigaben? prüfen/ }).count(), 0)
  p.clean()
})
