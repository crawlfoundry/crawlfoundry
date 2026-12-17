// Cross-tenant HTTP coverage for routes without an earlier denial test (ADR 0010):
// site crawls, crawl status, sample edits, organization balance, report schedules and
// shared schedules (read, run now, pause, quota) and keyword discovery runs.
// Each target is checked for a foreign organization, another customer of the same
// agency, a missing session and a read-only member. A foreign ID answers exactly
// like a random ID, so the answer never reveals whether a target exists.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AvailableBalance } from '@crawlfoundry/contracts/funds'
import {
  CreatedPublicLink,
  PublicLinks,
  PublicReportResult,
  ReportSchedule,
} from '@crawlfoundry/contracts/shared-reports'
import { Resolved, WorkspaceNumbers } from '@crawlfoundry/contracts/addresses'
import { AutomationPolicy, AutomationSchedule } from '@crawlfoundry/contracts/automation'
import { Client as Postgres } from 'pg'
import { Dashboard, SiteCrawlStatus } from '@crawlfoundry/contracts/audit'
import { RunSummary } from '@crawlfoundry/contracts/keyword-discovery'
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
  // A shared schedule of a second report, for the automation routes.
  const plannedReport = randomUUID()
  await ok(
    await site(owner, a, {
      method: 'POST',
      path: 'documents/save',
      body: { id: plannedReport, title: 'Planbericht', version: null, maximumCents: 0, body: report },
    }),
  )
  const planned = AutomationSchedule.parse(
    await ok(
      await site(owner, a, {
        method: 'POST',
        path: 'automation/schedules',
        body: {
          toolKind: 'reports',
          name: 'Planbericht',
          scope: { kind: 'reports', reportId: plannedReport },
          rhythm: {
            frequency: 'weekly',
            weekdays: [1],
            timeOfDay: '06:00',
            timezone: 'UTC',
            startDate: '2026-01-01',
          },
        },
      }),
    ),
  )
  const runsOf = async () =>
    AutomationSchedule.parse(
      await ok(await site(owner, a, { method: 'GET', path: 'automation/schedules/' + planned.id })),
    ).runCount
  // A keyword discovery run of site a, addressed by its number.
  const started = await site(owner, a, {
    method: 'POST',
    path: 'keyword-discovery/runs',
    body: { seeds: ['Hochbeet'], market: 'DE', language: 'de' },
  })
  assert.equal(started.status, 202)
  const discovery = RunSummary.parse(await started.json())
  assert.equal(discovery.number, 1)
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
    [
      'GET shared schedule',
      () => ({ method: 'GET', path: 'automation/schedules/' + planned.id }),
      () => ({ method: 'GET', path: 'automation/schedules/' + randomUUID() }),
    ],
    [
      'POST shared schedule run now',
      () => ({ method: 'POST', path: 'automation/schedules/' + planned.id + '/run' }),
      () => ({ method: 'POST', path: 'automation/schedules/' + randomUUID() + '/run' }),
    ],
    [
      'POST shared schedule pause',
      () => ({ method: 'POST', path: 'automation/schedules/' + planned.id + '/pause' }),
      () => ({ method: 'POST', path: 'automation/schedules/' + randomUUID() + '/pause' }),
    ],
    [
      'GET shared schedule job link',
      () => ({ method: 'GET', path: 'automation/job/' + plannedReport }),
      () => ({ method: 'GET', path: 'automation/job/' + randomUUID() }),
    ],
    [
      'GET discovery run',
      () => ({ method: 'GET', path: 'keyword-discovery/runs/1' }),
      () => ({ method: 'GET', path: 'keyword-discovery/runs/987' }),
    ],
    [
      'POST discovery seeds',
      () => ({ method: 'POST', path: 'keyword-discovery/runs/1/seeds', body: { seeds: ['Fremd'] } }),
      () => ({ method: 'POST', path: 'keyword-discovery/runs/987/seeds', body: { seeds: ['Fremd'] } }),
    ],
    [
      'POST discovery quote',
      () => ({ method: 'POST', path: 'keyword-discovery/runs/1/quotes', body: { kind: 'metrics' } }),
      () => ({ method: 'POST', path: 'keyword-discovery/runs/987/quotes', body: { kind: 'metrics' } }),
    ],
    [
      'POST discovery order',
      () => ({
        method: 'POST',
        path: 'keyword-discovery/runs/1/orders',
        body: { id: discovery.id, maximumCents: 0, priceVersion: 1, confirmed: true },
      }),
      () => ({
        method: 'POST',
        path: 'keyword-discovery/runs/987/orders',
        body: { id: randomUUID(), maximumCents: 0, priceVersion: 1, confirmed: true },
      }),
    ],
    [
      'POST discovery candidates',
      () => ({ method: 'POST', path: 'keyword-discovery/runs/1/candidates', body: {} }),
      () => ({ method: 'POST', path: 'keyword-discovery/runs/987/candidates', body: {} }),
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
    await expectProblem(
      await site(reader, a, { method: 'POST', path: 'automation/schedules/' + planned.id + '/run' }),
      403,
    )
    await expectProblem(
      await site(reader, a, {
        method: 'POST',
        path: 'keyword-discovery/runs',
        body: { seeds: ['Leser'], market: 'DE', language: 'de' },
      }),
      403,
    )
    await expectProblem(
      await site(reader, a, {
        method: 'POST',
        path: 'keyword-discovery/runs/1/quotes',
        body: { kind: 'metrics' },
      }),
      403,
    )
    // Reading stays possible and shows that the schedule is not changeable.
    const view = ReportSchedule.parse(
      await ok(await site(reader, a, { method: 'GET', path: 'report-schedules/' + reportId })),
    )
    assert.equal(view.canChange, false)
    assert.equal(view.schedule, null)
  })

  await suite.test('only the installation operator changes the automation quota', async () => {
    const policy = (client: Client, body?: unknown) =>
      fetch(root + '/automation/policy', {
        headers: {
          cookie: client.cookie,
          origin: t.origin,
          'content-type': 'application/json',
          'X-Crawl-Session': client.data.identity.session,
        },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      })
    const seen = AutomationPolicy.parse(await ok(await policy(other)))
    assert.equal(seen.canChange, false)
    const change = { version: seen.version, siteRuns: 99, accountRuns: 999 }
    for (const client of [other, editor, reader]) await expectProblem(await policy(client, change), 403)
    const anonymousPolicy = await fetch(root + '/automation/policy', {
      method: 'POST',
      headers: { origin: t.origin, 'content-type': 'application/json' },
      body: JSON.stringify(change),
    })
    assert.ok([401, 403].includes(anonymousPolicy.status))
    assert.deepEqual([AutomationPolicy.parse(await ok(await policy(reader))).siteRuns], [seen.siteRuns])
  })

  await suite.test('only the installation operator reads, changes or tests the providers', async () => {
    const providers = (client: Client | null, suffix: string, body?: unknown) =>
      fetch(root + '/operator/providers' + suffix, {
        headers: {
          origin: t.origin,
          'content-type': 'application/json',
          ...(client && { cookie: client.cookie, 'X-Crawl-Session': client.data.identity.session }),
        },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      })
    const save = {
      kind: 'openai',
      version: 0,
      settings: { models: ['gpt-6-luna'], eurPerUsd: '0.92', monthlyLimitCents: 100 },
      secret: 'sk-attacker-000000000000',
    }
    const openrouter = {
      ...save,
      kind: 'openrouter',
      settings: { ...save.settings, models: ['openai/gpt-5.2'] },
    }
    for (const client of [owner, editor, reader, other]) {
      await expectProblem(await providers(client, ''), 403)
      await expectProblem(await providers(client, '', save), 403)
      await expectProblem(await providers(client, '', openrouter), 403)
      await expectProblem(await providers(client, '/test', { kind: 'openrouter', version: 1 }), 403)
      await expectProblem(await providers(client, '/test', { kind: 'openai', version: 1 }), 403)
      await expectProblem(
        await providers(client, '/remove', { kind: 'openai', version: 1, confirmed: true }),
        403,
      )
    }
    for (const [suffix, body] of [
      ['', undefined],
      ['', save],
    ] as const) {
      const anonymous = await providers(null, suffix, body)
      assert.ok([401, 403].includes(anonymous.status))
    }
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
    // No denied call started or paused the shared schedule.
    assert.equal(await runsOf(), 0)
    const kept = AutomationSchedule.parse(
      await ok(await site(owner, a, { method: 'GET', path: 'automation/schedules/' + planned.id })),
    )
    assert.equal(kept.state, 'active')
    // No site of the agency changed its revision or gained a crawl.
    assert.deepEqual(await revisions(), untouched)
  })

  // Readable addresses (ADR 0010): a slug only selects. A foreign or guessed slug,
  // number or link answers exactly like a missing one.
  const get = (client: Client, path: string, access?: string) =>
    fetch(root + path, {
      headers: {
        cookie: client.cookie,
        'X-Crawl-Session': client.data.identity.session,
        ...(access ? { 'X-Crawl-Access': access } : {}),
      },
    })
  const post = (client: Client, path: string, body: unknown, access?: string) =>
    fetch(root + path, {
      method: 'POST',
      headers: {
        cookie: client.cookie,
        origin: t.origin,
        'content-type': 'application/json',
        'X-Crawl-Session': client.data.identity.session,
        ...(access ? { 'X-Crawl-Access': access } : {}),
      },
      body: JSON.stringify(body),
    })
  const resolve = (client: Client, query: Record<string, string>) =>
    get(client, '/resolve?' + new URLSearchParams(query).toString())
  const orgStamp = (client: Client, organization: string) =>
    client.data.directory?.organizations.find((row) => row.organizationId === organization)
      ?.accessRevision ??
    client.data.directory?.organizations[0]?.accessRevision ??
    'missing'

  await suite.test('slugs resolve only for members and foreign slugs look missing', async () => {
    const own = owner.data.sites.find((row) => row.workspaceId === a)
    assert.equal(own?.slug, 'garten-example')
    assert.equal(own?.orgSlug, 'studio-nord')
    assert.equal(
      owner.data.directory?.organizations.find((row) => row.organizationId === org)?.slug,
      'studio-nord',
    )
    const found = Resolved.parse(
      await ok(await resolve(owner, { org: 'studio-nord', ws: 'garten-example' })),
    )
    assert.equal(found.workspaceId, a)
    await alike(
      'resolve foreign org',
      await resolve(other, { org: 'studio-nord' }),
      await resolve(other, { org: 'studio-nirgends' }),
    )
    await alike(
      'resolve foreign site',
      await resolve(other, { org: 'studio-nord', ws: 'garten-example' }),
      await resolve(other, { org: 'studio-nord', ws: 'nirgends-example' }),
    )
    // Another customer of the same agency neither sees nor resolves site b.
    await alike(
      'resolve other customer',
      await resolve(editor, { org: 'studio-nord', ws: 'radhaus-example' }),
      await resolve(editor, { org: 'studio-nord', ws: 'nirgends-example' }),
    )
    await alike(
      'resolve foreign operation',
      await resolve(other, { operation: randomUUID() }),
      await resolve(other, { operation: randomUUID() }),
    )
    await alike(
      'resolve foreign job number',
      await resolve(other, { org: 'studio-nord', job: '1' }),
      await resolve(other, { org: 'studio-nirgends', job: '1' }),
    )
    await expectProblem(await fetch(root + '/resolve?org=studio-nord'), 401)
  })

  await suite.test(
    'workspace numbers and slug changes deny foreign callers like unknown targets',
    async () => {
      WorkspaceNumbers.parse(
        await ok(await get(owner, '/workspaces/' + a + '/numbers', revision(owner, a))),
      )
      await alike(
        'numbers foreign org',
        await get(other, '/workspaces/' + a + '/numbers', revision(other, c)),
        await get(other, '/workspaces/' + randomUUID() + '/numbers', revision(other, c)),
      )
      await alike(
        'numbers other customer',
        await get(editor, '/workspaces/' + b + '/numbers', revision(editor, a)),
        await get(editor, '/workspaces/' + randomUUID() + '/numbers', revision(editor, a)),
      )
      await alike(
        'rename foreign site',
        await post(other, '/workspaces/' + a + '/slug', { slug: 'fremd' }, revision(other, c)),
        await post(
          other,
          '/workspaces/' + randomUUID() + '/slug',
          { slug: 'fremd' },
          revision(other, c),
        ),
      )
      await alike(
        'rename foreign org',
        await post(
          other,
          '/organizations/' + org + '/slug',
          { slug: 'fremd-org' },
          orgStamp(other, org),
        ),
        await post(
          other,
          '/organizations/' + randomUUID() + '/slug',
          { slug: 'fremd-org' },
          orgStamp(other, org),
        ),
      )
      // Only owners and admins change addresses.
      const denied = await post(
        reader,
        '/workspaces/' + a + '/slug',
        { slug: 'leser' },
        revision(reader, a),
      )
      assert.ok([403, 404].includes(denied.status), 'reader rename: ' + denied.status)
      await expectProblem(denied, denied.status)
      // A reserved word and a taken slug are refused.
      await expectProblem(
        await post(owner, '/organizations/' + org + '/slug', { slug: 'api' }, orgStamp(owner, org)),
        400,
      )
      await expectProblem(
        await post(owner, '/workspaces/' + a + '/slug', { slug: 'radhaus-example' }, revision(owner, a)),
        409,
      )
    },
  )

  await suite.test('an old slug redirects members only', async () => {
    await ok(
      await post(
        owner,
        '/organizations/' + org + '/slug',
        { slug: 'studio-nord-neu' },
        orgStamp(owner, org),
      ),
    )
    const moved = Resolved.parse(
      await ok(await resolve(owner, { org: 'studio-nord', ws: 'garten-example' })),
    )
    assert.equal(moved.org, 'studio-nord-neu')
    assert.equal(moved.workspaceId, a)
    await alike(
      'old slug for a foreign caller',
      await resolve(other, { org: 'studio-nord' }),
      await resolve(other, { org: 'studio-nirgends' }),
    )
    // The old slug stays reserved, so no other organization can take it over.
    const taken = await post(
      other,
      '/organizations/' + t.fixture.foreignOrg + '/slug',
      { slug: 'studio-nord' },
      orgStamp(other, t.fixture.foreignOrg),
    )
    await expectProblem(taken, 409)
    // The owner can return to the old slug.
    await ok(
      await post(
        owner,
        '/organizations/' + org + '/slug',
        { slug: 'studio-nord' },
        orgStamp(owner, org),
      ),
    )
  })

  await suite.test('a public report link opens one frozen report and nothing else', async () => {
    const admin = new Postgres({ connectionString: t.urls.migrate })
    await admin.connect()
    try {
      const manage = (client: Client, workspace: string, path: string, body?: unknown) =>
        body === undefined
          ? get(
              client,
              '/workspaces/' + workspace + '/report-links/' + path,
              revision(client, workspace) ?? revision(client, client.data.sites[0]?.workspaceId ?? ''),
            )
          : post(
              client,
              '/workspaces/' + workspace + '/report-links/' + path,
              body,
              revision(client, workspace) ?? revision(client, client.data.sites[0]?.workspaceId ?? ''),
            )
      const open = (body: unknown) =>
        fetch(root + '/public/reports', {
          method: 'POST',
          headers: { origin: t.origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      const created = CreatedPublicLink.parse(
        await ok(await manage(owner, a, reportId, { expiry: '90d', confirmed: true })),
      )
      assert.ok(created.expiresAt !== null && created.expiresAt > Date.now() + 89 * 86_400_000)
      // The server stores only the hash of the secret.
      const stored = await admin.query<{ secret_hash: string }>(
        'SELECT secret_hash FROM app.public_report_link WHERE id=$1',
        [created.id],
      )
      assert.notEqual(stored.rows[0]?.secret_hash, created.secret)
      assert.doesNotMatch(JSON.stringify(stored.rows), new RegExp(created.secret))

      const ready = await open({ id: created.id, secret: created.secret })
      assert.equal(ready.headers.get('referrer-policy'), 'no-referrer')
      assert.match(ready.headers.get('x-robots-tag') ?? '', /noindex/)
      assert.match(ready.headers.get('cache-control') ?? '', /no-store/)
      const body = PublicReportResult.parse(await ok(ready))
      assert.equal(body.state, 'ready')
      const text = JSON.stringify(body)
      assert.doesNotMatch(text, /private-source/)
      assert.doesNotMatch(text, new RegExp(a + '|' + org + '|' + reportId))

      // Wrong secret, unknown link and another link's secret all look the same.
      const second = CreatedPublicLink.parse(
        await ok(await manage(owner, a, reportId, { expiry: '30d', confirmed: true })),
      )
      const missing = async (label: string, response: Response) => {
        assert.equal(response.status, 404, label)
        assert.equal(response.headers.get('referrer-policy'), 'no-referrer', label)
        return (JSON.parse(await response.text()) as { error?: unknown }).error
      }
      const wrong = await missing('wrong secret', await open({ id: created.id, secret: second.secret }))
      const unknown = await missing(
        'unknown link',
        await open({ id: 'AAAAAAAAAAAA', secret: created.secret }),
      )
      assert.equal(wrong, unknown)

      // Management of links is site-bound like every other report route.
      PublicLinks.parse(await ok(await manage(owner, a, reportId)))
      await alike(
        'links foreign org',
        await manage(other, a, reportId),
        await manage(other, randomUUID(), randomUUID()),
      )
      await alike(
        'links of another site',
        await manage(owner, b, reportId),
        await manage(owner, b, randomUUID()),
      )
      await alike(
        'create link other customer',
        await manage(editor, b, reportId, { expiry: '30d', confirmed: true }),
        await manage(editor, randomUUID(), randomUUID(), { expiry: '30d', confirmed: true }),
      )
      await alike(
        'revoke foreign link',
        await manage(other, c, reportId + '/revoke/' + created.id, {}),
        await manage(other, c, reportId + '/revoke/AAAAAAAAAAAA', {}),
      )
      const readerCreate = await manage(reader, a, reportId, { expiry: '30d', confirmed: true })
      assert.ok([403, 404].includes(readerCreate.status), 'reader creates link: ' + readerCreate.status)

      // Revoked and expired links answer like missing ones.
      await ok(await manage(owner, a, reportId + '/revoke/' + second.id, {}))
      assert.equal(
        await missing('revoked', await open({ id: second.id, secret: second.secret })),
        unknown,
      )
      await admin.query(
        'UPDATE app.public_report_link SET created_at=created_at-86400000,expires_at=created_at-60000 WHERE id=$1',
        [created.id],
      )
      assert.equal(
        await missing('expired', await open({ id: created.id, secret: created.secret })),
        unknown,
      )

      // A password guards the report without revealing it.
      const guarded = CreatedPublicLink.parse(
        await ok(
          await manage(owner, a, reportId, { expiry: 'never', password: 'geheim-123', confirmed: true }),
        ),
      )
      assert.equal(guarded.expiresAt, null)
      assert.deepEqual(
        PublicReportResult.parse(await ok(await open({ id: guarded.id, secret: guarded.secret }))),
        {
          state: 'password',
          retry: false,
        },
      )
      assert.deepEqual(
        PublicReportResult.parse(
          await ok(await open({ id: guarded.id, secret: guarded.secret, password: 'falsch' })),
        ),
        { state: 'password', retry: true },
      )
      assert.equal(
        PublicReportResult.parse(
          await ok(await open({ id: guarded.id, secret: guarded.secret, password: 'geheim-123' })),
        ).state,
        'ready',
      )
      // Only the successful opening counted as a view.
      const count = await admin.query<{ views: number }>(
        'SELECT views FROM app.public_report_link WHERE id=$1',
        [guarded.id],
      )
      assert.equal(count.rows[0]?.views, 1)
    } finally {
      await admin.end()
    }
  })
})
