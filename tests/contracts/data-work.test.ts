import { CreateTask, findingSubject } from '@crawlfoundry/contracts/task-work'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { LabBuy, LabCheck, LabStart, LabView, labInput } from '@crawlfoundry/contracts/answer-lab'
import { DataSnapshot, DataWorkList, StudyFinding } from '@crawlfoundry/contracts/evidence'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem, readHeaders } from '../client.ts'

await test('stored-data work has its own routes, session scope and roles', async () => {
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ worker: false }))
  const owner = await featureClient(t, 'owner')
  const reader = await featureClient(t, 'reader')
  const { a, c } = t.fixture
  const list = 'work-packages/data'
  const empty = DataWorkList.parse(await ok(await owner.call(list)))
  assert.equal(empty.workspaceId, a)
  assert.deepEqual(empty.packages, [])
  const run = DataWorkList.parse(await ok(await owner.call(list, {})))
  assert.equal(run.created, 0)
  assert.deepEqual(run.suggestions, [])
  assert.equal(run.revision, empty.revision)
  const ref = 'a'.repeat(64)
  for (const refs of [[], [ref, ref], ['bad']])
    await expectProblem(await owner.call(list, { refs }), 400)
  await expectProblem(await owner.call(list, { refs: [ref] }), 409)
  await expectProblem(await reader.call(list, { refs: [ref] }), 403)
  await expectProblem(await owner.call(list, { sources: ['ranking'] }), 400)
  await expectProblem(await reader.call(list, {}), 403)
  await expectProblem(await owner.call(list, {}, c), 404)
  const change = { action: 'applied', revision: run.revision }
  await expectProblem(await owner.call('work-packages/' + randomUUID() + '/data', change), 404)
  await expectProblem(
    await fetch(t.origin + '/api/v1/workspaces/' + a + '/' + list, {
      headers: readHeaders(t.fixture.apiKey),
    }),
    403,
  )
})

await test('lab contracts bind one question, the purchase purpose and the evidence boundary', () => {
  const request = randomUUID()
  const start = { request, question: { text: 'What does delivery cost?' } }
  assert.deepEqual(LabStart.parse(start), start)
  for (const extra of [
    { question: { text: 'x', promptId: randomUUID() } },
    { question: { text: 'x'.repeat(401) } },
    { question: { promptId: 'other' } },
    { origin: 'measured' },
    { searches: Array(13).fill('a') },
    { maximumCents: 0 },
    { own: { kind: 'text', text: 'a'.repeat(150001) } },
  ])
    assert.equal(LabStart.safeParse({ ...start, ...extra }).success, false)
  const row = { id: request, revision: 1 }
  for (const purpose of ['answers', 'rewrite']) {
    for (const count of [0, 1, 2, 3, 5, 10, 11])
      assert.equal(
        LabBuy.safeParse({ ...row, purpose, count }).success,
        purpose === 'rewrite' ? count === 1 : count >= 3 && count <= 10,
      )
  }
  assert.ok(!labInput.pick.safeParse({ ...row, passages: ['x', 'x'] }).success)
  assert.ok(
    !labInput.pick.safeParse({ ...row, passages: Array.from({ length: 25 }, (_, i) => String(i)) })
      .success,
  )
  const check = { speaker: 'all', excluded: 0, updating: false, at: null }
  const result = { questions: 29, needed: 30, verdict: 'tooFew' }
  assert.ok(LabCheck.safeParse({ ...check, result }).success)
  assert.ok(!LabCheck.safeParse({ ...check, result: { ...result, lab: 0.99 } }).success)
  assert.ok(!('buyer_hash' in LabView.shape || 'plan' in LabView.shape))
  const finding = {
    source: 'answer_lab',
    number: 1,
    url: 'https://garten.example/a',
    question: 'Preis?',
    speaker: null,
    search: 'Preis?',
    gap: 'amount',
    rank: null,
    passage: 'p1',
    cited: null,
  }
  assert.deepEqual(DataSnapshot.parse(finding), finding)
  assert.equal(DataSnapshot.safeParse({ ...finding, quote: 'private' }).success, false)
})

await test('a study finding is evidence, only its reference can create a suggestion task', () => {
  const finding = StudyFinding.parse({
    source: 'study',
    url: 'https://garten.example/rosen',
    subject: 'tables',
    rival: 'radhaus.example',
    strategy: 'feature:tables',
    check: 'Check the table.',
    evidence: [
      { url: 'https://radhaus.example/a', day: '2026-01-02', label: 'Visits', value: 0, unit: 'visits' },
    ],
  })
  assert.deepEqual(DataSnapshot.parse(finding), finding)
  assert.equal(findingSubject(finding), 'radhaus.example')
  for (const change of [{ evidence: [] }, { sourceId: randomUUID() }, { url: 'file:///tmp/test' }])
    assert.equal(DataSnapshot.safeParse({ ...finding, ...change }).success, false)
  assert.equal(CreateTask.safeParse({ from: 'suggestion', ref: 'ref', finding }).success, false)
  assert.ok(CreateTask.safeParse({ from: 'suggestion', ref: 'ref' }).success)
})
