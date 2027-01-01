import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { PackageId } from '@crawlfoundry/contracts/access'
import { Created, TaskList } from '@crawlfoundry/contracts/agent/actions'
import { getAuditDetails, getOperation, startAudit } from '@crawlfoundry/core'
import { approveTask, reviewTask, taskBoard, taskDetail } from '@crawlfoundry/core/tasks'
import {
  claimWork,
  createTask,
  finishTask,
  listTasks,
  readTask,
  submitResult,
  taskPeople,
  updateTask,
} from '@crawlfoundry/core/task-work'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { agentServer } from '../agent.ts'
import { setup, standard, type TestSystem } from '../setup.ts'

const root = 'https://garten.example'

async function open(t: TestSystem, goal: string, pages: string[] = []) {
  const { owner, a } = t.fixture
  const task = { goal, rationale: 'Besucher finden die Seite leichter.', pages }
  return (await createTask(t.app, owner, a, { from: 'free', task })).packageId
}

// Bulk fixture like legacy-limits.test.ts, with one user brief per task.
async function fill(t: TestSystem, count: number, done: boolean, at = Date.now()) {
  const { a, owner } = t.fixture
  const result = await t.admin.query(
    `WITH added AS (
       INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,decision,decided_at,decided_by)
       SELECT $1::uuid,$2::text,'free:'||lpad(to_hex(n),64,'0'),$3::bigint-$4::integer+n,
         CASE WHEN $5::boolean THEN 'applied' END,CASE WHEN $5 THEN $3::bigint END,CASE WHEN $5 THEN $2::text END
       FROM generate_series(1,$4::integer) n RETURNING workspace_id,id,creator,created_at,number
     )
     INSERT INTO data.work_brief(workspace_id,package_id,version,body,reason,actor,requester,created_at)
     SELECT workspace_id,id,1,data.brief_default('user',created_at)||
       jsonb_build_object('goal','Seite '||number,'rationale','Titel prüfen'),
       'created','user:'||creator,'user:'||creator,created_at FROM added`,
    [a, owner.subject, at, count, done],
  )
  assert.equal(result.rowCount, count)
}

async function audit(t: TestSystem, worker: Awaited<ReturnType<TestSystem['worker']>>, at: number) {
  const { editor, a } = t.fixture
  const clock = () => at
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard, undefined, clock)
  await processAudit(worker, sampleSource, operationId, clock)
  const { auditId } = await getOperation(t.app, editor, a, operationId)
  assert.ok(auditId)
  return auditId
}

async function recheck(newer: number) {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const worker = await t.worker()
  try {
    const auditId = await audit(t, worker, Date.now() - 2 * 86_400_000)
    const { pages } = await getAuditDetails(t.app, editor, { workspaceId: a, auditId })
    const finding = pages.flatMap(({ urlId, findings }) =>
      findings.map(({ rule }) => ({ auditId, urlId, rule })),
    )[0]
    assert.ok(finding)
    const { packageId } = await createTask(t.app, editor, a, { from: 'finding', finding })
    await claimWork(t.app, editor, a, packageId, { key: randomUUID(), model: 'my-model' })
    const { detail } = await readTask(t.app, editor, a, packageId)
    const { proposalId } = await submitResult(t.app, editor, a, packageId, {
      kind: 'implemented',
      summary: 'Änderung veröffentlicht',
      briefVersion: detail.briefVersion,
      body: { steps: [], pages: [] },
      key: randomUUID(),
    })
    const { briefVersion, revision } = await taskDetail(t.app, owner, a, packageId)
    const choice = { proposalId, briefVersion, revision }
    const { key, expiresAt } = await reviewTask(t.app, owner, a, packageId, choice)
    await approveTask(t.app, owner, a, packageId, { target: 'result', ...choice, key, expiresAt })
    const before = await readTask(t.app, editor, a, packageId)
    assert.equal(before.item.state, 'waiting')
    await fill(t, newer, true, before.item.changedAt + 1000)
    await audit(t, worker, Date.now() + 60_000)
    const { item, detail: checked } = await readTask(t.app, editor, a, packageId)
    assert.deepEqual(
      [item.state, checked.steps.at(-1)?.kind],
      ['still_present', 'checked'],
      'Der reguläre Crawl muss den unveränderten Befund trotz neuerer freier Aufgaben prüfen.',
    )
  } finally {
    await worker.close()
  }
}

