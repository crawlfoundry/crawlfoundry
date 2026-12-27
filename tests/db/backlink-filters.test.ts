// Filters, counts and sources of the lists of links, and lists that leave in parts.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { BacklinkTable, BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { agentServer, toQuery } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { buy, date, linking } from './market-lists-fixture.ts'

const domain = 'garten.example'
const link = (from: string, extra: object = {}) => ({
  ...{ from: 'https://' + from, to: 'https://garten.example/rosen', anchor: 'Rosen' },
  ...{ follow: true, first: date(300), lost: null, ...extra },
})
const rank = (value: number) => ({ authority: { name: 'Page rank', value, max: 1000 } })
const list = (t: TestSystem, ago: number, links: object[], extra: object = {}) =>
  buy(t, t.fixture.a, 'marketLinks', ago, {
    ...{ delivery: 'purchase', globalLinks: true, partial: true, total: links.length },
    ...{ links, ...extra },
  })
type Table<T> = Extract<BacklinkTable, { table: T }>
const reader = (t: TestSystem) => {
  const service = backlinkService(t.app)
  return async <T extends 'domains' | 'links'>(table: T, query: Partial<BacklinkTableQuery> = {}) => {
    const input = { domain, span: 30 as const, table, ...query }
    return (await service.table(t.fixture.owner, t.fixture.a, input)) as Table<T>
  }
}
const names = (found: Table<'domains'>) => found.rows.map((row) => row.domain).toSorted()
const paths = (found: Table<'links'>) => found.rows.map((row) => row.from.slice(8)).toSorted()

async function profile(t: TestSystem) {
  const { a, owner } = t.fixture
  await buy(
    ...([t, a, 'linkReport', 1] as const),
    linking([
      { domain: 'eins.example', links: 9, rank: 720 },
      { domain: 'zwei.example', links: 2, rank: 310 },
      { domain: 'drei.example', links: 1, rank: 90 },
    ]),
  )
  await list(t, 1, [
    link('eins.example/a', { position: 'content', ...rank(400) }),
    link('eins.example/b', {
      ...{ position: 'footer', follow: false, attributes: ['nofollow'], anchor: null },
      ...{ to: 'https://garten.example/tulpen', ...rank(610) },
    }),
    link('zwei.example/c', { follow: false, attributes: ['nofollow', 'ugc'], ...rank(250) }),
  ])
  assert.ok(owner.kind === 'session')
  await t.admin.query(
    `INSERT INTO data.search_link_import(workspace_id,day,body,domains,created_at,created_by)
     VALUES($1,$2,$3,2,$4,$5)`,
    [
      ...[a, date(0)],
      {
        sites: [
          { domain: 'drei.example', pages: 1, targets: 1 },
          { domain: 'datei.example', pages: 4, targets: 2 },
        ],
        ...{ links: [], pages: [] },
      },
      ...[Date.now(), owner.subject],
    ],
  )
}

await test('a domain names its target page, and every filter says what it leaves', async () => {
  await using t = await setup()
  await profile(t)
  const read = reader(t)
  const domains = await read('domains')
  assert.deepEqual(
    domains.rows.map((row) => [row.domain, row.saved, row.origins]),
    [
      ['eins.example', { links: 2, target: 'https://garten.example/tulpen', targets: 2 }, ['links']],
      ['zwei.example', { links: 1, target: 'https://garten.example/rosen', targets: 1 }, ['links']],
      ['drei.example', null, ['links', 'search']],
    ],
  )
  assert.deepEqual(domains.groups, {
    bands: [1, 0, 0, 1, 0, 0, 0, 1, 0, 0],
    kinds: { follow: 1, nofollow: 1, ugc: 1 },
    places: { content: 1, footer: 1, unknown: 1 },
    origins: { links: 3, search: 1 },
  })
  // The number at a filter is the number of rows it leaves.
  for (const [kind, count] of Object.entries(domains.groups?.kinds ?? {}))
    assert.equal((await read('domains', { kind: kind as 'follow' })).total, count, kind)
  for (const [place, count] of Object.entries(domains.groups?.places ?? {}))
    assert.equal((await read('domains', { place: place as 'footer' })).total, count, place)
  assert.deepEqual(names(await read('domains', { origin: 'search' })), ['drei.example'])
  const band = await read('domains', { minAuthority: 70, maxAuthority: 79 })
  assert.deepEqual(names(band), ['eins.example'])
  // One filter keeps the numbers of its own group.
  assert.deepEqual(band.groups?.bands, domains.groups?.bands)
  assert.deepEqual(band.groups?.kinds, { follow: 1, nofollow: 1 })

  const links = await read('links')
  assert.deepEqual(links.groups, {
    bands: [0, 0, 1, 0, 1, 0, 1, 0, 0, 0],
    kinds: { follow: 1, nofollow: 1, ugc: 1 },
    places: { content: 1, footer: 1, unknown: 1 },
    targets: [
      { to: 'https://garten.example/rosen', links: 2 },
      { to: 'https://garten.example/tulpen', links: 1 },
    ],
    anchors: [
      { anchor: 'Rosen', links: 2 },
      { anchor: null, links: 1 },
    ],
  })
  assert.deepEqual(paths(await read('links', { kind: 'ugc' })), ['zwei.example/c'])
  assert.deepEqual(paths(await read('links', { place: 'footer', kind: 'nofollow' })), ['eins.example/b'])
  assert.equal((await read('links', { place: 'footer', kind: 'ugc' })).total, 0)
  const one = await read('links', { referrer: 'eins.example', kind: 'follow' })
  assert.deepEqual([paths(one), one.groups?.kinds], [['eins.example/a'], { follow: 1, nofollow: 1 }])
})

