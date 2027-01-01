import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NotificationThreshold } from '@crawlfoundry/contracts/automation'
import { AutomationToolKind, thresholdMetrics } from '@crawlfoundry/contracts/automation'
import {
  type AlertDetail,
  alertText,
  evaluateAlert,
  lowBudget,
  measurable,
} from '@crawlfoundry/core/automation-alerts'

type Facts = Parameters<typeof evaluateAlert>[0]
type Metric = NotificationThreshold['metric']
const none: Facts = { audit: null, rankings: null, links: null, index: null }
const audit = (
  before: { rules: Record<string, number>; errors?: number; version?: number } | null,
  now: { rules: Record<string, number>; errors?: number; version?: number },
): Facts => {
  const side = ({ rules, errors = 0, version = 13 }: typeof now) => ({
    ruleVersion: version,
    stats: { checked: 10, errors, affected: errors, rules },
  })
  return { ...none, audit: { ...side(now), before: before && { ...side(before), at: 1 } } }
}
type Row = NonNullable<Facts['rankings']>['keywords'][number]
const ranks = (...rows: (Partial<Row> & Pick<Row, 'now' | 'before'>)[]): Facts => ({
  ...none,
  rankings: {
    depth: 10,
    keywords: rows.map((row, i) => ({ phrase: `Wort ${i}`, at: 1, whole: null, ...row })),
  },
})
const check = (facts: Facts, metric: Metric, value: number) => evaluateAlert(facts, { metric, value })

await test('every limit a member can choose has a measure and a text', () => {
  const facts = {
    ...ranks({ before: 1, now: null, whole: { before: 1, volume: null } }),
    audit: audit({ rules: {} }, { rules: { http_error: 9 }, errors: 9 }).audit,
    links: {
      at: 1,
      lost: [{ domain: 'zeitung.example', rank: 620, links: 4, nofollow: 0, spam: 2 }],
      gained: [{ domain: 'neu.example', rank: 400, links: 2, nofollow: 0, spam: 5 }],
    },
    index: { since: 1, until: 2, checked: 40, dropped: 1, pages: [{ path: '/preise/', reason: 2 }] },
  }
  // These need more than the run itself. The switch in core/src/watch-alerts.ts names each of them
  // or does not compile, measurement-alerts.test.ts and schedule-watch.test.ts measure them.
  const fell = { before: 40, now: 20 }
  const keywords = [{ phrase: 'rosen', before: 1, now: null, page: '/rosen/' }]
  const stored: Partial<Record<Metric, Partial<AlertDetail>>> = {
    ...{ top10_lost: { count: 1, keywords }, target_changed: { count: 1, keywords } },
    ...{ mentions_drop: fell, voice_drop: fell, clicks_drop: fell, visits_drop: fell },
    ...{ local_found_drop: fell, local_top3_drop: fell },
    citations_lost: { count: 1, pages: [{ path: '/preise/' }] },
    measurement_stopped: { source: 'visits', cause: 'silent' },
    tasks_waiting: { count: 1, tasks: [{ kind: 'question_open', number: 4 }] },
  }
  const left = new Set(Object.keys(stored))
  for (const metric of AutomationToolKind.options.flatMap((tool) => thresholdMetrics[tool] ?? [])) {
    const elsewhere = left.delete(metric) && stored[metric]
    const alert = elsewhere
      ? { metric, threshold: 1, at: 1, ...elsewhere }
      : (check(facts, metric, 1) ?? assert.fail(metric))
    assert.equal(alert.metric, metric)
    assert.notEqual(alertText(alert), alertText({ ...alert, metric: 'budget_below_pct' }))
    assert.notEqual(alertText(alert), alertText(alert, 'en'))
    assert.equal(check(none, metric, 1), null, 'nothing measured, nothing reported')
  }
  assert.deepEqual([...left], [])
})

await test('index_dropped reports confirmed losses from the limit on', () => {
  const index = (dropped: number): Facts => ({
    ...none,
    index: {
      since: 1,
      until: 2,
      checked: 40,
      dropped,
      pages: dropped ? [{ path: '/preise/', reason: 2 }] : [],
    },
  })
  assert.equal(check(index(0), 'index_dropped', 0), null, 'no loss never alerts')
  assert.equal(check(index(2), 'index_dropped', 3), null)
  const alert = check(index(5), 'index_dropped', 5)
  assert.partialDeepStrictEqual(alert, { at: 1, count: 5 })
  assert.equal(alertText(alert!), '5 Seiten sind nicht mehr im Google-Index: /preise/ und 4 weitere.')
})

