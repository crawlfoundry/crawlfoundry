import { studyService } from '@crawlfoundry/core/competitor-study'
import { savedStudy } from '../capabilities/competitors.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  decidePackage,
  decideSuggestion,
  reviewSuggestions,
  suggestionArchive,
  suggestionCount,
  auditSuggestions,
  changeModule,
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
import { TaskBrief } from '@crawlfoundry/contracts/agent/actions'
import { agentServer, without, type Reply } from '../agent.ts'
import { gardenAudit } from './content-fixture.ts'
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
      const { key, expiresAt } = await reviewTask(t.app, owner, a, task, choice)
      return approveTask(t.app, owner, a, task, { target: 'result', ...choice, key, expiresAt })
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
      const firstClaim = { key: id(), model: 'my-model' }
      const held = await claimWork(t.app, editor, a, task, firstClaim)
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
      await assert.rejects(submit(task, 'instruction', { steps: ['Guess'] }), { code: 'conflict' })
      await assert.rejects(askQuestion(t.app, editor, a, task, { question: 'Again?', key: id() }), {
        code: 'conflict',
      })
      const waiting = { note: 'Still waiting', key: id() }
      await reportWork(t.app, editor, a, task, waiting)
      const questionOpen = async () =>
        (await actionEvents(t.app, editor, a, 0)).some(
          (event) => event.packageId === task && event.kind === 'question_open',
        )
      assert.equal(await questionOpen(), true)
      reading = await read(task)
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
      assert.equal(await questionOpen(), false)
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
        content: handed.content,
      })
      await assert.rejects(
        submitResult(t.app, editor, a, task, { ...result, briefVersion, summary: 'Different' }),
        { code: 'conflict' },
      )
      assert.equal(handed.content.reason, 'no_text')
      reading = await read(task)
      assert.equal(reading.item.resultWaiting, true)
      await assert.rejects(claim(task, owner), { code: 'conflict' })
      assert.equal(reading.claim, null)
      assert.equal(reading.detail.runs[0]?.agentId, null)
      assert.equal(reading.detail.runs[0]?.chargedCents ?? 0, 0)

      await assert.rejects(withdrawResult(t.app, owner, a, task, handed.proposalId), {
        code: 'not_found',
      })
      assert.equal((await withdrawResult(t.app, editor, a, task, handed.proposalId)).status, 'withdrawn')
      assert.equal((await read(task)).item.resultWaiting, false)
      await claim(task)
      await assert.rejects(claimWork(t.app, editor, a, task, firstClaim), { code: 'conflict' })
      await assert.rejects(reportWork(t.app, editor, a, task, waiting), { code: 'conflict' })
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
      const take = () => claimNext(t.app, editor, a, next)
      const [taken, retry] = await Promise.all([take(), take()])
      assert.equal(taken?.packageId, urgent)
      assert.equal(retry?.runId, taken?.runId)
      assert.equal((await myClaims(t.app, editor, a)).length, 1)
      await assert.rejects(claimNext(t.app, editor, a, { ...next, minutes: 120 }), { code: 'conflict' })
      await releaseWork(t.app, editor, a, urgent)
      await assert.rejects(take(), { code: 'conflict' })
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
          [a, keyword, at, 5 + i, i ? page + 'kompost' : page],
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
      await removeTask(t.app, owner, a, made.packageId, {
        code: 'wrong_finding',
        note: 'Already targets this page',
        key: id(),
      })
      assert.equal((await taskSuggestions(t.app, editor, a)).length, 1)
      await t.admin.query(
        `UPDATE data.keyword_reading SET landing=$2 WHERE workspace_id=$1 AND keyword_id=(
           SELECT keyword_id FROM data.data_evidence WHERE workspace_id=$1 AND package_id=$3 AND baseline)`,
        [a, page + 'other', made.packageId],
      )
      assert.ok((await taskSuggestions(t.app, editor, a)).some(({ ref }) => ref === first.ref))
      const next = await createTask(t.app, editor, a, { from: 'suggestion', ref: first.ref })
      assert.equal(next.status, 'created')
      assert.equal(next.previousId, made.packageId)
      await assert.rejects(createTask(t.app, editor, a, { from: 'suggestion', ref: 'unknown' }), {
        code: 'not_found',
      })
    })

    await suite.test('a changed page invalidates the review even under the same proposal', async () => {
      const task = await open('Review the new text')
      await claim(task)
      const result = await submit(task, 'instruction', {
        steps: ['Update the page'],
        pages: [{ url: page, after: 'Rosen pflegen' }],
      })
      const { briefVersion, revision } = await taskDetail(t.app, owner, a, task)
      const choice = { proposalId: result.proposalId, briefVersion, revision }
      const ticket = await reviewTask(t.app, owner, a, task, choice)
      assert.equal(ticket.content.state, 'unchecked')
      assert.equal(ticket.content.reason, 'no_facts')
      await t.admin.query(
        `UPDATE data.change_proposal SET instruction=jsonb_set(instruction,'{pages,0,after}',to_jsonb($2::text))
         WHERE id=$1`,
        [result.proposalId, 'Rosen im Herbst pflegen'],
      )
      await assert.rejects(
        approveTask(t.app, owner, a, task, {
          target: 'result',
          ...choice,
          key: ticket.key,
          expiresAt: ticket.expiresAt,
        }),
        { code: 'conflict' },
      )
      assert.notEqual(
        (await reviewTask(t.app, owner, a, task, choice)).content.checksum,
        ticket.content.checksum,
      )
    })

    await suite.test('a number without a link needs no exception', async () => {
      const task = await open('Report the new date')
      await claim(task)
      const { proposalId, content } = await submit(task, 'instruction', {
        steps: ['Update the guide'],
        pages: [{ url: page, before: 'Old 2025', after: 'Old 2025\n\nGuide 2027' }],
      })
      assert.deepEqual(content.unproven, [{ page, paragraph: 2, quote: 'Guide 2027' }])
      const { briefVersion, revision } = await taskDetail(t.app, owner, a, task)
      const choice = { proposalId, briefVersion, revision }
      const { key, expiresAt } = await reviewTask(t.app, owner, a, task, choice)
      const input = { target: 'result' as const, ...choice, key, expiresAt }
      await assert.rejects(approveTask(t.app, owner, a, task, { ...input, override: true }), {
        code: 'conflict',
      })
      assert.equal((await approveTask(t.app, owner, a, task, input)).status, 'approved')
      const detail = await taskDetail(t.app, owner, a, task)
      assert.ok(!detail.steps.some((step) => step.summary === 'Content override'))
    })

    await suite.test('without knowledge access only the submitted text is visible', async () => {
      await changeModule(t.app, owner, a, {
        feature: 'knowledge',
        level: 'organization',
        enabled: false,
        version: 0,
      })
      const task = await open('Hand in without knowledge')
      await claim(task)
      const { content } = await submit(task, 'instruction', {
        steps: ['Add the team size'],
        pages: [{ url: page, after: 'Unser Team hat 15 Gärtner.' }],
      })
      assert.equal(content.state, 'unchecked')
      assert.equal(content.reason, 'disabled')
      assert.deepEqual(content.conflicts, [])
      assert.equal(content.unproven[0]?.page, page)
    })
  } finally {
    await worker.close()
  }
})

