import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceOverview, Operation } from '@crawlfoundry/contracts/audit'
import { OrgView } from '@crawlfoundry/contracts/organization'
import {
  activity,
  assignmentPaused,
  customerLabels,
  groups,
  siteRows,
  pageSize,
  siteWindow,
  measurement,
  websites,
} from '../../apps/web/src/customers-data.ts'

const org = randomUUID(),
  revision = 'a'.repeat(64)
const organization = {
  organizationId: org,
  name: 'Studio',
  accessRevision: revision,
  revision: 0,
  role: 'owner',
  scope: 'all',
  level: 'manage',
  billing: true,
  solo: true,
}
const first = { name: 'Müller', id: randomUUID() },
  second = { ...first, id: randomUUID() }
function site(domain: string) {
  return WorkspaceOverview.parse({
    domain,
    workspaceId: randomUUID(),
    organization: 'Studio',
    organizationId: org,
    accessRevision: revision,
    revision: 1,
    canStart: true,
    modules: ['monitoring', 'googleSearch'],
    origin: null,
    httpReady: false,
    latest: null,
    operations: [],
  })
}
const a = site('garten.example'),
  b = site('wald.example'),
  c = site('berg.example')
const row = (site: WorkspaceOverview, customerId: string | null) => ({
  domain: site.domain,
  workspaceId: site.workspaceId,
  customerId,
})

await test('customers use stable identities and intersect authorized sites with the selected organization', () => {
  const foreign = site('fern.example')
  const foreignSite = WorkspaceOverview.parse({ ...foreign, organizationId: randomUUID() })
  const view = OrgView.parse({
    organization,
    customers: [first, second],
    sites: [row(a, first.id), row(b, second.id), row(c, null), row(foreign, first.id)],
  })
  const visible = websites(view, [a, b, c, foreignSite])
  const label = customerLabels(view.customers)
  assert.notEqual(label(first), label(second))
  assert.equal(customerLabels([first])(first), first.name)
  assert.deepEqual(
    visible.map((r) => r.site.domain),
    [a.domain, b.domain, c.domain],
  )
  assert.deepEqual(
    groups(view.customers, visible).map((g) => g.sites.map((s) => s.site.domain)),
    [[a.domain], [b.domain], [c.domain]],
  )
  assert.equal(groups(view.customers, visible, 'muller').length, 2)
  assert.equal(groups(view.customers, visible, 'wald')[0]?.customer?.id, second.id)
  assert.equal(groups(view.customers, []).length, 2)
  assert.deepEqual(websites(view, [{ ...a, domain: b.domain }]), [])
  assert.deepEqual(websites({ ...view, customers: [second] }, [a]), [])
  for (const scope of [
    { level: 'customer', scope: 'all', billing: false },
    { level: 'read', scope: 'none', billing: true },
  ]) {
    const denied = OrgView.parse({
      ...view,
      organization: { ...organization, role: 'member', ...scope },
    })
    assert.deepEqual(websites(denied, [a, b, c]), [])
  }
})

await test('assignment uses all pending and unresolved jobs even beyond the displayed period', () => {
  const active = ['queued', 'running', 'acceptance_unknown', 'unresolved'] as const
  for (const status of [...active, 'completed', 'failed', 'blocked'] as const) {
    const job = Operation.parse({
      operationId: randomUUID(),
      workspaceId: a.workspaceId,
      createdAt: 1,
      status,
      packageId: null,
      auditId: null,
      reason: null,
    })
    const pending = active.some((item) => item === status)
    assert.equal(assignmentPaused({ ...a, operations: [job] }), pending)
    assert.equal(assignmentPaused({ ...b, operations: [job] }), false)
    assert.equal(assignmentPaused({ ...a, counts: { [status]: 2 } }), pending)
  }
})

