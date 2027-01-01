import { foundOf, prepareLab, scoreLab } from '@crawlfoundry/core/answer-lab'
import { answerLab as labRecords } from '@crawlfoundry/database'
import type { LabView } from '@crawlfoundry/contracts/answer-lab'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId, type Answer } from '@crawlfoundry/contracts/documents'
import { answerFindings, citationPage, linkLimit } from '@crawlfoundry/contracts/visibility'

const answer = (change: Partial<Answer>): Answer => ({
  kind: 'answer',
  prompt: DocumentId.parse(randomUUID()),
  model: 'model',
  observedAt: 1,
  response: 'Foundry und Rivale vergleichen Seiten.',
  citations: [],
  sources: [],
  followUps: [],
  ...change,
})

await test('equal pages share one address, whatever the link carries', () => {
  const page = { page: 'beispiel.de/a', host: 'beispiel.de', domain: 'beispiel.de' }
  for (const url of [
    'https://www.beispiel.de/a#x',
    'https://beispiel.de/a?utm_source=openai',
    'http://BEISPIEL.de/a?gclid=1&utm_medium=x&fbclid=2',
  ])
    assert.deepEqual(citationPage(url), page, url)
  assert.equal(citationPage('https://beispiel.de/a?id=7&utm_source=x').page, 'beispiel.de/a?id=7')
  assert.deepEqual(citationPage('https://shop.beispiel.de/'), {
    page: 'shop.beispiel.de/',
    host: 'shop.beispiel.de',
    domain: 'beispiel.de',
  })
  // Written out, a page may be nine times as long as the link.
  const long = 'https://beispiel.de/' + '漢'.repeat(1000)
  assert.ok(new URL(long).href.length > 8192 && new URL(long).href.length <= linkLimit)
  // Two customers of one host are two domains.
  assert.equal(citationPage('https://anna.github.io/').domain, 'anna.github.io')
})

await test('an address counts once and a citation wins over a source', () => {
  const found = answerFindings(
    answer({
      citations: ['https://beispiel.de/a', 'https://beispiel.de/a', 'https://meinbeispiel.de/'],
      sources: ['https://beispiel.de/a', 'https://shop.rivale.de/b'],
    }),
    { domain: 'beispiel.de', brand: 'Foundry' },
    [{ domain: 'rivale.de', brand: 'Rivale' }, { domain: 'meinbeispiel.de' }, { domain: 'fehlt.de' }],
  )
  assert.deepEqual(
    found.links.map(({ url, kind, place }) => [url, kind, place]),
    [
      ['https://beispiel.de/a', 'cited', 1],
      ['https://meinbeispiel.de/', 'cited', 2],
      ['https://shop.rivale.de/b', 'read', 3],
    ],
  )
  assert.deepEqual([found.mentioned, found.cited], [true, true])
  // A read page is no citation. A brand without any hit has no row.
  assert.deepEqual(found.brands, [
    { domain: 'beispiel.de', own: true, named: true, cited: true, spot: 0, stated: null },
    { domain: 'rivale.de', own: false, named: true, cited: false, spot: 12, stated: null },
    { domain: 'meinbeispiel.de', own: false, named: false, cited: true, spot: null, stated: null },
  ])
})

await test('the place of a name counts from the start of the text, whatever is left out before it', () => {
  const places = (change: Partial<Answer>) =>
    answerFindings(
      answer(change),
      { domain: 'beispiel.de', brand: 'Foundry', spelling: { names: [], excludes: ['Foundry Nord'] } },
      [{ domain: 'rivale.de', brand: 'Rivale' }],
    ).brands.map(({ domain, spot, stated }) => [domain, spot, stated])
  const response = 'Foundry Nord schließt. Rivale liefert, Foundry auch.'
  assert.deepEqual(places({ response, mentionRank: 4 }), [
    ['beispiel.de', response.lastIndexOf('Foundry'), 4],
    ['rivale.de', response.indexOf('Rivale'), null],
  ])
  // A place without the name in the text belongs to nobody.
  assert.deepEqual(places({ response: 'Rivale.', mentionRank: 2 }), [['rivale.de', 0, null]])
})