await test('wrong findings follow the page and rule across audits until restored or changed', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const worker = await t.worker()
  try {
    const first = await crawl(t, worker, Date.now() - 2 * day)
    const { pages } = await getAuditDetails(t.app, owner, { workspaceId: a, auditId: first })
    const issue = pages.flatMap((p) => p.findings)[0]
    assert.ok(issue)
    const open = (auditId: typeof first) =>
      createTask(t.app, owner, a, {
        from: 'finding',
        finding: { auditId, urlId: issue.urlId, rule: issue.rule },
      })
    const { packageId } = await open(first)
    const report = () =>
      removeTask(t.app, owner, a, packageId, {
        code: 'wrong_finding',
        note: 'This heading is intentional.',
        key: id(),
      })
    await assert.rejects(
      removeTask(t.app, owner, a, packageId, { code: 'wrong_finding', note: ' ', key: id() }),
      { code: 'invalid_request' },
    )
    await assert.rejects(
      removeTask(t.app, owner, b, packageId, { code: 'wrong_finding', note: 'Other site', key: id() }),
      { code: 'not_found' },
    )
    await report()
    await restoreTask(t.app, owner, a, packageId)
    assert.equal((await open(first)).status, 'same')
    await report()
    const second = await crawl(t, worker, Date.now() - day)
    assert.deepEqual(await open(second), { status: 'dismissed', packageId })
    const version = await t.admin.query(
      `SELECT data.reading_key(p,r.rule_version) <> data.reading_key(p,r.rule_version+1) AS changed
       FROM data.audit_page p JOIN data.audit r ON r.workspace_id=p.workspace_id AND r.id=p.audit_id
       WHERE p.workspace_id=$1 AND p.audit_id=$2 AND p.url_id=$3`,
      [a, second, issue.urlId],
    )
    assert.deepEqual(version.rows, [{ changed: true }])
    await t.admin.query(
      `UPDATE data.audit_page SET content_score=jsonb_set(coalesce(content_score,'[]'),'{0}','"changed"')
       WHERE workspace_id=$1 AND audit_id=$2 AND url_id=$3`,
      [a, second, issue.urlId],
    )
    assert.equal((await open(second)).status, 'created')
  } finally {
    await worker.close()
  }
})

