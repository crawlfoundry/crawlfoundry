// Driver contracts only. No observation file, credentials, Docker or external traffic.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OperationId } from '@crawlfoundry/contracts/access'
import { Dashboard, AuditSummary, Operation } from '@crawlfoundry/contracts/audit'
import { capacity, configuration, daily, burst, jobLimit } from '../../tools/release-soak-host.ts'
import { labClient, checkCrawl, checkDashboard } from '../../tools/release-soak-http.ts'
import { hour, admissionAt, request, crawlWork, queueWork } from '../../tools/release-soak-work.ts'
import type { Observation } from '../../tools/release-load.ts'
import { resumeFile } from '../../tools/release-soak.ts'

await test('a checkpoint only resumes the current waiting phase of a live observation', () => {
  const checkpoint = randomUUID()
  const current = {
    phase: 'plain',
    state: 'waiting',
    checkpoint,
    accepted: 51000,
    completed: 51000,
    restarts: 0,
    elapsedMinutes: 1450,
  }
  assert.equal(resumeFile(current, 'plain', 1000), checkpoint + '.resume')
  assert.throws(() => resumeFile(current, 'plain', 300001))
  assert.throws(() => resumeFile(current, 'rendered', 0))
  for (const state of ['running', 'failed', 'complete'])
    assert.throws(() => resumeFile({ ...current, state }, 'plain', 0))
  assert.throws(() => resumeFile({ ...current, checkpoint: '../other' }, 'plain', 0))
})

const target = (name: string) => ({ site: randomUUID(), origin: 'https://' + name + '.seotest.org' })
const config = configuration.parse({
  origin: 'https://localhost:3410',
  project: 'cf' + '1'.repeat(16),
  group: 'cfsoak.slice',
  renderer: 'example.test/render@sha256:' + '1'.repeat(64),
  email: 'tester@example.test',
  password: randomUUID(),
  queue: { organization: randomUUID(), site: randomUUID(), budget: randomUUID() },
  websites: {
    organization: randomUUID(),
    baseline: target('base'),
    parallel: ['a', 'b', 'c', 'd'].map(target),
  },
})
const { queue, websites } = config
const site = websites.baseline.site
const stamp = 'a'.repeat(64)
const dashboard = () =>
  Dashboard.parse({
    identity: { subject: 'user', name: 'test', session: stamp },
    sites: [
      { site: queue.site, origin: 'https://sample.example' },
      websites.baseline,
      ...websites.parallel,
    ].map((s) => ({
      workspaceId: s.site,
      organizationId: s.site === queue.site ? queue.organization : websites.organization,
      domain: new URL(s.origin).hostname,
      canStart: true,
      organization: 'test',
      accessRevision: stamp,
      revision: 1,
      ...(s.site === queue.site ? {} : { offline: true }),
      origin: null,
      httpReady: false,
      latest: null,
      operations: [],
    })),
  })
const audit = randomUUID()
const result = AuditSummary.parse({
  workspaceId: site,
  auditId: audit,
  domain: new URL(websites.baseline.origin).hostname,
  revision: 1,
  source: 'http',
  publicHttps: true,
  checkedAt: 1,
  pageLimit: 10000,
  pagesChecked: 10000,
  coverage: 'complete',
  warningCount: 0,
  findingCount: 0,
  nextAction: 'review_findings',
})
const render = {
  mode: 'all',
  state: 'complete',
  pages: 10000,
  rendered: 10000,
  skipped: 0,
  failed: 0,
  control: 0,
  controlHits: 0,
  groups: 0,
  ms: 123,
  list: [],
}

await test('only a pinned local lab, separate organizations and distinct external hosts are accepted', () => {
  for (const origin of [
    'http://localhost:3410',
    'https://remote.net',
    'https://localhost/something',
    'https://a@localhost',
  ])
    assert.throws(() => configuration.parse({ ...config, origin }))
  for (const difference of [
    { organization: queue.organization },
    { parallel: Array.from({ length: 4 }, () => websites.baseline) },
  ])
    assert.throws(() => configuration.parse({ ...config, websites: { ...websites, ...difference } }))
  assert.throws(() => configuration.parse({ ...config, renderer: 'image:latest' }))
  assert.throws(() => configuration.parse({ ...config, group: '../host.slice' }))
  const cpu = '400000 100000',
    memory = '8589934592',
    events = 'low 0\noom_kill 0\n'
  capacity(cpu, memory, events)
  assert.throws(() => capacity('max 100000', memory, events))
  assert.throws(() => capacity(cpu, 'max', events))
  assert.throws(() => capacity(cpu, memory, 'oom_kill 1'))
})

