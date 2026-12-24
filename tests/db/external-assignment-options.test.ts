import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { TaskAssignmentOptions } from '@crawlfoundry/contracts/agents'
import { agents } from '@crawlfoundry/database'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { agent, org } from './action-agent-fixture.ts'
import { externalAgentLab } from './external-agent-fixture.ts'

await test('assignment options are scoped to one website, task and environment', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, editor, reader, a, b, org: team } = t.fixture
  const model = 'local/writer'
  const lab = await externalAgentLab(t, stack, await freePort(), randomUUID(), model)
  const id = await lab.work('Private task instruction.')
  const route = '/tasks/' + id + '/assignment'
  const options = async () => {
    const reply = await lab.api(route)
    assert.equal(reply.status, 200)
    return TaskAssignmentOptions.parse(await reply.json())
  }
  for (const actor of [editor, reader])
    assert.equal((await lab.api(route, undefined, actor)).status, 403)
  assert.equal((await lab.api(route, undefined, owner, b)).status, 404)
  const ordinary = await options()
  assert.deepEqual(ordinary.agents, [])
  assert.deepEqual(ordinary.devices, [])
  assert.equal(ordinary.assignment, null)

  const writer = agent('content_maker', 0, a)
  for (const person of [writer, agent('content_maker', 0, b)])
    assert.equal(
      (await org(t, owner, (tx) => agents.configureAgent(tx, team, person))).status,
      'created',
    )
  await lab.environment('own_computer', 0)
  const office = await lab.issue('office')
  const pc = await options()
  assert.equal(pc.agents.length, 2)
  assert.equal(pc.agents.find((row) => row.agentId === lab.lead.agentId)?.fixedModel, model)
  assert.equal(pc.agents.find((row) => row.agentId === writer.agentId)?.fixedModel, null)
  assert.deepEqual(pc.devices, [
    { client: 'office', grantId: office.grantId, expiresAt: office.expiresAt },
  ])
  const request = (view: TaskAssignmentOptions, target: typeof writer.agentId, value: string) => ({
    key: randomUUID(),
    revision: view.revision,
    briefVersion: view.briefVersion,
    environmentRevision: view.environment.revision,
    agentId: target,
    agentRevision: view.agents.find((row) => row.agentId === target)!.revision,
    grantId: view.devices[0]!.grantId,
    model: value,
  })
  const task = request(pc, lab.lead.agentId, model)
  assert.equal((await lab.api(route, { ...task, model: 'not-fixed' })).status, 409)
  assert.equal((await lab.api(route, task)).status, 200)
  const bound = await options()
  assert.deepEqual(bound.assignment, {
    agentId: lab.lead.agentId,
    model,
    grantId: office.grantId,
    current: true,
  })
  assert.ok(!JSON.stringify(bound).includes(office.token))
  assert.doesNotMatch(JSON.stringify(bound), /Private task instruction|approvedBy|userId|token/)

  await lab.environment('own_server', pc.environment.revision)
  const changed = await options()
  assert.deepEqual(changed.devices, [])
  assert.equal(changed.assignment?.current, false)
  const server = await lab.issue('private-server')
  const latest = await options()
  assert.equal(latest.devices.length, 1)
  assert.equal(latest.devices[0]?.grantId, server.grantId)
  const next = request(latest, writer.agentId, 'local/custom:3b')
  assert.equal((await lab.api(route, { ...next, grantId: office.grantId })).status, 409)
  assert.equal((await lab.api(route, next)).status, 200)
  assert.equal((await options()).assignment?.current, true)
  const updated = await org(t, owner, (tx) =>
    agents.configureAgent(tx, team, {
      ...writer,
      revision: next.agentRevision,
      model: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model } },
    }),
  )
  assert.equal(updated.status, 'changed')
  const edited = await options()
  assert.equal(edited.assignment?.current, false)
  assert.equal(edited.assignment?.model, next.model)
  assert.equal(edited.agents.find((row) => row.agentId === writer.agentId)?.fixedModel, model)
  const refreshed = request(edited, writer.agentId, model)
  assert.equal((await lab.api(route, { ...refreshed, agentRevision: next.agentRevision })).status, 409)
  assert.equal((await lab.api(route, refreshed)).status, 200)
  assert.equal((await options()).assignment?.current, true)
  assert.equal((await lab.api('/proposers/revoke', { grantId: server.grantId })).status, 200)
  const revoked = await options()
  assert.deepEqual(revoked.devices, [])
  assert.equal(revoked.assignment?.current, false)
  const withdrawal = {
    key: randomUUID(),
    revision: revoked.revision,
    briefVersion: revoked.briefVersion,
    environmentRevision: revoked.environment.revision,
    agentId: null,
    model: null,
  }
  assert.equal((await lab.api(route, withdrawal)).status, 200)
  assert.equal((await options()).assignment, null)
  for (const query of ['SELECT FROM jobs.agent_run', 'SELECT FROM billing.agent_dispatch'])
    assert.equal((await t.admin.query(query)).rowCount, 0)
})