await test('study adoption rechecks its site, keeps one task and exports only visible evidence', async () => {
  await using t = await setup()
  const { owner, reader, a, b, org } = t.fixture
  const service = studyService(t.app)
  const { run } = await savedStudy({ ...t, owner, site: a, org })
  const id = run.id
  await assert.rejects(service.detail(owner, b, { id }), { code: 'not_found' })
  const target = { id, idea: 'feature:tables', page: '/' }
  await assert.rejects(service.target(reader, a, target), { code: 'forbidden' })
  await assert.rejects(service.target(owner, a, { ...target, page: 'https://radhaus.beispiel/' }))
  const idea = await service.target(owner, a, target)
  assert.ok(idea.ref)
  const input = { from: 'suggestion', ref: idea.ref } as const
  await assert.rejects(createTask(t.app, reader, a, input), { code: 'forbidden' })
  await assert.rejects(createTask(t.app, owner, b, input), { code: 'not_found' })
  const tasks = await Promise.all([
    createTask(t.app, owner, a, input),
    createTask(t.app, owner, a, input),
  ])
  assert.equal(tasks[0].packageId, tasks[1].packageId)
  // Every way out names the idea, the competitor and the first step, and the check only once.
  const task = await readTask(t.app, owner, a, tasks[0].packageId)
  assert.partialDeepStrictEqual(task.item, {
    ...{ source: 'study', title: 'Vergleiche als Tabelle zeigen', subject: run.scope.host },
  })
  const brief = JSON.stringify(task)
  assert.match(brief, /Erster Schritt: /)
  assert.match(brief, /geschätzte Besuche im Monat am /)
  assert.doesNotMatch(brief, /Prüfkriterium/)
  const files = exportService(t.app, exportSources(t.app))
  const query = { kind: 'competitors.study', format: 'json', filter: { id } } as const
  await assert.rejects(files.create(owner, b, query), { code: 'not_found' })
  const file = await files.create(owner, a, query)
  const opened = await files.open(owner, a, file.id)
  const chunks: Uint8Array[] = []
  for await (const chunk of opened.body) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString()
  assert.match(text, /"section":"strategy"/)
  assert.match(text, /"section":"pattern"/)
  assert.doesNotMatch(text, /packageId|sourceKeys|requestId|generation|inputHash|<main>/)
  assert.equal(text.includes(id), false)
  await removeTask(t.app, owner, a, tasks[0].packageId, {
    code: 'wrong_finding',
    note: 'Not relevant',
    key: randomUUID(),
  })
  assert.equal(
    (await taskSuggestions(t.app, owner, a)).some(({ ref }) => ref === input.ref),
    false,
  )
})

