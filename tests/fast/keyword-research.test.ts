import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { candidateQueries, unsavedQueries } from '../../apps/web/src/keyword-page-data.ts'
import { Detail, KeywordId, KeywordRow } from '@crawlfoundry/contracts/keywords'
import { searchSnapshot } from '../../apps/web/src/source-measurement.ts'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { translator } from '../../apps/web/src/messages.ts'
import {
  batchReadings,
  byTopic,
  chosenTerms,
  filters,
  isQuestion,
  ordered,
  reason,
  savedIdeas,
  searchIdeas,
  suggestionIdeas,
  suggestions,
} from '../../apps/web/src/keyword-research-data.ts'
import { sample, sampleRows } from '../../apps/web/src/keyword-research-examples.ts'

const raw = {
  id: randomUUID(),
  phrase: 'Rosen schneiden',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
  source: 'manual',
  lists: ['Garten'],
  tracked: false,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  version: 1,
  topic: null,
  metrics: null,
  position: null,
  previous: null,
}

await test('research retains the provided terms and uses only explicit topics and lists', () => {
  const rows = savedIdeas([
    KeywordRow.parse(raw),
    KeywordRow.parse({ ...raw, id: randomUUID(), topic: 'Gehölze', phrase: 'Bäume schneiden' }),
    KeywordRow.parse({ ...raw, id: randomUUID(), lists: [], phrase: 'Wie schneide ich Sträucher?' }),
  ])
  assert.deepEqual([...byTopic(rows).keys()], ['Garten', 'Gehölze', undefined])
  assert.deepEqual(rows.filter(filters.krNotRanked), [])
  assert.deepEqual(rows.filter(filters.krEasy), [])
  assert.deepEqual(
    rows.filter(isQuestion).map((row) => row.phrase),
    ['Wie schneide ich Sträucher?'],
  )
  const terms = suggestionIdeas([
    'Rosen schneiden',
    'ROSEN   SCHNEIDEN',
    'Where can I plant roses',
    'Winter pruning?',
  ])
  assert.deepEqual(chosenTerms(terms), ['Rosen schneiden', 'Where can I plant roses', 'Winter pruning?'])
  assert.deepEqual(terms.filter(isQuestion), terms.slice(2))
  assert.ok(terms.every((row) => !row.volume && !row.topic && !row.position))
})

await test('batch checks keep the saved keyword but show only dated readings and the exact SERP in the selected window', () => {
  const now = Date.UTC(2026, 2, 31, 12)
  const observedAt = Date.UTC(2026, 2, 1)
  const detail = Detail.parse({
    workspaceId: randomUUID(),
    revision: 1,
    entry: {
      ...raw,
      tracked: true,
      metrics: {
        kind: 'metrics',
        source: 'file',
        costCents: 0,
        observedAt: Date.UTC(2026, 2, 25),
        value: { volume: 0, competition: null, cpc: null, intent: null, difficulty: null, trend: [] },
      },
      position: {
        organic: null,
        absolute: null,
        url: null,
        depth: 1,
        observedAt,
        source: 'manual',
      },
    },
    results: {
      kind: 'serp',
      source: 'manual',
      costCents: 0,
      observedAt,
      value: {
        depth: 1,
        results: [{ absolute: 1, organic: 1, url: 'https://garden.example/', title: null }],
      },
    },
    history: [],
    metricsHistory: [],
    costCents: 0,
  })
  const week = batchReadings(detail, '7', now)
  assert.equal(week.metrics?.value.volume, 0)
  assert.equal(week.position, null)
  assert.equal(week.evidence, null)
  assert.equal(week.entry, detail.entry)
  assert.equal(week.entry.tracked, true)
  const month = batchReadings(detail, undefined, now)
  assert.ok(month.position)
  assert.equal(month.position.organic, null)
  assert.equal(month.position.depth, 1)
  assert.equal(month.evidence, detail)
  assert.ok(detail.results)
  for (const mismatch of [
    { ...detail.results, source: 'file' as const, costCents: 0 as const },
    { ...detail.results, observedAt: observedAt - 1 },
    { ...detail.results, value: { ...detail.results.value, depth: 2 } },
    null,
  ]) {
    assert.equal(batchReadings({ ...detail, results: mismatch }, '30', now).evidence, null)
  }
  assert.equal(batchReadings(detail, '480', observedAt - 1).metrics, null)
  assert.equal(batchReadings(null, '30', now).entry, undefined)
})

await test('website suggestions skip saved terms, stop at twelve and resume without losing the remainder', async () => {
  const readings = Array.from({ length: 136 }, (_, i) => ({
    name: 'wort ' + i,
    clicks: 0,
    impressions: 160 - i,
    position: 12,
    previous: null,
  }))
  const existing = KeywordId.parse(randomUUID())
  const calls: string[][] = []
  const lookup = (terms: string[]) => {
    calls.push(terms)
    return Promise.resolve(terms.map((term) => (Number(term.slice(5)) < 103 ? existing : null)))
  }
  const first = await unsavedQueries(readings, 0, lookup)
  assert.equal(first.cursor, 100)
  assert.equal(first.results.length, 0)
  assert.equal(calls.length, 5)
  const next = await unsavedQueries(readings, first.cursor, lookup)
  assert.deepEqual(next.results, readings.slice(103, 115))
  const more = await unsavedQueries(readings, next.cursor, lookup)
  assert.deepEqual(more.results, readings.slice(115, 127))
  assert.ok(calls.every((terms) => terms.length <= 20))
  await assert.rejects(unsavedQueries(readings, 0, () => Promise.resolve([])))
})

