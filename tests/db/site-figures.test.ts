import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shiftDay, windowDays, windowEnding } from '@crawlfoundry/contracts/monitoring'
import type { SiteFiguresQuery } from '@crawlfoundry/contracts/site-figures'
import { startAudit } from '@crawlfoundry/core'
import { siteFigures } from '@crawlfoundry/core/site-figures'
import { processAudit } from '@crawlfoundry/core/worker'
import { organizations, type Principal } from '@crawlfoundry/database'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { randomUUID } from 'node:crypto'
import { setup, standard } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'

// The figures of all websites and clients over a free period, from stored reports only.
const through = '2026-03-31'
const { current, previous } = windowEnding(Date.parse(through), 30)
const series = (period: { from: string; to: string }, clicks: number) => {
  const days = Array.from({ length: windowDays(period) }, (_, i) => ({
    date: shiftDay(period.from, i),
    ...{ clicks, impressions: 100, position: 6 },
  }))
  const values = { clicks: clicks * days.length, impressions: 100 * days.length, position: 6 }
  return { period, values, days }
}

await test('websites and clients with clicks, visits and the last audit', async () => {
  await using t = await setup()
  const { a, b, org, owner, editor, other } = t.fixture
  const store = async (site: typeof a, now: number, before: number | null) =>
    t.admin.query('UPDATE data.measurement_source SET snapshot=$2,fetched_at=$3 WHERE id=$1', [
      await connectSearch(t, site, owner.subject),
      {
        ...{ kind: 'search', totals: 'direct', groups: {}, sitemaps: [] },
        current: series(current, now),
        previous: before === null ? null : series(previous, before),
      },
      Date.parse('2026-04-01T06:00:00Z'),
    ])
  await store(a, 4, 2)
  const worker = await t.worker()
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard)
  await processAudit(worker, sampleSource, operationId)
  await worker.close()

  const known = async (who: Principal) => {
    const info = await t.app.read(who, (tx) => organizations.info(tx, org))
    return { ...who, expectedAccess: info?.accessRevision ?? 'none' }
  }
  const who = await known(owner)
  const read = (query: Partial<SiteFiguresQuery> = {}) =>
    siteFigures(t.app, who, org, { period: current, compare: previous, ...query })

  const sites = await read()
  const site = (id: string) => sites.items.find((item) => item.workspaceId === id)
  assert.deepEqual([site(a)?.search?.current.clicks, site(a)?.search?.previous?.clicks], [120, 60])
  assert.ok(site(a)?.audit?.latest.pagesChecked)
  // Nothing is connected there. That is unknown, not zero.
  assert.deepEqual([site(b)?.search, site(b)?.visits, site(b)?.audit], [null, null, null])
  // A part of the period: the days are added up.
  const week = { from: shiftDay(through, -6), to: through }
  const short = await read({ period: week, compare: null, q: 'GARTEN' })
  assert.deepEqual(
    short.items.map((item) => [item.workspaceId, item.search?.current.clicks, item.search?.previous]),
    [[a, 28, null]],
  )

  const clients = await read({ by: 'customer' })
  assert.equal(clients.items.length, clients.total)
  assert.equal(
    clients.items.reduce((sum, item) => sum + item.websites, 0),
    sites.total,
  )
  assert.equal(
    clients.items.reduce((sum, item) => sum + (item.search?.current.clicks ?? 0), 0),
    120,
  )
  const first = await read({ limit: 1 })
  const rest = await read({ cursor: first.nextCursor ?? undefined })
  assert.deepEqual([...first.items, ...rest.items], sites.items)

  await assert.rejects(siteFigures(t.app, { ...other, expectedAccess: 'x' }, org, { period: current }), {
    code: 'not_found',
  })
})