await test('three sources and their exact 404 target form one task with both rules', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const link = '<a href="/weg">Ziel</a>'
  // A link on every fifth page counts as one of the template and is reported once.
  const rest = Array.from({ length: 14 }, (_, i) => '/beet-' + i)
  const others = rest.map((path) => '<a href="' + path + '">Beet</a>').join('')
  await gardenAudit(t, {
    '/': '<a href="/a">A</a><a href="/b">B</a>' + others + link,
    '/a': link,
    '/b': link,
    ...Object.fromEntries(rest.map((path) => [path, '<p>Beet</p>'])),
  })
  const cards = async () =>
    (await reviewSuggestions(t.app, owner, a)).items.filter(
      ({ statement: s }) => s.code === 'reviewIssue' && ['link_broken', 'http_error'].includes(s.rule),
    )
  const found = await cards()
  assert.equal(found.length, 1)
  assert.deepEqual(new Set(found[0]?.pages), new Set(['/weg', '/', '/a', '/b']))
  const saved = await decideSuggestion(t.app, owner, a, { kind: 'plan', refs: [found[0]!.ref] })
  assert.equal(saved.status, 'saved')
  assert.equal(saved.items[0]?.pageCount, 4)
  assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 1)
  const rows = await t.admin.query<{ rule: string }>(
    'SELECT rule FROM data.suggestion_review WHERE workspace_id=$1 AND package_id=$2 ORDER BY rule',
    [a, saved.items[0]?.packageId],
  )
  assert.deepEqual(
    rows.rows.map((r) => r.rule),
    ['http_error', 'link_broken', 'link_broken', 'link_broken'],
  )
  assert.deepEqual(await cards(), [])
})

await test('one audit card opens one task and undo covers every bound page', async () => {
  await using t = await setup()
  const { a, b, editor, owner } = t.fixture
  const worker = await t.worker()
  try {
    const audit = await crawl(t, worker, Date.now() - 3 * day)
    const viewport = async () =>
      (await reviewSuggestions(t.app, owner, a)).items.filter(
        ({ statement }) => statement.code === 'reviewIssue' && statement.rule === 'viewport_missing',
      )
    const all = await viewport()
    assert.equal(all.length, 1)
    const [card] = all
    assert.ok(card)
    assert.deepEqual(new Set(card.pages), new Set(['/', '/garten/', '/kontakt/']))
    const plan = { kind: 'plan' as const, refs: [card.ref] }
    assert.deepEqual(await decideSuggestion(t.app, owner, b, plan), { status: 'current', items: [] })
    const planned = await decideSuggestion(t.app, editor, a, plan)
    assert.equal(planned.status, 'saved')
    assert.equal(planned.items.length, 1)
    const [entry] = planned.items
    assert.ok(entry?.packageId && entry.decisionId)
    assert.equal(entry.pageCount, 3)
    const reading = await readTask(t.app, owner, a, entry.packageId)
    assert.equal(reading.item.lane, 'planned')
    assert.deepEqual(
      reading.item.pages,
      card.pages.map((path) => 'https://garten.example' + path),
    )
    assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 1)
    const bindings = () =>
      t.admin.query(
        "SELECT package_id FROM data.suggestion_review WHERE workspace_id=$1 AND state='planned'",
        [a],
      )
    assert.deepEqual((await bindings()).rows, Array(3).fill({ package_id: entry.packageId }))
    assert.deepEqual((await decideSuggestion(t.app, owner, a, plan)).items, planned.items)
    assert.deepEqual(await viewport(), [])
    const undo = { kind: 'undo' as const, decisionId: entry.decisionId }
    assert.equal((await decideSuggestion(t.app, owner, b, undo)).status, 'current')
    assert.equal((await decideSuggestion(t.app, owner, a, undo)).status, 'undone')
    assert.equal((await bindings()).rowCount, 0)
    assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 0)
    assert.deepEqual(await viewport(), all)

    // Start with two affected pages. The next crawl adds a third.
    await t.admin.query(
      `UPDATE data.audit_page SET issues=array_remove(issues,'viewport_missing')
       WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0`,
      [a, audit],
    )
    const [pair] = await viewport()
    assert.ok(pair && pair.pages.length === 2)
    assert.equal((await decideSuggestion(t.app, editor, a, plan)).status, 'current')
    const declined = await decideSuggestion(t.app, editor, a, {
      kind: 'reject',
      ref: pair.ref,
      reason: 'wrong_finding',
    })
    assert.equal(declined.items.length, 1)
    assert.equal(declined.items[0]?.pageCount, 2)
    const archive = await suggestionArchive(t.app, owner, a)
    const entries = archive.items.filter((item) => item.ref === pair.ref)
    assert.equal(entries.length, 1)
    assert.equal(entries[0]?.pageCount, 2)
    assert.deepEqual(entries[0]?.subject, { path: pair.pages[0], rule: 'viewport_missing' })
    const dismissals = await t.admin.query(
      "SELECT 1 FROM data.work_dismissal WHERE workspace_id=$1 AND code='wrong_finding' AND revoked_at IS NULL",
      [a],
    )
    assert.equal(dismissals.rowCount, 2)
    assert.equal((await suggestionArchive(t.app, owner, b)).total, 0)
    const next = await crawl(t, worker, Date.now() - day)
    assert.deepEqual(await viewport(), [])
    await t.admin.query(
      `UPDATE data.audit_page SET content_score=jsonb_set(coalesce(content_score,'[]'),'{0}','"changed"')
       WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=1`,
      [a, next],
    )
    const changed = await viewport()
    assert.equal(changed.length, 1)
    assert.equal(changed[0]?.pages.length, 1)
    assert.ok(pair.pages.includes(changed[0].pages[0]!))

    const rejected = entries[0]?.decisionId
    assert.ok(rejected)
    const restore = { kind: 'undo' as const, decisionId: rejected }
    assert.equal((await decideSuggestion(t.app, owner, a, restore)).status, 'undone')
    const [back] = await viewport()
    assert.ok(back && back.pages.length === 3)
    const again = await decideSuggestion(t.app, editor, a, { kind: 'plan', refs: [back.ref] })
    const last = again.items.at(-1)
    assert.ok(last?.packageId)
    await updateTask(t.app, owner, a, last.packageId, { priority: 'high' })
    const revert = { kind: 'undo' as const, decisionId: again.items[0]!.decisionId! }
    assert.equal((await decideSuggestion(t.app, owner, a, revert)).status, 'worked')
    assert.deepEqual((await bindings()).rows, Array(3).fill({ package_id: last.packageId }))
    for (const { packageId } of again.items) {
      assert.ok(packageId)
      assert.equal((await readTask(t.app, owner, a, packageId)).item.lane, 'planned')
    }
  } finally {
    await worker.close()
  }
})

