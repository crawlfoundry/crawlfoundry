// What the page of the local rankings concludes from stored figures and points.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  areaMaxKeywords,
  buildAreaPoints,
  localHoldDays,
  type AreaRunNow,
  type AreaSchedule,
  type LocalDay,
  type LocalOverviewRow,
} from '@crawlfoundry/contracts/documents'
import { collectPages } from '../../apps/web/src/collect-pages.ts'
import { addWords } from '../../apps/web/src/area-data.ts'
import {
  configOf,
  draftOf,
  firstDate,
  newDraft,
  planOf,
  resumeDate,
  townOf,
} from '../../apps/web/src/area-draft.ts'
import { circleOf, positionOnMap } from '../../apps/web/src/area-projection.ts'
import {
  alignSpots,
  comparePoints,
  countPoints,
  courseDays,
  comparableStart,
  frontOf,
  gridPoint,
  liveReadings,
  miniDots,
  moveOf,
  nextStepOf,
  rowFits,
  toneOf,
  verdictOf,
  type Reading,
} from '../../apps/web/src/area-view.ts'

const at = (rank: number | null, checked: number | null = 10): Reading => ({ checked, rank })
const gap = at(null, null)
const center = { lat: 53.55, lon: 9.93 }
const day = 86_400_000

await test('figures count measured points, and a short first page is still page one', () => {
  const points = [at(1), at(4), at(12, 30), at(null), gap, { ...at(null), waiting: true }]
  assert.deepEqual(countPoints(points, 'organic'), {
    ...{ planned: 6, measured: 4, front: 2, top3: 1, average: 17 / 3 },
  })
  // Any place on the list of Google Maps counts as found.
  assert.equal(countPoints(points, 'maps').front, 3)
  assert.equal(countPoints([gap], 'organic').average, null)
  const figures = {
    ...{ measured: 9, found: 8, average: 3, top3: { hits: 4, eligible: 9 } },
    top10: { hits: 5, eligible: 5 },
  }
  assert.equal(frontOf(figures as never, 'organic', 10), 8)
  assert.equal(frontOf(figures as never, 'organic', 30), 5)
  assert.equal(frontOf(figures as never, 'maps', 20), 8)
  assert.deepEqual([at(3), at(10), at(11), at(null), gap, { ...gap, waiting: true }].map(toneOf), [
    ...(['first', 'ten', 'low', 'out', 'gap', 'wait'] as const),
  ])
})

await test('a gap or a list too short to tell is never a loss', () => {
  const kinds = (now: Reading, before: Reading | undefined, whole = false) =>
    moveOf(now, before, whole).kind
  assert.deepEqual(moveOf(at(2), at(5), false), { kind: 'up', by: 3 })
  assert.deepEqual(moveOf(at(5), at(2), false), { kind: 'down', by: -3 })
  assert.equal(kinds(at(2), undefined), 'gap')
  assert.equal(kinds(gap, at(2)), 'gap')
  assert.equal(kinds(at(2), gap), 'gap')
  assert.equal(kinds(at(null, 10), at(8, 10)), 'lost')
  assert.equal(kinds(at(null, 3), at(8, 10)), 'gap')
  assert.equal(kinds(at(null, 3), at(8, 10), true), 'lost')
  assert.equal(kinds(at(8, 10), at(null, 3)), 'gap')
  assert.equal(kinds(at(8, 10), at(null, 10)), 'new')
  assert.equal(kinds(at(null), at(null)), 'out')
  // The average compares only points with a place in both measurements.
  const change = comparePoints([at(2), at(9), at(4), gap], [at(4), at(null), at(4), at(1)], true)
  assert.deepEqual([change.average, change.front, change.top3], [1, 1, 1])
  assert.deepEqual(comparePoints([gap], [at(1)], true), {
    ...{ moves: [{ kind: 'gap', by: null }], average: null, front: null, top3: null },
  })
})