await test('errors_min counts errors and warnings both rule sets know, on crossing only', () => {
  const crossing = audit({ rules: { http_error: 4 } }, { rules: { http_error: 5, title_long: 40 } })
  assert.partialDeepStrictEqual(check(crossing, 'errors_min', 5), { before: 4, now: 5 })
  assert.equal(check(crossing, 'errors_min', 6), null, 'notices never count')
  assert.equal(check(audit(null, { rules: { http_error: 9 } }), 'errors_min', 5), null, 'first run')
  const above = audit({ rules: { http_error: 5 } }, { rules: { http_error: 9 } })
  assert.equal(check(above, 'errors_min', 5), null, 'already reached')
  // http_redirect_missing exists since rule set 12.
  const update = audit({ rules: {}, version: 11 }, { rules: { http_redirect_missing: 9 }, version: 13 })
  assert.equal(check(update, 'errors_min', 5), null, 'a new check is no new error of the website')
})

await test('score_drop needs the same rule set', () => {
  const now = { rules: { http_error: 5 }, errors: 5 }
  assert.partialDeepStrictEqual(check(audit({ rules: {} }, now), 'score_drop', 5), { before: 100 })
  assert.equal(check(audit({ rules: {}, version: 12 }, now), 'score_drop', 5), null)
  assert.equal(check(audit(now, { rules: {} }), 'score_drop', 5), null, 'a gain')
  assert.equal(check(audit(null, now), 'score_drop', 5), null, 'first run')
})

await test('rank_drop counts provable places and names the largest losses', () => {
  const facts = ranks(
    { before: 3, now: 8 },
    { before: 1, now: null },
    { before: null, now: null },
    { before: 9, now: null },
    { before: 8, now: 2 },
  )
  assert.partialDeepStrictEqual(check(facts, 'rank_drop', 5), {
    count: 2,
    keywords: [
      { phrase: 'Wort 1', before: 1, now: null },
      { phrase: 'Wort 0', before: 3, now: 8 },
    ],
  })
  assert.equal(check(facts, 'rank_drop', 11), null, 'more than the checked depth can prove')
})

await test('visibility_drop weighs the same keywords alike on both sides', () => {
  const row = (
    before: number | null,
    now: number | null,
    volume: number | null,
  ): Partial<Row> & Pick<Row, 'now' | 'before'> => ({
    before,
    now,
    whole: { before, volume },
  })
  assert.partialDeepStrictEqual(
    check(ranks(row(1, 1, null), row(1, null, null)), 'visibility_drop', 50),
    {
      before: 100,
      now: 50,
    },
  )
  // The lost keyword carries one percent of the search volume.
  const small = ranks(row(1, 1, 9900), row(1, null, 100))
  assert.equal(check(small, 'visibility_drop', 5), null)
  assert.partialDeepStrictEqual(check(small, 'visibility_drop', 1), { before: 100, now: 99 })
  assert.equal(check(ranks({ before: 1, now: null }), 'visibility_drop', 1), null, 'an incomplete run')
})

await test('a low budget is reported once until it recovers or a new month starts', () => {
  const budget = { spentCents: 80, capCents: 100, availableCents: 5000 }
  const low = { month: '2026-12', balance: false, cap: true, quota: false }
  const facts = { budget, month: '2026-12', low: null, untracked: false }
  assert.deepEqual(lowBudget(facts), { state: low, fresh: ['cap'] })
  assert.deepEqual(lowBudget({ ...facts, low }).fresh, [], 'reported before')
  assert.deepEqual(lowBudget({ ...facts, low, month: '2027-01' }).fresh, ['cap'], 'a new month')
  assert.deepEqual(lowBudget({ ...facts, untracked: true }), { state: low, fresh: [] }, 'an old state')
  const empty = { ...facts, budget: { ...budget, spentCents: 1, availableCents: 499 } }
  assert.deepEqual(lowBudget(empty).fresh, ['balance'])
  assert.deepEqual(
    lowBudget({ ...empty, month: '2027-01', low: { ...low, balance: true } }).fresh,
    [],
    'the balance has no month',
  )
  const quota = { siteUsed: 4, siteLimit: 5, accountUsed: 4, accountLimit: 30 }
  assert.deepEqual(lowBudget({ ...facts, budget: quota }).fresh, ['quota'])
  assert.deepEqual(lowBudget({ ...facts, budget: { ...quota, siteUsed: 3 } }).fresh, [])
  assert.deepEqual(lowBudget({ ...facts, budget: null }), { state: null, fresh: [] })
})

