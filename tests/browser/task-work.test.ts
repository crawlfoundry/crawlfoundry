import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { TaskDetail } from '@crawlfoundry/contracts/agents'
import {
  askQuestion,
  claimWork,
  createTask,
  finishTask,
  readTask,
  reportWork,
  submitResult,
} from '@crawlfoundry/core/task-work'
import { agents } from '@crawlfoundry/database'
import { Client } from 'pg'
import { agentServer } from '../agent.ts'
import { agent } from '../db/action-agent-fixture.ts'
import { product } from './product.ts'

// A connected agent works on tasks. The person follows, answers and approves on
// the page of the task. The work itself is the one of a second person here, only
// its name is replaced by the connection it stands for.
await test('a person follows a connected agent, answers it and approves its result', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog, visible } = p
  const { a, editor } = site.fixture
  const key = () => randomUUID()
  const open = async (goal: string) =>
    (
      await createTask(site.db, editor, a, {
        from: 'free',
        task: {
          goal,
          rationale: 'Drei Wettbewerber beantworten die Frage auf einer eigenen Seite.',
          pages: ['https://garten.example/garten/'],
          evidence: [
            {
              label: 'Ratgeber von shop.example',
              value: 'Platz 3',
              url: 'https://shop.example/kompost',
            },
            { label: 'Suchvolumen im Monat', value: 1900 },
          ],
          acceptance: ['Die Seite beantwortet die Frage im ersten Absatz.'],
        },
        priority: 'high',
      })
    ).packageId
  const task = await open('Ratgeber zum Kompost schreiben')
  const other = await open('Öffnungszeiten ergänzen')
  const claim = (id: PackageId) =>
    claimWork(site.db, editor, a, id, { key: key(), provider: 'anthropic', model: 'claude-opus-5-5' })
  await claim(task)
  await reportWork(site.db, editor, a, task, {
    note: 'Ich habe die drei stärksten Seiten zum Thema gelesen und eine Gliederung angelegt.',
    key: key(),
  })
  await askQuestion(site.db, editor, a, task, {
    question: 'Soll der Ratgeber auch die Wurmkiste behandeln?',
    options: ['Ja, als eigener Abschnitt', 'Nein, nur der Komposthaufen'],
    key: key(),
  })

  const connection = randomUUID()
  await page.route('**/workspaces/' + a + '/tasks/*', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const detail = TaskDetail.parse(await response.json())
    const named = JSON.stringify({
      ...detail,
      requester: { kind: 'connection' },
      runs: detail.runs.map((run) => ({ ...run, client: 'Claude Code am Laptop' })),
      connections: [{ id: connection, name: 'Claude Code am Laptop', person: 'Mara' }],
    }).replaceAll('user:' + editor.subject, 'proposer:' + connection)
    await route.fulfill({ response, body: named })
  })

  await page.goto(site.origin + '/#/action?site=' + a)
  const card = page.locator('.task-card').filter({ hasText: 'Ratgeber zum Kompost schreiben' })
  await card.getByText('Frage wartet auf deine Antwort').waitFor()
  await card.locator('.ac-open').click()
  await page.getByRole('heading', { name: 'Ratgeber zum Kompost schreiben' }).waitFor()
  await visible('Claude Code am Laptop')
  await visible('Hat die Aufgabe übernommen')
  await visible('Soll der Ratgeber auch die Wurmkiste behandeln?')
  await p.screens('task-question')
  await click('Ja, als eigener Abschnitt')
  await page.getByLabel('Deine Antwort').waitFor({ state: 'detached' })
  const reading = await readTask(site.db, editor, a, task)
  const answer = reading.detail.steps.at(-1)
  assert.deepEqual([answer?.kind, answer?.summary], ['answered', 'Ja, als eigener Abschnitt'])

  await submitResult(site.db, editor, a, task, {
    kind: 'pull_request',
    summary: 'Der Ratgeber steht als neue Seite bereit, die Wurmkiste hat einen eigenen Abschnitt.',
    briefVersion: reading.detail.briefVersion,
    body: {
      steps: ['Neue Seite /ratgeber/kompost/ angelegt', 'Link aus dem Garten-Ratgeber gesetzt'],
      pages: [],
      url: 'https://github.example/garten/website/pull/12',
      commit: 'a1b2c3d4e5f6',
    },
    key: key(),
  })
  await page.reload()
  await page.getByRole('heading', { name: 'Ergebnisse' }).waitFor()
  await visible('Eigener Pull Request')
  await p.screens('task-result')
  await click('Freigeben')
  await dialog.getByText('Zusammenführen musst du den Pull Request selbst').waitFor()
  await accept('Freigeben')
  await dialog.waitFor({ state: 'detached' })
  await visible('Freigegeben')

  // Taking a task back, doing it oneself, removing and restoring it.
  await claim(other)
  await click('Action Center')
  await page.locator('.task-card .ac-open').filter({ hasText: 'Öffnungszeiten ergänzen' }).click()
  await click('Lauf stoppen')
  await accept('Lauf stoppen')
  await dialog.waitFor({ state: 'detached' })
  assert.equal((await readTask(site.db, editor, a, other)).claim, null)
  await click('Als umgesetzt markieren')
  await click('Wieder öffnen')
  await page.getByLabel('Priorität').selectOption('low')
  await page.getByRole('button', { name: 'Als umgesetzt markieren', exact: true }).waitFor()
  await p.screens('task-free')
  const { item } = await readTask(site.db, editor, a, other)
  assert.deepEqual([item.state, item.priority], ['open', 'low'])
  p.clean()
})