await test('points find each other by their place and know their direction', () => {
  const points = buildAreaPoints(center, 2000, 'ring9')
  const read = points.map((point, i) => ({ ...point, checked: 10, rank: i + 1 }))
  const other = alignSpots(points, read.toReversed())
  assert.deepEqual(
    other.map(({ rank }) => rank),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  )
  assert.deepEqual(alignSpots([center], [{ lat: 1, lon: 1, checked: 10, rank: 1 }]), [gap])
  const names = points.map((point, i) => gridPoint(center, point, i).direction)
  assert.deepEqual(names.toSorted(), ['E', 'Middle', 'N', 'NE', 'NW', 'S', 'SE', 'SW', 'W'])
  assert.equal(miniDots(9, false)[0]?.x, 50)
  assert.equal(miniDots(49, true).length, 49)
})

await test('the grid stays inside the room that lies free on the map', () => {
  const inset = { top: 42, bottom: 62 }
  for (const [width, height] of [
    [358, 320],
    [620, 430],
    [900, 600],
  ] as const) {
    const body = { center, radiusM: 2000, inset }
    const { x, y, r } = circleOf(body, width, height)
    assert.ok(y - r >= inset.top && y + r <= height - inset.bottom && x - r >= 0, `${width}×${height}`)
    const middle = positionOnMap(body, center, width, height)
    assert.ok(Math.abs((middle.left * width) / 100 - x) < 0.5)
    assert.ok(Math.abs((middle.top * height) / 100 - y) < 0.5)
    for (const point of buildAreaPoints(center, 2000, '5x5')) {
      const { left, top } = positionOnMap(body, point, width, height)
      assert.ok(Math.hypot((left * width) / 100 - x, (top * height) / 100 - y) <= r + 1)
    }
  }
})

await test('the verdict and the next step follow from the points', () => {
  const counts = (average: number | null, front: number) => ({
    ...{ planned: 9, measured: 9, front, top3: 0, average },
  })
  assert.deepEqual(
    [counts(null, 0), counts(2, 5), counts(2, 9), counts(6, 9), counts(9, 9)].map(verdictOf),
    ['none', 'patchy', 'strong', 'fair', 'weak'],
  )
  const incomplete = { ...counts(1, 1), measured: 1 }
  assert.equal(nextStepOf(incomplete, 'organic'), 'repeat')
  assert.equal(nextStepOf(incomplete, 'maps'), 'repeat')
  assert.equal(nextStepOf(counts(null, 0), 'organic'), 'page')
  assert.equal(nextStepOf(counts(2, 7), 'organic'), 'gaps')
  assert.equal(nextStepOf(counts(2, 9), 'organic'), 'widen')
  assert.equal(nextStepOf(counts(6, 9), 'organic'), 'links')
  assert.equal(nextStepOf(counts(2, 9), 'maps'), 'widen')
  assert.equal(nextStepOf(counts(2, 8), 'maps'), 'reviews')
  // A change too small to be shown does not decide. Then the points do.
  const row = (current: number, previous: number, points: number) =>
    ({ change: { current, previous, points } }) as LocalOverviewRow
  assert.ok(rowFits.better(row(3, 3.2, 0)))
  assert.ok(rowFits.worse(row(3, 3.04, -1)))
  assert.ok(!rowFits.better(row(3, 3.04, 0)) && !rowFits.worse(row(3, 3.04, 0)))
})

await test('interim points belong to one keyword and one device', () => {
  const run: AreaRunNow = {
    ...{ scheduleId: '5b0f7a52-6c1d-4f7e-9a53-0d1c2b3a4f5e', state: 'running', reason: null, at: 1 },
    ...{ chargedCents: null, once: true, open: true, units: 4, done: 3, startsAt: null },
    ...{ finishedAt: null, quotedPerRunCents: null, quotedExternalUsd: null, measurements: [] },
    ...{ keywords: ['a', 'b'], devices: ['mobile', 'desktop'] },
    points: [
      { keyword: 1, device: 0, index: 1, state: 'pending', checked: null, rank: null },
      { keyword: 1, device: 0, index: 0, state: 'found', checked: 10, rank: 2 },
      { keyword: 0, device: 0, index: 0, state: 'found', checked: 10, rank: 9 },
      { keyword: 1, device: 1, index: 0, state: 'found', checked: 10, rank: 7 },
    ],
  }
  assert.deepEqual(liveReadings(run, 'b', 'mobile'), [
    { checked: 10, rank: 2, waiting: false },
    { checked: null, rank: null, waiting: true },
  ])
  assert.equal(liveReadings(run, 'c', 'mobile'), null)
  assert.equal(liveReadings({ ...run, open: false }, 'b', 'mobile'), null)
})

