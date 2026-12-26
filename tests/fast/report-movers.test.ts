import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  buildChapters,
  composeReport,
  defaultReportSettings,
  reportMessages,
} from '@crawlfoundry/contracts/shared-reports'
import { rankingDepth } from '@crawlfoundry/database'
import { emptyChapters, sectionsOf } from '../../apps/server/src/capabilities/report-shapes.ts'
import { rankReadings } from '../../packages/core/src/report-readings.ts'

const workspaceId = WorkspaceId.parse(randomUUID())
const readAt = Date.UTC(2026, 11, 20, 12)
const day = 86400000
await test('a report lists no change for a keyword whose loss is not confirmed', () => {
  const keywords = {
    workspaceId,
    tracked: 3,
    withSerp: 3,
    positionPeriod: { from: readAt - 2 * day, to: readAt - 2 * day },
    topTen: 3,
    unconfirmed: 1,
  }
  // The reader leaves the undecided keyword out (tests/db/rank-doubt-shown.test.ts).
  const ranks = {
    moved: {
      up: 1,
      down: 1,
      rows: [
        { phrase: 'Kurze Liste', before: 6, now: 4 },
        { phrase: 'Gefallen', before: 3, now: 5 },
      ],
    },
    near: { total: 0, rows: [] },
    fresh: { total: 0, rows: [] },
    lost: { total: 0, rows: [] },
    cannibal: { total: 0, rows: [] },
    serp: { analyzed: 0, features: [] },
    timeline: [],
  }
  const chapters = buildChapters(
    { workspaceId, domain: 'garten.example', latest: null, modules: ['keywords'] },
    { readAt, keywords, ranks },
    'de',
    'full',
    'seo',
  )
  const movers = chapters.find((chapter) => chapter.chapter === 'movers')?.section
  assert.deepEqual(
    movers?.table?.rows.map((row) => row[0]),
    ['Kurze Liste', 'Gefallen'],
  )
  assert.match(
    chapters.find((chapter) => chapter.chapter === 'rankShare')?.section.text ?? '',
    /Ein Keyword fehlte in der letzten Messung/,
  )
})

await test('a chapter that shows nothing says why', () => {
  const none = { total: 0, rows: [] }
  const point = { groups: {}, notFound: 0, beyond: 0 }
  const reasons = (days: number, settings = {}, modules = ['keywords', 'googleSearch']) => {
    const readings = {
      ...{ readAt, window: { from: '2026-12-01', to: '2026-12-19' }, local: [], work: [] },
      ranks: {
        ...{ moved: { up: 0, down: 0, rows: [] }, near: none, fresh: none, lost: none },
        ...{ cannibal: none, serp: { analyzed: 0, features: [] } },
        timeline: Array.from({ length: days }, (_, i) => ({ ...point, day: `2026-12-0${i + 1}` })),
      },
    }
    const { missing } = composeReport(
      { workspaceId, domain: 'garten.example', latest: null, modules },
      readings as never,
      { settings: { ...defaultReportSettings('de'), ...settings } },
    )
    return Object.fromEntries(missing.map(({ chapter, reason }) => [chapter, reason]))
  }
  assert.partialDeepStrictEqual(reasons(1), {
    ...{ movers: 'no_comparison', newLost: 'no_comparison', nearFirst: 'nothing_found' },
    ...{ serpFeatures: 'not_measured', search: 'not_connected', health: 'not_measured' },
    ...{ visitors: 'no_right', ai: 'no_right', work: 'nothing_found' },
  })
  assert.partialDeepStrictEqual(reasons(2), { movers: 'nothing_found', newLost: 'nothing_found' })
  assert.partialDeepStrictEqual(reasons(2, { depth: 'changes' }), { nearFirst: 'left_out' })
  assert.partialDeepStrictEqual(reasons(2, { theme: 'work' }), { movers: 'left_out' })
})

await test('tables name assistants as the app does and count each share on its own total', () => {
  const window = { from: '2026-11-01', to: '2026-11-30' }
  const values = { visitors: 5210, visits: 6240, views: 9000, bounce: 50, duration: 30 }
  const days = Array.from({ length: 30 }, (_, i) => ({
    ...{ date: `2026-11-${String(i + 1).padStart(2, '0')}`, ...values },
  }))
  const answer = (provider: string | null, model: string) => ({
    ...{ provider, model, id: randomUUID(), prompt: randomUUID(), origin: 'api' },
    ...{ observedAt: Date.parse('2026-11-10'), mentioned: true, cited: false },
  })
  const readings = {
    ...{ readAt, window, local: [], work: [] },
    visibility: {
      workspaceId,
      observations: [answer('openai', 'gpt-5'), answer('gemini', 'gemini-3'), answer(null, 'Eigenes')],
    },
    monitoring: {
      ...{ workspaceId, feature: 'monitoring', stale: false },
      source: {
        ...{ provider: 'tracking', restored: false, createdAt: 1, failure: null },
        ...{ fetchedAt: readAt, receivedAt: readAt },
        snapshot: {
          ...{ kind: 'traffic', previous: null, live: null, vitals: null, groupMetric: 'visitors' },
          current: { period: window, values, days },
          groups: { channel: [{ name: 'Organic Search', value: 3120, before: null, share: 59.9 }] },
        },
      },
    },
  }
  const section = (language: 'de' | 'en', chapter: string) => {
    const { body } = composeReport(
      {
        ...{ workspaceId, domain: 'garten.example', latest: null },
        modules: ['monitoring', 'visibility'],
      },
      readings as never,
      { settings: defaultReportSettings(language) },
    )
    return body?.sections.find((section) => section.chapter === chapter)
  }
  const table = (language: 'de' | 'en', chapter: string) => section(language, chapter)?.table
  const named = (language: 'de' | 'en') =>
    section(language, 'summary')?.metrics?.map(({ label }) => label) ?? []
  assert.deepEqual(
    table('de', 'ai')
      ?.rows.map(([name]) => name)
      .sort(),
    ['ChatGPT', 'Eigenes', 'Gemini'],
  )
  // 3,120 of 5,210 people, never called visits.
  const channels = table('de', 'visitors')
  assert.equal(channels?.columns[1], 'Besucher')
  assert.deepEqual(channels?.rows[0]?.slice(0, 3), ['Organic Search', '3.120', '59,9\u00a0%'])
  assert.equal(table('en', 'visitors')?.rows[0]?.[2], '59.9%')
  // The summary names chapter and figure, but not one name twice.
  assert.ok(named('de').includes('Besucher'), named('de').join())
})