await test('dashboard rejects foreign or billable sites before admission', () => {
  checkDashboard(dashboard(), config)
  for (const change of [
    { workspaceId: randomUUID() },
    { organizationId: randomUUID() },
    { crawlPriceVersion: 1 },
    { canStart: false },
    { archived: true },
  ]) {
    const data = dashboard()
    Object.assign(data.sites[1]!, change)
    assert.throws(() => checkDashboard(data, config))
  }
})

await test('large HTTP reports must have complete measured scope and full rendering when requested', () => {
  assert.equal(checkCrawl(result, site, audit, 'plain', true), 10000)
  const rendered = AuditSummary.parse({ ...result, render })
  assert.equal(checkCrawl(rendered, site, audit, 'rendered', true), 10000)
  for (const replace of [
    { workspaceId: randomUUID() },
    { auditId: randomUUID() },
    { pagesChecked: 9999 },
    { renderFallback: true },
    { coverage: 'partial' },
    { render: { ...render, rendered: 9999, failed: 1 } },
    { render: { ...render, mode: 'auto' } },
    { source: 'sample' },
  ]) {
    const row = AuditSummary.parse({ ...rendered, ...replace })
    assert.throws(() => checkCrawl(row, site, audit, 'rendered', true))
  }
  assert.throws(() => checkCrawl(rendered, site, audit, 'plain', true))
  assert.throws(() => checkCrawl(result, site, audit, 'rendered', true))
})

await test('a resumed confirmation reuses its admission key, never sends a confirmed purchase twice', async () => {
  const send = request<string>()
  const keys = new Set<string>()
  await assert.rejects(
    send((key) => {
      keys.add(key)
      return Promise.reject(new Error('interrupted'))
    }),
  )
  const sent = await send((key) => {
    keys.add(key)
    return Promise.resolve('accepted')
  })
  assert.equal(sent, 'accepted')
  assert.equal(await send(() => Promise.reject(new Error('already sent'))), 'accepted')
  assert.equal(keys.size, 1)
  assert.equal(jobLimit, 51000)
  const times = Array.from({ length: daily }, (_, index) => admissionAt(index))
  assert.equal(times[0], 0)
  assert.equal(times.at(-1), 24 * hour - 600000)
  assert.equal(new Set(times.map((time) => Math.floor(time / hour))).size, 24)
})

await test('an approved crawl uses the real API paths, denial cannot become an accepted sample', async (t) => {
  const client = labClient(config, '0.0.2', new AbortController().signal)
  const id = randomUUID()
  let expectedSite = site
  let approved = false
  t.mock.method(globalThis, 'fetch', (input: string, init: RequestInit) => {
    const url = new URL(input)
    assert.equal(url.origin, config.origin)
    assert.equal(init.redirect, 'error')
    const path = url.pathname.slice('/api/v1'.length)
    const prefix = '/workspaces/' + site + '/sources/public-https'
    if (path === '/capabilities')
      return Response.json({ demo: false, sample: false, setup: false, release: '0.0.2' })
    if (path === '/login')
      return Response.json({}, { headers: { 'set-cookie': 'lab=temporary; Secure; HttpOnly' } })
    if (path === '/dashboard') return Response.json(dashboard())
    if (path === '/operator')
      return Response.json({ worker: true, browser: true, verifiedAt: null, backupAt: null, events: [] })
    const headers = new Headers(init.headers)
    assert.equal(headers.get('X-Crawl-Session'), stamp)
    assert.equal(headers.get('X-Crawl-Access'), stamp)
    if (path === prefix)
      return Response.json({
        workspaceId: site,
        rendering: true,
        approval: {
          origin: websites.baseline.origin,
          version: 1,
          approvalId: id,
          state: approved ? 'ready' : 'offline',
          expiresAt: Date.now() + 10 * hour,
          method: 'file',
          property: null,
        },
      })
    assert.ok(typeof init.body === 'string')
    if (path === prefix + '/start') {
      assert.deepEqual(JSON.parse(init.body), {
        origin: websites.baseline.origin,
        version: 1,
        approvalId: id,
        pageLimit: 10000,
        confirmed: true,
        rendering: 'all',
      })
      return Response.json(
        { operationId: id, statusPath: '/api/v1/workspaces/' + expectedSite + '/operations/' + id },
        { status: 202 },
      )
    }
    assert.equal(path, '/workspaces/' + queue.site + '/audits')
    assert.deepEqual(JSON.parse(init.body), {
      mode: 'sample',
      pageLimit: 25,
      priceVersion: null,
    })
    return Response.json({}, { status: 202 })
  })
  await client.login()
  await assert.rejects(client.baseline('rendered', randomUUID()), /approval/)
  approved = true
  assert.equal(await client.baseline('rendered', randomUUID()), id)
  expectedSite = queue.site
  await assert.rejects(client.baseline('rendered', randomUUID()), /outside/)
  await assert.rejects(client.deny(randomUUID()))
})