await test('domains only the own sources know come on request, for the own website alone', async () => {
  await using t = await setup()
  await profile(t)
  const read = reader(t)
  assert.equal((await read('domains')).counts.all, 3)
  const all = await read('domains', { others: true })
  assert.deepEqual([all.counts.all, all.groups?.origins], [4, { links: 3, search: 2 }])
  assert.partialDeepStrictEqual(
    all.rows.find((row) => row.domain === 'datei.example'),
    { authority: null, links: 4, spam: null, state: 'active', saved: null, origins: ['search'] },
  )
  for (const query of [{ others: true }, { origin: 'search' as const }])
    await assert.rejects(read('domains', { domain: 'fremd.example', ...query }), {
      code: 'invalid_request',
    })
})

await test('programs filter and count as the page does', async () => {
  await using t = await setup()
  await profile(t)
  const read = reader(t)
  await using server = await agentServer(t)
  for (const way of ['mcp', 'api'] as const) {
    const caller = await server.connect(way)
    const ask = async (
      view: 'domains' | 'links',
      input: Record<string, string | number | boolean | string[]>,
    ) => {
      const path = `/api/v1/sites/${t.fixture.a}/backlinks/${view}${toQuery(input)}`
      const { body } =
        way === 'api'
          ? await server.rest(caller, 'GET', path)
          : await server.call(caller, 'backlinks_list', { site: t.fixture.a, view, ...input })
      return body as {
        data?: { items: Record<string, unknown>[]; groups: Record<string, unknown> }
        error?: { code: string }
      }
    }
    const fields = way === 'api' ? 'all' : ['all']
    const { data } = await ask('domains', { sort: '-authority', allSources: true, fields })
    assert.ok(data, way)
    assert.deepEqual(
      data.items.map((row) => [row.domain, row.savedLinks, row.target, row.targets, row.origins]),
      [
        ['eins.example', 2, 'https://garten.example/tulpen', 2, ['links']],
        ['zwei.example', 1, 'https://garten.example/rosen', 1, ['links']],
        ['drei.example', null, null, null, ['links', 'search']],
        ['datei.example', null, null, null, ['search']],
      ],
      way,
    )
    const { groups } = await read('domains', { others: true })
    assert.deepEqual(data.groups, {
      authority: groups?.bands,
      linkKinds: groups?.kinds,
      places: groups?.places,
      origins: groups?.origins,
    })
    for (const [input, found] of [
      [{ linkKind: 'ugc' }, ['zwei.example']],
      [{ place: 'footer' }, ['eins.example']],
      [{ origin: 'search' }, ['drei.example']],
      [{ authorityMin: 30, authorityMax: 39 }, ['zwei.example']],
    ] as const) {
      const { data } = await ask('domains', input)
      assert.deepEqual(
        data?.items.map((row) => row.domain),
        found,
        way + JSON.stringify(input),
      )
    }
    const links = await ask('links', { linkKind: 'nofollow' })
    assert.deepEqual(
      links.data?.items.map((row) => row.from),
      ['https://eins.example/b'],
    )
    assert.deepEqual(links.data?.groups.targets, [{ to: 'https://garten.example/tulpen', links: 1 }])
    const refused = await ask('domains', { domain: 'fremd.example', allSources: true })
    assert.ok(!refused.data, way)
  }
})

