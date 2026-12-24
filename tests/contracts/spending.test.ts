import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import {
  AccessDecisionResult,
  AccessNotices,
  AccessReceipt,
  MySpending,
  SpendingRequestList,
} from '@crawlfoundry/contracts/access-requests'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { OrganizationResult } from '@crawlfoundry/contracts/organization'
import { local, type Local } from '../../tools/local.ts'
import { expectProblem, login, readHeaders } from '../client.ts'
import { ok } from '../features.ts'

async function person(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1/'
  return async (id: string = t.fixture.org) => {
    const dashboard = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
    const entry = dashboard.directory?.organizations.find((o) => o.organizationId === id)
    const headers = {
      cookie,
      origin: t.origin,
      'content-type': 'application/json',
      'X-Crawl-Session': dashboard.identity.session,
      'X-Crawl-Access': entry?.accessRevision ?? 'f'.repeat(64),
    }
    const base = root + 'organizations/' + id
    const get = (path: string) => fetch(base + path, { headers })
    const post = (path: string, body: unknown) =>
      fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) })
    return {
      revision: entry?.revision ?? 0,
      mine: () => get('/spending'),
      list: () => get('/spending/requests'),
      ask: (body: unknown) => post('/spending/requests', body),
      decide: (request: string, body: unknown) =>
        post('/spending/requests/' + request + '/decision', body),
      allow: (userId: string, spending: unknown) =>
        post('/change', {
          revision: entry?.revision ?? 0,
          change: { action: 'spending', userId, spending },
        }),
      notices: () => fetch(root + 'access-requests/notices', { headers }),
    }
  }
}

await test('members see their allowance, ask for more and only owners and admins answer', async () => {
  await using t = await local({ worker: false })
  const { org, foreignOrg, editor, reader } = t.fixture
  const owner = await person(t, 'owner')
  const member = await person(t, 'editor')
  const other = await person(t, 'other')
  const mine = async () => MySpending.parse(await ok(await (await member()).mine()))

  assert.deepEqual((await mine()).spending, { mode: 'unlimited' })
  await expectProblem(await (await member()).ask({ maximumCents: 100 }), 409, 'conflict')
  const changed = await (await owner()).allow(editor.subject, { mode: 'none' })
  assert.ok(OrganizationResult.safeParse(await ok(changed)).success)
  assert.partialDeepStrictEqual(await mine(), {
    organizationId: org,
    spending: { mode: 'none' },
    remainingCents: 0,
    approver: { name: 'Robin Keller', role: 'owner' },
    request: null,
  })

  // Nobody raises their own allowance, changes a foreign one or skips the form.
  await expectProblem(await (await member()).allow(editor.subject, { mode: 'unlimited' }), 403)
  await expectProblem(await (await member()).allow(reader.subject, { mode: 'unlimited' }), 403)
  await expectProblem(await (await other()).allow(editor.subject, { mode: 'unlimited' }), 404)
  await expectProblem(await (await other()).mine(), 403)
  await expectProblem(await (await member(foreignOrg)).ask({ maximumCents: 100 }), 403)
  for (const spending of [{ mode: 'limited' }, { mode: 'limited', maximumCents: 0 }, { mode: 'all' }])
    await expectProblem(await (await owner()).allow(editor.subject, spending), 400)
  for (const maximumCents of [0, -1, 1.5, '100', undefined])
    await expectProblem(await (await member()).ask({ maximumCents }), 400)
  await expectProblem(
    await fetch(t.origin + '/api/v1/organizations/' + org + '/spending', {
      headers: readHeaders(t.fixture.apiKey),
    }),
    403,
  )

  const receipt = AccessReceipt.parse(
    await ok(await (await member()).ask({ maximumCents: 5000, reason: 'Für die Rankings' })),
  )
  assert.equal(receipt.approver, 'Robin Keller')
  assert.equal((await mine()).request?.requestId, receipt.requestId)
  assert.deepEqual(SpendingRequestList.parse(await ok(await (await member()).list())).requests, [])
  const [request] = SpendingRequestList.parse(await ok(await (await owner()).list())).requests
  assert.partialDeepStrictEqual(request, {
    id: receipt.requestId,
    maximumCents: 5000,
    reason: 'Für die Rankings',
    spending: { mode: 'none' },
    mine: true,
  })
  const asked = AccessNotices.parse(await ok(await (await owner()).notices()))
  assert.partialDeepStrictEqual(asked, {
    unread: 0,
    spendingUnread: 1,
    spending: [{ kind: 'asked', person: 'Jana Wolf', maximumCents: 5000 }],
  })

  const grant = { decision: 'approve', spending: { mode: 'limited', maximumCents: 2000 } }
  await expectProblem(
    await (await member()).decide(receipt.requestId, { ...grant, revision: (await member()).revision }),
    403,
  )
  const decider = await owner()
  await expectProblem(
    await decider.decide(receipt.requestId, {
      ...grant,
      spending: { mode: 'none' },
      revision: decider.revision,
    }),
    400,
  )
  const decided = await decider.decide(receipt.requestId, { ...grant, revision: decider.revision })
  assert.equal(AccessDecisionResult.parse(await ok(decided)).state, 'approved')
  assert.partialDeepStrictEqual(await mine(), {
    spending: { mode: 'limited', maximumCents: 2000 },
    usedCents: 0,
    remainingCents: 2000,
    request: null,
  })
  const answered = AccessNotices.parse(await ok(await (await member()).notices()))
  assert.partialDeepStrictEqual(answered.spending, [{ kind: 'approved', maximumCents: 2000 }])

  // The database refuses the money itself, whoever calls it.
  const db = new Client({ connectionString: t.urls.app })
  await db.connect()
  try {
    await assert.rejects(
      db.query('SELECT billing.member_limit($1,$2,2147483647)', [org, editor.subject]),
      { code: '42501' },
    )
    await assert.rejects(db.query('UPDATE billing.budget SET maximum=1'), { code: '42501' })
  } finally {
    await db.end()
  }
})
