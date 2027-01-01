// The header balance: our wallet where one is in use, otherwise what is left on
// the operator's own provider account. The provider is simulated throughout.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { AccountResult, AccountState } from '@crawlfoundry/contracts/account'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { HeaderBalance } from '@crawlfoundry/contracts/funds'
import { ProviderResult } from '@crawlfoundry/contracts/provider-settings'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { modelProbe } from '../visibility-model.ts'

async function person(t: Local, profile: string) {
  const root = t.origin + '/api/v1'
  const cookie = await login(t, profile)
  const latest = async () =>
    Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie } })).json())
  const { identity } = await latest()
  const headers = {
    origin: t.origin,
    cookie,
    'X-Crawl-Session': identity.session,
    'content-type': 'application/json',
  }
  const post = (path: string, body: unknown) =>
    fetch(root + path, { method: 'POST', headers, body: JSON.stringify(body) })
  // Always the current access stamp, as the page sends it.
  async function request(org: string) {
    const found = (await latest()).directory?.organizations.find((o) => o.organizationId === org)
    const stamp = found?.accessRevision ?? 'missing'
    return fetch(root + '/organizations/' + org + '/header-balance', {
      headers: { ...headers, 'X-Crawl-Access': stamp },
    })
  }
  const balance = async (org: string) => {
    const response = await request(org)
    assert.equal(response.status, 200)
    return HeaderBalance.parse(await response.json()).balance
  }
  const account = async () =>
    AccountState.parse(await (await fetch(root + '/account', { headers })).json())
  return { latest, identity, post, request, balance, account, headers }
}

const password = 'dfs-secret-password-7f3e'
await test('header balance', async (suite) => {
  const calls: { method: string | undefined; url: string }[] = []
  let left = 48.139
  await using t = await local({
    worker: false,
    // Saving checks the login for free, apart from the balance counted below.
    providers: { externalSend: modelProbe },
    discovery: {
      send: {
        dataforseo: ({ method, url }) => {
          calls.push({ method, url })
          return Promise.resolve(priceReply(left))
        },
      },
    },
  })
  await suite.test(
    'the provider balance needs billing access, the operator and no real request',
    async () => {
      const db = new Client({ connectionString: t.urls.migrate })
      await db.connect()
      try {
        const { org } = t.fixture
        const owner = await person(t, 'owner')
        const reader = await person(t, 'reader')
        // The owner runs the organization, but not this installation.
        assert.deepEqual(await owner.balance(org), { source: 'unknown', reason: 'none' })
        await db.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
        assert.deepEqual(await owner.balance(org), { source: 'unknown', reason: 'setup' })
        const saved = ProviderResult.parse(
          await (
            await owner.post('/operator/providers', {
              kind: 'dataforseo',
              version: 0,
              settings: {
                login: 'api@studio.example',
                eurPerUsd: '1',
                keywords: true,
                domainRows: null,
                linkRows: null,
                aiSearch: false,
                dailyLimitCents: 500,
                monthlyLimitCents: 5000,
              },
              secret: password,
            })
          ).json(),
        )
        assert.ok(saved.ok)
        assert.equal(calls.length, 0)
        const response = await owner.request(org)
        const raw = await response.text()
        assert.doesNotMatch(raw, /studio\.example|dfs-secret|price|per_request/)
        const first = HeaderBalance.parse(JSON.parse(raw)).balance
        assert.ok(first.source === 'supplier')
        assert.equal(first.amountUsd, '48.139')
        assert.equal(first.eurPerUsd, '1')
        assert.ok(Math.abs(first.checkedAt - Date.now()) < 60_000)
        // Remembered: the next requests cause no further read.
        left = 1
        assert.deepEqual(await owner.balance(org), first)
        assert.deepEqual(calls, [
          { method: 'GET', url: 'https://api.dataforseo.com/v3/appendix/user_data' },
        ])

        // Without billing access there is no answer at all, with it the same amount.
        await db.query('UPDATE app.membership SET billing=false WHERE user_id=$1', [
          reader.identity.subject,
        ])
        await expectProblem(await reader.request(org), 403)
        await expectProblem(
          await fetch(t.origin + '/api/v1/organizations/' + org + '/header-balance', {
            headers: readHeaders(t.fixture.grant),
          }),
          403,
        )
        await expectProblem(await owner.request(randomUUID()), 404)
        await db.query(
          "UPDATE app.membership SET billing=true WHERE user_id=$1 AND role='member' AND level<>'customer'",
          [reader.identity.subject],
        )
        assert.deepEqual(await reader.balance(org), first)

        // An organization the operator does not run learns nothing, not even the setup state.
        await db.query('UPDATE app.installation SET operator_id=$1', [reader.identity.subject])
        assert.deepEqual(await owner.balance(org), { source: 'unknown', reason: 'none' })
        await db.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])

        // Our own wallet comes first where it is in use.
        await db.query('UPDATE billing.wallet SET balance=1000,price=100 WHERE organization_id=$1', [
          org,
        ])
        assert.deepEqual(await owner.balance(org), { source: 'wallet', availableCents: 1000 })
        assert.equal(calls.length, 1)
      } finally {
        await db.end()
      }
    },
  )

  await suite.test('hiding the amount belongs to one person and reaches every session', async () => {
    const first = await person(t, 'reader')
    const second = await person(t, 'reader')
    const owner = await person(t, 'owner')
    const before = await second.latest()
    assert.equal(before.balanceHidden, undefined)
    const change = async (visible: unknown) =>
      AccountResult.parse(
        await (await first.post('/account', { action: 'headerBalance', visible })).json(),
      )
    const hidden = await change(false)
    assert.ok(hidden.ok && hidden.account.balanceHidden)
    const after = await second.latest()
    assert.equal(after.balanceHidden, true)
    assert.equal((await second.account()).balanceHidden, true)
    // Other tabs notice the new revision. Access, language and theme stay as they were.
    assert.notEqual(after.orgRevision, before.orgRevision)
    assert.equal(after.orgAccess, before.orgAccess)
    assert.deepEqual(after.appearance, before.appearance)
    assert.equal((await owner.latest()).balanceHidden, undefined)
    await expectProblem(await first.post('/account', { action: 'headerBalance', visible: 'no' }), 400)
    await expectProblem(
      await first.post('/account', {
        action: 'headerBalance',
        visible: false,
        userId: owner.identity.subject,
      }),
      400,
    )
    const shown = await change(true)
    assert.ok(shown.ok)
    assert.equal(shown.account.balanceHidden, undefined)
    assert.equal((await second.latest()).orgRevision, before.orgRevision)
    const db = new Client({ connectionString: t.urls.migrate })
    await db.connect()
    try {
      await db.query('UPDATE app.membership SET active=false WHERE user_id=$1', [first.identity.subject])
      await expectProblem(await first.post('/account', { action: 'headerBalance', visible: false }), 403)
      const role = new Client({ connectionString: t.urls.app })
      await role.connect()
      try {
        await assert.rejects(role.query('SELECT * FROM app.header_balance'))
      } finally {
        await role.end()
      }
    } finally {
      await db.end()
    }
  })
})