for (const control of [true, false]) {
  const name = (title: string) => title + (control ? ' (Kontrollfall)' : '')

  for (const [input, path] of [
    [root, '/'],
    ['HTTPS://garten.example/garten/', '/garten/'],
  ] as const) {
    await test(name('Seite aus ' + input + ' bleibt bis zum Crawl offen'), async () => {
      await using t = await setup()
      const { a, owner } = t.fixture
      await using server = await agentServer(t)
      const reply = await server.call(await server.connect('mcp'), 'actions_save', {
        site: a,
        action: 'create',
        goal: 'Titel prüfen',
        rationale: 'Bessere Orientierung',
        pages: [control ? root + path : input],
      })
      assert.equal(reply.status, 200)
      const task = PackageId.parse(Created.parse(reply.body.data).task)
      const { briefVersion } = await taskDetail(t.app, owner, a, task)
      await updateTask(t.app, owner, a, task, { confirm: briefVersion })
      await finishTask(t.app, owner, a, task, true)
      const { item } = await readTask(t.app, owner, a, task)
      assert.deepEqual(
        [item.pages, item.state],
        [[root + path], 'waiting'],
        'Die eigene Seite muss erhalten bleiben und auf den nächsten Crawl warten.',
      )
    })
  }

  await test(name('Pfade mit anderer Großschreibung bleiben getrennt'), async () => {
    await using t = await setup()
    const { owner, a } = t.fixture
    const first = await open(t, 'Titel prüfen', [root + '/A'])
    const page = control ? '/b' : '/a'
    const matches = await listTasks(t.app, owner, a, { page })
    const second = await open(t, 'Titel prüfen', [root + page])
    assert.deepEqual(
      [matches.total, second !== first],
      [0, true],
      'Der Seitenfilter darf /A nicht treffen und die zweite Seite braucht eine eigene Aufgabe.',
    )
  })

  await test(name('Suche erreicht auch die 301. freie Aufgabe'), async () => {
    await using t = await setup()
    const { a, owner } = t.fixture
    const oldest = await open(t, 'Archivprobe')
    await finishTask(t.app, owner, a, oldest, true)
    await fill(t, control ? 299 : 300, true, Date.now() + 1000)
    assert.equal((await readTask(t.app, owner, a, oldest)).item.goal, 'Archivprobe')
    const page = await listTasks(t.app, owner, a, { q: 'Archivprobe', limit: 500 })
    assert.deepEqual(
      page.items.map((row) => row.packageId),
      [oldest],
      'Die einzeln lesbare Archivprobe muss auch nach 300 neueren Aufgaben auffindbar sein.',
    )
  })

  for (const field of ['Priorität', 'Zuständigkeit'] as const) {
    await test(name(field + ' im Änderungsabruf'), async () => {
      await using t = await setup()
      const { a, owner } = t.fixture
      const task = await open(t, 'Verweise prüfen')
      const { item } = await readTask(t.app, owner, a, task)
      const [person] = (await taskPeople(t.app, owner, a)).members
      assert.ok(person)
      const patch = field === 'Priorität' ? { priority: 'high' as const } : { assignee: person.id }
      await delay(5)
      await updateTask(t.app, owner, a, task, patch)
      assert.equal((await listTasks(t.app, owner, a, patch)).total, 1)
      await using server = await agentServer(t)
      const reply = await server.call(await server.connect('mcp'), 'actions_list', {
        site: a,
        view: 'tasks',
        changedSince: new Date(item.changedAt + (control ? 0 : 1)).toISOString(),
      })
      assert.equal(reply.status, 200)
      assert.deepEqual(
        TaskList.parse(reply.body.data).items.map((row) => row.id),
        [task],
        'Eine Änderung der ' + field + ' muss seit dem letzten Abruf sichtbar sein.',
      )
    })
  }

  await test(name('Wiederöffnen wahrt das Limit von 200'), async () => {
    await using t = await setup()
    const { owner, a } = t.fixture
    const task = await open(t, 'Titel prüfen')
    await finishTask(t.app, owner, a, task, true)
    await fill(t, control ? 199 : 200, false)
    const reopen = finishTask(t.app, owner, a, task, false)
    if (control) {
      assert.equal((await reopen).status, 'changed')
    } else {
      await assert.rejects(
        reopen,
        { code: 'limit_reached' },
        'Bei 200 offenen Aufgaben muss Wiederöffnen abgelehnt werden.',
      )
    }
    assert.equal((await readTask(t.app, owner, a, task)).item.state, control ? 'open' : 'done')
  })

  await test(name('300 neuere Umsetzungen verdrängen keine Nachprüfung'), () =>
    recheck(control ? 299 : 300),
  )

  await test(name('Board bleibt mit 5.001 Aufgaben lesbar'), async () => {
    await using t = await setup()
    const { a, owner } = t.fixture
    await fill(t, control ? 4999 : 5000, true, Date.now() - 1000)
    const recent = await open(t, 'Aktueller Titel')
    await assert.doesNotReject(async () => {
      const board = await taskBoard(t.app, owner, a)
      assert.ok(board.free.some((row) => row.packageId === recent))
      assert.equal(board.more, true)
    }, 'Die erste Boardseite muss auch mit über 5.000 Aufträgen die neueste Aufgabe liefern.')
  })
}
