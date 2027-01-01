import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { TaskDetail } from '@crawlfoundry/contracts/agents'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { taskImpact } from '@crawlfoundry/core/agent-impact'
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
import { accessibility, windowEverywhere, windowFits } from './checks.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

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

await test('one manual task measures every selected page once and keeps them when changing the assignee', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog, click } = p
  const { a, org, owner } = site.fixture
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, agent('technical_maker', 1500)))
  await page.goto(site.origin + '/#/action?site=' + a)
  await page.locator('.page-head').getByRole('button', { name: 'Aufgabe anlegen' }).click()
  const create = dialog.getByRole('button', { name: 'Anlegen', exact: true })
  const first = dialog.getByRole('combobox', { name: 'Auf welcher Seite?' })
  const self = dialog.getByText('Ich selbst', { exact: true })
  const add = dialog.getByRole('button', { name: 'Weitere Seite hinzufügen' })
  const other = dialog.getByRole('textbox', { name: 'Weitere Seiten auf garten.example' })
  const goal = 'Startseite und Preise überarbeiten'
  await dialog.getByRole('textbox', { name: 'Was soll passieren?' }).fill(goal)
  await first.fill('https://garten.example/preise?test=1')
  await dialog.getByText(/Wähle einen Vorschlag/).waitFor()
  assert.equal(await first.getAttribute('aria-invalid'), 'true')
  assert.ok(await create.isDisabled())
  await first.fill('/' + 'x'.repeat(1200))
  await dialog.getByText(/Die vollständige Adresse darf/).waitFor()
  assert.ok(await create.isDisabled())
  await first.fill('/')
  await self.click()
  await add.click()
  await other.waitFor()
  assert.equal(await other.evaluate((field) => field === document.activeElement), true)
  assert.ok(await create.isDisabled())
  for (const invalid of [
    '//fremd.example/',
    '/preise?test=1',
    '/preise#oben',
    'https://fremd.example/',
    'https://garten.example.fremd.example/preise',
    'https://fremd.example@garten.example/preise',
    'https://garten.example:3333/preise',
    'https://garten.example//fremd.example',
  ]) {
    await other.fill(invalid)
    await dialog.getByText(/Zeile 1 braucht einen Pfad/).waitFor()
    assert.ok(await create.isDisabled())
  }
  await other.fill('/')
  await dialog.getByText('Die Seite in Zeile 1 ist schon dabei.').waitFor()
  await other.fill('/preise/\nhttps://www.garten.example/preise')
  await dialog.getByText('Die Seite in Zeile 2 ist schon dabei.').waitFor()
  assert.ok(await create.isDisabled())
  const paths = Array.from({ length: 50 }, (_, i) => '/seite-' + i)
  await other.fill(paths.join('\n'))
  await dialog.getByText('Wähle insgesamt höchstens 50 Seiten.').waitFor()
  assert.ok(await create.isDisabled())
  await other.fill(paths.slice(1).join('\n'))
  await dialog.getByText(/50 von 50 Seiten/).waitFor()
  assert.ok(await create.isEnabled())
  await other.fill('/preise')
  await dialog.getByRole('radio').first().check()
  await dialog.getByText(/Ein Agent übernimmt eine Seite/).waitFor()
  assert.ok(await create.isDisabled())
  await self.click()
  assert.equal(await other.inputValue(), '/preise')
  await dialog.getByRole('radio').first().check()
  await dialog.getByRole('button', { name: 'Weitere Seiten verwerfen' }).click()
  assert.equal(await first.inputValue(), '/')
  assert.ok(await create.isEnabled())
  await self.click()
  await add.click()
  await other.fill('https://garten.example/preise')
  await first.fill('')
  await dialog.getByText('Wähle zuerst eine Seite dieser Website.').waitFor()
  assert.equal(await first.getAttribute('aria-invalid'), 'true')
  assert.equal(await other.getAttribute('aria-invalid'), null)
  assert.ok(await create.isDisabled())
  await first.fill('https://garten.example/')
  await first.press('Tab')
  await dialog.getByText(/2 von 50 Seiten/).waitFor()
  await windowEverywhere(page, 'aufgabe-mehrere-seiten')
  await accessibility(page)
  const longPage = 'https://garten.example/' + 'a'.repeat(410)
  await first.fill(longPage)
  await first.press('Tab')
  assert.equal(await first.inputValue(), longPage)
  const receipt = page.waitForResponse(
    (r) => r.url().endsWith('/tasks') && r.request().method() === 'POST',
  )
  await create.click()
  const { packageId } = TaskCreated.parse(await (await receipt).json())
  await page.getByRole('heading', { name: goal }).waitFor()
  const pages = [longPage, 'https://garten.example/preise']
  for (const url of pages) await page.locator('.ac-found').getByText(url, { exact: true }).waitFor()
  await click('Als umgesetzt markieren')
  await page.getByRole('button', { name: 'Wieder öffnen', exact: true }).waitFor()
  await page.locator('.ac-who').getByText('Dir oder deinem Team').waitFor()
  assert.doesNotMatch(await page.locator('.ac-who').innerText(), /Noch niemand/)
  const { measurement } = await taskImpact(site.db, owner, a, packageId)
  assert.equal(measurement?.source, 'manual')
  assert.deepEqual(measurement?.pages, pages)

  await page.goto(site.origin + '/account')
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  await page.goto(site.origin + '/#/action?site=' + a)
  await page.locator('.page-head').getByRole('button', { name: 'Create task' }).click()
  await dialog.getByRole('textbox', { name: 'What should happen?' }).fill('Update prices')
  await dialog.getByText('Myself', { exact: true }).click()
  const primary = dialog.getByRole('combobox', { name: 'On which page?' })
  await primary.fill('/pricing')
  await primary.press('Tab')
  await dialog.getByRole('button', { name: 'Add another page' }).press('Enter')
  const list = dialog.getByRole('textbox', { name: 'More pages on garten.example' })
  await list.fill('/pricing/')
  await dialog.getByText('The page on line 1 is already included.').waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await windowFits(page, 'Task pages, duplicate')
  await list.fill('/de/pricing')
  await dialog.getByText(/2 of 50 pages/).waitFor()
  await windowEverywhere(page, 'task-pages')
  await accessibility(page)
  await list.press('Escape')
  await page
    .getByRole('group', { name: 'Discard your entries?' })
    .getByRole('button', { name: 'Discard', exact: true })
    .click()
  await dialog.waitFor({ state: 'detached' })
  p.clean()
})