await test('a report of changes says that nothing moved instead of staying empty', () => {
  const window = { from: '2026-11-01', to: '2026-11-30' }
  const values = { visitors: 5, visits: 30, views: 60, bounce: 50, duration: 30 }
  const course = (period: typeof window, length: number) => ({
    ...{ period, values },
    days: Array.from({ length }, (_, i) => ({
      ...{ ...values, visitors: 1, visits: 1, views: 2 },
      date: `${period.from.slice(0, 8)}${String(i + 1).padStart(2, '0')}`,
    })),
  })
  const texts = (previous: unknown) => {
    const source = {
      ...{ provider: 'tracking', restored: false, createdAt: 1, failure: null },
      ...{ fetchedAt: readAt, receivedAt: readAt },
      snapshot: {
        ...{ kind: 'traffic', previous, live: null, vitals: null, groups: {}, groupMetric: 'visitors' },
        current: course(window, 30),
      },
    }
    const { body, missing } = composeReport(
      { ...{ workspaceId, domain: 'garten.example', latest: null }, modules: ['monitoring'] },
      {
        ...{ readAt, window, local: [], work: [] },
        monitoring: { workspaceId, feature: 'monitoring', stale: false, source },
      } as never,
      { settings: { ...defaultReportSettings('de'), depth: 'changes' } },
    )
    const reason = missing.find(({ chapter }) => chapter === 'visitors')?.reason
    return [reason, body?.sections.map(({ text }) => text)]
  }
  const same = course({ from: '2026-10-02', to: '2026-10-31' }, 31)
  same.days.shift()
  assert.deepEqual(texts(same), [
    'nothing_found',
    ['Gegenüber dem Vergleichszeitraum hat sich nichts verändert.'],
  ])
  assert.deepEqual(texts(null), [
    'no_comparison',
    ['Die gespeicherten Daten reichen noch nicht für einen Vergleich zurück.'],
  ])
})

// The client reads these texts, and a website may have agreed on du or on Sie.
await test('the texts of a report address nobody and give no orders', () => {
  const orders =
    /(^|[.!?] )(Prüfe|Behalte|Vergleiche|Wiederhole|Verbinde|Starte|Miss|Lege|Check|Compare|Review|Repeat|Track|Start|Connect|Run)\b/
  for (const [key, [de, en]] of Object.entries(reportMessages)) {
    if (key.startsWith('rsNext')) continue
    assert.doesNotMatch(de, /\b([Dd]u|[Dd]ir|[Dd]ich|[Dd]ein\w*|Ihnen|Ihre?[nmrs]?)\b/, key)
    assert.doesNotMatch(en, /\byou(rs?)?\b/i, key)
    for (const text of [de, en]) assert.doesNotMatch(text, orders, key)
  }
})

await test('the biggest loss leads the table, and its total is the number in the text', () => {
  // Out of the measured depth counts as the largest fall, the one from place 3 before that from 8.
  const row = (phrase: string, bpos: number, pos: number | null) => ({
    ...{ phrase, bpos, pos, status: pos === null || pos > bpos ? 'down' : 'up' },
    ...{ depth: 10, volume: null, change: pos === null ? null : bpos - pos },
  })
  const legacy = Object.fromEntries(rankingDepth.legacy.map(([key]) => [key, { keywords: 0 }]))
  const ranks = rankReadings({
    ...{ baseline: 'start', near: 0, close: [], timeline: [] },
    movers: {
      counts: { down: 12, up: 2 },
      rows: [
        ...[row('gartencenter', 8, null), row('hochbeet bauen', 3, null), row('beet', 2, 4)],
        ...[row('rasen', 9, 4), row('zaun', 7, 6)],
      ],
    },
    ...{ cannibal: { keywords: 0, items: [] }, serp: { analyzed: 0, types: [], hosts: [], legacy } },
  } as never)
  const keywords = {
    ...{ workspaceId, tracked: 14, withSerp: 14, topTen: 2, unconfirmed: 0 },
    positionPeriod: { from: readAt - 2 * day, to: readAt - 2 * day },
  }
  const { body } = composeReport(
    { workspaceId, domain: 'garten.example', latest: null, modules: ['keywords'] },
    { readAt, keywords, ranks },
    { settings: { ...defaultReportSettings('de'), depth: 'changes' } },
  )
  const section = sectionsOf(body?.sections ?? [], { rows: 10 }).find((s) => s.chapter === 'movers')
  assert.deepEqual(
    { total: section?.table?.total, first: section?.table?.rows.map(([phrase]) => phrase) },
    { total: 14, first: ['hochbeet bauen', 'gartencenter', 'rasen'] },
  )
  assert.match(section?.text ?? '', /\b2\b.*\b12\b/)
})

await test('held back links are not available in reports, and buying does not help', () => {
  const [gap] = emptyChapters([{ chapter: 'links', reason: 'not_shared' }])
  assert.match(gap?.next ?? '', /not available in reports yet.+Buying more changes nothing/)
})
