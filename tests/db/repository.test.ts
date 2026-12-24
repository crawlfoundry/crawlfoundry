import assert from 'node:assert/strict'
import { createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AgentRunId, ProposalId } from '@crawlfoundry/contracts/agents'
import { RepositoryResult, type RepositoryAction } from '@crawlfoundry/contracts/repository'
import { agents, impact, type Principal } from '@crawlfoundry/database'
import { digest } from '@crawlfoundry/core'
import { repositoryService, type RepositoryIntegration } from '@crawlfoundry/core/repository'
import { createApp } from '@crawlfoundry/server/app'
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
    head,
    CI: true,
    preview: true,
    quarantined: false,
    origin: preview,
    live: false,
    production: 'https://garten.example',
    check: true,
    pending: false,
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
      inspectResult: () =>
        Promise.resolve({
          ...(flags.quarantined ? { quarantined: true as const } : {}),
          base,
          head: flags.head,
          diffDigest: patch,
          checks: flags.CI ? 'passed' : 'blocked',
          pullNumber: flags.pull ? 9 : null,
          pullStatus: flags.pull ? 'draft' : 'absent',
          mergeCommit: null,
        }),
      readPull: () => Promise.resolve(null),
      readPreview: () => Promise.resolve({ url: flags.origin, head: flags.head, deploymentId: 4 }),
      readDeployment: () =>
        Promise.resolve(
          flags.live ? { url: flags.production, head: flags.deployment, deploymentId: 5 } : null,
        ),
      applyApproved: async (_, op, authorize) => {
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
})
