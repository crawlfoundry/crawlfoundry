import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActivityDays, ActivityOverview } from '@crawlfoundry/contracts/activity'
import { Client } from 'pg'
import { local } from '../../tools/local.ts'
import { expectProblem, readHeaders } from '../client.ts'
import { history, past } from '../db/spending-fixture.ts'
import { ok } from '../features.ts'
import { organizationClient } from './organization-client.ts'

await test('the activity of an organization is read over HTTP by its administrators only', async () => {
  await using t = await local({ worker: false })
  const { a, org, customerA, owner, foreignOrg, apiKey, grant } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const now = Date.now()
  await past(admin, () =>
    history(admin, {
      organization: org,
      epoch: t.epoch,
      actor: owner.subject,
      workspace: a,
      customer: customerA,
    }).audit({ start: now - 5000, end: now - 4000, cents: 12 }),
  )
  const signed = await organizationClient(t, 'owner')
  const scope = { zone: 'Europe/Berlin', period: 14 }
  const overview = ActivityOverview.parse(await ok(await signed('/activity/overview', scope)))
  assert.equal(overview.days.length, 14)
  assert.equal(overview.kinds.audit, 1)
  const list = ActivityDays.parse(await ok(await signed('/activity/days', { ...scope, workspaceId: a })))
  assert.equal(list.remaining, 0)
  assert.partialDeepStrictEqual(list.days[0]?.jobs, [{ kind: 'audit', count: 1 }])
  // Amounts belong to the spending report and its own right.
  assert.doesNotMatch(JSON.stringify([overview, list]), /cents|usd/i)

  const paths = ['/activity/overview', '/activity/days']
  for (const profile of ['editor', 'reader', 'other']) {
    const client = await organizationClient(t, profile)
    for (const path of paths)
      await expectProblem(await client(path, scope), profile === 'other' ? 404 : 403)
  }
  for (const path of paths) {
    await expectProblem(await signed(path, scope, foreignOrg), 404)
    await expectProblem(await signed(path, scope, org, { 'X-Crawl-Access': 'old' }), 403)
    for (const key of [apiKey, grant])
      await expectProblem(await signed(path, scope, org, { cookie: '', ...readHeaders(key) }), 403)
    for (const change of [
      { period: 31 },
      { zone: 'Mars/Olympus' },
      { by: 'person: x' },
      { term: 'x'.repeat(101) },
    ])
      await expectProblem(await signed(path, { ...scope, ...change }), 400)
  }
  await expectProblem(
    await signed('/activity/days', { ...scope, day: '2026-12-01', before: '2026-12-02' }),
    400,
  )
})