await test('250 pages count once in the review, the board, the archive and both task briefs', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const worker = await t.worker()
  try {
    await t.admin.query("UPDATE app.workspace SET market='DE',language='de' WHERE id=$1", [a])
    const audit = await crawl(t, worker, Date.now() - day)
    await t.admin.query(
      `WITH added AS (
         INSERT INTO data.url_ref(workspace_id,normalization,path)
         SELECT $1,1,'/beet-'||n FROM generate_series(10,256) n RETURNING id,path
       ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
         SELECT $1,$2,id,split_part(path,'-',2)::int,200,
           (SELECT facts FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2 AND ordinal=0),
           ARRAY['viewport_missing'],0,0 FROM added`,
      [a, audit],
    )
    const review = () => reviewSuggestions(t.app, owner, a)
    const start = await review()
    const card = start.items.find(
      ({ statement }) => statement.code === 'reviewIssue' && statement.rule === 'viewport_missing',
    )
    assert.ok(card && card.statement.code === 'reviewIssue')
    assert.equal(card.statement.pages, 250)
    assert.equal(card.pages.length, 5)
    const count = async () => (await suggestionCount(t.app, owner, a)).count
    assert.equal(await count(), start.items.length)
    const plan = { kind: 'plan' as const, refs: [card.ref] }
    const planned = await decideSuggestion(t.app, owner, a, plan)
    assert.equal(planned.items.length, 1)
    const [entry] = planned.items
    assert.ok(entry?.packageId && entry.decisionId)
    assert.equal(entry.pageCount, 250)
    assert.equal(await count(), start.items.length - 1)
    assert.equal((await review()).items.length, start.items.length - 1)
    assert.equal((await taskBoard(t.app, owner, a)).tasks.length, 1)
    const bound = await t.admin.query(
      "SELECT 1 FROM data.suggestion_review WHERE workspace_id=$1 AND state='planned' AND package_id=$2",
      [a, entry.packageId],
    )
    assert.equal(bound.rowCount, 250)
    await assert.rejects(readTask(t.app, owner, b, entry.packageId), { code: 'not_found' })
    await using server = await agentServer(t)
    const path = `/api/v1/sites/${a}/tasks/${entry.packageId}`
    for (const channel of ['api', 'mcp'] as const) {
      const read = async (allowed: boolean): Promise<Reply> => {
        const program = await server.connect(
          channel,
          allowed ? {} : { rights: without('audit', 'read') },
        )
        return channel === 'api'
          ? server.rest(program, 'GET', path)
          : server.call(program, 'actions_get', { view: 'brief', taskId: entry.packageId })
      }
      const reply = await read(true)
      assert.equal(reply.status, 200, reply.text)
      const brief = TaskBrief.parse(reply.body.data)
      assert.match(brief.task.title ?? '', /250 Seiten.*und 245 weitere.*Site Audit/)
      assert.deepEqual(
        brief.task.pages,
        card.pages.map((page) => 'https://garten.example' + page),
      )
      assert.match(brief.goal ?? '', /Ursache.*alle 250 Seiten.*Vorlage/)
      assert.match(brief.rationale ?? '', /Site Audit/)
      assert.match(brief.rationale ?? '', /beet-10.*beet-11.*und 245 weitere/)
      assert.deepEqual(
        brief.evidence.slice(0, 5).map((fact) => fact.value),
        card.pages,
      )
      assert.match(brief.acceptance.join(' '), /alle 250 Seiten/)
      assert.equal(brief.finding?.facts.pageCount, 250)
      assert.doesNotMatch((await read(false)).text, /beet-10/)
    }
    const undo = (decisionId: string) => decideSuggestion(t.app, owner, a, { kind: 'undo', decisionId })
    assert.equal((await undo(entry.decisionId)).status, 'undone')
    assert.equal(await count(), start.items.length)
    const declined = await decideSuggestion(t.app, owner, a, {
      kind: 'reject',
      ref: card.ref,
      reason: 'not_relevant',
    })
    assert.equal(declined.items.length, 1)
    assert.equal((await review()).items.length, start.items.length - 1)
    const archive = await suggestionArchive(t.app, owner, a)
    assert.equal(archive.total, 1)
    assert.equal(archive.items[0]?.pageCount, 250)
    assert.equal((await undo(declined.items[0]!.decisionId!)).status, 'undone')
    assert.deepEqual((await review()).items, start.items)
    const again = await decideSuggestion(t.app, owner, a, plan)
    await t.admin.query('DELETE FROM data.work_package WHERE workspace_id=$1 AND id=$2', [
      a,
      again.items[0]!.packageId,
    ])
    assert.deepEqual((await review()).items, start.items)
    await t.admin.query(
      `INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at)
       SELECT $1,'fixture',md5(n::text),$2 FROM generate_series(1,199) n`,
      [a, Date.now()],
    )
    assert.equal((await decideSuggestion(t.app, owner, a, plan)).items[0]?.pageCount, 250)
    const open = await t.admin.query(
      'SELECT 1 FROM data.work_package WHERE workspace_id=$1 AND decision IS NULL',
      [a],
    )
    assert.equal(open.rowCount, 200)
  } finally {
    await worker.close()
  }
})