await test('a list in parts leaves whole, with the links other lists add to it', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const read = reader(t)
  const delivery = randomUUID()
  const [parts, per] = [11, 20]
  for (let page = 1; page <= parts; page++) {
    const rows = Array.from({ length: per }, (_, i) => link(`liste.example/${page}/${i}`))
    const { id } = await list(t, 5, rows, { total: parts * per })
    await t.admin.query('UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1', [
      ...[id, delivery, page],
    ])
  }
  // Older than the list: it knows better about its own link.
  await list(
    t,
    9,
    [link('liste.example/11/3', { lost: date(12) }), link('weg.example/x', { lost: date(12) })],
    {
      lostOnly: true,
    },
  )
  // Newer: the strongest link per domain, and the links of one domain on the last page.
  await list(t, 1, [link('stark.example/s'), link('liste.example/2/2')], { linkScope: 'one_per_domain' })
  await list(t, 0, [link('nachgeholt.example/n', { follow: false })], {
    linkScope: 'nachgeholt.example',
  })

  const first = await read('links')
  assert.deepEqual(first.excerpt, { parts, rows: parts * per, rest: 1 })
  const collect = async (query: Partial<BacklinkTableQuery> = {}) => {
    const rows: [string, string][] = []
    const { excerpt } = await read('links', query)
    const take = (table: Table<'links'>) => {
      assert.equal(table.rows.length, table.total)
      rows.push(...table.rows.map((row): [string, string] => [row.from.slice(8), row.state]))
    }
    for (let part = 1; part <= (excerpt?.parts ?? 0); part++)
      take(await read('links', { ...query, part }))
    for (let rest = 1; rest <= (excerpt?.rest ?? 0); rest++)
      take(await read('links', { ...query, rest }))
    return rows
  }
  const all = await collect()
  // No link twice and none missing.
  assert.equal(all.length, parts * per + 3)
  assert.equal(new Set(all.map(([from]) => from)).size, all.length)
  const states = Object.fromEntries(all)
  assert.deepEqual(
    [
      'liste.example/11/3',
      'liste.example/2/2',
      'weg.example/x',
      'stark.example/s',
      'nachgeholt.example/n',
    ].map((from) => states[from]),
    ['active', 'active', 'lost', 'active', 'active'],
  )
  // A filter leaves the same rows in parts.
  assert.deepEqual(await collect({ filter: 'lost' }), [['weg.example/x', 'lost']])
  assert.deepEqual(await collect({ kind: 'nofollow' }), [['nachgeholt.example/n', 'active']])

  // A newer list of lost links corrects a page of the long one.
  await list(t, 0, [link('liste.example/11/4', { lost: date(1) })], { lostOnly: true })
  const later = Object.fromEntries(await collect())
  assert.deepEqual([later['liste.example/11/4'], later['liste.example/11/5']], ['lost', 'active'])
  assert.equal(Object.keys(later).length, all.length - 1)

  // Nobody else reads the rest.
  await assert.rejects(
    backlinkService(t.app).table(t.fixture.other, a, { domain, span: 30, table: 'links', rest: 1 }),
    { code: 'not_found' },
  )
  assert.ok(owner)
})

await test('a long list of domains names its target pages and the other sources in parts', async () => {
  await using t = await setup()
  await profile(t)
  const read = reader(t)
  const delivery = randomUUID()
  for (let page = 1; page <= 11; page++) {
    const body = linking(
      [
        { domain: page === 11 ? 'datei.example' : `lang${page}.example`, links: 1, rank: 100 },
        { domain: page === 1 ? 'eins.example' : `kurz${page}.example`, links: 1, rank: 90 },
      ],
      { partial: true, total: 22 },
    )
    const { id } = await buy(t, t.fixture.a, 'linkReport', 0, body)
    await t.admin.query('UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1', [
      ...[id, delivery, page],
    ])
  }
  const first = await read('domains', { others: true })
  assert.equal(first.excerpt?.parts, 11)
  // Search Console names a domain of the last page, which the view did not read. It is not alone.
  assert.deepEqual(
    first.rows.filter((row) => !row.origins?.includes('links')).map((row) => row.domain),
    ['drei.example'],
  )
  const part = await read('domains', { others: true, part: 1 })
  assert.deepEqual(part.rows.map((row) => [row.domain, row.saved?.links ?? null]).toSorted(), [
    ['eins.example', 2],
    ['lang1.example', null],
  ])
  assert.deepEqual(names(await read('domains', { others: true, rest: 1 })), ['drei.example'])
})