await test('job windows use UTC days, flag partial histories and use full server counts for all time', () => {
  const now = Date.parse('2026-12-15T12:00Z')
  const oldest = Date.parse('2026-12-08T00:00Z')
  function run(createdAt: number, status: Operation['status'], workspaceId = a.workspaceId) {
    return Operation.parse({
      operationId: randomUUID(),
      workspaceId,
      createdAt,
      status,
      packageId: null,
      auditId: null,
      reason: null,
    })
  }
  const queued = run(oldest, 'queued')
  const failed = run(now, 'failed')
  const earlier = run(oldest - 1, 'completed')
  const span = activity(
    { ...a, operations: [failed, queued, earlier, run(now, 'running', b.workspaceId)] },
    '7',
    now,
  )
  assert.deepEqual(span, { active: 1, attention: 1, done: 0, limited: false, latest: failed })
  const busy = {
    ...a,
    operations: [failed, queued],
    counts: { queued: 31, blocked: 3, completed: 18, failed: 1 },
  }
  assert.equal(activity(busy, '7', now).limited, true)
  assert.deepEqual(activity(busy, 'all', now), {
    active: 31,
    attention: 4,
    done: 18,
    limited: false,
    latest: failed,
  })
  assert.equal(activity({ ...busy, operations: [failed, queued, earlier] }, '7', now).limited, false)
})

await test('only authorized current indicators contribute to totals, each with its own period', () => {
  const period = { from: '2026-11-01', to: '2026-11-02' }
  const values = { clicks: 20, impressions: 100, position: 10 }
  const search = {
    stale: false,
    partial: true,
    fetchedAt: null,
    current: { period, values, days: [{ ...values, date: period.from }] },
    previous: null,
  }
  const source = { ...a, indicators: { search } }
  const project = (site: typeof source) => siteRows([{ site, customer: null }], 'all', 0).sites
  const rows = project(source)
  assert.equal(rows[0]?.g?.values[2], 20)
  assert.equal(rows[0]?.g?.lines[0][1], null)
  assert.equal(measurement(rows, 'g').partial, true)
  assert.equal(measurement(project({ ...source, modules: [] }), 'g').count, 0)
  assert.equal(
    measurement(project({ ...source, indicators: { search: { ...search, stale: true } } }), 'g').count,
    0,
  )
  const second = project({
    ...source,
    indicators: {
      search: {
        ...search,
        current: { period, values: { ...values, clicks: 5, impressions: 900 }, days: [] },
      },
    },
  })
  assert.equal(measurement([...rows, ...second], 'g').values[2], 2.5)
  const different = project({
    ...source,
    indicators: {
      search: { ...search, current: { ...search.current, period: { ...period, to: '2026-11-03' } } },
    },
  })
  const both = measurement([...rows, ...different], 'g')
  assert.equal(both.values[0], 40)
  // The website whose report ends a day earlier is named on the mark.
  assert.deepEqual(both.period, {
    from: period.from,
    to: '2026-11-03',
    fetchedAt: null,
    through: period.to,
  })
})

