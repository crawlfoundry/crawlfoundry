import assert from 'node:assert/strict'
import { test } from 'node:test'
import { importKeywords } from '@crawlfoundry/core'
import { maintain } from '@crawlfoundry/database/operator'
import { setup } from '../setup.ts'
import { keywords, partialTrackingOrder } from './rankings-fixture.ts'

const from = Date.UTC(2026, 11, 16)
const until = Date.UTC(2026, 11, 17, 23)

await test('counting shortened result lists changes nothing and names nobody', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const count = () => maintain(t.urls.migrate, t.epoch, { action: 'rankings-short-lists' })
  const none = {
    readings: 0,
    exactly30: 0,
    from21To29: 0,
    withoutPosition: 0,
    shownAsLost: 0,
    neverChecked: 0,
    websites: 0,
    keywords: 0,
    scheduledRuns: 0,
  }
  assert.deepEqual(await count(), { total: { day: null, ...none }, days: [] })

  const { ids } = await importKeywords(
    t.app,
    owner,
    a,
    keywords(['eins', 'zwei', 'drei', 'vier'].map((phrase) => ({ phrase, topic: null }))),
  )
  const [one, two, three, four] = ids
  assert.ok(one && two && three && four)
  const { order } = await partialTrackingOrder(t, ids, from - 86400000)
  const add = (
    id: string,
    at: number,
    hits: number,
    position: number | null,
    { source = 'provider', ended = true }: { source?: string; ended?: boolean } = {},
  ) =>
    t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,order_id,observed_at,value,
         depth,position,absolute,landing)
       VALUES ($1,$2,'serp',$3,CASE WHEN $3='provider' THEN $4::uuid END,$5,$6,100,$7,$7,NULL)`,
      [
        a,
        id,
        source,
        order,
        at,
        {
          depth: 100,
          ...(ended && { ended }),
          results: Array.from({ length: hits }, (_, i) => ({
            absolute: i + 1,
            organic: i + 1,
            url: `https://www.rival.example/${i + 1}`,
            title: null,
          })),
        },
        position,
      ],
    )
  // The earlier positions: further down than a list of 30, and within it.
  await add(one, from - 86400000, 100, 45, { ended: false })
  await add(two, from - 86400000, 100, 3, { ended: false })
  // Outside of the period and the bounds.
  await add(three, from - 1, 30, null)
  await add(three, until, 30, null)
  await add(three, from + 1000, 20, null)
  await add(three, from + 2000, 31, null)
  await add(three, from + 3000, 30, null, { source: 'file' })
  await add(three, from + 4000, 30, null, { ended: false })
  // Counted.
  await add(one, from, 30, null)
  await add(two, until - 1, 21, null)
  await add(four, from + 5000, 29, 7)
  const stored = () =>
    t.admin.query('SELECT * FROM data.keyword_reading ORDER BY keyword_id,observed_at,source')
  const before = (await stored()).rows
  const result = await count()
  assert.deepEqual((await stored()).rows, before)
  assert.deepEqual(result, {
    total: {
      day: null,
      readings: 3,
      exactly30: 1,
      from21To29: 2,
      withoutPosition: 2,
      shownAsLost: 2,
      neverChecked: 1,
      websites: 1,
      keywords: 3,
      scheduledRuns: 0,
    },
    days: [
      {
        ...none,
        day: '2026-12-16',
        readings: 2,
        exactly30: 1,
        from21To29: 1,
        withoutPosition: 1,
        shownAsLost: 1,
        neverChecked: 1,
        websites: 1,
        keywords: 2,
      },
      {
        ...none,
        day: '2026-12-17',
        readings: 1,
        from21To29: 1,
        withoutPosition: 1,
        shownAsLost: 1,
        websites: 1,
        keywords: 1,
      },
    ],
  })
})