await test('an enabled limit must fit its tool', () => {
  const rule = (metric: Metric, value = 5, enabled = true) => [
    {
      event: 'threshold_reached' as const,
      enabled,
      threshold: { metric, value },
      channels: [],
      recipients: [],
      bundling: 'immediate' as const,
    },
  ]
  assert.ok(measurable('audit', rule('errors_min')))
  assert.ok(measurable('tracking', rule('rank_drop')))
  assert.ok(measurable('links', rule('links_lost', 1)))
  assert.ok(measurable('audit', undefined))
  assert.ok(measurable('tracking', rule('errors_min', 5, false)), 'switched off')
  assert.ok(!measurable('tracking', rule('errors_min')))
  assert.ok(!measurable('reports', rule('rank_drop')))
  assert.ok(!measurable('audit', rule('budget_below_pct')))
  assert.ok(!measurable('audit', rule('errors_min', 0)))
})

await test('lost domains count only when strong, followed and without a spam warning', () => {
  type Lost = NonNullable<Facts['links']>['lost'][number]
  const row = (domain: string, change: Partial<Lost> = {}): Lost => ({
    domain,
    rank: 400,
    links: 2,
    nofollow: 0,
    spam: 5,
    ...change,
  })
  const links = (...lost: ReturnType<typeof row>[]): Facts => ({ ...none, links: { at: 1, lost } })
  const measure = (facts: Facts, limit = 1) => check(facts, 'links_lost', limit)
  const minor = [
    row('schwach.example', { rank: 294 }),
    row('ohne-wert.example', { rank: null }),
    row('nofollow.example', { nofollow: 2 }),
    row('spam.example', { spam: 60 }),
  ]
  const gains = { ...none, links: { at: 1, lost: [], gained: [...minor, row('neu.example')] } }
  assert.equal(check(links(row('a.example')), 'links_gained', 1), null)
  assert.equal(check(gains, 'links_gained', 2), null)
  assert.partialDeepStrictEqual(check(gains, 'links_gained', 1), {
    count: 1,
    domains: [{ domain: 'neu.example', authority: 40 }],
  })
  assert.equal(measure(links(...minor)), null)
  assert.equal(measure(none), null, 'no comparable list')
  assert.equal(measure(links(row('a.example')), 2), null, 'below the limit')
  assert.partialDeepStrictEqual(
    measure(links(...minor, row('b.example'), row('a.example', { rank: 610 }))),
    {
      count: 2,
      domains: [
        { domain: 'a.example', authority: 61 },
        { domain: 'b.example', authority: 40 },
      ],
    },
  )
  const repeated = links(
    row('A.example'),
    row('a.example', { rank: 620 }),
    row('a.example', { spam: 95 }),
  )
  const extra = { ...none, links: { ...repeated.links!, partial: false } }
  assert.equal(measure(extra, 2), null)
  const hit = measure(extra)
  assert.partialDeepStrictEqual(hit, { lostLinkCount: 2, count: 1 })
  assert.equal(alertText(hit!), 'Verloren · 2 wichtige Links · a.example (Autorität 62).')
  assert.equal(alertText(hit!, 'en'), 'Lost 2 important links · a.example (authority 62).')
  assert.equal(measure(repeated, 2), null)
  assert.partialDeepStrictEqual(measure(repeated), {
    count: 1,
    domains: [{ domain: 'a.example', authority: 62 }],
  })
  const many = Array.from({ length: 5 }, (_, i) => row(`d${i}.example`))
  assert.partialDeepStrictEqual(measure(links(...many)), { count: 5 })
})