await test('a measurement stands until the next one, but not for ever', () => {
  const share = { hits: 1, eligible: 9, share: 1 / 9, reason: null }
  const state = (date: string): LocalDay => ({
    ...{ day: date, keywords: 1, series: 1, renewed: 1, averageReason: null },
    ...{ keywordsChanged: false, gridChanged: false },
    figures: { planned: 9, measured: 9, found: 1, average: 2, top3: share, top10: share },
  })
  const window = { from: '2026-10-01', to: '2026-12-31' }
  const days = courseDays(window, [state('2026-10-05'), state('2026-10-12')], {
    days: [{ day: '2026-10-06', clicks: 0, impressions: 3 }],
  })
  assert.equal(days.length, 92)
  const on = (date: string) => days.find((entry) => entry.day === date)
  assert.equal(on('2026-10-04')?.state, null)
  assert.deepEqual([on('2026-10-05')?.fresh, on('2026-10-06')?.fresh], [true, false])
  assert.equal(on('2026-10-11')?.state?.day, '2026-10-05')
  // No clicks and unknown clicks are different things.
  assert.deepEqual([on('2026-10-06')?.clicks, on('2026-10-07')?.clicks], [0, null])
  const last = new Date(Date.parse('2026-10-12') + (localHoldDays - 1) * day).toISOString().slice(0, 10)
  const after = new Date(Date.parse(last) + day).toISOString().slice(0, 10)
  assert.equal(on(last)?.state?.day, '2026-10-12')
  assert.equal(on(after)?.state, null)
  const expiring = { ...state('2026-10-12'), renewed: 0, validThrough: '2026-10-13' }
  const short = courseDays(window, [expiring], { days: [] })
  assert.equal(short[11]?.fresh, false)
  assert.equal(short[12]?.state, expiring)
  assert.equal(short[13]?.state, null)
  const changed = { ...state('2026-10-15'), keywordsChanged: true }
  const moved = { ...state('2026-10-18'), gridChanged: true }
  assert.equal(comparableStart([expiring, changed, state('2026-10-16')]), changed)
  assert.equal(comparableStart([expiring, changed, moved]), moved)
})

await test('words are added once, up to the limit, and never a search command', () => {
  assert.deepEqual(addWords(['Gärtnerei'], ' gärtnerei , rosen  kaufen\nROSEN KAUFEN,'), {
    words: ['Gärtnerei', 'rosen kaufen'],
    refused: undefined,
  })
  const command = addWords(['a'], 'site:example.org, b')
  assert.deepEqual([command.words, command.refused?.reason], [['a', 'b'], 'operator'])
  const many = Array.from({ length: areaMaxKeywords }, (_, i) => 'wort ' + i)
  const full = addWords(many, 'noch eins')
  assert.deepEqual([full.words.length, full.refused?.reason], [areaMaxKeywords, 'full'])
})

const schedule = (change: Partial<AreaSchedule>) =>
  ({
    ...{ state: 'active', cadence: 'weekly', maximumRuns: 12, nextAt: null, firstAt: null },
    config: {
      ...{ location: 'Altona', market: 'DE', language: 'de', engine: 'google', center },
      ...{ radiusM: 2000, grid: 'ring9', keywords: ['gärtnerei'], devices: ['mobile'], depth: 10 },
    },
    ...change,
  }) as AreaSchedule

await test('a changed rhythm never brings a measurement forward that was just paid for', () => {
  const now = Date.parse('2026-12-10T08:00:00Z')
  const next = now + 3 * day
  assert.equal(firstDate(undefined, 'weekly', now, now), null)
  assert.equal(firstDate(schedule({ nextAt: next }), 'weekly', now - 4 * day, now), next)
  assert.equal(firstDate(schedule({}), 'once', now - day, now), null)
  // From weekly to monthly: one month after the last measurement.
  const measured = Date.parse('2026-12-06T08:00:00Z')
  assert.equal(
    firstDate(schedule({ nextAt: next }), 'monthly', measured, now),
    Date.parse('2027-01-06T08:00:00Z'),
  )
  // Nothing was measured, or it is long ago: it starts now.
  assert.equal(firstDate(schedule({}), 'weekly', null, now), null)
  assert.equal(firstDate(schedule({}), 'weekly', now - 30 * day, now), null)
})

