import assert from 'node:assert/strict'
import { createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AgentRunId, ProposalId, type Instruction } from '@crawlfoundry/contracts/agents'
import type { ApprovedChange } from '@crawlfoundry/core/github-forge'
import { repositoryService, type RepositoryIntegration } from '@crawlfoundry/core/repository'
import { agents, type Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { history, past } from './spending-fixture.ts'
import { agent, fixed, site, task } from './action-agent-fixture.ts'

const never = () => Promise.reject(new Error('unexpected call'))
const base = '1'.repeat(40)
const secret = 'kunde.example'

await test('an approved change reaches GitHub with its kind and number, never with its text', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  const sent: ApprovedChange[] = []
  const integration: RepositoryIntegration = {
    approvalKey: createSecretKey(randomBytes(32)),
    grantInstallation: (_, actorId) => Promise.resolve({ actorId, state: 'once', userToken: 'private' }),
    previewOrigin: () => null,
    checkSite: () => Promise.resolve(true),
    forge: {
      verifyInstallation: () => Promise.resolve(),
      readVersion: () => Promise.resolve(base),
      inspectResult: () =>
        Promise.resolve({
          base,
          head: '2'.repeat(40),
          diffDigest: '3'.repeat(64),
          before: [],
          files: [],
          checks: 'passed',
          pullNumber: null,
          pullStatus: 'absent',
          mergeCommit: null,
        }),
      readPull: () => Promise.resolve(null),
      readPreview: () => Promise.resolve(null),
      readDeployment: never,
      reconcile: never,
      applyApproved: async (_, change, authorize) => {
        assert.equal(await authorize(), true)
        sent.push(change)
        return { status: 'applied', pullNumber: sent.length, mergeCommit: null }
      },
    },
  }
  const service = repositoryService(t.app, integration)
  await service.change(owner, a, {
    action: 'connect',
    revision: 0,
    owner: 'studio',
    repo: 'site',
    installationId: 10,
    repositoryId: 11,
    baseBranch: 'main',
    root: '',
    access: 'pull_request',
  })
  await t.app.write(owner, (tx) => agents.configureAgent(tx, org, agent('strategist', 0)))
  const [client, resource] = ['claude-desktop', 'http://127.0.0.1:3100/mcp']
  const digest = randomBytes(32).toString('hex')
  await site(t, owner, a, 'start', (tx) =>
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
  const source: Principal = { kind: 'mcp', digest, client, resource }
  // An audit of the past, without the admission a real crawl goes through.
  const place = { organization: org, workspace: a, customer: t.fixture.customerA, epoch: t.epoch }
  const operation = await past(t.admin, async () => {
    const id = await history(t.admin, { ...place, actor: owner.subject }).audit({
      start: Date.now() - 60_000,
      end: Date.now() - 59_000,
    })
    await t.admin.query(
      `INSERT INTO data.audit(id,workspace_id,operation_id,checked_at,domain,revision,page_limit,pages_checked,finding_count,
         coverage,source,next_action,number)
       SELECT result_id,workspace_id,id,created_at,'garten.example',1,3,3,0,'complete','crawl','none',1
       FROM jobs.operation WHERE id=$1`,
      [id],
    )
    return id
  })

  const link = (from: string) => ({
    url: 'https://garten.example/' + from,
    before: '/alt',
    after: '/neu',
  })
  async function publish(rule: string | null, pages: Instruction['pages']) {
    const { id } = await task(t, a)
    if (rule)
      await t.admin.query(
        `INSERT INTO data.evidence(id,workspace_id,package_id,audit_id,checked_at,expires_at,baseline,outcome,snapshot,position)
         SELECT gen_random_uuid(),$1,$2,result_id,$3,$4,true,'baseline',$6,0 FROM jobs.operation WHERE id=$5`,
        [a, id, Date.now(), Date.now() + 3_600_000, operation, { rule, path: '/' + secret }],
      )
    const claim = await t.app.write(source, (tx) =>
      agents.proposerClaim(tx, a, id, fixed.fixedModel, randomUUID()),
    )
    const lease = { runId: AgentRunId.parse(claim.runId), generation: 1 }
    const proposalId = ProposalId.parse(randomUUID())
    await t.app.write(source, (tx) =>
      agents.proposerSubmit(
        tx,
        a,
        lease,
        id,
        proposalId,
        secret,
        { steps: [secret], pages },
        randomUUID(),
      ),
    )
    await t.app.write(source, (tx) => agents.proposerRelease(tx, a, lease, 'released', null))
    const { review } = await service.act(owner, a, id, { action: 'review', proposalId })
    assert.ok(review)
    const approval = { action: 'approve', token: review.token, confirmed: true } as const
    assert.equal((await service.act(owner, a, id, approval)).state, 'draft')
    return sent.at(-1)
  }

  const links = [link('a'), link('b'), link('b'), { url: 'https://garten.example/c' }]
  const change = await publish('link_redirect', links)
  assert.deepEqual(change?.topic, { language: 'de', kind: 'linksRedirected', count: 2 })
  assert.ok(!JSON.stringify(change).includes(secret))
  await t.admin.query("UPDATE app.workspace SET language='en' WHERE id=$1", [a])
  // A task without an audit and a rule without a template stay neutral.
  assert.deepEqual((await publish(null, links))?.topic, { language: 'en' })
  assert.deepEqual((await publish('hsts_missing', links))?.topic, { language: 'en' })
})
