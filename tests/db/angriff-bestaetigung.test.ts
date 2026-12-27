// A person agrees to one connection once. Several windows, a changed payer or a wider budget
// never leave something behind that nobody saw on the page.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { usualBudget, type ConfirmBudget } from '@crawlfoundry/contracts/agent/budgets'
import { agentConnections, oauth } from '@crawlfoundry/core'
import { origin } from '../agent.ts'
import { buying, sampled } from '../purchases.ts'

const redirectUri = 'http://127.0.0.1:43123/return'

await test('one agreement, one connection', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const installation = await sampled(resources)
  const { app, admin, fixture } = installation
  const { owner, editor, org, foreignOrg, a, customerA, customerB, other } = fixture
  await buying(resources, installation)
  const made = await oauth.registerClient(app, {
    ...{ client_name: 'Codex', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' },
  })
  assert.ok(made.ok)
  async function ask() {
    const asked = await oauth.beginAuthorize(
      app,
      origin,
      new URLSearchParams({
        ...{ client_id: made.ok ? made.client.client_id : '', redirect_uri: redirectUri },
        ...{ response_type: 'code', code_challenge_method: 'S256', state: 'back' },
        code_challenge: createHash('sha256').update('x'.repeat(64)).digest('base64url'),
        ...{ resource: origin + '/mcp', scope: 'mcp offline_access' },
      }),
    )
    assert.ok(asked.ok, JSON.stringify(asked))
    return asked.requestToken
  }
  const budget: ConfirmBudget = {
    ...{ ...usualBudget, payer: 'wallet', sites: [a], language: 'de', confirmed: true },
  }
  type Approval = Parameters<typeof agentConnections.approveConnection>[2]
  const approve = (request: string, more: Partial<Approval> = {}, person = owner) =>
    agentConnections.approveConnection(app, person, {
      ...{ request, organizationId: org, label: 'Codex', customerId: customerA, sites: [a] },
      ...{ rights: presetRights('buy'), lifetimeDays: null, confirmed: true, budget },
      ...more,
    })
  const outcome = (all: PromiseSettledResult<unknown>[]) =>
    all
      .map((one) =>
        one.status === 'fulfilled'
          ? 'ok'
          : ((one.reason as { code?: string }).code ?? String(one.reason)),
      )
      .toSorted()
  async function left() {
    const { rows } = await admin.query<{ grants: string; codes: string; budgets: string }>(
      `SELECT (SELECT count(*) FROM app.access_grant) AS grants,(SELECT count(*) FROM app.oauth_code) AS codes,
        (SELECT count(*) FROM app.grant_mandate) AS budgets`,
    )
    return rows[0]!
  }
  const grown = async (work: () => Promise<unknown>) => {
    const before = await left()
    await work()
    const after = await left()
    return [after.grants, after.codes, after.budgets].map(
      (count, i) => Number(count) - Number([before.grants, before.codes, before.budgets][i]),
    )
  }

  await suite.test('five windows agree at once', async () => {
    const request = await ask()
    const added = await grown(async () => {
      const all = await Promise.allSettled(Array.from({ length: 5 }, () => approve(request)))
      assert.deepEqual(outcome(all), [...Array.from({ length: 4 }, () => 'detail_expired'), 'ok'])
    })
    assert.deepEqual(added, [1, 1, 1])
  })
  await suite.test('one window agrees while the other declines', async () => {
    for (let round = 0; round < 4; round++) {
      const request = await ask()
      const answers: PromiseSettledResult<unknown>[] = []
      const added = await grown(async () => {
        answers.push(
          ...(await Promise.allSettled([
            approve(request),
            oauth.decideRequest(app, owner, { request, decision: 'deny' }),
          ])),
        )
      })
      const agreed = answers[0]?.status === 'fulfilled'
      assert.equal(outcome(answers).filter((one) => one === 'ok').length, 1)
      assert.deepEqual(added, agreed ? [1, 1, 1] : [0, 0, 0])
    }
  })
  await suite.test('another payer than the page showed connects nothing', async () => {
    const request = await ask()
    const wrong = { ...budget, payer: 'supplier' as const }
    const added = await grown(async () => {
      assert.equal(
        outcome(await Promise.allSettled([approve(request, { budget: wrong })]))[0],
        'conflict',
      )
    })
    assert.deepEqual(added, [0, 0, 0])
    // Nothing is used up, so the person can look again and agree.
    await approve(request)
  })
  await suite.test('nobody agrees for others', async () => {
    const request = await ask()
    const added = await grown(async () => {
      const all = await Promise.allSettled([
        approve(request, {}, editor),
        approve(request, {}, other),
        approve(request, { organizationId: foreignOrg }),
        approve(request, { customerId: customerB }),
        approve(request, { sites: [a, fixture.b] }),
      ])
      assert.ok(!outcome(all).includes('ok'), outcome(all).join())
    })
    assert.deepEqual(added, [0, 0, 0])
  })
})
