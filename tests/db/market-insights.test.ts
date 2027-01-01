// The short answers of the domain, competitor and backlink views and the decisions about their
// rows (market_insights.sql, docs/domain-profile.md, docs/competitors.md, docs/backlinks.md).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { exportService, exportSources, storeDocument } from '@crawlfoundry/core'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { profileBodies, readGaps } from '@crawlfoundry/contracts/competitor-figures'
import { domainInsightService } from '@crawlfoundry/core/domain-insights'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { setup } from '../setup.ts'
import { date, gap, keyword, market, ranked, save } from './market-lists-fixture.ts'

const domain = 'garten.example'
const phrases = (rows: { phrase: string }[]) => rows.map((row) => row.phrase)

await test('domain views answer from complete lists and name what is missing', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other, org } = t.fixture
  const domains = domainInsightService(t.app)
  await save(
    ...([t, a, 'domainSnapshot', 40] as const),
    ranked([keyword('rosen', 5, 60), keyword('hecke', 8, 20), keyword('tulpen', 9, 12)]),
  )

  await suite.test('one list proves no movement', async () => {
    const answer = await domains.keywords(owner, a, { domain, state: 'lost' })
    assert.deepEqual([answer.unknown, answer.total, answer.earlier], ['no_earlier', 0, null])
  })
  await save(
    ...([t, a, 'domainSnapshot', 1] as const),
    ranked([
      keyword('rosen', 3, 100),
      keyword('hecke', 8, 25, { path: '/ratgeber/hecke' }),
      keyword('rasen', 12, 4),
    ]),
  )

  await suite.test('keywords are filtered, sorted and paged on the server', async () => {
    const first = await domains.keywords(owner, a, { domain, limit: 2 })
    assert.deepEqual(phrases(first.rows), ['rosen', 'hecke'])
    assert.deepEqual([first.total, first.nextCursor, first.day], [3, '2', date(1)])
    assert.deepEqual(first.stand, { day: date(1), rows: 3, total: 3, whole: true })
    const second = await domains.keywords(owner, a, { domain, limit: 2, cursor: '2' })
    assert.deepEqual([phrases(second.rows), second.nextCursor], [['rasen'], null])
    const folder = await domains.keywords(owner, a, { domain, page: '/ratgeber/' })
    assert.deepEqual(phrases(folder.rows), ['hecke'])
    const far = await domains.keywords(owner, a, { domain, position: { min: 5 }, sort: 'position' })
    assert.deepEqual(phrases(far.rows), ['hecke', 'rasen'])
    const lost = await domains.keywords(owner, a, { domain, state: 'lost' })
    assert.deepEqual([lost.unknown, phrases(lost.rows)], [null, ['tulpen']])
  })
  await suite.test('two days are compared', async () => {
    const answer = await domains.changes(owner, a, { domain, from: date(30), to: date(0) })
    assert.deepEqual(answer.counts, { new: 1, lost: 1, up: 1, down: 0 })
    assert.deepEqual(
      answer.rows.map(({ phrase, state, before, after }) => [phrase, state, before, after]),
      [
        ['rosen', 'up', 5, 3],
        ['tulpen', 'lost', 9, null],
        ['rasen', 'new', null, 12],
      ],
    )
    const early = await domains.changes(owner, a, { domain, from: date(90), to: date(0) })
    assert.deepEqual([early.unknown, early.total], ['no_earlier', 0])
  })
  await suite.test('the other views name their parts and never state 0 for unknown', async () => {
    const overview = await domains.overview(owner, a, { domain })
    assert.deepEqual(overview.parts, [{ part: 'rankings', day: date(1) }])
    assert.ok(overview.missing.includes('links') && overview.missing.includes('rivals'))
    assert.equal(overview.figures.find((figure) => figure.key === 'links')?.value ?? null, null)
    assert.deepEqual(phrases(overview.keywords), ['rosen', 'hecke', 'rasen'])
    const pages = await domains.pages(owner, a, { domain, path: '/ratgeber/' })
    assert.deepEqual(
      pages.rows.map((row) => [row.path, row.keywords, row.links]),
      [['/ratgeber/hecke', 1, null]],
    )
    const chances = await domains.opportunities(owner, a, { domain })
    assert.deepEqual(phrases(chances.rows).sort(), ['hecke', 'rasen'])
    const rankings = await domains.rankings(owner, a, { domain })
    assert.deepEqual(rankings.bands.keywords, [1, 1, 1, 0, 0])
    // Nobody stated a movement, so no page moved.
    assert.deepEqual([rankings.movements, rankings.pages], [null, []])
    assert.deepEqual((await domains.market(owner, a, { domain })).rivals, [])
    assert.deepEqual((await domains.history(owner, a, { domain })).search, [])
    const list = await domains.list(owner, a, {})
    assert.deepEqual(
      list.rows.map((row) => [row.domain, row.own, row.day, row.parts]),
      [[domain, true, date(1), ['ranked']]],
    )
  })
  await suite.test('keywords are saved by choice or by the whole filter', async () => {
    const chosen = await domains.saveKeywords(owner, a, {
      domain,
      selection: { kind: 'phrases', phrases: ['Rosen', 'rosen'] },
      list: 'Kern',
    })
    assert.deepEqual([chosen.matched, chosen.saved], [1, 1])
    const matches = await domains.saveKeywords(owner, a, {
      domain,
      selection: { kind: 'filter', filter: { position: { min: 5 } }, except: ['Rasen'] },
      tracked: true,
    })
    assert.deepEqual([matches.matched, matches.saved], [1, 1])
    const saved = await t.admin.query<{ phrase: string; tracked: boolean }>(
      'SELECT phrase,tracked FROM data.keyword WHERE workspace_id=$1 ORDER BY lower(phrase)',
      [a],
    )
    // The first spelling stays.
    assert.deepEqual(saved.rows, [
      { phrase: 'hecke', tracked: true },
      { phrase: 'Rosen', tracked: false },
    ])
    const save = { domain, selection: { kind: 'phrases' as const, phrases: ['rasen'] } }
    await assert.rejects(domains.saveKeywords(reader, a, save), { code: 'forbidden' })
  })
  await suite.test('an excerpt proves no lost keyword', async () => {
    await save(t, a, 'domainSnapshot', 0, {
      ...ranked([keyword('rosen', 2, 120)], { partial: true, total: 900 }),
    })
    const lost = await domains.keywords(owner, a, { domain, state: 'lost' })
    assert.deepEqual([lost.unknown, lost.total], ['later_partial', 0])
    const changes = await domains.changes(owner, a, { domain, from: date(1), to: date(0) })
    assert.deepEqual(changes.counts, { new: null, lost: null, up: 1, down: 0 })
  })
  await suite.test('other customers and a closed module see nothing', async () => {
    assert.equal((await domains.keywords(owner, b, { domain })).total, 0)
    await assert.rejects(domains.keywords(other, a, { domain }), { code: 'not_found' })
    await t.admin.query(
      `UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{keywords}' WHERE id=$1`,
      [org],
    )
    await assert.rejects(domains.keywords(owner, a, { domain }), { code: 'forbidden' })
  })
})