await test('only a complete check of all bound pages can close a shared repair', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const audit = (missing: number, skipLast = false) => {
    const page = (i: number, links = '') =>
      `<html lang="de"><head>${i < missing ? '' : '<title>Gartenpflege ' + i + '</title>'}
       <meta name="viewport" content="width=device-width">
       <meta name="description" content="Gartentipps ${i}"></head>
       <body><h1>Pflege ${i}</h1>${links}</body></html>`
    return gardenAudit(t, {
      '/': page(2, '<a href="/beet">Beet</a>' + (skipLast ? '' : '<a href="/baum">Baum</a>')),
      '/beet': page(1),
      '/baum': page(0),
    })
  }
  const suggestion = async () =>
    (await reviewSuggestions(t.app, owner, a)).items.find(
      ({ statement }) => statement.code === 'reviewIssue' && statement.rule === 'title_missing',
    )
  await audit(3)
  const card = await suggestion()
  assert.ok(card && card.pages.length === 3 && card.pages[0] === '/')
  const plan = await decideSuggestion(t.app, owner, a, { kind: 'plan', refs: [card.ref] })
  const packageId = plan.items[0]?.packageId
  assert.ok(packageId)
  const target = { workspaceId: a, packageId }
  const read = () => readTask(t.app, owner, a, packageId)
  assert.equal((await decidePackage(t.app, owner, target, { decision: 'applied' })).state, 'waiting')
  assert.equal(await suggestion(), undefined)
  await audit(0, true)
  assert.equal((await checkTask(t.app, owner, a, packageId)).state, 'waiting')
  await audit(2)
  const partial = await read()
  assert.equal(partial.item.state, 'still_present')
  assert.match(partial.item.title ?? '', /vorhanden auf 2 Seiten|present on 2 pages/)
  assert.equal(await suggestion(), undefined)
  await audit(1)
  assert.match((await read()).item.title ?? '', /vorhanden auf einer Seite|present on 1 page/)
  await audit(0)
  assert.equal((await read()).item.state, 'fixed')
  await audit(3)
  const back = await suggestion()
  assert.ok(back && back.pages.length === 3)
  const again = await decideSuggestion(t.app, owner, a, { kind: 'plan', refs: [back.ref] })
  const repeated = again.items[0]?.packageId
  assert.ok(repeated)
  await decidePackage(t.app, owner, { workspaceId: a, packageId: repeated }, { decision: 'declined' })
  assert.equal((await suggestion())?.pages.length, 2)
  await t.admin.query(
    'UPDATE data.evidence SET expires_at=1 WHERE workspace_id=$1 AND package_id=$2 AND baseline',
    [a, repeated],
  )
  await audit(3)
  assert.equal((await suggestion())?.pages.length, 3)
})

