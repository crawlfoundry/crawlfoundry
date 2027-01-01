import assert from 'node:assert/strict'
import { createHmac, createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AgentRunId, ProposalId } from '@crawlfoundry/contracts/agents'
import { RepositoryResult, type RepositoryAction } from '@crawlfoundry/contracts/repository'
import { agents, impact, type Principal } from '@crawlfoundry/database'
import { digest } from '@crawlfoundry/core'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import { repositoryService, type RepositoryIntegration } from '@crawlfoundry/core/repository'
import { claimWork } from '@crawlfoundry/core/task-work'
import { addInstruction, removeTask } from '@crawlfoundry/core/tasks'
import { createApp } from '@crawlfoundry/server/app'
import { agentServer } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { agent, fixed, site, task } from './action-agent-fixture.ts'

const bind = {
  action: 'connect',
  revision: 0,
  owner: 'studio',
  repo: 'site',
  installationId: 10,
  repositoryId: 11,
  baseBranch: 'main',
  root: '',
  access: 'merge',
} as const
const preview = 'https://preview.example'
const base = '1'.repeat(40)
const head = '2'.repeat(40)
const patch = '3'.repeat(64)
const mergeCommit = '4'.repeat(40)
const forbidden = { code: 'forbidden' }
const conflict = { code: 'conflict' }
const recover = { action: 'recover' } as const

function fake(t: TestSystem) {
  const effects: string[] = []
  const allowed: string[] = []
  const uploaded: string[] = []
  const flags = {
    policy: 'merge' as 'merge' | 'squash' | 'rebase' | 'merge_unreadable' | 'merge_restricted',
    head,
    CI: true,
    preview: true,
    quarantined: false,
    origin: preview,
    live: false,
    production: 'https://garten.example',
    check: true,
    pending: false,
    unverified: false,
    pull: false,
    deployment: mergeCommit,
    beforeSend: async () => {},
  }
  const i: RepositoryIntegration = {
    approvalKey: createSecretKey(randomBytes(32)),
    grantInstallation: (_, actorId) =>
      Promise.resolve({ actorId, state: 'one time', userToken: 'private' }),
    previewOrigin: () => preview,
    checkSite: ({ purpose }) => Promise.resolve(flags.check && (purpose !== 'preview' || flags.preview)),
    forge: {
      verifyInstallation: (_, grant) => {
        assert.equal(grant.userToken, 'private')
        return Promise.resolve()
      },
      readVersion: () => Promise.resolve(base),
      detectProject: () => Promise.resolve({ kind: 'Astro' as const, file: 'astro.config.mjs' }),
      inspectResult: () =>
        Promise.resolve({
          mergePolicy: flags.policy,
          ...(flags.quarantined ? { quarantined: true as const } : {}),
          base,
          head: flags.head,
          diffDigest: patch,
          before: [],
          files: [],
          checks: flags.CI ? 'passed' : 'blocked',
          pullNumber: flags.pull ? 9 : null,
          pullStatus: flags.pull ? 'draft' : 'absent',
          mergeCommit: null,
        }),
      readPull: () =>
        Promise.resolve(
          flags.unverified ? { status: 'merged', number: 9, base, head: flags.head, mergeCommit } : null,
        ),
      readPreview: () => Promise.resolve({ url: flags.origin, head: flags.head, deploymentId: 4 }),
      readDeployment: () =>
        Promise.resolve(
          flags.live ? { url: flags.production, head: flags.deployment, deploymentId: 5 } : null,
        ),
      applyApproved: async (connection, op, authorize) => {
        assert.equal(op.mergeMethod, connection.access === 'merge' ? flags.policy : undefined)
        effects.push(op.action)
        await flags.beforeSend()
        if (!(await authorize())) return { status: 'blocked', pullNumber: null, mergeCommit: null }
        if (op.action === 'merge' && !(await authorize()))
          return { status: 'blocked', pullNumber: null, mergeCommit: null }
        allowed.push(op.operationKey)
        if (op.quarantined && op.proposal) uploaded.push(op.proposal.proposalId)
        flags.pull = true
        if (flags.pending) throw new Error('receipt lost')
        return {
          status: 'applied',
          pullNumber: 9,
          mergeCommit: op.action === 'merge' ? mergeCommit : null,
        }
      },
      reconcile: (_, op) =>
        Promise.resolve(
          flags.pending
            ? { status: 'acceptance_unknown', pullNumber: null, mergeCommit: null }
            : {
                status: 'applied',
                pullNumber: 9,
                mergeCommit: op.action === 'merge' ? mergeCommit : null,
              },
        ),
    },
  }
  return { r: repositoryService(t.app, i), integration: i, effects, allowed, uploaded, flags }
}