await test('Google queries never become estimated volume or current rank and a restored or foreign snapshot stays hidden', () => {
  const workspaceId = WorkspaceId.parse(randomUUID())
  const values = { clicks: 0, impressions: 210, position: 4.7 }
  const current = { period: { from: '2026-03-01', to: '2026-03-28' }, values, days: [] }
  const group = [
    { ...values, name: 'Rosen PFLEGEN', previous: null },
    { ...values, name: 'Tulpen pflanzen', previous: null },
  ]
  const source = SourceState.parse({
    workspaceId,
    feature: 'googleSearch',
    canManage: true,
    providers: ['gsc'],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garden.example',
      label: 'garden.example',
      restored: false,
      createdAt: Date.now(),
      attemptedAt: null,
      fetchedAt: Date.now(),
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: { kind: 'search', current, previous: null, groups: { query: group }, partial: true },
    },
  })
  const snapshot = searchSnapshot(source, workspaceId)
  assert.ok(snapshot)
  const site = { domain: 'garden.example', origin: 'https://garden.example' }
  const page = site.origin + '/rosen/'
  const measured = {
    ...snapshot,
    queryPages: [
      { ...group[0]!, page, impressions: 4, position: 8 },
      { ...group[1]!, page, impressions: 0 },
      { ...group[0]!, name: 'Fremd', page: 'https://other.example/rosen/', position: 12 },
      { ...group[0]!, name: 'Kein Slash', page: site.origin + '/rosen', position: 14 },
      { ...group[0]!, name: 'Unsicher', page: 'http://garden.example/rosen/', position: 10 },
      { ...group[0]!, name: 'Weitere', page, impressions: 9, position: 20 },
      { ...group[0]!, name: ' weitere ', page, impressions: 7, position: 9 },
      { ...group[0]!, name: 'Andere', page, impressions: 11, position: 20.1 },
    ],
  }
  const landing = candidateQueries(measured, site, '/rosen/', true)
  assert.deepEqual(
    landing.map((row) => [row.name, row.impressions]),
    [
      ['Weitere', 9],
      ['Rosen PFLEGEN', 4],
    ],
  )
  assert.equal(candidateQueries(measured, site, undefined, false)[0]?.impressions, 210)
  assert.equal(candidateQueries(measured, site, '/rosen', false)[0]?.name, 'Kein Slash')
  assert.equal(candidateQueries(measured, site, '/rosen/', false).length, 3)
  const rows = searchIdeas(snapshot.groups.query ?? [], 'rosen')
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.query?.clicks, 0)
  assert.equal(rows[0]?.query?.impressions, 210)
  assert.equal(rows[0]?.volume, undefined)
  assert.equal(rows[0]?.position, undefined)
  assert.equal(rows[0]?.phrase, 'Rosen PFLEGEN')
  assert.equal(suggestions([...rows, ...suggestionIdeas(['rosen pflegen'])]).length, 1)
  assert.equal(searchSnapshot(source, WorkspaceId.parse(randomUUID())), undefined)
  assert.ok(source.source)
  const replacement = { ...source.source, createdAt: (source.source.fetchedAt ?? 0) + 1 }
  assert.equal(searchSnapshot({ ...source, source: replacement }, workspaceId), undefined)
  assert.equal(
    searchSnapshot({ ...source, source: { ...replacement, fetchedAt: null } }, workspaceId),
    undefined,
  )
  source.source.restored = true
  assert.equal(searchSnapshot(source, workspaceId), undefined)
})

await test('the sample keeps the keyword, question and topic sets isolated and missing values stay last', () => {
  const t = translator('de')
  const rows = sampleRows(sample, false, t)
  const questions = sampleRows(sample, true, t)
  assert.equal(rows.length, 16)
  assert.equal(byTopic(rows).size, 6)
  assert.equal(questions.filter(filters.krAutocomplete).length, 6)
  assert.equal(questions.filter(filters.krAI).length, 4)
  assert.equal(questions.filter(isQuestion).length, 10)
  assert.equal(reason(rows.find((item) => item.id === 'k6')!), 'krAlmost')
  assert.equal(ordered(questions, 'volume', true)[0]?.volume, 2400)
  assert.equal(ordered(questions, 'volume', false)[0]?.volume, 260)
  assert.equal(ordered(questions, 'volume', false).at(-1)?.volume, null)
  assert.equal(ordered(questions, '__proto__', true), questions)
  assert.deepEqual(sampleRows('private Suche', false, t), [])
  assert.deepEqual(sampleRows('private Suche', true, t), [])
})