await test('native ranges preserve unique visitors while a shorter window uses complete daily visits', () => {
  const values = { visitors: 10, visits: 20, views: 28, bounce: 30, duration: 20 }
  const days = Array.from({ length: 14 }, (_, index) => ({
    ...values,
    visits: index < 7 ? 1 : 2,
    views: 2,
    date: '2026-02-' + String(index + 1).padStart(2, '0'),
  }))
  const current = { period: { from: '2026-02-01', to: '2026-02-14' }, values, days }
  const previous = {
    period: { from: '2026-01-18', to: '2026-01-31' },
    values: { ...values, visitors: 5 },
    days: [],
  }
  const traffic = { stale: false, fetchedAt: null, current, previous }
  const site = { ...a, indicators: { traffic } }
  const rows = [{ site, customer: null }]
  const saved = siteRows(rows, 'all', 0)
  assert.equal(saved.visits, false)
  assert.equal(saved.sites[0]?.visits, 20)
  assert.equal(measurement(saved.sites, 'b').changes[0], 100)
  const exact = {
    ...current,
    period: { from: '2026-02-08', to: '2026-02-14' },
    days: days.slice(7),
  }
  const stored = new Map([
    [
      site.workspaceId,
      {
        b: {
          feature: 'monitoring' as const,
          key: 'a'.repeat(64),
          workspaceId: site.workspaceId,
          span: 7 as const,
          selection: null,
          issue: null,
          stale: false,
          fetchedAt: 1,
          series: { kind: 'traffic' as const, current: exact, previous: null },
        },
      },
    ],
  ])
  const exactWeek = siteRows(rows, '7', 0, stored)
  assert.equal(exactWeek.visits, false)
  assert.equal(exactWeek.sites[0]?.b?.values[0], 10)
  const mixed = siteRows(
    [...rows, { site: { ...site, workspaceId: b.workspaceId }, customer: null }],
    '7',
    0,
    stored,
  )
  assert.equal(mixed.visits, true)
  assert.deepEqual(
    mixed.sites.map((row) => row.b?.values[0]),
    [20, 14],
  )
  const week = siteRows(rows, '7', 0)
  assert.equal(week.visits, true)
  // The visits column stays on every step and shows the visits of the same days.
  assert.equal(week.sites[0]?.visits, 14)
  assert.deepEqual(measurement(week.sites, 'b').values.slice(0, 2), [14, 14])
  assert.equal(measurement(week.sites, 'b').changes[0], 100)
  // A longer window keeps what is stored as partial coverage instead of going empty.
  assert.equal(measurement(siteRows(rows, '30', 0).sites, 'b').count, 1)
  assert.equal(measurement(siteRows(rows, '90', 0).sites, 'b').count, 1)
  const missing = {
    ...site,
    indicators: { traffic: { ...traffic, current: { ...current, days: days.slice(0, -1) } } },
  }
  const incomplete = siteRows([{ site: missing, customer: null }], '7', 0)
  assert.equal(measurement(incomplete.sites, 'b').values[0], null)
  assert.equal(measurement(incomplete.sites, 'b').changes[0], null)
})

await test('Search Console comparison uses impression weights and requires a complete previous group', () => {
  const build = (impressions: number, position: number, previous: boolean) => {
    const values = { clicks: 20, impressions, position }
    const current = { period: { from: '2026-02-01', to: '2026-02-14' }, values, days: [] }
    const prior = {
      period: { from: '2026-01-18', to: '2026-01-31' },
      values: { ...values, clicks: 10, impressions: impressions / 2, position: position + 2 },
      days: [],
    }
    const search = { stale: false, fetchedAt: null, current, previous: previous ? prior : null }
    return { site: { ...site('customer.example'), indicators: { search } }, customer: null }
  }
  const projects = [build(100, 20, true), build(900, 10, true)]
  const { sites } = siteRows(projects, 'all', 0)
  const { values, changes } = measurement(sites, 'g')
  assert.deepEqual(values, [40, 1000, 4, 11])
  assert.deepEqual(changes, [100, 100, null, 2])
  const more = siteRows(
    [...projects, ...Array.from({ length: 11 }, () => build(50, 5, false))],
    'all',
    0,
  )
  const result = measurement(more.sites, 'g')
  assert.equal(result.count, 13)
  assert.equal(result.values[0], 260)
  assert.deepEqual(result.changes, [null, null, null, null])
})

await test('large customer groups sort before paging and keep group counts across boundaries', () => {
  const customer = OrgView.shape.customers.element.parse(first)
  const entries = Array.from({ length: 56 }, (_, i) => ({
    site: site('store-' + String(i).padStart(2, '0') + '.example'),
    customer: i < 53 ? customer : null,
  }))
  const { sites } = siteRows(entries, 'all', 0)
  const sort = { field: -1, down: true }
  const initial = siteWindow(sites, 'a', 'de', sort, 0)
  assert.equal(initial[0]?.items.length, pageSize)
  assert.equal(initial[0]?.items[0]?.domain, 'store-52.example')
  assert.equal(initial[0]?.total, 53)
  const next = siteWindow(sites, 'a', 'de', sort, pageSize)
  assert.deepEqual(
    next.map((group) => group.items.length),
    [3, 3],
  )
  assert.deepEqual(
    next.map((group) => group.total),
    [53, 3],
  )
  assert.equal(next[0]?.items[0]?.domain, 'store-02.example')
  assert.equal(next[1]?.items[0]?.domain, 'store-55.example')
})
