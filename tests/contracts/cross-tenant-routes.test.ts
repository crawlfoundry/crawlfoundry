// Cross-tenant HTTP coverage for routes without an earlier denial test (ADR 0010):
// site crawls, crawl status, sample edits, organization balance and report schedules.
// Each target is checked for a foreign organization, another customer of the same
// agency, a missing session and a read-only member. A foreign ID answers exactly
// like a random ID, so the answer never reveals whether a target exists.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AvailableBalance } from '@crawlfoundry/contracts/funds'
import { ReportSchedule } from '@crawlfoundry/contracts/shared-reports'
import { Dashboard, SiteCrawlStatus } from '@crawlfoundry/contracts/audit'
import { local, type Local } from '../../tools/local.ts'
import { ok } from '../features.ts'
import { expectProblem, login } from '../client.ts'

async function member(t: Local, profile: string) {
  const cookie = await login(t, profile)
  const root = t.origin + '/api/v1'
  const dashboard = async () =>
    Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie } })).json())
  const data = await dashboard()
  const call = (path: string, body: unknown, site: string, extra: Record<string, string>) =>
    fetch(root + '/workspaces/' + site + '/' + path, {
      headers: {
        cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        ...extra,
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
  return { cookie, data, dashboard, call }
}
type Client = Awaited<ReturnType<typeof member>>
type Call = { method: 'GET' | 'POST'; path: string; body?: unknown }

const crawl = { pageLimit: 1, crawl: 'list', urls: ['/'] }
const report = {
  kind: 'report',
  language: 'de',
  period: { from: '2026-03-01', to: '2026-03-31' },
  intro: 'Monatsbericht',
  layout: 'ledger',
  sections: [
    {
      heading: 'Sichtbarkeit',
      text: 'Mehr Seiten gefunden.',
      date: '2026-03-31',
      source: 'private-source',
      metrics: [{ label: 'Klicks', value: '13', previous: '10', change: '+30 %' }],
    },
  ],
}

await test('routes without earlier denial tests answer foreign, unknown and anonymous callers alike', async (suite) => {
  await using t = await local({ worker: false })
  const { a, b, c, org } = t.fixture
  const owner = await member(t, 'owner')
  const editor = await member(t, 'editor')
  const reader = await member(t, 'reader')
  const other = await member(t, 'other')
  const root = t.origin + '/api/v1'
  const revision = (client: Client, site: string) =>
    client.data.sites.find((row) => row.workspaceId === site)?.accessRevision
  // A site call with the caller's own session and the access stamp of one of its own sites,
  // as a forged request from a signed-in browser would send it.
  const site = (client: Client, workspace: string, call: Call, own = revision(client, workspace)) =>
    client.call(call.path, call.method === 'POST' ? (call.body ?? {}) : undefined, workspace, {
      'X-Crawl-Access': own ?? client.data.sites[0]?.accessRevision ?? 'missing',
      'Idempotency-Key': randomUUID(),
    })
  const anonymous = (workspace: string, call: Call, headers: Record<string, string>) =>
    fetch(root + '/workspaces/' + workspace + '/' + call.path, {
      method: call.method,
      headers: {
        origin: t.origin,
        'content-type': 'application/json',
        'Idempotency-Key': randomUUID(),
        ...headers,
      },
      ...(call.method === 'POST' ? { body: JSON.stringify(call.body ?? {}) } : {}),
    })
  // Both answers are denials with the same status and the same problem code.
  const alike = async (label: string, foreign: Response, unknown: Response) => {
    const [x, y] = [await foreign.text(), await unknown.text()]
    assert.ok([403, 404].includes(foreign.status), label + ': ' + foreign.status + ' ' + x.slice(0, 120))
    assert.equal(foreign.status, unknown.status, label)
    const code = (raw: string) => (JSON.parse(raw) as { error?: unknown }).error
    assert.equal(code(x), code(y), label)
    assert.doesNotMatch(x, /demo\.example|radhaus|garten|internal/i, label)
  }

  // A real report of site a, so a foreign caller can try its ID.
  const reportId = randomUUID()
  await ok(
    await site(owner, a, {
      method: 'POST',
      path: 'documents/save',
      body: { id: reportId, title: 'Frühjahr', version: null, maximumCents: 0, body: report },
    }),
  )
  const schedule = { id: reportId, version: null, action: 'save', cadence: 'weekly', day: 1 }
  const unknownSchedule = { ...schedule, id: randomUUID() }
  const revisions = async () =>
    (await owner.dashboard()).sites.map((row) => [row.workspaceId, row.revision, row.operations.length])
  const untouched = await revisions()

  await suite.test(
    'the owner reaches each route, so a denial below is not a routing artifact',
    async () => {
      SiteCrawlStatus.parse(await ok(await site(owner, a, { method: 'GET', path: 'crawl' })))
      ReportSchedule.parse(
        await ok(await site(owner, a, { method: 'GET', path: 'report-schedules/' + reportId })),
      )
    },
  )

  const routes: [string, (id: string) => Call, (id: string) => Call][] = [
    [
      'POST crawls',
      () => ({ method: 'POST', path: 'crawls', body: crawl }),
      () => ({ method: 'POST', path: 'crawls', body: crawl }),
    ],
    ['GET crawl', () => ({ method: 'GET', path: 'crawl' }), () => ({ method: 'GET', path: 'crawl' })],
    [
      'POST sample',
      () => ({ method: 'POST', path: 'sample', body: { field: 'title', value: 'Fremd' } }),
      () => ({ method: 'POST', path: 'sample', body: { field: 'title', value: 'Fremd' } }),
    ],
    [
      'GET report schedule',
      (id) => ({ method: 'GET', path: 'report-schedules/' + id }),
      () => ({ method: 'GET', path: 'report-schedules/' + randomUUID() }),
    ],
    [
      'POST report schedule',
      (id) => ({ method: 'POST', path: 'report-schedules', body: { ...schedule, id } }),
      () => ({ method: 'POST', path: 'report-schedules', body: unknownSchedule }),
    ],
  ]

  for (const [name, target, random] of routes)
    await suite.test(
      name + ' denies foreign organizations, other customers and anonymous callers',
      async () => {
        // A foreign organization: its own session against the agency's site, and against a random site.
        await alike(
          name + ' foreign org',
          await site(other, a, target(reportId)),
          await site(other, randomUUID(), random(reportId)),
        )
        // The foreign organization uses the agency's report ID under its own site.
        if (name.includes('report'))
          await alike(
            name + ' foreign ID in own site',
            await site(other, c, target(reportId)),
            await site(other, c, random(reportId)),
          )
        // Another customer of the same agency.
        await alike(
          name + ' other customer',
          await site(editor, b, target(reportId)),
          await site(editor, randomUUID(), random(reportId)),
        )
        // The agency owner cannot use a report of site a under site b.
        if (name.includes('report'))
          await alike(
            name + ' ID of another site',
            await site(owner, b, target(reportId)),
            await site(owner, b, random(reportId)),
          )
        // Without a session cookie: with forged browser headers, and with none at all.
        const forged = {
          'X-Crawl-Session': owner.data.identity.session,
          'X-Crawl-Access': revision(owner, a) ?? '',
        }
        await expectProblem(await anonymous(a, target(reportId), forged), 401)
        const bare = await anonymous(a, target(reportId), {})
        assert.ok([401, 403].includes(bare.status), name + ' without headers: ' + bare.status)
        await expectProblem(bare, bare.status)
      },
    )

  await suite.test('a read-only member cannot use the writing routes', async () => {
    await expectProblem(await site(reader, a, { method: 'POST', path: 'crawls', body: crawl }), 403)
    await expectProblem(
      await site(reader, a, {
        method: 'POST',
        path: 'sample',
        body: { field: 'title', value: 'Leser' },
      }),
      403,
    )
    await expectProblem(
      await site(reader, a, { method: 'POST', path: 'report-schedules', body: schedule }),
      403,
    )
    // Reading stays possible and shows that the schedule is not changeable.
    const view = ReportSchedule.parse(
      await ok(await site(reader, a, { method: 'GET', path: 'report-schedules/' + reportId })),
    )
    assert.equal(view.canChange, false)
    assert.equal(view.schedule, null)
  })

  await suite.test('GET balance denies a foreign organization like an unknown one', async () => {
    const balance = (client: Client, organization: string, access?: string) =>
      fetch(root + '/organizations/' + organization + '/balance', {
        headers: {
          cookie: client.cookie,
          'X-Crawl-Session': client.data.identity.session,
          'X-Crawl-Access':
            access ??
            client.data.directory?.organizations.find((row) => row.organizationId === organization)
              ?.accessRevision ??
            client.data.directory?.organizations[0]?.accessRevision ??
            'missing',
        },
      })
    AvailableBalance.parse(await ok(await balance(owner, org)))
    await alike('balance foreign org', await balance(other, org), await balance(other, randomUUID()))
    // A session that carries the agency's real access stamp still cannot read it.
    const stamp = owner.data.directory?.organizations.find(
      (row) => row.organizationId === org,
    )?.accessRevision
    assert.ok(stamp)
    await alike(
      'balance foreign org with copied stamp',
      await balance(other, org, stamp),
      await balance(other, randomUUID(), stamp),
    )
    const anonymousBalance = await fetch(root + '/organizations/' + org + '/balance', {
      headers: { 'X-Crawl-Session': owner.data.identity.session, 'X-Crawl-Access': stamp },
    })
    await expectProblem(anonymousBalance, 401)
    const bare = await fetch(root + '/organizations/' + org + '/balance')
    assert.ok([401, 403].includes(bare.status), 'balance without headers: ' + bare.status)
    await expectProblem(bare, bare.status)
  })

  await suite.test('no denied call changed data', async () => {
    const after = SiteCrawlStatus.parse(await ok(await site(owner, a, { method: 'GET', path: 'crawl' })))
    assert.equal(after.workspaceId, a)
    const view = ReportSchedule.parse(
      await ok(await site(owner, a, { method: 'GET', path: 'report-schedules/' + reportId })),
    )
    assert.equal(view.schedule, null)
    // No site of the agency changed its revision or gained a crawl.
    assert.deepEqual(await revisions(), untouched)
  })
})