async function proposer(t: TestSystem): Promise<Principal> {
  const { a, owner } = t.fixture
  await t.app.write(owner, (tx) => agents.configureAgent(tx, t.fixture.org, agent('strategist', 0)))
  const digest = randomBytes(32).toString('hex')
  const client = 'claude-desktop'
  const resource = 'http://127.0.0.1:3100/mcp'
  const issued = await site(t, owner, a, 'start', (tx) =>
    agents.issueWorkProposer(tx, {
      subject: owner.subject,
      workspaceId: a,
      channel: 'mcp',
      label: client,
      endpoint: resource,
      fingerprint: digest,
      requestKey: randomUUID(),
      confirmedDomain: 'garten.example',
    }),
  )
  assert.ok('id' in issued)
  return { kind: 'mcp', digest, client, resource }
}

async function proposal(t: TestSystem, source: Principal) {
  const { a, owner } = t.fixture
  const { id } = await task(t, a)
  const claim = await t.app.write(source, (tx) =>
    agents.proposerClaim(tx, a, id, fixed.fixedModel, randomUUID()),
  )
  assert.equal(claim.status, 'claimed')
  const lease = { runId: AgentRunId.parse(claim.runId), generation: 1 }
  const steps = {
    steps: ['Shorten the title'],
    pages: [{ url: 'https://garten.example/', after: 'Title' }],
  }
  const proposalId = ProposalId.parse(randomUUID())
  const submitted = await t.app.write(source, (tx) =>
    agents.proposerSubmit(tx, a, lease, id, proposalId, 'New title', steps, randomUUID()),
  )
  assert.equal(submitted.status, 'ready')
  await t.app.write(source, (tx) => agents.proposerRelease(tx, a, lease, 'released', null))
  const f = fake(t)
  const act = (action: RepositoryAction) => f.r.act(owner, a, id, action)
  const review = async () => {
    const result = await act({ action: 'review', proposalId })
    assert.equal(result.state, 'review')
    assert.ok(result.review)
    assert.ok(!JSON.stringify(result).includes(head))
    return { action: 'approve', token: result.review.token, confirmed: true } as const
  }
  return { ...f, id, proposalId, act, review, reconcile: () => act({ action: 'reconcile' }) }
}

await test('REST and MCP show the detected project without granting access to files', async () => {
  await using t = await setup()
  const { owner, a, b } = t.fixture
  const { r } = fake(t)
  await using server = await agentServer(t)
  const rights = { actions: ['read' as const] }
  const api = await server.connect('api', { rights })
  const mcp = await server.connect('mcp', { rights })
  const project = () => server.rest(api, 'GET', `/api/v1/sites/${a}/repository`)
  assert.deepEqual((await project()).body.data, { repository: null })
  await r.change(owner, a, bind)
  for (const result of [
    await project(),
    await server.call(mcp, 'actions_get', { site: a, view: 'project' }),
  ]) {
    assert.equal(result.status, 200, result.text)
    assert.deepEqual(result.body.data, {
      repository: {
        name: 'studio/site',
        branch: 'main',
        root: '',
        access: 'merge',
        projectHint: { kind: 'Astro', file: 'astro.config.mjs' },
      },
    })
  }
  assert.equal((await server.rest(api, 'GET', `/api/v1/sites/${b}/repository`)).status, 404)
  await r.change(owner, a, { action: 'disconnect', revision: 1 })
  assert.deepEqual((await project()).body.data, { repository: null })
})

