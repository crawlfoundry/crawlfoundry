import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { digest } from '@crawlfoundry/core'
import { listScopes, organizations } from '@crawlfoundry/database'
import { actionClient, Missing } from '../../apps/web/src/action-client.ts'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { agent, task } from './action-agent-fixture.ts'
import { externalAgentServer, launch } from './external-agent-fixture.ts'

await test('the web client assigns and revokes work on both hosts without a platform key', async (ctx) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { origin } = await externalAgentServer(t, stack)
  // Node has no document origin. Keep the actual client, headers, server and database.
  const send = fetch
  ctx.mock.method(globalThis, 'fetch', (path: string, init: RequestInit) => {
    assert.ok(path.startsWith('/api/v1/'))
    const headers = new Headers(init.headers)
    headers.set('origin', origin)
    return send(origin + path, { ...init, headers })
  })
  const { owner, editor, a, b, org } = t.fixture
  const clientFor = async (user: typeof owner, workspaceId = a) => {
    const team = await t.app.read(user, (tx) => organizations.info(tx, org))
    const [scope] = await t.app.read(user, (tx) => listScopes(tx, workspaceId))
    assert.ok(team && scope)
    return actionClient(
      digest(user.sessionId),
      { workspaceId, organizationId: org, accessRevision: scope.stamp },
      team.accessRevision,
      () => Promise.resolve(),
    )
  }
  const web = await clientFor(owner)
  const elsewhere = await clientFor(owner, b)
  const { commands } = web
  const signal = AbortSignal.timeout(60_000)
  const initial = await web.agents(signal)
  assert.ok(initial && !initial.agents.length && !initial.models.some((m) => m.available))
  const lead = agent('strategist', 0)
  const domain = 'garten.example'
  let model = ''
  let calls = 0
  const port = await freePort()
  const content = JSON.stringify({ summary: 'Title', instruction: { steps: ['Edit'], pages: [] } })
  await using inference = createServer((request, response) => {
    request.resume()
    calls++
    response.end(JSON.stringify({ model, choices: [{ message: { content } }] }))
  })
  inference.listen(port, '127.0.0.1')
  await once(inference, 'listening')
  for (const kind of ['own_computer', 'own_server'] as const) {
    const view = await web.agents(signal)
    assert.ok(view)
    const env = await commands.environment({ kind, revision: view.environment.revision })
    model = 'local/' + kind
    const previous = view.agents.find((row) => row.agentId === lead.agentId)
    const { agent: selected } = await commands.configure({
      ...lead,
      ...(previous && { revision: previous.revision }),
      model: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model } },
    })
    const issue = { requestId: randomUUID(), client: kind, domain, confirmed: true as const }
    await assert.rejects((await clientFor(editor)).commands.issueProposer(issue), { code: 'forbidden' })
    const grant = await commands.issueProposer(issue)
    const list = await web.proposers(signal)
    assert.ok(list?.grants.some((g) => g.grantId === grant.grantId && g.active))
    assert.ok(!JSON.stringify(list).includes(grant.token))
    const { id } = await task(t, a)
    const detail = await web.detail(id, signal)
    assert.ok(detail)
    const assignment = {
      key: randomUUID(),
      revision: detail.revision,
      briefVersion: detail.briefVersion,
      environmentRevision: env.revision,
      agentId: selected.agentId,
      agentRevision: selected.revision,
      model,
      grantId: grant.grantId,
      text: 'Shorten the title.',
    }
    await assert.rejects(commands.assign(id, { ...assignment, model: 'local/other' }), {
      code: 'conflict',
    })
    await assert.rejects(elsewhere.commands.assign(id, assignment), Missing)
    assert.equal((await commands.assign(id, assignment)).status, 'assigned')
    assert.equal((await commands.assign(id, assignment)).status, 'same')
    const config = {
      CF_AGENT_CONSENT: 'self-hosted-inference-and-proposals',
      CF_AGENT_CLIENT: grant.client,
      CF_AGENT_MCP: grant.resource,
      CF_AGENT_KEY: grant.token,
      CF_AGENT_WORKSPACE: a,
      CF_AGENT_DOMAIN: domain,
      CF_AGENT_ENVIRONMENT: kind,
      CF_AGENT_ID: selected.agentId,
      CF_AGENT_MODEL: model,
      CF_AGENT_MODEL_URL: 'http://127.0.0.1:' + port + '/v1/chat/completions',
    }
    assert.equal(await launch(config), 'ready')
    const ready = await web.detail(id, signal)
    assert.ok(ready?.proposal && ready.proposal.state === 'ready')
    const proof = {
      revision: ready.revision,
      briefVersion: ready.briefVersion,
      proposalId: ready.proposal.proposalId,
    }
    const { key, expiresAt } = await commands.review(id, proof)
    const approval = { target: 'result' as const, ...proof, key, expiresAt }
    if (kind === 'own_computer') {
      const withdrawal = {
        key: randomUUID(),
        revision: ready.revision,
        briefVersion: ready.briefVersion,
        environmentRevision: env.revision,
        agentId: null,
        model: null,
      }
      assert.equal((await commands.assign(id, withdrawal)).status, 'withdrawn')
      await assert.rejects(commands.approve(id, approval), { code: 'conflict' })
    } else {
      assert.equal((await commands.approve(id, approval)).status, 'approved')
      assert.equal((await web.detail(id, signal))?.proposal?.state, 'approved')
    }
    assert.ok((await commands.revokeProposer(grant.grantId)).revoked)
    const after = await web.proposers(signal)
    assert.ok(after && !after.grants.some((g) => g.grantId === grant.grantId && g.active))
    assert.equal(await launch(config, 1), 'pickup_failed')
  }
  assert.equal(calls, 2)
})
