import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SpendingJobs, SpendingReport } from '@crawlfoundry/contracts/spending-report'
import { Client } from 'pg'
import { local } from '../../tools/local.ts'
import { expectProblem, readHeaders } from '../client.ts'
import { history, past } from '../db/spending-fixture.ts'
import { ok } from '../features.ts'
import { organizationClient } from './organization-client.ts'

await test('spending is read over HTTP by people with billing rights only', async () => {
  await using t = await local({ worker: false })
  const { a, b, org, customerA, customerB, owner, foreignOrg, apiKey, grant } = t.fixture
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const now = Date.now()
  const place = { organization: org, epoch: t.epoch, actor: owner.subject }
  await past(admin, async () => {
    const garden = history(admin, { ...place, workspace: a, customer: customerA })
    const bikes = history(admin, { ...place, workspace: b, customer: customerB })
    await garden.audit({ start: now - 5000, end: now - 4000, cents: 12 })
    await bikes.keywords({ start: now - 5000, end: now - 4000, cents: 5 })
  })
  const signed = await organizationClient(t, 'owner')
  const report = SpendingReport.parse(await ok(await signed('/spending', { zone: 'Europe/Berlin' })))
  assert.deepEqual([report.totals.jobs, report.totals.cents], [2, 17])
  const list = {
    zone: 'Europe/Berlin',
    asOf: report.asOf,
    sort: 'cents',
    descending: true,
    page: 1,
    size: 25,
  }
  const page = SpendingJobs.parse(await ok(await signed('/spending/jobs', list)))
  assert.deepEqual(
    page.rows.map((row) => [row.workspaceId, row.cents]),
    [
      [a, 12],
      [b, 5],
    ],
  )

  const calls = [
    ['/spending', { zone: 'UTC' }],
    ['/spending/jobs', list],
  ] as const
  // Editors read the balance of their websites, never the costs of the organization.
  for (const profile of ['editor', 'reader', 'other']) {
    const client = await organizationClient(t, profile)
    for (const [path, body] of calls)
      await expectProblem(await client(path, body), profile === 'other' ? 404 : 403)
  }
  for (const [path, body] of calls) {
    await expectProblem(await signed(path, body, foreignOrg), 404)
    await expectProblem(await signed(path, body, org, { 'X-Crawl-Access': 'old' }), 403)
    await expectProblem(await signed(path, body, org, { origin: 'https://evil.example' }), 403)
    await expectProblem(await signed(path + '?zone=UTC', body), 400)
    for (const key of [apiKey, grant])
      await expectProblem(await signed(path, body, org, { cookie: '', ...readHeaders(key) }), 403)
  }
  for (const body of [{}, { zone: 'Mars/Olympus' }, { zone: 'UTC', days: 400 }])
    await expectProblem(await signed('/spending', body), 400)
  for (const change of [
    { size: 501 },
    { page: 0 },
    { sort: 'actor' },
    { site: 'all' },
    { day: '2026-02-30' },
  ])
    await expectProblem(await signed('/spending/jobs', { ...list, ...change }), 400)
})