await test('a website entered with www counts like the one without', () => {
  const found = answerFindings(
    answer({ response: 'Nichts.', citations: ['https://beispiel.de/a', 'https://www.rivale.de/'] }),
    { domain: 'www.beispiel.de', brand: 'Foundry' },
    [{ domain: 'www.rivale.de' }],
  )
  assert.equal(found.cited, true)
  assert.deepEqual(
    found.brands.map((brand) => [brand.own, brand.cited]),
    [
      [true, true],
      [false, true],
    ],
  )
})

await test('a similar domain is not the own one', () => {
  const found = answerFindings(
    answer({ response: 'Nichts.', citations: ['https://meinbeispiel.de/'] }),
    { domain: 'beispiel.de', brand: 'Foundry' },
    [],
  )
  assert.deepEqual([found.mentioned, found.cited, found.brands], [false, false, []])
})

await test('answer lab keeps a citation separate from a missing search measurement', async () => {
  const cited = { search: 0, source: 'answer' as const, position: 1, depth: 2, at: 1 }
  assert.equal(foundOf(1, [cited]).state, 'unmeasured')
  const rows = [cited, { ...cited, source: 'results' as const, position: 11, depth: 20, at: 2 }]
  const own = {
    own: true,
    text: 'Die Gartenbank kostet 50 Euro.',
    key: 'draft',
    version: 'a',
    at: 1,
    url: null,
  }
  const first = await prepareLab('Gartenbank', [], [own], rows)
  const next = await prepareLab('Gartenbank', [], [{ ...own, text: '' }], rows)
  assert.equal(first.found.next, 'rank')
  assert.deepEqual(first.found, next.found)
  // A page alone wins nothing. Beside another one its passage gets a place.
  assert.deepEqual(first.fit, [{ search: 0, state: 'answered', place: null, selected: null }])
  assert.partialDeepStrictEqual(next.fit, [{ state: 'open', place: null, selected: null }])
  const other = { ...own, own: false, key: 'https://hof.example/', text: 'Gartenbank aus Holz.' }
  const both = await prepareLab('Gartenbank', [], [own, other], rows)
  assert.partialDeepStrictEqual(both.fit, [{ state: 'answered', selected: true }])
  assert.ok(both.fit[0]?.place)
  assert.deepEqual(next.gaps, [])
  assert.equal(first.found.answers.cited, 1)
  assert.equal(first.proof[0]?.quote, own.text)
})

await test('the best places across searches share a limit of 24 distinct passages', async () => {
  const pages = Array.from({ length: 10 }, (_, i) => ({
    own: i === 0,
    key: String(i),
    url: null,
    version: 'a',
    at: 1,
    text: '# Start\nText one\n# Middle\nText two\n# End\nText three',
  }))
  const searches = Array.from({ length: 12 }, (_, i) => ({ text: 'Topic ' + i, origin: 'own' as const }))
  const result = await prepareLab('Question', searches, pages, [], [], {
    name: 'rotating',
    rank(queries, texts) {
      return queries.map((_, i) =>
        texts.map((_, j) => ({
          id: texts[(i * 7 + j) % texts.length]!.id,
          score: 1 / (j + 1),
        })),
      )
    },
  })
  const chosen = result.proof.filter((row) => row.selected)
  assert.equal(new Set(chosen.map((row) => row.id)).size, 24)
  for (const list of Map.groupBy(chosen, (row) => row.search).values()) {
    assert.equal(list[0]?.rank, 1)
    assert.ok(list.length <= 4)
    for (const rows of Map.groupBy(list, (row) => row.page).values()) assert.ok(rows.length <= 2)
  }
})

