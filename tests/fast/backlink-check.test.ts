import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  backlinkReport,
  filterDomains,
  singleLinks,
  type BacklinkCheck,
} from '@crawlfoundry/contracts/backlink-check'

const link = (
  from: string,
  more: Partial<NonNullable<BacklinkCheck['links']>['rows'][number]> = {},
) => ({
  from: `https://${from}/a`,
  to: 'https://own.example/ziel',
  anchor: 'Text',
  follow: true,
  first: '2026-01-01',
  lost: null,
  ...more,
})
const base: BacklinkCheck = {
  domain: 'own.example',
  date: '2026-12-20',
  totals: { links: 90, rank: 312, domains: 40, nofollowDomains: 10 },
  referrers: {
    total: 40,
    rows: [
      { domain: 'strong.example', links: 5, rank: 612, spam: 3, first: '2025-01-01', nofollow: 5 },
      { domain: 'fresh.example', links: 1, rank: 90, spam: 80, first: '2026-12-01' },
      { domain: 'plain.example', links: 2 },
    ],
  },
}

await test('joins single links to their referring domain', () => {
  const report = backlinkReport({
    ...base,
    links: {
      total: 4,
      rows: [
        link('blog.strong.example', { platform: 'blogs', domainRank: 612 }),
        link('single.example', { domainRank: 450 }),
        link('gone.example', { lost: '2026-11-02', domainRank: 700 }),
        link('sub.own.example'),
      ],
    },
  })
  assert.deepEqual(
    report.domains.map((row) => row.domain),
    ['strong.example', 'single.example', 'fresh.example', 'plain.example'],
  )
  const [strong] = report.domains
  assert.deepEqual(
    [strong!.authority, strong!.kind, strong!.page, strong!.follow],
    [61, 'blogs', '/ziel', false],
  )
  // A link that is gone adds no domain.
  assert.deepEqual(
    filterDomains(report.domains, 'strong').map((row) => row.domain),
    ['strong.example'],
  )
  assert.deepEqual(
    filterDomains(report.domains, 'fresh').map((row) => row.domain),
    ['fresh.example'],
  )
  assert.deepEqual(
    filterDomains(report.domains, 'suspect').map((row) => row.domain),
    ['fresh.example'],
  )
})

await test('lists every link of its own with the strongest page first and keeps unknown apart', () => {
  const rows = singleLinks({
    ...base,
    links: {
      total: 12,
      rows: [
        link('plain.example'),
        link('strong.example', {
          ...{ authority: { name: 'Seitenrang', value: 44, max: 100 }, domainRank: 612 },
          ...{ title: 'Ratgeber', before: 'Mehr dazu bei', after: 'im Detail', status: 404 },
          ...{ position: 'content', first: '2026-12-01', follow: false },
        }),
        link('gone.example', { lost: '2026-11-02' }),
        link('sub.own.example'),
      ],
    },
  })
  assert.deepEqual(
    rows.map((row) => [new URL(row.from).hostname, row.state, row.authority, row.status, row.title]),
    [
      ['strong.example', 'new', 44, 404, 'Ratgeber'],
      ['plain.example', 'active', null, null, null],
    ],
  )
  assert.deepEqual(singleLinks(base), [])
})

await test('reports lost links, never lost domains, and keeps unchecked apart from none', () => {
  assert.equal(backlinkReport(base).lost, null)
  assert.deepEqual(backlinkReport({ ...base, lost: { rows: [], total: 0 } }).lost, {
    rows: [],
    total: 0,
  })
  const { lost, domains, strength } = backlinkReport({
    ...base,
    lost: {
      total: 9,
      rows: [
        link('blog.strong.example', { lost: '2026-10-02' }),
        link('gone.example', { lost: '2026-11-02', domainRank: 450 }),
        link('sub.own.example', { lost: '2026-11-03' }),
      ],
    },
  })
  assert.deepEqual(
    lost!.rows.map((row) => [row.domain, row.authority, row.seen, row.linked]),
    [
      ['gone.example', 45, '2026-11-02', false],
      ['strong.example', 61, '2026-10-02', true],
    ],
  )
  // Six more at the supplier, the link from the own website does not count.
  assert.equal(lost!.total, 8)
  // Losses neither add domains nor change the rating.
  assert.equal(domains.length, 3)
  assert.equal(strength.strong, 1)
})

await test('names the sample and never rates missing values', () => {
  const report = backlinkReport(base)
  assert.deepEqual(report.sample, { rated: 3, total: 40 })
  assert.deepEqual(
    report.strength.steps.map((step) => step.count),
    [1, 0, 0, 1],
  )
  assert.equal(report.clean.follow, 0.75)
  assert.equal(report.clean.tested, 2)
  assert.equal(report.growth.rating, null)
  const empty = backlinkReport({ domain: 'own.example', date: '2026-12-20', totals: { links: 0 } })
  assert.equal(empty.strength.rating, null)
  assert.equal(empty.clean.rating, null)
  assert.equal(empty.total, 0)
})

await test('reads growth from the first to the last complete month', () => {
  const months = (...domains: number[]) =>
    domains.map((count, i) => ({ date: `2026-0${i + 1}-28`, links: count, domains: count }))
  assert.equal(backlinkReport({ ...base, history: months(100, 90, 130) }).growth.range?.change, 30)
  assert.equal(backlinkReport({ ...base, history: months(100, 101) }).growth.rating, 'medium')
  assert.equal(backlinkReport({ ...base, history: months(100, 80) }).growth.rating, 'bad')
  assert.equal(backlinkReport({ ...base, history: months(100) }).growth.rating, null)
})

await test('mixed domains pass link value and unknown attributes stay out of the sample', () => {
  const report = backlinkReport({
    ...base,
    referrers: {
      total: 40,
      rows: [
        { domain: 'mixed.example', links: 2, nofollow: 1 },
        { domain: 'none.example', links: 1, nofollow: 1 },
        { domain: 'unknown.example', links: 1 },
      ],
    },
  })
  assert.deepEqual(report.clean.followSample, { count: 2, share: 0.5 })
  assert.equal(backlinkReport({ ...base, referrers: undefined }).clean.followSample, null)
})

await test('only rated domains form the denominator for strength', () => {
  assert.equal(backlinkReport(base).strength.rated, 2)
  assert.equal(backlinkReport({ ...base, referrers: undefined }).strength.rated, 0)
})

await test('rank zero is unknown for the whole site and the individual domains', () => {
  const report = backlinkReport({
    ...base,
    totals: { links: 1, rank: 0 },
    referrers: { total: 1, rows: [{ domain: 'unknown.example', links: 1, rank: 0 }] },
  })
  assert.equal(report.strength.rank, null)
  assert.equal(report.domains[0]?.authority, null)
  assert.equal(report.strength.rating, null)
})