function observer() {
  const events: Observation['event'][] = []
  return {
    events,
    report: (event: Observation['event']) => {
      events.push(event)
    },
    read: async <T>(mode: string, query: string, execute: () => Promise<T>) => {
      const result = await execute()
      assert.ok(mode && query)
      return result
    },
  }
}
await test('burst checks the actual due count before resuming the worker', async () => {
  for (const complete of [true, false]) {
    let paused = false,
      admitted = 0,
      reads = 0
    const probe = observer()
    const workload = queueWork(
      {
        sample: () => {
          assert.equal(paused, true)
          admitted++
          return Promise.resolve(OperationId.parse(randomUUID()))
        },
        dashboard: () => {
          assert.equal(paused, false)
          reads++
          return Promise.resolve(dashboard())
        },
        refresh: () => Promise.resolve(),
        deny: () => Promise.resolve(409),
      },
      {
        paused: async <T>(run: () => Promise<T>) => {
          paused = true
          try {
            return await run()
          } finally {
            paused = false
          }
        },
        meter: () =>
          Promise.resolve({
            due: complete ? burst : burst - 1,
            active: 0,
            queued: burst,
            held: burst,
            used: 0,
            databaseBytes: 1,
            free: true,
          }),
        completed: (ids) => Promise.resolve(ids),
      },
      probe,
    )
    if (!complete) await assert.rejects(workload.prepare(), /due/)
    else await workload.prepare()
    assert.equal(paused, false)
    assert.equal(admitted, burst)
    assert.equal(reads, complete ? 100 : 0)
    assert.equal(workload.progress().completed, complete ? burst : 0)
    assert.equal(probe.events.filter((e) => e.type === 'burstDue').length, Number(complete))
  }
})

await test('a resumed crawl keeps its accepted operation and samples only during real overlap', async () => {
  const probe = observer()
  let calls = 0,
    admissions = 0,
    readCount = 0
  const read = () => {
    readCount++
    return Promise.resolve(10000 as const)
  }
  const driver = crawlWork(
    config,
    {
      baseline: () => {
        admissions++
        return Promise.resolve(OperationId.parse(randomUUID()))
      },
      parallel: () => Promise.resolve(OperationId.parse(randomUUID())),
      checkTargets: () => Promise.resolve(),
      refresh: () => Promise.resolve(),
      operation: (siteId, id) => {
        if (!calls++) return Promise.reject(new Error('retry'))
        const done = siteId === site || calls > 10
        return Promise.resolve(
          Operation.parse({
            workspaceId: siteId,
            operationId: id,
            status: done ? 'completed' : 'running',
            reason: null,
            createdAt: 1,
            packageId: null,
            auditId: done ? audit : null,
          }),
        )
      },
      pages: (_site, _audit, _mode, baseline) => Promise.resolve<5000 | 10000>(baseline ? 10000 : 5000),
      reads: () => ({
        dashboard: () => {
          readCount++
          return Promise.resolve(dashboard())
        },
        summary: read,
        details: read,
        board: () => {
          readCount++
          return Promise.resolve()
        },
      }),
    },
    probe,
  )
  await assert.rejects(driver.plain.measure(), /retry/)
  assert.equal(await driver.plain.measure(), audit)
  await driver.plain.parallel()
  assert.equal(admissions, 1)
  assert.equal(readCount, 400)
  assert.equal(probe.events.filter((e) => e.type === 'crawled').length, 5)
})
