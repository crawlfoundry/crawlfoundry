import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  exportService,
  exportSources,
  getAuditDetails,
  getOperation,
  startAudit,
} from '@crawlfoundry/core'
import {
  addInstruction,
  approveTask,
  removeTask,
  reviewTask,
  taskBoard,
  taskDetail,
} from '@crawlfoundry/core/tasks'
import { stopTask } from '@crawlfoundry/core/agent-starts'
import {
  actionEvents,
  askQuestion,
  bulkTasks,
  checkTask,
  claimNext,
  claimWork,
  createTask,
  findAgentRuns,
  finishTask,
  linkTask,
  listTasks,
  myClaims,
  readAgentRun,
  readTask,
  releaseWork,
  reportWork,
  restoreTask,
  linkGapTask,
  submitResult,
  taskPeople,
  taskSuggestions,
  unlinkTask,
  updateTask,
  withdrawResult,
  workSummary,
} from '@crawlfoundry/core/task-work'
import { agentImpact, workImpact } from '@crawlfoundry/core/agent-impact'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { ProposalId, ResultBody, ResultKind } from '@crawlfoundry/contracts/agents'
import type { CreateTask } from '@crawlfoundry/contracts/task-work'
import { setup, standard, type TestSystem } from '../setup.ts'

// Work with one's own agent (task_work.sql): the run belongs to whoever claims,
// questions wait for an answer, a result waits for its approval and "implemented"
// counts once a later crawl confirms it.

const day = 86_400_000
const page = 'https://garten.example/garten/'
const nothing: ResultBody = { steps: [], pages: [] }
const id = () => randomUUID()

async function crawl(t: TestSystem, worker: Awaited<ReturnType<TestSystem['worker']>>, at: number) {
  const { a, editor } = t.fixture
  const clock = () => at
  const { operationId } = await startAudit(t.app, editor, a, id(), standard, undefined, clock)
  await processAudit(worker, sampleSource, operationId, clock)
  const { auditId } = await getOperation(t.app, editor, a, operationId)
  assert.ok(auditId)
  return auditId
}