await test('a rejected audit suggestion stays out of the audit and task creation until undo', async () => {
  await using t = await setup()
  const { a, editor, owner } = t.fixture
  const worker = await t.worker()
  try {
    await crawl(t, worker, Date.now() - day)
    const audit = await auditSuggestions(t.app, owner, owner, a)
    assert.ok('items' in audit)
    const row = audit.items[0]
    assert.ok(row)
    const { items } = await reviewSuggestions(t.app, editor, a)
    const card = items.find(
      (c) =>
        c.statement.code === 'reviewIssue' &&
        c.statement.rule === row.finding.rule &&
        c.pages.includes(row.path),
    )
    assert.ok(card)
    const reply = await decideSuggestion(t.app, editor, a, {
      kind: 'reject',
      reason: 'wrong_finding',
      ref: card.ref,
    })
    const [rejected] = reply.items
    assert.ok(rejected?.decisionId)
    assert.deepEqual(rejected.subject, { path: row.path, rule: row.finding.rule })
    const legacy = () => createTask(t.app, owner, a, { from: 'finding', finding: row.finding })
    await assert.rejects(legacy(), { code: 'conflict' })
    assert.equal(
      (await reviewSuggestions(t.app, owner, a)).items.some((c) => c.ref === card.ref),
      false,
    )
    await decideSuggestion(t.app, editor, a, { kind: 'undo', decisionId: rejected.decisionId })
    const planned = await decideSuggestion(t.app, editor, a, { kind: 'plan', refs: [card.ref] })
    const [entry] = planned.items
    assert.ok(entry?.packageId && entry.decisionId)
    assert.equal((await readTask(t.app, owner, a, entry.packageId)).item.lane, 'planned')
    const undo = await decideSuggestion(t.app, editor, a, { kind: 'undo', decisionId: entry.decisionId })
    assert.equal(undo.status, 'undone')
    assert.equal((await legacy()).status, 'created')
  } finally {
    await worker.close()
  }
})