await test('a resumed schedule keeps its rhythm and makes up for nothing', () => {
  const now = Date.parse('2026-12-10T08:00:00Z')
  const on = (cadence: AreaSchedule['cadence'], first: string) =>
    new Date(resumeDate(schedule({ cadence, firstAt: Date.parse(first) }), now)).toISOString()
  assert.equal(on('weekly', '2026-11-02T09:00:00Z'), '2026-12-14T09:00:00.000Z')
  assert.equal(on('daily', '2026-11-02T07:00:00Z'), '2026-12-11T07:00:00.000Z')
  assert.equal(on('monthly', '2026-09-10T07:00:00Z'), '2027-01-10T07:00:00.000Z')
  assert.equal(on('monthly', '2026-09-10T09:00:00Z'), '2026-12-10T09:00:00.000Z')
  assert.equal(on('weekly', '2026-12-20T09:00:00Z'), '2026-12-20T09:00:00.000Z')
})

await test('a business is named after its town and is only measured once it is saved', () => {
  const name = 'Gärtnerei Beispiel'
  assert.equal(townOf({ name, address: 'Musterstraße 1, 10115 Berlin' }), 'Berlin')
  assert.equal(townOf({ name, address: 'Am Markt 12345 Halle, Deutschland' }), 'Halle')
  assert.equal(townOf({ name, address: null }), name)
  const stored = schedule({})
  assert.deepEqual(configOf(draftOf(stored), 'organic'), stored.config)
  const draft = {
    ...newDraft('maps', { market: 'DE', language: 'de' } as never),
    ...{ location: 'Berlin', center, keywords: ['gärtnerei'] },
    business: {
      key: 'link:31',
      details: { cid: '31', placeId: null, name, address: null, position: center },
    },
  }
  assert.equal(configOf(draft, 'maps'), null)
  const id = '5b0f7a52-6c1d-4f7e-9a53-0d1c2b3a4f5e' as never
  const config = configOf({ ...draft, business: { ...draft.business, saved: { id } } }, 'maps')
  assert.deepEqual([config?.surface, config?.depth, config?.business?.cid], ['maps', 20, '31'])
})

await test('monthly plans clamp February and keep the original day in March', () => {
  for (const date of [29, 30, 31]) {
    const firstAt = Date.parse(`2027-01-${date}T08:30:00Z`)
    const plan = schedule({ firstAt, cadence: 'monthly' })
    const feb = Date.parse('2027-02-28T08:30:00Z')
    assert.equal(resumeDate(plan, firstAt), feb)
    assert.equal(firstDate(schedule({}), 'monthly', firstAt, firstAt), feb)
    const march = Date.parse(`2027-03-${date}T08:30:00Z`)
    assert.equal(resumeDate(plan, feb), march)
    const active = { ...plan, nextAt: feb }
    const edit = planOf(draftOf(active), 'organic', active, firstAt, firstAt + day)
    assert.equal(edit.terms?.firstAt, feb)
    assert.equal(firstDate({ ...plan, state: 'paused' }, 'monthly', feb, feb + day), march)
    assert.equal(resumeDate(plan, march), Date.UTC(2027, 3, Math.min(date, 30), 8, 30))
  }
})

await test('a review export restarts on a duplicate and refuses repeated drift', async () => {
  let calls = 0
  const rows = await collectPages(
    (page) =>
      Promise.resolve({
        total: 2,
        rows: [{ id: ++calls === 2 ? 1 : page }],
      }),
    (row) => String(row.id),
  )
  assert.equal(calls, 4)
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }])
  await assert.rejects(
    collectPages(
      () => Promise.resolve({ total: 2, rows: ['same'] }),
      (id) => id,
    ),
    /conflict/,
  )
})