await test('the ranker sees no labels, real answer searches, addresses or duplicate pages', async () => {
  const pages = ['a', 'b'].map((key) => ({
    key,
    text: 'Gartenbank',
    version: 'v',
    own: false,
    url: null,
    at: 1,
  }))
  const basis = {
    pages: [...pages, pages[0]!],
    input: { request: randomUUID(), question: { text: 'Gartenbank' } },
    searches: [{ text: 'secret', origin: 'measured' as const }],
    readings: [],
    language: 'de',
    digest: 'sample',
  }
  const item = { answer: randomUUID(), version: 1, basis, cited: ['a'] }
  const score = await scoreLab(item, 'Gartenbank', 'de', {
    name: 'blind',
    rank(queries, texts) {
      assert.equal(texts.length, 2)
      assert.ok(!JSON.stringify(queries).includes('secret'))
      for (const text of texts) {
        assert.deepEqual(Object.keys(text).sort(), ['id', 'text'])
        assert.match(text.id, /^[a-f0-9]{64}-0$/)
      }
      return queries.map(() => texts.map(({ id }) => ({ id, score: 1 })))
    },
  })
  assert.equal(score?.m, 2)
  assert.equal(score?.hits.lab, score?.hits.length)
  assert.equal(await scoreLab({ ...item, cited: ['b', 'a'] }, 'Gartenbank', 'de'), null)
})

await test('a page counts once per valid answer, incomplete or incompatible series have no effect', async () => {
  const at = Date.now()
  const proof = ['a', 'b'].map((id) => ({
    id,
    page: 'draft',
    at,
    selected: true,
    own: true,
    version: '1',
    quote: 'Text',
    from: 0,
    to: 4,
    search: 0,
    rank: 1,
  }))
  const trials = Array.from({ length: 5 }, (_, i) => ({
    part: i + 1,
    reason: null,
    sentences: [{ text: 'Text', passages: ['a', 'b'] }],
  }))
  const other = { ...proof[0]!, id: 'c', own: false, page: 'https://other.de/' }
  const after: LabView = {
    id: randomUUID(),
    before: randomUUID(),
    revision: 1,
    number: 2,
    at,
    state: 'ready',
    reason: null,
    orderId: randomUUID(),
    question: 'Text',
    language: 'de',
    market: 'DE',
    device: 'desktop',
    model: 'fixed',
    proof: [...proof, other],
    target: null,
    searches: [],
    trials,
    total: 5,
    done: 5,
    skipped: [],
    shares: [],
    fit: [],
    gaps: [],
    checks: [],
    found: foundOf(1, []),
    rewrite: null,
    change: null,
    chargedCents: null,
  }
  const before = {
    ...after,
    id: after.before!,
    before: null,
    trials: trials.map((row) => ({
      ...row,
      sentences: [{ text: 'Text', passages: ['c'] }],
    })),
  }
  const project = async (view: LabView, same = true) => {
    const snapshot = (row: LabView, comparison: string) => {
      const { found, proof, gaps, fit, skipped, shares, checks, change, ...base } = row
      assert.deepEqual([shares, checks, change], [[], [], null])
      return {
        ...base,
        result: { proof, found, gaps, fit, skipped },
        answerCount: 5,
        numbers: [],
        repeated: null,
        comparison,
      }
    }
    const replies = [snapshot(view, 'series'), snapshot(before, same ? 'series' : 'different'), []]
    const tx = { execute: () => Promise.resolve({ rows: [{ value: replies.shift() }] }) }
    const site = { site: randomUUID(), org: randomUUID() }
    const result = await labRecords.read(tx as never, site as never, { id: view.id })
    assert.ok(result)
    return result
  }
  const result = await project(after)
  assert.equal(result.shares[0]?.share.hits, 5)
  assert.ok(result.shares[0].share.low < 0.6)
  assert.equal(result.change?.effect, 'better')
  assert.equal((await project(after, false)).change, null)
  const partial = await project({
    ...after,
    trials: [...trials.slice(1), { part: 1, reason: 'invalid_response', sentences: [] }],
  })
  assert.equal(partial.shares[0]?.share.runs, 4)
  assert.equal(partial.change, null)
  assert.deepEqual((await project({ ...after, trials: [] })).shares, [])
})