await test('a foreign hit in the newer ranking cannot prove a loss', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const domains = domainInsightService(t.app)
  await save(t, a, 'domainSnapshot', 2, ranked([keyword('rosen', 4, 20)]))
  await save(t, a, 'domainSnapshot', 1, ranked([keyword('rosen', 1, 50, { host: 'fremd.example' })]))
  const lost = await domains.keywords(owner, a, { domain, state: 'lost' })
  assert.equal(lost.unknown, 'later_partial')
  assert.deepEqual(lost.rows, [])
})

await test('exclusive checks the last page on both sides beyond ten thousand rows', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const host = 'laube.example'
  const service = competitorInsightService(t.app)
  for (const name of [domain, host]) {
    const delivery = randomUUID()
    for (let page = 1; page <= 11; page++) {
      const words =
        page === 11
          ? name === domain
            ? ['Nur hier', 'Gemeinsam']
            : ['gemeinsam', 'Dort']
          : Array.from({ length: 1000 }, (_, i) => 'beet' + (page * 1000 + i))
      const rows = words.map((term) => keyword(term, 2, 20, { host: name }))
      const id = await save(
        t,
        a,
        'domainSnapshot',
        1,
        ranked(rows, { domain: name, partial: true, total: 10002 }),
      )
      await t.admin.query(
        'UPDATE data.domain_observation SET delivery=$2,page=$3 WHERE document_id=$1',
        [id, delivery, page],
      )
    }
  }
  const query = { kind: 'exclusive' as const, rivals: [host], limit: 1 }
  const result = await service.keywordGaps(owner, a, query)
  assert.deepEqual(
    result.compared.map((row) => row.whole),
    [true, true],
  )
  assert.deepEqual(
    [result.total, result.intentCounts?.commercial, phrases(result.rows)],
    [1, 1, ['Nur hier']],
  )
  await assert.rejects(service.keywordGaps(other, a, query), { code: 'not_found' })
})