await test('tasks with an own agent', async (suite) => {
  await using t = await setup()
  const { a, c, owner, editor, reader, other } = t.fixture
  const worker = await t.worker()
  try {
    const free = (goal: string, pages: string[] = []): CreateTask => ({
      from: 'free',
      task: { goal, rationale: 'Visitors look for it.', pages },
    })
    const open = async (goal: string, pages?: string[]) =>
      (await createTask(t.app, editor, a, free(goal, pages))).packageId
    const read = (task: PackageId, since?: number) => readTask(t.app, editor, a, task, since)
    const claim = (task: PackageId, who = editor, minutes = 60) =>
      claimWork(t.app, who, a, task, { key: id(), model: 'my-model', minutes })
    const submit = async (task: PackageId, kind: ResultKind, body: Partial<ResultBody>) =>
      submitResult(t.app, editor, a, task, {
        kind,
        summary: 'Done as described',
        briefVersion: (await read(task)).detail.briefVersion,
        body: { ...nothing, ...body },
        key: id(),
      })
    const approve = async (task: PackageId, proposalId: ProposalId) => {
      const { briefVersion, revision } = await taskDetail(t.app, owner, a, task)
      const choice = { proposalId, briefVersion, revision }
      const review = await reviewTask(t.app, owner, a, task, choice)
      return approveTask(t.app, owner, a, task, { target: 'result', ...choice, ...review })
    }

    await suite.test('a free task is opened once and refused after its removal', async () => {
      const first = await createTask(t.app, editor, a, free('Write a page about compost'))
      assert.equal(first.status, 'created')
      const again = await createTask(t.app, owner, a, free('Write a  page about COMPOST'))
      assert.deepEqual(again, { status: 'same', packageId: first.packageId })
      await assert.rejects(createTask(t.app, reader, a, free('Not allowed')), { code: 'forbidden' })
      await assert.rejects(createTask(t.app, other, a, free('Foreign')), { code: 'not_found' })
      await removeTask(t.app, owner, a, first.packageId, { code: 'not_relevant', key: id() })
      const gone = await createTask(t.app, editor, a, free('Write a page about compost'))
      assert.equal(gone.status, 'dismissed')
      await assert.rejects(claim(first.packageId), { code: 'conflict' })
      assert.equal((await restoreTask(t.app, owner, a, first.packageId)).status, 'restored')
      assert.equal((await read(first.packageId)).item.lane, 'review')
      assert.equal((await claim(first.packageId)).status, 'claimed')
      await releaseWork(t.app, editor, a, first.packageId)
    })

    await suite.test('a link gap becomes one task with its reason and evidence', async () => {
      const gap = {
        domain: 'Magazin.example',
        reason: 'Links to three rivals',
        evidence: [{ label: 'shop.example', url: 'https://magazin.example/tests' }],
      }
      const made = await createTask(t.app, editor, a, linkGapTask(gap, 'en'))
      assert.equal(made.status, 'created')
      assert.deepEqual(await createTask(t.app, owner, a, linkGapTask(gap, 'de')), {
        ...made,
        status: 'same',
      })
      const { item, detail } = await read(made.packageId)
      assert.equal(item.goal, 'Win a link from Magazin.example')
      assert.equal(detail.summary?.rationale, gap.reason)
      assert.partialDeepStrictEqual(detail.stated, gap.evidence)
      await removeTask(t.app, owner, a, made.packageId, { code: 'not_relevant', key: id() })
    })

    await suite.test('claim, report, ask, answer, hand in, withdraw, approve', async () => {
      const task = await open('Explain how to prune roses')
      const held = await claim(task)
      assert.equal(held.status, 'claimed')
      assert.equal((await claim(task)).status, 'same')
      await assert.rejects(claim(task, owner), { code: 'conflict' })
      assert.deepEqual(
        (await myClaims(t.app, editor, a)).map((x) => x.runId),
        [held.runId],
      )
      assert.deepEqual(await myClaims(t.app, owner, a), [])

      const key = id()
      const note = { note: 'Read three pages', minutes: 120, key }
      const noted = await reportWork(t.app, editor, a, held.runId, note)
      assert.equal(noted.status, 'added')
      assert.ok(noted.leaseUntil > held.leaseUntil)
      assert.equal((await reportWork(t.app, editor, a, held.runId, note)).status, 'same')
      await assert.rejects(reportWork(t.app, owner, a, held.runId, { note: 'x', key: id() }), {
        code: 'conflict',
      })
      const { seq } = await askQuestion(t.app, editor, a, task, {
        question: 'Which roses?',
        options: ['Climbing', 'Shrub'],
        key: id(),
      })
      assert.ok(seq)
      let reading = await read(task)
      assert.equal(reading.item.questionOpen, true)
      assert.equal(reading.item.lane, 'review')
      assert.equal(reading.claim?.runId, held.runId)
      const mark = reading.lastStep
      const before = reading.detail.briefVersion

      const answer = { text: 'Climbing', key: id(), replyTo: seq }
      await addInstruction(t.app, owner, a, task, answer)
      assert.equal((await addInstruction(t.app, owner, a, task, answer)).status, 'same')
      await assert.rejects(addInstruction(t.app, owner, a, task, { ...answer, key: id() }), {
        code: 'conflict',
      })
      reading = await read(task, mark)
      assert.deepEqual(
        reading.detail.steps.map((s) => [s.kind, s.summary, s.replyTo]),
        [['answered', 'Climbing', seq]],
      )
      assert.equal(reading.item.questionOpen, false)
      assert.equal(reading.item.lane, 'working')

      // The answer is a new brief. A result based on the old one is refused.
      const result = {
        kind: 'instruction' as const,
        summary: 'Prune in March',
        body: { ...nothing, steps: ['Cut above an eye'] },
        key: id(),
      }
      await assert.rejects(submitResult(t.app, editor, a, task, { ...result, briefVersion: before }), {
        code: 'conflict',
      })
      const briefVersion = reading.detail.briefVersion
      const handed = await submitResult(t.app, editor, a, task, { ...result, briefVersion })
      assert.equal(handed.status, 'ready')
      assert.deepEqual(await submitResult(t.app, editor, a, task, { ...result, briefVersion }), {
        status: 'same',
        proposalId: handed.proposalId,
      })
      reading = await read(task)
      assert.equal(reading.item.resultWaiting, true)
      assert.equal(reading.claim, null)
      assert.equal(reading.detail.runs[0]?.agentId, null)
      assert.equal(reading.detail.runs[0]?.chargedCents ?? 0, 0)

      await assert.rejects(withdrawResult(t.app, owner, a, task, handed.proposalId), {
        code: 'not_found',
      })
      assert.equal((await withdrawResult(t.app, editor, a, task, handed.proposalId)).status, 'withdrawn')
      assert.equal((await read(task)).item.resultWaiting, false)
      await claim(task)
      const second = await submit(task, 'research', { steps: ['Three rivals explain it'] })
      await assert.rejects(approve(task, handed.proposalId), { code: 'conflict' })
      assert.equal((await approve(task, second.proposalId)).status, 'approved')
      reading = await read(task)
      assert.deepEqual(
        reading.detail.results.map((r) => [r.source, r.state]),
        [
          ['research', 'approved'],
          ['instruction', 'withdrawn'],
        ],
      )
      assert.deepEqual([reading.item.lane, reading.item.state], ['done', 'done'])
      await assert.rejects(claim(task), { code: 'conflict' })
    })

    await suite.test('links name lists, reports and documents of the same website', async () => {
      const task = await open('Collect terms')
      const lists = { mine: id(), foreign: id() }
      await t.admin.query(
        `INSERT INTO data.keyword_list(workspace_id,id,name,created_at,updated_at) VALUES($1,$2,'Roses',$5,$5),($3,$4,'Foreign',$5,$5)`,
        [a, lists.mine, c, lists.foreign, Date.now()],
      )
      const target = { kind: 'list' as const, target: lists.mine }
      const { linkId } = await linkTask(t.app, editor, a, task, target)
      assert.deepEqual(await linkTask(t.app, editor, a, task, target), { status: 'same', linkId })
      await assert.rejects(linkTask(t.app, editor, a, task, { ...target, target: lists.foreign }), {
        code: 'not_found',
      })
      const [found] = (await read(task)).detail.links
      assert.deepEqual([found?.kind, found?.title], ['list', 'Roses'])
      // A piece of work needs something to look at. The list is enough.
      await claim(task)
      const { proposalId } = await submit(task, 'artifact', {})
      assert.ok(proposalId)
      await unlinkTask(t.app, editor, a, task, linkId)
      assert.deepEqual((await read(task)).detail.links, [])
      const bare = await open('Collect more terms')
      await claim(bare)
      await assert.rejects(submit(bare, 'artifact', {}), { code: 'invalid_request' })
    })

    await suite.test('ten claims at most, and an ended time frees the task', async () => {
      const tasks: PackageId[] = []
      for (let i = 0; i < 11; i++) tasks.push(await open(`Task number ${String(i)}`))
      for (const { packageId } of await myClaims(t.app, editor, a))
        await releaseWork(t.app, editor, a, packageId, { note: 'Later' })
      for (const task of tasks.slice(0, 10)) await claim(task)
      await assert.rejects(claim(tasks[10] ?? assert.fail()), { code: 'limit_reached' })
      const [first] = tasks
      assert.ok(first)
      await t.admin.query(
        `UPDATE jobs.agent_run SET lease_until=$2 WHERE package_id=$1 AND state='claimed'`,
        [first, Date.now() - 1],
      )
      assert.equal((await claim(first, owner)).status, 'claimed')
      const { detail } = await read(first)
      assert.deepEqual(
        detail.steps.map((s) => s.kind),
        ['created', 'claimed', 'handedBack', 'claimed'],
      )
      // A person ends the claim of somebody else.
      assert.equal((await stopTask(t.app, editor, a, first)).status, 'stopped')
      assert.equal((await read(first)).item.running, false)
      for (const { packageId } of await myClaims(t.app, editor, a))
        await releaseWork(t.app, editor, a, packageId)
    })

    await suite.test('list, priority, people, bulk changes and the next task', async () => {
      const urgent = await open('Fix the shop', ['https://garten.example/shop'])
      await updateTask(t.app, editor, a, urgent, { priority: 'high' })
      const find = (query: object) => listTasks(t.app, editor, a, query)
      assert.deepEqual(
        (await find({ page: 'http://www.garten.example/shop/' })).items.map((i) => i.packageId),
        [urgent],
      )
      assert.equal((await find({ q: 'fix the' })).total, 1)
      assert.equal((await find({ priority: 'high' })).items[0]?.number, (await read(urgent)).item.number)
      const start = await find({ limit: 3 })
      assert.equal(start.items.length, 3)
      const rest = await find({ limit: 3, cursor: start.nextCursor ?? undefined })
      assert.ok(rest.items.every((x) => !start.items.some((y) => y.packageId === x.packageId)))
      const later = await find({ updatedSince: Date.now() + day })
      assert.equal(later.total, 0)

      const { members } = await taskPeople(t.app, owner, a)
      const person = members[0]
      assert.ok(person)
      assert.deepEqual(Object.keys(person).sort(), ['id', 'name'])
      await assert.rejects(updateTask(t.app, editor, a, urgent, { assignee: person.id }), {
        code: 'forbidden',
      })
      await updateTask(t.app, owner, a, urgent, { assignee: person.id })
      assert.equal((await find({ assignee: person.id })).total, 1)

      const next = { key: id() }
      const taken = await claimNext(t.app, editor, a, next)
      assert.equal(taken?.packageId, urgent)
      await releaseWork(t.app, editor, a, urgent)
      const nothing = { key: id(), page: 'https://garten.example/none' }
      assert.equal(await claimNext(t.app, editor, a, nothing), null)

      const change = { action: 'priority', priority: 'low' } as const
      const missing = id() as PackageId
      assert.deepEqual(await bulkTasks(t.app, editor, a, { packageIds: [urgent, missing], change }), {
        changed: [urgent],
        skipped: [{ packageId: missing, reason: 'not_found' }],
      })
      const away = { action: 'remove', code: 'already_done', key: id() } as const
      await bulkTasks(t.app, owner, a, { packageIds: [urgent], change: away })
      assert.equal((await read(urgent)).item.state, 'declined')
      await bulkTasks(t.app, owner, a, { packageIds: [urgent], change: { action: 'restore' } })
      assert.equal((await read(urgent)).item.state, 'open')
    })

    await suite.test('runs are found by state, task and time and read one by one', async () => {
      const task = await open('Answer the reviews')
      await claim(task)
      await submitResult(t.app, editor, a, task, {
        ...{ kind: 'research', summary: 'Three reviews wait.', briefVersion: 1, key: id() },
        body: { ...nothing, steps: ['One is about delivery.'] },
      })
      const find = (query: object) => findAgentRuns(t.app, reader, a, query)
      const all = await find({ limit: 200 })
      const first = await find({ limit: 1 })
      assert.equal(first.items[0]?.packageId, task)
      const rest = await find({ limit: 200, cursor: first.nextCursor ?? undefined })
      assert.deepEqual([...first.items, ...rest.items], all.items)
      assert.equal(rest.nextCursor, null)
      const own = await find({ packageId: task, states: ['completed'] })
      const [run] = own.items
      assert.ok(run && own.items.length === 1)
      assert.equal((await find({ packageId: task, states: ['failed'] })).items.length, 0)
      assert.equal((await find({ to: run.createdAt - 1, packageId: task })).items.length, 0)
      const one = await readAgentRun(t.app, reader, a, run.runId)
      assert.deepEqual(
        [one.steps.map((step) => step.kind), one.results.map((result) => result.source)],
        [['claimed', 'submitted'], ['research']],
      )
      await assert.rejects(readAgentRun(t.app, other, c, run.runId), { code: 'not_found' })
      const period = { from: '2026-01-01', to: '2027-01-01' }
      const website = await agentImpact(t.app, reader, a)
      assert.deepEqual([website.search, website.previousPeriod], [null, null])
      await assert.rejects(agentImpact(t.app, other, a), { code: 'not_found' })
      const impact = await workImpact(t.app, reader, a, { period, interval: 'month' })
      assert.deepEqual([impact.current.live, impact.series?.length], [0, 13])

      // The result waits longest for a person, so it comes before any new work.
      const compare = { from: '2025-01-01', to: '2025-12-31' }
      const summary = await workSummary(t.app, reader, a, { period, compare })
      const tasks = await listTasks(t.app, reader, a, { limit: 500 })
      const waiting = tasks.items.filter((item) => item.resultWaiting)
      assert.equal(summary.results, waiting.length)
      assert.equal(summary.next?.step, 'approve')
      assert.ok(waiting.some((item) => item.packageId === summary.next?.packageId))
      assert.equal(summary.open, tasks.items.filter((item) => item.lane !== 'done').length)
      assert.deepEqual([summary.created.value > 0, summary.created.previous], [true, 0])
      assert.deepEqual(summary.live, { value: 0, previous: 0 })
      await assert.rejects(workSummary(t.app, other, a, { period, compare }), { code: 'not_found' })

      const files = exportService(t.app, exportSources(t.app))
      const file = await files.create(reader, a, { kind: 'actions.tasks', format: 'json' })
      assert.equal(file.rows, tasks.total)
      const measured = { kind: 'actions.impact', filter: { period } }
      assert.equal((await files.create(reader, a, measured)).rows, 0)
      await assert.rejects(files.create(other, a, { kind: 'actions.tasks' }), { code: 'not_found' })
    })

    await suite.test('"implemented" waits for the next crawl', async () => {
      const auditId = await crawl(t, worker, Date.now() - 2 * day)
      const { pages } = await getAuditDetails(t.app, editor, { workspaceId: a, auditId })
      const issue = pages.flatMap((p) => p.findings.map((f) => ({ ...f, urlId: p.urlId })))[0]
      assert.ok(issue)
      const finding = { auditId, urlId: issue.urlId, rule: issue.rule }
      const { packageId } = await createTask(t.app, editor, a, { from: 'finding', finding })
      const known = await createTask(t.app, owner, a, { from: 'finding', finding })
      assert.deepEqual(known, { status: 'same', packageId })
      const plain = await open('Add a photo', [page])
      for (const task of [packageId, plain]) {
        await claim(task)
        const { proposalId } = await submit(task, 'implemented', {})
        await approve(task, proposalId)
        const { item } = await read(task)
        assert.deepEqual([item.lane, item.state], ['planned', 'waiting'])
        assert.equal((await checkTask(t.app, editor, a, task)).state, 'waiting')
      }
      await crawl(t, worker, Date.now() + 60_000)
      const checked = await read(packageId)
      assert.deepEqual([checked.item.lane, checked.item.state], ['review', 'still_present'])
      assert.equal(checked.detail.steps.at(-1)?.kind, 'checked')
      assert.equal((await read(plain)).item.lane, 'done')
      const events = await actionEvents(t.app, editor, a, 0)
      assert.ok(events.some((e) => e.kind === 'not_live' && e.packageId === packageId))
      assert.ok(events.every((e) => e.number > 0))
    })

    await suite.test('a person finishes a free task, the board shows it', async () => {
      const task = await open('Call the printer')
      await finishTask(t.app, owner, a, task, true)
      const board = await taskBoard(t.app, reader, a)
      assert.equal(board.free.find((x) => x.packageId === task)?.state, 'done')
      await finishTask(t.app, owner, a, task, false)
      assert.equal((await read(task)).item.state, 'open')
      await assert.rejects(finishTask(t.app, reader, a, task, true), { code: 'forbidden' })
    })

    await suite.test('suggestions become tasks one by one', async () => {
      assert.deepEqual(await taskSuggestions(t.app, editor, a), [])
      for (const [i, phrase] of ['rosen schneiden', 'kompost anlegen'].entries()) {
        const keyword = id()
        const at = Date.now() - day
        await t.admin.query(
          `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
           VALUES ($1,$2,$3,$3,'DE','de','desktop','google','','manual',true,'{}',$4,$4)`,
          [a, keyword, phrase, at],
        )
        await t.admin.query(
          `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
           VALUES ($1,$2,'serp',$3,'manual','{}'::jsonb,100,$4,$5)`,
          [a, keyword, at, 5 + i, page],
        )
      }
      const found = await taskSuggestions(t.app, editor, a)
      assert.equal(found.length, 2)
      const [first] = found
      assert.ok(first)
      const made = await createTask(t.app, editor, a, { from: 'suggestion', ref: first.ref })
      assert.equal(made.status, 'created')
      assert.equal((await read(made.packageId)).item.source, 'ranking')
      assert.equal((await taskSuggestions(t.app, editor, a)).length, 1)
      await assert.rejects(createTask(t.app, editor, a, { from: 'suggestion', ref: 'unknown' }), {
        code: 'not_found',
      })
    })
  } finally {
    await worker.close()
  }
})
