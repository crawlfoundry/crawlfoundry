// What may have caused a loss: every reason comes from stored measurements, website checks and
// Search Console rows, and every missing source is named instead of being read as good news.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { rankingService } from '@crawlfoundry/core/rankings'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import type { KeywordId, Results, SerpType } from '@crawlfoundry/contracts/keywords'
import {
  counterTexts,
  diagnosisTexts,
  DiagnosisCounter,
  DiagnosisGap,
  DiagnosisSignal,
  assessment,
} from '@crawlfoundry/contracts/rankings'
import { check, searchReport, searchRows } from '../ranking-losses-fixture.ts'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { buy, date, linking } from './market-lists-fixture.ts'
import { at, iso, keywords, page, today } from './rankings-fixture.ts'

const code = (code: string) => ({ code })
// Own pages by place, everything else belongs to others. first: the host on place 1.
function serp(own: Record<number, string>, first: string, types?: SerpType[]): Results {
  const results = Array.from({ length: 50 }, (_, i) => ({
    absolute: i + 1,
    organic: i + 1,
    url: own[i + 1] ?? (i ? `https://www.rival${i + 1}.example/` : `https://${first}/`),
    title: null,
  }))
  return { depth: 50, results, ...(types && { types }) }
}

await test('reasons for a loss come from stored data only', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const service = rankingService(t.app)
  const add = async (phrases: string[]) =>
    (await importKeywords(t.app, owner, a, keywords(phrases.map((phrase) => ({ phrase, topic: null })))))
      .ids
  const [rosen, hecke, teich, kompost, laub] = (await add([
    ...['Rosen schneiden', 'Rosen düngen', 'Teich anlegen', 'Kompost', 'Laub'],
  ])) as [KeywordId, KeywordId, KeywordId, KeywordId, KeywordId]
  const measure = (id: KeywordId, day: number, value: Results) =>
    addReading(t.app, owner, a, {
      id,
      reading: { kind: 'serp', source: 'manual', costCents: 0, observedAt: at(day), value },
    })
  const change = today - 20
  await service.addCompetitor(owner, a, { domain: 'fest.example' })
  // Rosen loses its page and falls behind a fixed competitor. The second keyword of the page falls too.
  await measure(rosen, change - 3, serp({ 3: page('rosen') }, 'alt.example', ['images']))
  await measure(
    rosen,
    change,
    serp({ 14: page('rosen-neu'), 20: page('rosen') }, 'fest.example', ['images', 'ai_overview']),
  )
  await measure(hecke, change - 3, serp({ 5: page('rosen') }, 'alt.example'))
  await measure(hecke, change + 2, serp({}, 'fest.example'))
  // Teich stays, Kompost has one measurement, Laub none.
  await measure(teich, change - 3, serp({ 4: page('teich') }, 'alt.example'))
  await measure(teich, change + 1, serp({ 4: page('teich') }, 'alt.example'))
  await measure(kompost, today - 2, serp({ 8: page('kompost') }, 'alt.example'))
  const causes = (answer: { signals: DiagnosisSignal[] }) =>
    answer.signals.map((s) => [s.cause, s.strength])

  await suite.test(
    'without website checks and Search Console the measurements still answer',
    async () => {
      const found = await service.diagnosis(reader, a, { keywordId: rosen })
      assert.deepEqual(
        [found.changeDate, found.detected, found.compared, found.lost, found.search],
        [iso(change), true, 1, 1, null],
      )
      assert.deepEqual(found.keywords, [
        {
          ...{ id: rosen, phrase: 'Rosen schneiden' },
          before: { day: iso(change - 3), position: 3, depth: 50, url: page('rosen') },
          after: { day: iso(change), position: 14, depth: 50, url: page('rosen-neu') },
        },
      ])
      assert.deepEqual(causes(found), [
        ['pageChanged', 'strong'],
        ['severalPages', 'medium'],
        ['rivalsPassed', 'medium'],
        ['newElements', 'weak'],
      ])
      assert.deepEqual(await service.diagnosis(reader, a, { phrase: ' ROSEN  schneiden' }), found)
      const rivals = found.signals.find((s) => s.cause === 'rivalsPassed')
      assert.deepEqual(rivals?.items[0], {
        ...{ host: 'fest.example', fixed: true },
        ...{ keywords: 1, before: null, after: 1 },
      })
      // Rival4 stood on place 4 before and after. The own website fell behind it, it passed nobody.
      assert.deepEqual(
        rivals?.items.map(({ host, before, after }) => [host, before, after]),
        [
          ['fest.example', null, 1],
          ['rival3.example', null, 3],
        ],
      )
      assert.deepEqual(
        found.signals.find((s) => s.cause === 'newElements'),
        { cause: 'newElements', strength: 'weak', items: [{ type: 'ai_overview', keywords: 1 }] },
      )
      assert.deepEqual(found.gaps, [
        ...['noCheckBefore', 'noCheckAfter', 'searchNotConnected', 'noLinkLists'],
      ])
      assert.equal(found.next, 'pageChanged')
      // The same loss on one time axis: known only on the days of the two measurements.
      const { course } = found
      assert.deepEqual(course?.fall, {
        ...{ from: iso(change - 3), to: iso(change), before: 3, after: 14, depth: 50 },
      })
      assert.deepEqual(
        course.points.map(({ day, position }) => [day, position]),
        [
          [iso(change - 3), 3],
          [iso(change), 14],
        ],
      )
      assert.deepEqual(
        course.rivals.map(({ host, fixed, passed, before, after }) => [
          host,
          fixed,
          passed,
          before,
          after,
        ]),
        [
          ['fest.example', true, true, null, 1],
          ['rival3.example', false, true, null, 3],
          ['rival2.example', false, false, 2, 2],
        ],
      )
      assert.deepEqual(course.elements, {
        ...{ from: iso(change - 3), to: iso(change), always: ['images'] },
        changes: [{ type: 'ai_overview', shown: true, after: iso(change - 3), since: iso(change) }],
      })
      // Nobody checked the page, searched or compared: that is empty and never a zero.
      assert.deepEqual([course.titles, course.words, course.search], [[], [], []])
      assert.deepEqual([found.estimate, found.ahead], [null, null])
      assert.equal(
        assessment(found, 'de'),
        'Seit dem Tag rankt eine andere Seite der Website. Das ist der stärkste von 4 Hinweisen, bewiesen ist keiner.',
      )
    },
  )

  await suite.test(
    'a report answers without the rows, and no row is no missing connection',
    async () => {
      const source = await searchReport(t, change - 1, [
        { dimension: 'query', key: 'rosen schneiden', impressions: [400, 390], clicks: [40, 12] },
        { dimension: 'page', key: page('rosen'), impressions: [500, 480], clicks: [50, 20] },
      ])
      const search = async (id: KeywordId, more = {}) => {
        const { search, gaps } = await service.diagnosis(owner, a, { keywordId: id, ...more })
        return [search?.clicks ?? null, gaps.filter((gap) => /search/i.test(gap))]
      }
      assert.deepEqual(await search(rosen), [{ before: 40, after: 12 }, []])
      const { search: whole } = await service.diagnosis(owner, a, { url: page('rosen') })
      assert.deepEqual(whole?.impressions, { before: 500, after: 480 })
      // Connected and stored for these days, only this query has no row.
      assert.deepEqual(await search(hecke), [null, ['noSearchRow']])
      // The report does not reach back to this day.
      assert.deepEqual(await search(rosen, { changeDate: iso(change - 60) }), [null, ['noSearchData']])
      await t.admin.query('DELETE FROM data.measurement_source WHERE id=$1', [source])
      assert.deepEqual(await search(rosen), [null, ['searchNotConnected']])
    },
  )

  await suite.test(
    'a page asks for all its keywords and compares the checks around the day',
    async () => {
      const facts = { title: 'Rosen richtig schneiden', noindex: false, content: { words: 900 } }
      await check(t, change - 10, [
        { path: '/rosen', facts, incoming: 12, issues: ['description_missing'] },
      ])
      await check(t, change + 4, [
        {
          ...{ path: '/rosen', incoming: 4, issues: ['description_missing', 'title_missing'] },
          facts: { title: null, noindex: true, content: { words: 300 } },
        },
      ])
      await searchRows(t, change - 1, [
        { dimension: 'page', key: page('rosen'), impressions: [400, 40] },
        { dimension: 'query', key: 'rosen schneiden', impressions: [400, 390] },
      ])
      const found = await service.diagnosis(owner, a, { url: page('rosen'), changeDate: iso(change) })
      assert.deepEqual([found.detected, found.compared, found.lost], [false, 2, 2])
      assert.deepEqual(
        found.keywords.map((k) => [k.phrase, k.after?.position]),
        [
          ['Rosen düngen', null],
          ['Rosen schneiden', 14],
        ],
      )
      const seen = new Map(found.signals.map((s) => [s.cause, s]))
      assert.equal(found.signals[0]?.cause, 'notIndexable')
      assert.deepEqual([...seen.keys()].sort(), [
        ...['fewerLinks', 'lessDemand', 'lessText', 'newElements', 'newFindings', 'notIndexable'],
        ...['pageChanged', 'rivalsPassed', 'severalPages', 'titleChanged'],
      ])
      const at_ = { url: page('rosen'), checkedAt: at(change + 4) }
      assert.deepEqual(seen.get('lessText'), {
        ...{ cause: 'lessText', strength: 'medium', ...at_, before: 900, after: 300 },
      })
      assert.deepEqual(seen.get('newFindings'), {
        ...{ cause: 'newFindings', strength: 'medium', ...at_, rules: ['title_missing'] },
      })
      assert.deepEqual(seen.get('lessDemand'), {
        ...{ cause: 'lessDemand', strength: 'medium', before: 400, after: 40 },
        ...{ from: iso(change - 1), to: iso(change + 26) },
        ...{ previousFrom: iso(change - 29), previousTo: iso(change - 2) },
      })
      // One of the two keywords has no stored elements.
      assert.deepEqual(found.gaps, ['noElements', 'noLinkLists'])
      assert.equal(found.next, 'notIndexable')
      // The keyword itself was searched as often as before.
      const keyword = await service.diagnosis(owner, a, { keywordId: rosen })
      assert.equal(keyword.search?.impressions.after, 390)
      assert.ok(!keyword.signals.some((s) => s.cause === 'lessDemand'))
      // What was looked at without a finding speaks against a cause and names its period.
      assert.deepEqual(keyword.against, [
        {
          ...{ fact: 'demandSame', before: 400, after: 390 },
          ...{ from: iso(change - 1), to: iso(change + 26) },
          ...{ previousFrom: iso(change - 29), previousTo: iso(change - 2) },
        },
      ])
      assert.deepEqual(found.against, [])
      // The checks and the two periods of Search Console on the time axis. Several keywords have none.
      assert.equal(found.course, null)
      const { titles, words, search } = keyword.course!
      assert.deepEqual(titles, [
        { value: 'Rosen richtig schneiden', from: iso(change - 10), to: iso(change - 10) },
        { value: null, from: iso(change + 4), to: iso(change + 4) },
      ])
      assert.deepEqual(
        words.map(({ value }) => value),
        [900, 300],
      )
      assert.deepEqual(search[1], {
        ...{ from: iso(change - 1), to: iso(change + 26), clicks: 1, impressions: 390 },
      })
    },
  )

  await suite.test('a page that is gone or fails is named first', async () => {
    const last = await check(t, change + 1, [{ path: '/rosen', status: 503 }])
    const failed = await service.diagnosis(owner, a, { keywordId: rosen })
    assert.deepEqual(failed.signals[0], {
      ...{ cause: 'pageFailed', strength: 'strong', url: page('rosen') },
      ...{ checkedAt: at(change + 1), status: 503 },
    })
    await t.admin.query('ALTER TABLE data.audit_page DISABLE TRIGGER USER')
    await t.admin.query('DELETE FROM data.audit_page WHERE audit_id=$1', [last])
    await t.admin.query('ALTER TABLE data.audit_page ENABLE TRIGGER USER')
    const missing = await service.diagnosis(owner, a, { keywordId: rosen })
    assert.ok(missing.signals.some((s) => s.cause === 'pageMissing'))
    // A check that did not see everything proves nothing about a missing page.
    await t.admin.query('ALTER TABLE data.audit DISABLE TRIGGER USER')
    await t.admin.query(`UPDATE data.audit SET coverage='partial' WHERE id=$1`, [last])
    await t.admin.query('ALTER TABLE data.audit ENABLE TRIGGER USER')
    const partial = await service.diagnosis(owner, a, { keywordId: rosen })
    assert.ok(partial.signals.some((s) => s.cause === 'notIndexable'))
  })

  await suite.test('no loss and missing measurements are answers of their own', async () => {
    const stable = await service.diagnosis(owner, a, { keywordId: teich })
    assert.deepEqual(
      [stable.changeDate, stable.signals, stable.gaps, stable.next],
      [null, [], ['noLoss'], 'noLoss'],
    )
    const given = await service.diagnosis(owner, a, { keywordId: teich, changeDate: iso(change) })
    assert.deepEqual([given.compared, given.lost, given.next], [1, 0, 'noLoss'])
    const first = await service.diagnosis(owner, a, { keywordId: kompost, changeDate: iso(today - 2) })
    assert.equal(first.next, 'noMeasurementBefore')
    const never = await service.diagnosis(owner, a, { keywordId: laub, changeDate: iso(change) })
    assert.deepEqual(never.gaps.slice(0, 2), ['noMeasurementBefore', 'noMeasurementAfter'])
    const unknown = await service.diagnosis(owner, a, { url: page('nichts') })
    assert.deepEqual([unknown.compared, unknown.next], [0, 'noMeasurementBefore'])
  })

  await suite.test('a page that did not change and still ranks speaks against the page', async () => {
    const facts = { title: 'Teich', content: { words: 700 } }
    await check(t, change + 8, [{ path: '/teich', facts, incoming: 5 }])
    await check(t, change + 12, [{ path: '/teich', facts, incoming: 5 }])
    const [koi] = (await add(['Koi im Teich'])) as [KeywordId]
    await measure(koi, change + 7, serp({ 4: page('teich') }, 'alt.example'))
    await measure(koi, today - 1, serp({ 9: page('teich') }, 'alt.example'))
    const found = await service.diagnosis(owner, a, { keywordId: koi, changeDate: iso(change + 10) })
    assert.deepEqual(found.against.slice(0, 2), [
      {
        ...{ fact: 'pageSame', url: page('teich') },
        ...{ checkedBefore: at(change + 8), checkedAt: at(change + 12) },
      },
      { fact: 'rankingPageSame', keywords: 1 },
    ])
    // The list itself shows another website in the old place, and only that one.
    assert.deepEqual(
      found.signals.map((signal) => [
        signal.cause,
        signal.cause === 'rivalsPassed' && signal.items.map(({ host }) => host),
      ]),
      [['rivalsPassed', ['rival4.example']]],
    )
  })

  await suite.test('the list of losses names the strongest reason of its diagnosis', async () => {
    const period = { from: iso(today - 27), to: iso(today) }
    const list = await service.losses(reader, a, { period, baseline: 'start' })
    assert.equal(list.total, 0)
    const ask = { period, baseline: 'previous' as const }
    const all = await service.losses(reader, a, ask)
    assert.deepEqual(
      all.items.map(({ phrase, loss, position, twin }) => [phrase, loss, position, twin]),
      [
        ['Rosen düngen', 46, null, false],
        ['Rosen schneiden', 11, 14, false],
        ['Koi im Teich', 5, 9, false],
      ],
    )
    assert.deepEqual([all.kinds, all.compared], [{ all: 3, top10: 2, gone: 1, drop: 2 }, 4])
    // The same comparison as the keyword table.
    const movers = await service.movers(reader, a, { period, filter: {} })
    assert.equal(movers.sinceLast.down + movers.sinceLast.lost, 3)
    for (const item of all.items) {
      const { diagnosis, row } = await service.lossDetail(reader, a, { ...ask, phrase: item.phrase })
      assert.deepEqual([row.id, item.cause], [item.id, diagnosis.signals[0]?.cause ?? null], item.phrase)
      assert.equal(diagnosis.course?.fall?.after ?? null, item.position)
    }
    const only = async (choice: object) =>
      (await service.losses(reader, a, { ...ask, ...choice })).items.map(({ phrase }) => phrase)
    assert.deepEqual(await only({ kind: 'gone' }), ['Rosen düngen'])
    assert.deepEqual(await only({ sort: 'phrase', desc: false, pageSize: 1, page: 2 }), ['Rosen düngen'])
    assert.deepEqual(await only({ filter: { search: 'teich' } }), ['Koi im Teich'])
    // A keyword without a loss answers why there is none.
    const gap = async (phrase: string) =>
      (await service.lossDetail(reader, a, { ...ask, phrase })).diagnosis.gaps[0]
    assert.deepEqual(
      [await gap('Teich anlegen'), await gap('Kompost'), await gap('Laub')],
      ['noLoss', 'noMeasurementBefore', 'noMeasurementAfter'],
    )
    // The same words at another place need the place to be named.
    const place = { market: 'DE' as const, language: 'de' as const, location: 'Berlin' }
    const { ids } = await importKeywords(t.app, owner, a, {
      ...keywords([{ phrase: 'Rosen schneiden', topic: null }]),
      ...place,
    })
    const named = async (more: object) => {
      const found = await service.lossDetail(reader, a, { ...ask, phrase: 'Rosen schneiden', ...more })
      return [found.row.id, found.row.location, found.twin]
    }
    assert.deepEqual(await named({}), [rosen, null, true])
    assert.deepEqual(await named({ place }), [ids[0], 'Berlin', true])
    assert.deepEqual(await named({ place: { ...place, location: null } }), [rosen, null, true])
    await assert.rejects(named({ place: { ...place, location: 'Köln' } }), code('not_found'))
    const given = service.lossDetail(reader, a, { ...ask, phrase: 'Gibt es nicht' })
    await assert.rejects(given, code('not_found'))
    await assert.rejects(service.losses(other, a, ask), code('not_found'))
    await assert.rejects(
      service.lossDetail(owner, b, { ...ask, phrase: 'Rosen schneiden' }),
      code('not_found'),
    )
  })

  await suite.test(
    'links to the page that are gone are a reason, an unknown state is a gap',
    async () => {
      const link = (from: string, to: string, domainRank: number, lost: string | null = null) => ({
        ...{ from: `https://${from}/tipps`, to: page(to), anchor: 'Rosen', follow: true },
        ...{ first: date(300), lost, domainRank },
      })
      const list = (ago: number, links: object[], rest: object = {}) =>
        buy(t, a, 'marketLinks', ago, { delivery: 'purchase', total: links.length, links, ...rest })
      const ask = () => service.diagnosis(owner, a, { keywordId: rosen })
      const lost = async () => (await ask()).signals.find((s) => s.cause === 'linksLost')
      const strong = link('magazin.example', 'rosen', 640)
      const [weak, other] = [link('blog.example', 'rosen', 90), link('verein.example', 'teich', 700)]
      await list(24, [weak, strong, other])
      assert.ok((await ask()).gaps.includes('noLinkLists'))
      // A complete list of linking domains without the host proves it as well.
      const domain = (name: string) => ({ domain: name, links: 2, rank: 300, first: date(300) })
      await buy(t, a, 'linkReport', 9, linking([domain('blog.example')]))
      assert.deepEqual(await lost(), {
        ...{ cause: 'linksLost', strength: 'weak', url: page('rosen') },
        ...{ before: date(24), after: date(9), domains: 1 },
        items: [{ domain: 'magazin.example', authority: 64 }],
      })
      // The first list after the loss decides. Here it names the link itself as gone.
      await list(12, [weak, { ...strong, lost: date(15) }], { partial: true, total: 900 })
      assert.partialDeepStrictEqual(await lost(), { after: date(12), domains: 1 })
      const known = await ask()
      assert.ok(!known.gaps.includes('noLinkLists'))
      // The tab in the app and a program tell the same, a program only with the right to read links.
      const { diagnosis } = await service.lossDetail(owner, a, {
        ...{ period: { from: iso(today - 27), to: iso(today) }, baseline: 'previous' },
        ...{ phrase: 'Rosen schneiden', place: { market: 'DE', language: 'de', location: null } },
      })
      assert.ok(diagnosis.signals.some((s) => s.cause === 'linksLost'))
      await using server = await agentServer(t)
      type Told = { reasons: { cause: string; evidence: string }[]; gaps: { gap: string }[] }
      const told = async (rights?: ConnectionRights) => {
        const mcp = await server.connect('mcp', rights && { rights })
        const ask = { site: a, view: 'diagnosis', keywordId: rosen }
        return (await server.call(mcp, 'rankings_keywords', ask)).body.data as Told
      }
      const { reasons } = await told()
      assert.match(
        reasons.find((r) => r.cause === 'linksLost')?.evidence ?? '',
        /no longer link to .*rosen: magazin\.example \(authority 64\)\. The links still stood on/,
      )
      const closed = await told({ rankings: ['read'] })
      assert.ok(!closed.reasons.some((r) => r.cause === 'linksLost'))
      assert.ok(closed.gaps.some(({ gap }) => gap === 'linksClosed'))
      // Two complete lists with the same links speak against it.
      await list(18, [weak, strong])
      const same = await ask()
      assert.ok(!same.signals.some((s) => s.cause === 'linksLost'))
      assert.deepEqual(same.against.at(-1), {
        ...{ fact: 'linksSame', url: page('rosen'), before: date(24), after: date(18) },
      })
    },
  )

  await suite.test('only the own website, and Search Console only while it is open', async () => {
    const ask = { keywordId: rosen }
    await assert.rejects(service.diagnosis(owner, b, ask), code('not_found'))
    await assert.rejects(service.diagnosis(other, a, ask), code('not_found'))
    assert.throws(() => service.diagnosis(owner, a, { url: page('rosen'), ...ask }))
    await assert.rejects(
      service.diagnosis(owner, a, { ...ask, changeDate: iso(today + 1) }),
      code('invalid_request'),
    )
    const foreign = await service.diagnosis(owner, b, { url: page('rosen') })
    assert.deepEqual([foreign.keywords, foreign.search], [[], null])
    await t.admin.query(
      `UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{googleSearch}' WHERE id=$1`,
      [t.fixture.org],
    )
    const closed = await service.diagnosis(owner, a, ask)
    assert.deepEqual([closed.search, closed.gaps.includes('searchClosed')], [null, true])
  })

  await suite.test(
    'estimated visits follow the two displayed ranks after a partial recovery',
    async () => {
      const [id] = await add(['Balkon bepflanzen'])
      assert.ok(id)
      await addReading(t.app, owner, a, {
        id,
        reading: {
          kind: 'metrics',
          source: 'manual',
          costCents: 0,
          observedAt: at(today - 32),
          value: {
            volume: 1000,
            difficulty: null,
            competition: null,
            cpc: null,
            intent: null,
            trend: [],
          },
        },
      })
      await measure(id, today - 30, serp({ 3: page('balkon') }, 'alt.example'))
      await measure(id, today - 12, serp({ 15: page('balkon') }, 'alt.example'))
      await measure(id, today - 3, serp({ 6: page('balkon') }, 'alt.example'))
      const { row, diagnosis } = await service.lossDetail(owner, a, {
        phrase: 'Balkon bepflanzen',
        baseline: 'start',
        period: { from: iso(today - 27), to: iso(today) },
      })
      assert.deepEqual([row.baseline?.position, row.position], [3, 6])
      assert.ok(diagnosis.estimate)
      assert.equal(diagnosis.estimate.after, row.traffic)
    },
  )

  await suite.test('every reason and gap has words in both languages, none claims a proof', () => {
    const names = [...DiagnosisSignal.options.map((o) => o.shape.cause.value), ...DiagnosisGap.options]
    assert.deepEqual(Object.keys(diagnosisTexts).sort(), [...names].sort())
    assert.deepEqual(
      Object.keys(counterTexts).sort(),
      DiagnosisCounter.options.map((o) => o.shape.fact.value).sort(),
    )
    for (const name of names)
      for (const { reason, step } of Object.values(diagnosisTexts[name])) {
        assert.ok(reason && step && !/;/.test(reason + step), name)
        assert.ok(!/ursache ist|the cause is|caused by/i.test(reason), name)
      }
  })
})