await test('the schedule of the agents starts only after its limits were confirmed', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, accept, dialog } = p
  const { a, org, owner } = site.fixture
  const confirm = dialog.getByRole('button', { name: 'Zeitplan bestätigen', exact: true })
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, agent('content_maker', 1500)))
  await page.goto(site.origin + '/#/action?action=agenten&site=' + a)
  await click('Zeitplan bestätigen')
  await dialog.getByText(/je Lauf höchstens 5,00/).waitFor()
  await dialog.getByText(/höchstens 15,00/).waitFor()
  // Nobody here can pay for the runs yet.
  assert.ok(await confirm.isDisabled())
  await p.screens('agent-schedule')

  // On the computer of the team the runs cost nothing here.
  await site.db.write(owner, (tx) => agents.setEnvironment(tx, org, 'own_computer', 0))
  await page.reload()
  await click('Zeitplan bestätigen')
  await dialog.getByText('Deinen eigenen KI-Zugang').waitFor()
  await accept('Zeitplan bestätigen')
  await dialog.waitFor({ state: 'detached' })
  await click('Zeitplan der Agenten')
  await accept('Zeitplan ausschalten')
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Zeitplan bestätigen', exact: true }).waitFor()
  p.clean()
})

await test('a person confirms what a program wrote and sees the earlier task', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, click, visible } = p
  const { a, owner } = site.fixture
  await using programs = await agentServer({ app: site.db, fixture: site.fixture })
  const program = await programs.connect('mcp', {
    rights: { sites: ['read'], actions: ['read', 'write'] },
  })
  const matter = {
    subject: 'page:rosen',
    goal: 'Ratgeber zu Rosen erweitern',
    rationale: 'Die Seite verliert seit drei Wochen Klicks an zwei Wettbewerber.',
    pages: ['https://garten.example/rosen/'],
    acceptance: ['Die Seite nennt Schnitt, Standort und Pflege im Jahr.'],
  }
  const save = async (input: object) => {
    const { status, text } = await programs.call(program, 'actions_save', input)
    assert.equal(status, 200, text)
  }
  const old = await createTask(site.db, owner, a, { from: 'free', task: matter })
  await finishTask(site.db, owner, a, old.packageId, true)
  await using handles = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  await admin.query(
    'UPDATE data.work_package SET decided_at=decided_at-40*86400000::bigint,created_at=created_at-41*86400000::bigint WHERE id=$1',
    [old.packageId],
  )
  await admin.query('DELETE FROM data.impact_measurement WHERE package_id=$1', [old.packageId])
  await save({ action: 'create', ...matter, measuredAt: new Date().toISOString() })
  const next = await createTask(site.db, owner, a, { from: 'free', task: matter })
  await save({
    action: 'instruct',
    taskId: next.packageId,
    text: 'Nimm die Fragen aus der Suche als Zwischenüberschriften.',
  })

  await page.goto(site.origin + '/#/action?site=' + a)
  await page.locator('.task-card .ac-open').filter({ hasText: matter.goal }).first().click()
  await page.getByRole('heading', { name: matter.goal }).waitFor()
  await visible('Frühere Aufgabe dazu: Nr. ' + String(await numberOf(old.packageId)))
  await page.getByRole('button', { name: 'Auftrag bestätigen', exact: true }).waitFor()
  await p.screens('task-confirm')
  await click('Auftrag bestätigen')
  await visible('Hat den Auftrag bestätigt')
  await page
    .getByRole('button', { name: 'Auftrag bestätigen', exact: true })
    .waitFor({ state: 'detached' })
  p.clean()

  async function numberOf(task: PackageId) {
    return (await readTask(site.db, owner, a, task)).item.number
  }
})
