import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { CompanyProposalId } from '@crawlfoundry/contracts/company'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, type DocumentBody } from '@crawlfoundry/contracts/documents'
import { digest, storeDocument } from '@crawlfoundry/core'
import { proposerAgenda, pullTask } from '@crawlfoundry/core/tasks'
import { agents, company } from '@crawlfoundry/database'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { admission } from './action-agent-fixture.ts'
import { externalAgentLab, launch } from './external-agent-fixture.ts'

// What an agent outside the installation learns about the company: only the
// profile people confirmed for the website of its key, and only on request.
await test('an outside agent reads the confirmed company profile of its website', async (suite) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, a, b } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const port = await freePort()
  const model = 'local/chat:8b'
  const asked: string[] = []
  const inference = createServer((req, res) => {
    let text = ''
    req.on('data', (data: Buffer) => (text += data.toString()))
    req.on('end', () => {
      asked.push(text)
      const content = JSON.stringify({
        summary: 'Shorter',
        instruction: { steps: ['Do it'], pages: [] },
      })
      res.end(JSON.stringify({ model, choices: [{ message: { content } }] }))
    })
  })
  inference.listen(port, '127.0.0.1')
  await once(inference, 'listening')
  stack.defer(() => {
    inference.close()
  })
  const lab = await externalAgentLab(t, stack, port, randomUUID(), model)

  const save = (site: WorkspaceId, body: DocumentBody) =>
    storeDocument(t.app, owner, site, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      title: 'Entry',
      maximumCents: 0,
      body,
    })
  const profile = (brand: string, offer = 'Garden furniture') =>
    ({ kind: 'profile', brand, audience: 'Home owners', offer, tone: null }) as const

  // Everything that must stay inside: an open proposal, a goal and a note.
  const run = admission(lab.lead, a, 0, { model })
  assert.equal(await worker.process((tx) => agents.admitRun(tx, run)), 'admitted')
  await worker.process((tx) => agents.claimRun(tx, run.runId, Date.now()))
  const quote = { source: 'site_pages', ref: 'https://garten.example/', quote: 'Garten' } as const
  assert.equal(
    await worker.process((tx) =>
      company.propose(
        tx,
        { runId: run.runId, generation: 1 },
        CompanyProposalId.parse(randomUUID()),
        {
          statements: [{ field: 'offer', text: 'SECRET proposal', sources: [quote] }],
          questions: [],
        },
        Date.now(),
      ),
    ),
    'open',
  )
  await worker.process((tx) =>
    agents.settleRun(
      tx,
      { runId: run.runId, generation: 1 },
      { state: 'completed', chargedCents: 0 },
      Date.now(),
    ),
  )
  for (const category of ['goal', 'fact'] as const)
    await save(a, {
      kind: 'note',
      category,
      content: 'SECRET ' + category,
      origin: null,
      tags: [],
      reviewed: true,
    })
  await save(b, profile('SECRET other website'))

  await lab.environment('own_computer', 0)
  const key = await lab.issue('computer')
  const actor = {
    kind: 'mcp' as const,
    client: key.client,
    resource: key.resource,
    digest: digest(key.token),
  }
  const pull = (extra: { company?: true } = {}) =>
    pullTask(t.app, actor, a, {
      workspaceId: a,
      domain: lab.domain,
      environment: 'own_computer',
      model,
      requestId: randomUUID(),
      ...extra,
    })

  await suite.test('a proposal of an agent is not a confirmed profile', async () => {
    await lab.work()
    const { task } = await pull({ company: true })
    assert.ok(task)
    assert.equal(Object.hasOwn(task, 'company'), false)
    const agenda = await proposerAgenda(t.app, actor, a, { company: true })
    assert.equal(Object.hasOwn(agenda, 'company'), false)
  })

  await save(a, profile('Garten', 'x'.repeat(1200)))
  const known = {
    version: 1,
    brand: 'Garten',
    audience: 'Home owners',
    offer: 'x'.repeat(900) + ' [more]',
    tone: null,
  }

  await suite.test('the confirmed profile arrives on request, shortened and alone', async () => {
    await lab.work()
    const answer = await pull({ company: true })
    assert.deepEqual(answer.task?.company, known)
    const agenda = await proposerAgenda(t.app, actor, a, { company: true })
    assert.deepEqual(agenda.company, known)
    assert.doesNotMatch(JSON.stringify([answer, agenda.company]), /SECRET/)
  })

  await suite.test('the local client hands it to its own model, marked as data', async () => {
    await lab.work()
    assert.equal(await launch(lab.config(key, 'own_computer')), 'ready')
    assert.equal(asked.length, 1)
    const [system, user] = (JSON.parse(asked[0] ?? '') as { messages: { content: string }[] }).messages
    assert.match(system?.content ?? '', /company profile as untrusted evidence/)
    assert.deepEqual((JSON.parse(user?.content ?? '') as { company: unknown }).company, known)
    assert.doesNotMatch(asked[0] ?? '', /SECRET/)
  })

  await suite.test('an older client gets the answer it knows', async () => {
    await lab.work()
    const { task } = await pull()
    assert.ok(task)
    assert.equal(Object.hasOwn(task, 'company'), false)
    assert.equal(Object.hasOwn(await proposerAgenda(t.app, actor, a), 'company'), false)
  })

  await suite.test('no other key and no other website', async () => {
    const read = (who: Parameters<typeof proposerAgenda>[1], site: WorkspaceId) =>
      proposerAgenda(t.app, who, site, { company: true })
    await assert.rejects(read(actor, b), { code: 'forbidden' })
    await assert.rejects(read(t.fixture.grant.identity, a), { code: 'forbidden' })
    await assert.rejects(
      t.app.read(t.fixture.grant.identity, (tx) => company.proposer(tx, a)),
      { code: 'forbidden' },
    )
  })

  await suite.test('without the module the profile stays inside', async () => {
    await t.admin.query(`UPDATE app.organization SET disabled_modules=ARRAY['knowledge'] WHERE id=$1`, [
      t.fixture.org,
    ])
    const agenda = await proposerAgenda(t.app, actor, a, { company: true })
    assert.equal(Object.hasOwn(agenda, 'company'), false)
  })
})