await test('gap tasks require an active Action Center in the same workspace', async () => {
  await using t = await setup()
  const { a, owner, other, reader, org } = t.fixture
  const service = competitorInsightService(t.app)
  const rival = 'eins.example'
  await save(t, a, 'domainReport', 1, gap(rival, [['rosen', 4, 90]]))
  const selection = { kind: 'phrases' as const, phrases: ['rosen'] }
  const task = { selection, action: { do: 'task' as const, rivals: [rival] } }
  await assert.rejects(service.changeKeywordGaps(other, a, task), { code: 'not_found' })
  await assert.rejects(service.changeKeywordGaps(reader, a, task), { code: 'forbidden' })
  await t.admin.query(
    `UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{agents}' WHERE id=$1`,
    [org],
  )
  assert.equal((await service.keywordGaps(owner, a, { rivals: [rival] })).total, 1)
  await assert.rejects(service.changeKeywordGaps(owner, a, task), { code: 'forbidden' })
  const check = await t.admin.query('SELECT 1 FROM data.work_package WHERE workspace_id=$1', [a])
  assert.equal(check.rowCount, 0)
})

await test('competitor views, keyword gaps and link gaps', async (suite) => {
  await using t = await setup()
  const { a, owner, reader, other } = t.fixture
  const rivals = competitorInsightService(t.app)
  const reports = async (group: 'keywords' | 'backlinks') => {
    const modules = await domainProfileService(t.app).modules(owner, a, {
      group,
      domains: [domain],
      market,
      competitionGaps: true,
    })
    return profileBodies(modules.documents, domain, market)
  }
  const links = linkInsightService(t.app)

  await suite.test('several competitors change together or not at all', async () => {
    const empty = await rivals.keywordGaps(reader, a, { kind: 'exclusive' })
    assert.deepEqual([empty.unavailable, empty.intentCounts], ['no_rivals', null])
    for (const kind of ['missing', 'shared', 'weaker', 'stronger', 'exclusive'] as const) {
      const result = await rivals.keywordGaps(reader, a, { kind, rivals: ['absent.example'] })
      assert.deepEqual(
        [result.unavailable, result.intentCounts, result.rows],
        ['missing_list', null, []],
      )
    }
    const names = ['eins.example', 'zwei.example']
    const { entries } = await rivals.change(owner, a, { domains: names, state: 'confirmed' })
    assert.deepEqual(
      entries.map((entry) => entry.host),
      names,
    )
    await assert.rejects(
      rivals.change(owner, a, { domains: ['drei.example', domain], state: 'confirmed' }),
      { code: 'invalid_request' },
    )
    const saved = await t.admin.query('SELECT host FROM data.competitor WHERE workspace_id=$1', [a])
    assert.equal(saved.rows.length, 2)
    await assert.rejects(rivals.change(reader, a, { domains: names, state: 'hidden' }), {
      code: 'forbidden',
    })
  })
  await save(
    ...([t, a, 'domainReport', 2] as const),
    gap('eins.example', [
      ['hortensie schneiden', 4, 900],
      ['dahlie pflanzen', 9, 500],
      ['rosen', 8, 400],
    ]),
  )
  await save(t, a, 'domainReport', 2, gap('zwei.example', [['hortensie schneiden', 2, 900]]))
  await save(t, a, 'domainSnapshot', 1, ranked([keyword('rosen', 6, 30), keyword('hecke', 2, 90)]))
  await save(t, a, 'domainSnapshot', 1, {
    ...ranked([
      keyword('rosen', 3, 50, { host: 'eins.example' }),
      keyword('hecke', 7, 10, { host: 'eins.example' }),
    ]),
    domain: 'eins.example',
  })

  await suite.test('gap files require a comparison even when filters leave no rows', async () => {
    const files = exportService(t.app, exportSources(t.app))
    const create = (filter: Record<string, unknown>) =>
      files.create(owner, a, { kind: 'competitors.keyword_gaps', format: 'json', filter })
    const weaker = await create({ kind: 'weaker' })
    assert.equal(weaker.rows, 1)
    assert.deepEqual(weaker.missingLists, ['zwei.example'])
    const empty = await create({ rivals: ['eins.example', 'absent.example'], search: 'zzzz' })
    assert.equal(empty.rows, 0)
    assert.deepEqual(empty.missingLists, ['absent.example'])
    const conflict = { code: 'conflict', details: { reason: 'missing_list' } }
    await assert.rejects(create({ kind: 'shared', rivals: ['zwei.example'] }), conflict)
    await assert.rejects(create({ kind: 'exclusive' }), conflict)
  })

  await suite.test('gaps name the lists behind them and those nobody fetched', async () => {
    const saved = readGaps(await reports('keywords'), 'gap').get('eins.example')!
    assert.deepEqual(phrases(saved.report.rows), ['hortensie schneiden', 'dahlie pflanzen'])
    const gaps = await rivals.keywordGaps(owner, a, {})
    assert.deepEqual(
      gaps.rows.map((row) => [row.phrase, row.rivals.length, row.volume, row.volumeDay, row.own]),
      [
        ['hortensie schneiden', 2, 900, date(2), null],
        ['dahlie pflanzen', 1, 500, date(2), null],
      ],
    )
    assert.deepEqual(gaps.missing, [])
    assert.equal(gaps.intentCounts?.unknown, 2)
    const unavailable = await rivals.keywordGaps(owner, a, { kind: 'exclusive' })
    assert.equal(unavailable.unavailable, 'missing_list')
    assert.deepEqual(unavailable.missing, ['zwei.example'])
    assert.equal(unavailable.intentCounts, null)
    assert.deepEqual(unavailable.rows, [])
    const weaker = await rivals.keywordGaps(owner, a, { kind: 'weaker' })
    assert.deepEqual(phrases(weaker.rows), ['rosen'])
    // The volume of a shared keyword comes from the own list.
    assert.equal(weaker.rows[0]?.volumeDay, date(1))
    assert.deepEqual(weaker.missing, ['zwei.example'])
    assert.deepEqual([weaker.unavailable, weaker.intentCounts], ['missing_list', null])
    assert.deepEqual(phrases((await rivals.keywordGaps(owner, a, { kind: 'stronger' })).rows), ['hecke'])
    const market = await rivals.market(owner, a, {})
    assert.deepEqual(
      market.rows.map((row) => [row.domain, row.own, row.traffic]),
      [
        [domain, true, null],
        ['eins.example', false, null],
        ['zwei.example', false, null],
      ],
    )
    assert.deepEqual((await rivals.history(owner, a, {})).months, [])
  })
  await suite.test('exclusive needs every rival list and counts all matches before paging', async () => {
    const host = 'drei.example'
    const filter = { kind: 'exclusive' as const, rivals: [host], minRivals: 2 }
    const rows = [keyword('nelke', 5, 10, { host })]
    await save(t, a, 'domainSnapshot', 2, ranked(rows, { domain: host, partial: true, total: 10 }))
    const partial = await rivals.keywordGaps(reader, a, filter)
    assert.equal(partial.unavailable, 'partial_list')
    assert.equal(partial.intentCounts, null)
    assert.deepEqual(partial.rows, [])
    assert.equal(partial.compared.find((row) => row.domain === host)?.whole, false)
    const selection = { kind: 'filter' as const, filter }
    const change = { selection, action: { do: 'hide' as const } }
    assert.equal((await rivals.changeKeywordGaps(owner, a, change)).changed, 0)
    await assert.rejects(rivals.changeKeywordGaps(reader, a, change), { code: 'forbidden' })

    await save(t, a, 'domainSnapshot', 1, ranked(rows, { domain: host }))
    const query = { ...filter, sort: 'rivals' as const, limit: 1 }
    const first = await rivals.keywordGaps(reader, a, query)
    assert.equal(first.unavailable, null)
    assert.deepEqual([first.total, first.nextCursor, first.intentCounts?.commercial], [2, '1', 2])
    assert.deepEqual(first.rows[0]?.rivals, [])
    const next = await rivals.keywordGaps(reader, a, { ...query, cursor: first.nextCursor! })
    assert.deepEqual([phrases(first.rows), phrases(next.rows)], [['hecke'], ['rosen']])
    assert.deepEqual(next.intentCounts, first.intentCounts)
    assert.equal(next.nextCursor, null)
    const byPosition = await rivals.keywordGaps(reader, a, {
      ...filter,
      sort: 'position',
      direction: 'desc',
    })
    assert.deepEqual(phrases(byPosition.rows), ['rosen', 'hecke'])
    const both = await rivals.keywordGaps(reader, a, { ...filter, rivals: [host, 'eins.example'] })
    assert.deepEqual([both.total, both.intentCounts?.commercial], [0, 0])
  })
  await suite.test('hidden gaps stay out until somebody shows them again', async () => {
    const selection = { kind: 'phrases' as const, phrases: ['Dahlie pflanzen'] }
    const hide = () => rivals.changeKeywordGaps(owner, a, { selection, action: { do: 'hide' } })
    assert.deepEqual([(await hide()).changed, (await hide()).known], [1, 1])
    const filtered = readGaps(await reports('keywords'), 'gap').get('eins.example')!
    assert.deepEqual(phrases(filtered.report.rows), ['hortensie schneiden'])
    assert.deepEqual(phrases((await rivals.keywordGaps(owner, a, {})).rows), ['hortensie schneiden'])
    assert.deepEqual(phrases((await rivals.keywordGaps(owner, a, { hidden: true })).rows), [
      'dahlie pflanzen',
    ])
    await assert.rejects(rivals.changeKeywordGaps(reader, a, { selection, action: { do: 'show' } }), {
      code: 'forbidden',
    })
    await rivals.changeKeywordGaps(owner, a, { selection, action: { do: 'show' } })
    assert.equal((await rivals.keywordGaps(owner, a, {})).total, 2)
  })
  await suite.test('a gap becomes one task and a keyword', async () => {
    // Only keywords that fit what the website offers become a task.
    await storeDocument(t.app, owner, a, {
      ...{ id: DocumentId.parse(randomUUID()), version: null, title: 'Profil', maximumCents: 0 },
      body: {
        ...{ kind: 'profile', brand: 'Garten Beispiel', audience: 'Gärtner', tone: null, words: [] },
        offer:
          'Wir zeigen dir, wie du Dahlien und Hortensien pflegst. Dahlie pflanzen, Hortensie schneiden.',
      },
    })
    const all = { kind: 'filter' as const, filter: {} }
    const task = () => rivals.changeKeywordGaps(owner, a, { selection: all, action: { do: 'task' } })
    const { matched, changed, known } = await task()
    assert.deepEqual([matched, changed, known], [2, 2, 0])
    assert.deepEqual([(await task()).changed, (await task()).known], [0, 2])
    const evidence = await t.admin.query<{ rival: string; keyword: string }>(
      `SELECT snapshot->>'rival' AS rival,snapshot->>'keyword' AS keyword FROM data.data_evidence
       WHERE workspace_id=$1 AND source='gap' ORDER BY keyword`,
      [a],
    )
    assert.deepEqual(evidence.rows, [
      { rival: 'eins.example', keyword: 'dahlie pflanzen' },
      { rival: 'zwei.example', keyword: 'hortensie schneiden' },
    ])
    const saved = await rivals.changeKeywordGaps(owner, a, { selection: all, action: { do: 'save' } })
    assert.equal(saved.changed, 2)
  })
  await suite.test('link gaps carry the marks of the link profile', async () => {
    const rows = [
      { domain: 'zeitung.example', links: 4, rank: 420, spam: 3 },
      { domain: 'spam.example', links: 90, rank: 10 },
    ]
    await save(t, a, 'linkReport', 3, {
      delivery: 'purchase',
      report: { type: 'linkGap', rival: 'eins.example', rows },
    })
    const marked = await links.mark(owner, a, {
      ...{ domains: ['Zeitung.example'], flag: 'important', note: 'Anfragen' },
    })
    assert.equal(marked.changed, 1)
    await links.mark(owner, a, { domains: ['spam.example'], flag: 'ignored' })
    const saved = readGaps(await reports('backlinks'), 'linkGap').get('eins.example')!
    assert.deepEqual(
      saved.report.rows.map((r) => r.domain),
      ['zeitung.example'],
    )
    const gaps = await rivals.linkGaps(owner, a, {})
    assert.deepEqual(
      gaps.rows.map((row) => [row.domain, row.authority, row.spam, row.flag, row.note]),
      [['zeitung.example', 42, 3, 'important', 'Anfragen']],
    )
    assert.deepEqual(gaps.missing, ['zwei.example'])
    const ignored = await rivals.linkGaps(owner, a, { flag: 'ignored' })
    assert.deepEqual(
      ignored.rows.map((row) => [row.domain, row.spam]),
      [['spam.example', null]],
    )
    // A note alone keeps the mark, taking away both removes it.
    await links.mark(owner, a, { domains: ['zeitung.example'], flag: null })
    assert.equal((await links.marks(owner, a, {})).total, 2)
    await links.mark(owner, a, { domains: ['zeitung.example'], note: null })
    assert.deepEqual(
      (await links.marks(owner, a, {})).rows.map((row) => row.domain),
      ['spam.example'],
    )
    await assert.rejects(links.mark(reader, a, { domains: ['x.example'], flag: 'ignored' }), {
      code: 'forbidden',
    })
    await assert.rejects(links.marks(other, a, {}), { code: 'not_found' })
  })
})