await test('repository approvals are bound to an existing proposal and a current manager', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, editor, other } = t.fixture
  const { r } = fake(t)
  const source = await proposer(t)

  await suite.test('a single installation owner and one binding per workspace', async () => {
    await assert.rejects(r.change(editor, a, bind), forbidden)
    await assert.rejects(r.change(other, a, bind), { code: 'not_found' })
    await assert.rejects(r.change(source, a, bind), forbidden)
    const result = await r.change(owner, a, bind)
    assert.equal(result.connection?.organizationId, t.fixture.org)
    assert.equal(result.connection?.workspaceId, a)
    assert.equal(result.revision, 1)
    assert.deepEqual(result.projectHint, { kind: 'Astro', file: 'astro.config.mjs' })
    assert.ok(!JSON.stringify(result).includes('private'))
    await assert.rejects(r.change(owner, a, bind), conflict)
    await assert.rejects(r.change(other, c, bind), forbidden)
    await r.change(owner, b, { ...bind, access: 'read' })
  })

  await suite.test(
    'one reviewed outcome permits one draft and merge, never a premature completion',
    async () => {
      const f = await proposal(t, source)
      await assert.rejects(
        f.r.act(owner, b, f.id, { action: 'review', proposalId: f.proposalId }),
        forbidden,
      )
      await assert.rejects(
        f.r.act(source, a, f.id, { action: 'review', proposalId: f.proposalId }),
        forbidden,
      )
      const approval = await f.review()
      await assert.rejects(f.act({ ...approval, token: 'a'.repeat(43) }), conflict)
      await assert.rejects(
        site(t, owner, a, 'start', async (tx, s) => {
          const detail = await agents.taskRecord(tx, s, f.id)
          assert.ok(detail?.proposal)
          const request = {
            proposalId: f.proposalId,
            briefVersion: detail.proposal.briefVersion,
            revision: s.revision,
          }
          const ticket = await agents.reviewTask(tx, s, f.id, request)
          assert.equal(ticket.status, 'review')
          return agents.approveTask(tx, s, f.id, {
            ...request,
            target: 'result',
            key: ticket.key,
            expiresAt: ticket.expiresAt,
          })
        }),
        forbidden,
      )
      const attempts = await Promise.allSettled([f.act(approval), f.act(approval)])
      assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
      assert.deepEqual(f.effects, ['draft'])
      assert.equal((await f.reconcile()).state, 'merged')
      assert.equal(f.allowed[0], f.allowed[1])
      const measured = () => site(t, owner, a, 'read', (tx, s) => impact.task(tx, s, f.id))
      // A merge is not live. The measurement waits for the check of the website.
      assert.deepEqual(await measured(), {
        packageId: f.id,
        suggested: ['https://garten.example/'],
        measurement: null,
      })
      assert.equal((await f.reconcile()).reason, 'deployment')
      f.flags.live = true
      f.flags.deployment = base
      assert.equal((await f.reconcile()).reason, 'deployment')
      f.flags.deployment = mergeCommit
      f.flags.production = 'https://garten.example.invalid'
      assert.equal((await f.reconcile()).reason, 'recheck')
      f.flags.production = 'https://garten.example'
      f.flags.check = false
      assert.equal((await f.reconcile()).reason, 'recheck')
      f.flags.check = true
      assert.equal((await f.reconcile()).state, 'verified')
      const started = (await measured())?.measurement
      assert.deepEqual(
        [started?.source, started?.state, started?.pages],
        ['github', 'measuring', ['https://garten.example/']],
      )
      assert.ok(started && started.liveAt >= started.changedAt)
      assert.equal((await f.reconcile()).state, 'verified')
      assert.deepEqual((await measured())?.measurement, started)
      assert.deepEqual(f.effects, ['draft', 'merge'])
      const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, f.id))
      assert.equal(record?.proposal?.state, 'approved')
    },
  )

  await suite.test(
    'HTTP requires a bound session and never exposes the underlying versions',
    async () => {
      const f = await proposal(t, source)
      const origin = 'https://crawl.example'
      const unused = () => assert.fail('Unexpected OAuth request')
      const server = await createApp({
        db: t.app,
        origin,
        github: {
          integration: f.integration,
          grants: { begin: unused, redeem: unused, grantInstallation: unused },
        },
        auth: {
          actor: () => Promise.resolve(owner),
          login: () => Promise.resolve([]),
          logout: () => Promise.resolve([]),
          renewed: () => [],
          close: () => Promise.resolve(),
        },
      })
      await using stack = new AsyncDisposableStack()
      stack.defer(() => server.close())
      const stamp = await site(t, owner, a, 'read', (_, s) => Promise.resolve(s.stamp))
      const post = (body: unknown, extra: Record<string, string> = {}) =>
        server.app.request(
          new Request(origin + '/api/v1/workspaces/' + a + '/tasks/' + f.id + '/repository', {
            method: 'POST',
            headers: {
              host: 'crawl.example',
              origin,
              'content-type': 'application/json',
              'x-crawl-session': digest(owner.sessionId),
              'x-crawl-access': stamp,
              ...extra,
            },
            body: JSON.stringify(body),
          }),
        )
      const review = { action: 'review', proposalId: f.proposalId }
      assert.equal((await post(review, { 'x-crawl-access': '' })).status, 403)
      assert.equal((await post(review, { origin: 'https://other.example' })).status, 403)
      assert.equal((await post({ ...review, head })).status, 400)
      const reply = await post(review)
      assert.equal(reply.status, 200)
      const raw = await reply.text()
      assert.doesNotMatch(raw, /operationKey|diffDigest|previewId|ticketHash|accessStamp|userToken/)
      for (const secret of [base, head, patch]) assert.ok(!raw.includes(secret))
      const result = RepositoryResult.parse(JSON.parse(raw))
      assert.ok(result.review)
      const approval = { action: 'approve', token: result.review.token, confirmed: true }
      assert.equal((await post({ ...approval, confirmed: false })).status, 400)
      f.flags.pending = true
      assert.equal((await post(approval)).status, 200)
      assert.equal((await post(approval)).status, 409)
      assert.equal((await post(recover, { 'x-crawl-access': '' })).status, 403)
      assert.equal((await post({ ...recover, token: result.review.token })).status, 400)
      assert.equal(RepositoryResult.parse(await (await post(recover)).json()).reason, 'unknown')
      f.flags.pending = false
      for (let attempt = 0; attempt < 2; attempt++) {
        const reply = await post(recover)
        assert.equal(reply.status, 200)
        assert.equal(RepositoryResult.parse(await reply.json()).state, 'draft')
      }
      assert.deepEqual(f.effects, ['draft'])
    },
  )

  await suite.test('ranking tasks preserve their owning module and decision path', async () => {
    const f = await proposal(t, source)
    const now = Date.now()
    const keywordId = randomUUID()
    await t.admin.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
     VALUES($1,$2,'test','test','DE','de','desktop','google','','manual',true,'{}',$3,$3)`,
      [a, keywordId, now],
    )
    await t.admin.query(
      `INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,keyword_id,snapshot)
     VALUES($1,$2,'ranking',true,$3,$4,'baseline',$5,'{"source":"ranking"}')`,
      [a, f.id, now, now + 3600000, keywordId],
    )
    const approval = await f.review()
    assert.equal((await f.act(approval)).state, 'draft')
    await t.admin.query("UPDATE app.organization SET disabled_modules='{keywords}' WHERE id=$1", [
      t.fixture.org,
    ])
    try {
      await assert.rejects(f.reconcile(), forbidden)
      assert.deepEqual(f.effects, ['draft'])
    } finally {
      await t.admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [
        t.fixture.org,
      ])
    }
    assert.equal((await f.reconcile()).state, 'merged')
    const result = await t.admin.query<{ decision: string }>(
      'SELECT decision FROM data.work_package WHERE workspace_id=$1 AND id=$2',
      [a, f.id],
    )
    assert.equal(result.rows[0]?.decision, 'applied')
  })

  await suite.test('the consent binds both the proposal and its transfer source', async () => {
    const f = await proposal(t, source)
    const first = await f.review()
    f.flags.preview = false
    assert.equal((await f.act(first)).reason, 'preview')
    f.flags.preview = true
    const remote = await f.review()
    f.flags.quarantined = true
    assert.equal((await f.act(remote)).reason, 'revision')
    const local = await f.review()
    f.flags.quarantined = false
    assert.equal((await f.act(local)).reason, 'revision')
    assert.deepEqual(f.effects, [])
    f.flags.quarantined = true
    assert.equal((await f.act(await f.review())).state, 'draft')
    assert.deepEqual(f.uploaded, [f.proposalId])
    assert.equal((await f.reconcile()).reason, 'revision')
    assert.deepEqual(f.effects, ['draft'])
  })

  await suite.test('new instructions stop dispatch but keep pending receipts readable', async () => {
    const instruct = (f: Awaited<ReturnType<typeof proposal>>) =>
      addInstruction(t.app, owner, a, f.id, { key: randomUUID(), text: 'Change the title again.' })
    const blocked = await proposal(t, source)
    blocked.flags.beforeSend = async () => {
      await instruct(blocked)
    }
    assert.equal((await blocked.act(await blocked.review())).state, 'stale')
    assert.deepEqual(blocked.allowed, [])

    const draft = await proposal(t, source)
    draft.flags.pending = true
    assert.equal((await draft.act(await draft.review())).state, 'draft_pending')
    await instruct(draft)
    await assert.rejects(claimWork(t.app, owner, a, draft.id, { key: randomUUID() }), conflict)
    draft.flags.pending = false
    assert.equal((await draft.reconcile()).state, 'stale')
    assert.deepEqual(draft.effects, ['draft'])

    const merge = await proposal(t, source)
    assert.equal((await merge.act(await merge.review())).state, 'draft')
    merge.flags.pending = true
    assert.equal((await merge.reconcile()).state, 'merge_pending')
    await assert.rejects(
      removeTask(t.app, owner, a, merge.id, { code: 'not_now', key: randomUUID() }),
      conflict,
    )
    await instruct(merge)
    merge.flags.pending = false
    assert.equal((await merge.reconcile()).state, 'merged')
    assert.deepEqual(merge.effects, ['draft', 'merge'])
  })

  await suite.test('only the manager can approve the inspected merge method', async () => {
    const f = await proposal(t, source)
    const review = { action: 'review', proposalId: f.proposalId } as const
    for (const reason of ['merge_unreadable', 'merge_restricted'] as const) {
      f.flags.policy = reason
      const stopped = await f.act(review)
      assert.deepEqual([stopped.stage, stopped.reason, stopped.review], ['stopped', reason, undefined])
    }
    f.flags.policy = 'squash'
    const approval = await f.review()
    await assert.rejects(f.r.act(other, a, f.id, approval), { code: 'not_found' })
    await assert.rejects(f.r.act(editor, a, f.id, approval), forbidden)
    await assert.rejects(f.r.act(t.fixture.reader, a, f.id, approval), forbidden)
    f.flags.policy = 'rebase'
    assert.equal((await f.act(approval)).reason, 'merge_restricted')
    assert.deepEqual(f.effects, [])
    assert.equal((await f.act(await f.review())).state, 'draft')
    f.flags.policy = 'squash'
    assert.equal((await f.reconcile()).reason, 'merge_restricted')
    assert.deepEqual(f.effects, ['draft'])
    assert.equal((await f.act(await f.review())).state, 'draft')
    assert.equal((await f.reconcile()).state, 'merged')
    assert.deepEqual(f.effects, ['draft', 'merge'])
  })

  await suite.test('a replaced head stays unconfirmed even after the approval ends', async () => {
    const f = await proposal(t, source)
    assert.equal((await f.act(await f.review())).state, 'draft')
    f.flags.head = 'f'.repeat(40)
    f.flags.unverified = true
    assert.equal((await f.reconcile()).reason, 'revision')
    assert.equal((await f.reconcile()).state, 'stale')
    assert.deepEqual(f.effects, ['draft'])
  })

  await suite.test('a lost receipt is polled without ever repeating the write', async () => {
    const f = await proposal(t, source)
    f.flags.pending = true
    const approval = await f.review()
    assert.equal((await f.act(approval)).state, 'draft_pending')
    await assert.rejects(f.act(approval), conflict)
    await assert.rejects(f.review(), conflict)
    assert.equal((await f.reconcile()).reason, 'unknown')
    f.flags.pending = false
    assert.equal((await f.reconcile()).state, 'draft')
    f.flags.pending = true
    const parallel = await Promise.allSettled([f.reconcile(), f.reconcile()])
    assert.ok(parallel.some((x) => x.status === 'fulfilled' && x.value.state === 'merge_pending'))
    f.flags.unverified = true
    assert.equal((await f.reconcile()).reason, 'unknown')
    f.flags.pending = false
    assert.equal((await f.reconcile()).state, 'merged')
    assert.deepEqual(f.effects, ['draft', 'merge'])
    assert.equal(f.allowed[0], f.allowed[1])
  })

  await suite.test(
    'manual recovery survives denied and aborted reads without advancing a confirmed phase',
    async () => {
      const f = await proposal(t, source)
      const approval = await f.review()
      f.flags.pending = true
      assert.equal((await f.act(approval)).state, 'draft_pending')
      let reads = 0
      const restarted = repositoryService(t.app, {
        ...f.integration,
        forge: {
          ...f.integration.forge,
          reconcile: async (...args) => {
            reads++
            if (reads === 1) return { status: 'blocked', pullNumber: null, mergeCommit: null }
            if (reads === 2) throw new DOMException('Aborted', 'AbortError')
            return f.integration.forge.reconcile(...args)
          },
        },
      })
      const check = () => restarted.act(owner, a, f.id, recover)
      for (const actor of [editor, source])
        await assert.rejects(restarted.act(actor, a, f.id, recover), forbidden)
      await assert.rejects(restarted.act(other, a, f.id, recover), { code: 'not_found' })
      assert.equal(reads, 0)
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await check()
        assert.equal(result.state, 'draft_pending')
        assert.equal(result.reason, 'unknown')
        await assert.rejects(f.review(), conflict)
        await assert.rejects(f.act(approval), conflict)
      }
      f.flags.pending = false
      assert.equal((await check()).state, 'draft')
      for (const result of await Promise.all([check(), check()])) assert.equal(result.state, 'draft')
      assert.equal(reads, 3)
      assert.deepEqual(f.effects, ['draft'])
      f.flags.pending = true
      assert.equal((await f.reconcile()).state, 'merge_pending')
      assert.equal((await check()).reason, 'unknown')
      f.flags.pending = false
      f.flags.live = true
      assert.equal((await check()).state, 'merged')
      assert.equal((await check()).state, 'merged')
      assert.equal(reads, 5)
      assert.deepEqual(f.effects, ['draft', 'merge'])
      assert.equal((await f.reconcile()).state, 'verified')
      assert.equal((await check()).state, 'verified')
    },
  )

  await suite.test('a draft from before content checks can be reviewed and merged', async () => {
    const f = await proposal(t, source)
    assert.equal((await f.act(await f.review())).state, 'draft')
    const missing = await t.admin.query(
      `DELETE FROM jobs.request WHERE command='content.review' AND operation_id=$1`,
      [f.proposalId],
    )
    assert.equal(missing.rowCount, 1)
    const paused = await f.reconcile()
    assert.deepEqual([paused.stage, paused.reason], ['stopped', 'content'])
    assert.deepEqual(f.effects, ['draft'])
    assert.equal((await f.act(await f.review())).state, 'draft')
    assert.equal((await f.reconcile()).state, 'merged')
    assert.deepEqual(f.effects, ['draft', 'merge'])
  })

  await suite.test('both a new review and a moved commit invalidate the previous approval', async () => {
    const f = await proposal(t, source)
    const old = await f.review()
    const fresh = await f.review()
    await assert.rejects(f.act(old), conflict)
    f.flags.head = '5'.repeat(40)
    assert.equal((await f.act(fresh)).reason, 'revision')
    await assert.rejects(f.act(fresh), conflict)
    assert.deepEqual(f.effects, [])
    const approval = await f.review()
    assert.equal((await f.act(approval)).state, 'draft')
    f.flags.CI = false
    assert.equal((await f.reconcile()).reason, 'checks')
    f.flags.CI = true
    assert.equal((await f.act(await f.review())).state, 'draft')
    f.flags.origin = 'https://preview.example.attacker.invalid'
    assert.equal((await f.reconcile()).reason, 'preview')
    assert.deepEqual(f.effects, ['draft'])
  })

  await suite.test(
    'changed instructions cannot publish the earlier result, even under the same ID',
    async () => {
      const f = await proposal(t, source)
      const approval = await f.review()
      await t.admin.query("UPDATE data.change_proposal SET summary='Another outcome' WHERE id=$1", [
        f.proposalId,
      ])
      await assert.rejects(f.act(approval), conflict)
      assert.deepEqual(f.allowed, [])
    },
  )

  await suite.test(
    'a new membership can reconcile the receipt but cannot reuse the approval',
    async () => {
      const f = await proposal(t, source)
      f.flags.pending = true
      assert.equal((await f.act(await f.review())).state, 'draft_pending')
      await t.admin.query('UPDATE app.membership SET revision=revision+1 WHERE user_id=$1', [
        owner.subject,
      ])
      f.flags.pending = false
      assert.equal((await f.reconcile()).state, 'draft')
      await assert.rejects(f.reconcile(), conflict)
      assert.deepEqual(f.effects, ['draft'])
    },
  )

  await suite.test('an access revision change before dispatch denies the original grant', async () => {
    const f = await proposal(t, source)
    const approval = await f.review()
    f.flags.beforeSend = async () => {
      await t.admin.query('UPDATE app.membership SET revision=revision+1 WHERE user_id=$1', [
        owner.subject,
      ])
    }
    await assert.rejects(f.act(approval), conflict)
    assert.deepEqual(f.allowed, [])
    await assert.rejects(f.act(approval), conflict)
    assert.deepEqual(f.effects, ['draft'])
  })

  await suite.test(
    'an access downgrade and a disconnect cancel drafts and outstanding reviews',
    async () => {
      const f = await proposal(t, source)
      const prior = await f.review()
      await r.change(owner, a, { ...bind, access: 'pull_request', revision: 1 })
      await assert.rejects(f.act(prior), conflict)
      f.flags.preview = false
      const fresh = await f.review()
      assert.equal((await f.act(fresh)).state, 'draft')
      assert.equal((await f.reconcile()).state, 'draft')
      assert.deepEqual(f.effects, ['draft'])
      assert.deepEqual(await r.change(owner, a, { action: 'disconnect', revision: 2 }), {
        workspaceId: a,
        connection: null,
        revision: 3,
      })
      await assert.rejects(f.reconcile(), forbidden)
      await assert.rejects(r.change(other, c, bind), forbidden)
      await r.change(owner, a, { ...bind, revision: 3 })
      await assert.rejects(f.act(prior), conflict)
    },
  )

  await suite.test(
    'a pending operation cannot be recovered or replaced under a later connection revision',
    async () => {
      const f = await proposal(t, source)
      const approval = await f.review()
      f.flags.pending = true
      assert.equal((await f.act(approval)).state, 'draft_pending')
      f.flags.pending = false
      const { revision } = await r.settings(owner, a)
      const changed = await r.change(owner, a, { ...bind, revision, repositoryId: 12, repo: 'other' })
      await assert.rejects(f.act(recover), conflict)
      await r.change(owner, a, { ...bind, revision: changed.revision })
      await assert.rejects(f.act(recover), conflict)
      await assert.rejects(f.reconcile(), conflict)
      await assert.rejects(f.review(), conflict)
      await assert.rejects(f.act(approval), conflict)
      assert.deepEqual(f.effects, ['draft'])
    },
  )

  await suite.test('a person can drop a task whose receipt can no longer arrive', async () => {
    type Change = Awaited<ReturnType<typeof proposal>>
    const drop = (f: Change) => removeTask(t.app, owner, a, f.id, { code: 'not_now', key: randomUUID() })
    const receipt = (f: Change) =>
      t.admin.query<{ state: string }>(
        'SELECT state FROM data.repository_publication WHERE proposal_id=$1 ORDER BY expires_at DESC LIMIT 1',
        [f.proposalId],
      )
    const ended = await proposal(t, source)
    ended.flags.pending = true
    assert.equal((await ended.act(await ended.review())).state, 'draft_pending')
    await assert.rejects(drop(ended), conflict)
    await t.admin.query(
      "UPDATE data.repository_publication SET expires_at=$2 WHERE proposal_id=$1 AND state='draft_pending'",
      [ended.proposalId, Date.now() - 61_000],
    )
    await drop(ended)
    assert.equal((await receipt(ended)).rows[0]?.state, 'stale')

    const merge = await proposal(t, source)
    assert.equal((await merge.act(await merge.review())).state, 'draft')
    merge.flags.pending = true
    assert.equal((await merge.reconcile()).state, 'merge_pending')
    const { connection, revision } = await merge.r.settings(owner, a)
    assert.ok(connection)
    await merge.r.change(owner, a, { action: 'disconnect', revision })
    await assert.rejects(merge.reconcile(), forbidden)
    await drop(merge)
    assert.equal((await receipt(merge)).rows[0]?.state, 'stale')
  })
})

await test('only a signed GitHub revocation stops the current publication', async () => {
  await using t = await setup()
  const { owner, editor, a, b } = t.fixture
  const source = await proposer(t)
  const f = await proposal(t, source)
  const key = randomBytes(32)
  const secret = randomBytes(32).toString('hex')
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const setupService = providerSettingsService(t.app, key, providerHub(t.app, key))
  await assert.rejects(setupService.githubHook(editor, { version: 0, secret }), forbidden)
  await setupService.githubHook(owner, { version: 0, secret })
  const setupView = await setupService.github(owner)
  assert.equal(setupView.steps.find((step) => step.id === 'webhook')?.state, 'done')
  assert.ok(!JSON.stringify(setupView).includes(secret))
  const origin = 'https://crawl.example'
  const server = await createApp({
    db: t.app,
    origin,
    connectionKey: key,
    auth: {
      actor: () => Promise.resolve(owner),
      login: () => Promise.resolve([]),
      logout: () => Promise.resolve([]),
      renewed: () => [],
      close: () => Promise.resolve(),
    },
  })
  await using stack = new AsyncDisposableStack()
  stack.defer(() => server.close())
  const post = (body: string, delivery = randomUUID(), signed = body) =>
    server.app.request(
      new Request(origin + '/api/v1/github/webhook', {
        method: 'POST',
        headers: {
          host: 'crawl.example',
          'content-type': 'application/json',
          'x-github-event': body.includes('repositories_removed')
            ? 'installation_repositories'
            : 'installation',
          'x-github-delivery': delivery,
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(signed).digest('hex'),
        },
        body,
      }),
    )
  const event = (action: string, id = 10, time = Date.now()) =>
    JSON.stringify({ action, installation: { id, updated_at: new Date(time).toISOString() } }, null, 2)
  await f.r.change(owner, a, bind)
  await f.r.change(owner, b, { ...bind, repositoryId: 12, repo: 'other' })
  const delivery = randomUUID()
  const removed = JSON.stringify({
    action: 'removed',
    installation: { id: 10, updated_at: new Date().toISOString() },
    repositories_removed: [{ id: 11 }],
  })
  assert.equal((await post(removed + ' ', delivery, removed)).status, 403)
  assert.equal((await post(' '.repeat(65_537))).status, 413)
  assert.equal((await post(event('deleted', 999))).status, 200)
  assert.equal((await post(event('suspend', 10, Date.now() - 60_000))).status, 200)
  assert.equal((await f.r.settings(owner, a)).revision, 1)
  const other = await proposal(t, source)
  await other.review()
  f.flags.beforeSend = async () => {
    assert.equal((await post(removed, delivery)).status, 200)
  }
  await assert.rejects(f.act(await f.review()), forbidden)
  assert.deepEqual(f.allowed, [])
  assert.equal((await f.r.settings(owner, a)).connection, null)
  assert.equal((await f.r.settings(owner, b)).connection?.repositoryId, 12)
  const receipts = await t.admin.query(
    `SELECT p.state,c.approved_at FROM data.repository_publication p JOIN data.change_proposal c ON c.id=p.proposal_id
     WHERE p.proposal_id IN ($1,$2) ORDER BY p.state`,
    [f.proposalId, other.proposalId],
  )
  assert.deepEqual(receipts.rows, [
    { state: 'draft_pending', approved_at: null },
    { state: 'stale', approved_at: null },
  ])
  await f.r.change(owner, a, { ...bind, revision: 2 })
  assert.equal((await post(removed, delivery)).status, 200)
  assert.equal((await post(removed)).status, 200)
  assert.equal((await f.r.settings(owner, a)).revision, 3)
  const undated = JSON.stringify({ action: 'suspend', installation: { id: 10 } })
  assert.equal((await post(undated)).status, 400)
  // GitHub also sends seconds. A message from before the new connection changes nothing.
  const seconds = Math.floor(Date.now() / 1000) - 60
  const late = JSON.stringify({ action: 'suspend', installation: { id: 10, updated_at: seconds } })
  assert.equal((await post(late)).status, 200)
  assert.equal((await f.r.settings(owner, a)).revision, 3)
  assert.equal((await post(event('suspend'))).status, 200)
  assert.equal((await post(event('unsuspend'))).status, 200)
  assert.equal((await f.r.settings(owner, a)).connection, null)
  assert.equal((await f.r.settings(owner, b)).connection, null)
  await setupService.githubHook(owner, { version: 1, secret: null })
  assert.equal((await post(event('deleted'))).status, 403)
})