await test('a person writes a task in three fields and finds it on its own page', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, dialog } = p
  const { a, org, owner } = site.fixture
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, agent('content_maker', 1500)))
  await site.db.write(owner, (tx) => agents.configureAgent(tx, org, agent('technical_maker', 1500)))
  const start = page.locator('.page-head').getByRole('button', { name: 'Aufgabe anlegen' })
  await page.goto(site.origin + '/#/action?site=' + a)
  await start.click()
  const goal = dialog.getByRole('textbox', { name: 'Was soll passieren?' })
  const create = dialog.getByRole('button', { name: 'Anlegen', exact: true })
  assert.equal(await create.isDisabled(), true)
  assert.equal(await dialog.getByRole('radio').count(), 3)
  await goal.fill('Preise auf der Seite Garten ergänzen')
  await dialog.getByRole('combobox', { name: 'Auf welcher Seite?' }).fill('/garten/')
  await page.keyboard.press('Escape')
  await dialog.getByText('Der Agent startet erst nach deiner Freigabe.').waitFor()
  await dialog.getByText('Ich selbst').click()
  await dialog.getByText('Du setzt die Aufgabe selbst auf erledigt.').waitFor()
  await windowEverywhere(page, 'aufgabe')
  await accessibility(page)
  await create.click()
  await page.getByRole('heading', { name: 'Preise auf der Seite Garten ergänzen' }).waitFor()
  await page.getByText('Selbst angelegt. Eine Person erledigt das ohne Agent.').first().waitFor()

  // An agent without an open task offers the same window, with itself chosen.
  await page.goto(site.origin + '/#/action?action=agenten&site=' + a)
  const idle = page.getByRole('button', { name: /^Aufgabe anlegen für .+$/ })
  await idle.first().waitFor()
  await p.screens('agents-new-task')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await p.screens('agents-new-task-dark')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await idle.first().click()
  assert.equal(await dialog.getByRole('radio').first().isChecked(), true)
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await dialog.waitFor({ state: 'detached' })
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