await test('backlink answers, changes of a period and Search Console imports', async (suite) => {
  await using t = await setup()
  const { a, owner, editor, other } = t.fixture
  const links = linkInsightService(t.app)
  const referrers = (names: [domain: string, rank: number][], extra: object = {}) => ({
    ...{ delivery: 'purchase', total: names.length },
    report: {
      type: 'referrers',
      rows: names.map(([name, rank]) => ({ domain: name, links: 2, rank, first: date(60) })),
    },
    ...extra,
  })
  await save(
    t,
    a,
    'linkReport',
    40,
    referrers([
      ['alt.example', 300],
      ['bleibt.example', 500],
    ]),
  )
  await save(
    t,
    a,
    'linkReport',
    1,
    referrers([
      ['bleibt.example', 500],
      ['neu.example', 200],
    ]),
  )

  await suite.test('gained and lost domains of a period', async () => {
    const period = { from: date(30), to: date(0) }
    const answer = await links.changes(owner, a, period)
    assert.deepEqual([answer.unknown, answer.counts], [null, { new: 1, lost: 1 }])
    assert.deepEqual(
      answer.rows.map((row) => [row.state, row.domain, row.authority]),
      [
        ['lost', 'alt.example', 30],
        ['new', 'neu.example', 20],
      ],
    )
    const none = await links.changes(owner, a, { ...period, of: 'links' })
    assert.deepEqual([none.unknown, none.counts, none.total], ['no_earlier', null, 0])
    await assert.rejects(links.changes(other, a, period), { code: 'not_found' })
  })
  await suite.test('the overview is short', async () => {
    const overview = await links.overview(owner, a, {})
    assert.equal(overview.domain, domain)
    assert.ok(!('map' in overview))
    assert.deepEqual(
      overview.strongest.map((row) => row.domain),
      ['bleibt.example', 'neu.example'],
    )
  })
  await suite.test('pages without links say what is missing', async () => {
    const answer = await links.unlinkedPages(owner, a, {})
    assert.deepEqual([answer.missing, answer.total], [['searchConsole', 'links'], 0])
  })
  await suite.test('imports are listed, and only managers remove one', async () => {
    await t.admin.query(
      `INSERT INTO data.search_link_import(workspace_id,day,body,domains,created_at,created_by)
       VALUES($1,$2,'{"sites":[],"links":[{}],"pages":[]}',3,$3,$4)`,
      [a, date(5), Date.now(), owner.subject],
    )
    const { imports, canManage } = await links.imports(owner, a)
    assert.equal(canManage, true)
    assert.deepEqual(
      imports.map((row) => [row.day, row.domains, row.links, row.pages]),
      [[date(5), 3, 1, 0]],
    )
    await assert.rejects(links.removeImport(editor, a, { day: date(5) }), { code: 'forbidden' })
    await links.removeImport(owner, a, { day: date(5) })
    assert.deepEqual((await links.imports(owner, a)).imports, [])
    await assert.rejects(links.removeImport(owner, a, { day: date(6) }), { code: 'not_found' })
  })
})
