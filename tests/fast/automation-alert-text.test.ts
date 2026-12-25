import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AutomationToolKind } from '@crawlfoundry/contracts/automation'
import {
  alertMetrics,
  fittingMetric,
  limitText,
  metricHints,
  notificationText,
} from '../../apps/web/src/automation-alert-text.ts'
import { translator } from '../../apps/web/src/messages.ts'

const de = translator('de')
const en = translator('en')
const text = (
  event: 'threshold_reached' | 'budget_low' | 'finished',
  detail: Record<string, unknown> | null,
) =>
  (['de', 'en'] as const).map((locale) =>
    notificationText({ event, detail, message: 'Text des Servers' }, locale, translator(locale)),
  )

await test('a schedule only offers limits its tool measures, also after a change of tool', () => {
  assert.equal(fittingMetric('tracking', 'errors_min'), 'rank_drop')
  assert.equal(fittingMetric('audit', 'rank_drop'), 'errors_min')
  assert.equal(fittingMetric('tracking', 'visibility_drop'), 'visibility_drop')
  assert.equal(fittingMetric('index', 'links_lost'), 'index_dropped')
  assert.equal(fittingMetric('reports', 'rank_drop'), undefined)
  for (const metric of AutomationToolKind.options.flatMap(alertMetrics))
    assert.notEqual(de(metricHints[metric]), en(metricHints[metric]))
})

await test('a saved limit names its metric, or that it never fits', () => {
  assert.equal(
    limitText('audit', { metric: 'errors_min', value: 1200 }, 'de', de),
    'Fehler und Warnungen ab 1.200',
  )
  assert.equal(
    limitText('tracking', { metric: 'errors_min', value: 5 }, 'en', en),
    en('autoThresholdUnfit'),
  )
  assert.equal(limitText('reports', null, 'de', de), de('autoThresholdUnfit'))
})

await test('a notification tells the change in both languages', () => {
  assert.deepEqual(
    text('threshold_reached', {
      metric: 'index_dropped',
      count: 4,
      pages: [{ path: '/preise/', reason: 2 }],
    }),
    [
      '4 Seiten sind nicht mehr im Google-Index: /preise/ und 3 weitere.',
      '4 pages are no longer in the Google index: /preise/ and 3 more.',
    ],
  )
  assert.deepEqual(text('threshold_reached', { metric: 'errors_min', before: 4, now: 1200 }), [
    'Fehler und Warnungen: vorher 4, jetzt 1.200.',
    'Errors and warnings: 4 before, 1,200 now.',
  ])
  assert.deepEqual(text('threshold_reached', { metric: 'visibility_drop', before: 40.5, now: 30 }), [
    'Sichtbarkeit: vorher 40,5 %, jetzt 30 %.',
    'Visibility: 40.5% before, 30% now.',
  ])
  const keywords = [
    { phrase: 'rosen', before: 1, now: 7 },
    { phrase: 'tulpen', before: 2, now: null },
  ]
  assert.deepEqual(text('threshold_reached', { metric: 'rank_drop', depth: 10, count: 2, keywords }), [
    '2 Keywords haben Plätze verloren: rosen (1 → 7), tulpen (2 → nicht unter den ersten 10).',
    '2 keywords lost places: rosen (1 → 7), tulpen (2 → not in the top 10).',
  ])
  const domains = [{ domain: 'zeitung.example', authority: 62 }]
  assert.deepEqual(text('threshold_reached', { metric: 'links_lost', count: 1, domains }), [
    'Eine wichtige Domain verlinkt nicht mehr auf deine Website: zeitung.example (Autorität 62).',
    'One important domain no longer links to your website: zeitung.example (authority 62).',
  ])
  assert.deepEqual(text('threshold_reached', { metric: 'links_lost', count: 3, domains }), [
    '3 wichtige Domains verlinken nicht mehr auf deine Website: zeitung.example (Autorität 62) und 2 weitere.',
    '3 important domains no longer link to your website: zeitung.example (authority 62) and 2 more.',
  ])
  assert.deepEqual(text('budget_low', { low: ['balance'] }), [
    de('autoAlertLowBalance'),
    en('autoAlertLowBalance'),
  ])
})

await test('older notifications keep the text of the server', () => {
  for (const [event, detail] of [
    ['threshold_reached', { findingCount: 9 }],
    ['threshold_reached', { metric: 'score_drop' }],
    ['budget_low', { monthSpentCents: 9 }],
    ['finished', null],
  ] as const)
    assert.deepEqual(text(event, detail), ['Text des Servers', 'Text des Servers'])
})
