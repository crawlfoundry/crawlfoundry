import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  ConfirmResults,
  type ResultSubject,
  type ResultWish,
} from '@crawlfoundry/contracts/result-pages'
import { Fault, importKeywords } from '@crawlfoundry/core'
import {
  removeResults,
  restoreResults,
  courseCsv,
  resultCourse,
  resultOrders,
  resultPage,
  resultPages,
  resultsCsv,
} from '@crawlfoundry/core/result-pages'
import { serpShop } from '../serp-purchases.ts'
import { resultPage as supplied, usualHits } from '../serp-supplier.ts'

// Result pages for a person in the app: the same data, prices and orders as for programs.
const place = { market: 'DE', language: 'de', device: 'desktop', location: null } as const
const subject = (phrase: string, more: Partial<ResultSubject> = {}): ResultSubject => ({
  ...{ phrase, ...place },
  ...more,
})
const refusal = (code: string) => (error: unknown) => error instanceof Fault && error.code === code
const all = { search: '', page: 1 }
const consentTo = (offer: { id: string; priceVersion: number; maximumCents: number }) =>
  ConfirmResults.parse({ ...offer, kind: 'serps', confirmed: true })

await test('a person looks up result pages and reads them', async (suite) => {
  await using resources = new AsyncDisposableStack()
  // A page of this minute replaces the one before only when it was measured later.
  let minutes = 5
  let website = ''
  const t = await serpShop(resources, (request) =>
    request.url.includes('/serp/')
      ? supplied(request, usualHits(website), Date.now() - --minutes * 60_000)
      : undefined,
  )
  const { app, fixture, domain } = t
  website = domain
  const { owner, a, b, other } = fixture
  const orders = resultOrders(app, t.research)
  const wish = {
    ...{ kind: 'serps', phrases: ['Gartenhaus kaufen', 'carport'], ...place },
    ...{ fresh: false, depth: 10 },
  } satisfies ResultWish

  await suite.test('nothing is bought without the shown maximum', async () => {
    assert.deepEqual((await resultPages(app, owner, a, all)).rows, [])
    const quote = await orders.quote(owner, a, wish)
    const { offer } = quote
    assert.ok(offer)
    assert.partialDeepStrictEqual(quote, {
      ...{ payer: 'wallet', current: { count: 0, oldestAt: null }, running: 0 },
      offer: { blocked: null, supplier: null, lines: [{ item: 'result_page', quantity: 2 }] },
    })
    assert.equal(
      offer.lines.reduce((sum, { cents }) => sum + cents, 0),
      offer.maximumCents,
    )
    const { id, priceVersion, maximumCents } = offer
    const consent = consentTo({ id, priceVersion, maximumCents })
    await assert.rejects(
      orders.confirm(
        owner,
        a,
        randomUUID(),
        consentTo({ id, priceVersion, maximumCents: maximumCents + 1 }),
      ),
      Fault,
    )
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
    const key = randomUUID()
    const order = await orders.confirm(owner, a, key, consent)
    assert.deepEqual([order.requested, order.delivered, order.chargedCents], [2, 0, null])
    assert.equal((await orders.confirm(owner, a, key, consent)).id, order.id)
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })

    // On their way they are listed, and a second wish does not buy them again.
    const { rows, running } = await resultPages(app, owner, a, all)
    assert.deepEqual(
      [rows.length, running.map(({ phrase }) => phrase).sort()],
      [0, [...wish.phrases].sort()],
    )
    assert.ok((await resultPage(app, owner, a, subject('gartenhaus  KAUFEN'))).running)
    const twice = await orders.quote(owner, a, wish)
    assert.deepEqual([twice.offer, twice.running], [null, 1])

    await t.drain()
    const done = await orders.order(owner, a, order.id)
    assert.partialDeepStrictEqual(done, { state: 'completed', delivered: 2, issue: null })
    assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
    assert.deepEqual((await orders.quote(owner, a, wish)).current.count, 2)
  })

  await suite.test('the list names each phrase and place once, with the newest page', async () => {
    const before = await resultPages(app, owner, a, all)
    assert.deepEqual([before.total, before.running], [2, []])
    const { offer } = await orders.quote(owner, a, { ...wish, phrases: ['carport'], fresh: true })
    assert.ok(offer)
    const { id, priceVersion, maximumCents } = offer
    await orders.confirm(owner, a, randomUUID(), consentTo({ id, priceVersion, maximumCents }))
    // While a stored page is measured again it stays in the list and only the page says so.
    const meanwhile = await resultPages(app, owner, a, all)
    assert.deepEqual([meanwhile.total, meanwhile.running], [2, []])
    assert.ok((await resultPage(app, owner, a, subject('carport'))).running)
    await t.drain()
    const { total, rows } = await resultPages(app, owner, a, all)
    assert.deepEqual([total, rows.map(({ phrase }) => phrase)], [2, ['carport', 'Gartenhaus kaufen']])
    assert.deepEqual([rows[0]?.position, rows[0]?.depth], [3, 10])
    assert.equal((await resultPages(app, owner, a, { search: 'KAUFEN', page: 1 })).total, 1)
    assert.equal((await resultPages(app, owner, a, { search: '', page: 2 })).rows.length, 0)
  })

  await suite.test('one page has its results, questions and the own year', async () => {
    const page = await resultPage(app, owner, a, subject('gartenhaus kaufen'))
    assert.partialDeepStrictEqual(page, {
      ...{ position: 3, depth: 10, expired: false, keywordId: null, running: false },
      questions: ['Was kostet ein Gartenhaus?'],
    })
    assert.equal(page.results.length, 10)
    assert.deepEqual(
      page.results.flatMap(({ own, position, host }) => (own ? [[position, host]] : [])),
      [[3, domain]],
    )
    assert.deepEqual(
      page.course.map(({ position }) => position),
      [3],
    )
    // Another device is another page, and nothing is made up for it.
    const mobile = await resultPage(app, owner, a, subject('gartenhaus kaufen', { device: 'mobile' }))
    assert.deepEqual([mobile.measuredAt, mobile.results, mobile.course], [null, [], []])
    const { ids } = await importKeywords(app, owner, a, {
      ...{ ...place, engine: 'google', source: 'manual', list: null, tracked: false, maximumCents: 0 },
      entries: [{ phrase: 'gartenhaus kaufen', topic: null }],
    })
    assert.equal((await resultPage(app, owner, a, subject('gartenhaus kaufen'))).keywordId, ids[0])
  })

  await suite.test(
    'the list and detail share the newest reading including unknown places and corrections',
    async () => {
      const input = subject('gartenhaus kaufen')
      const { keywordId } = await resultPage(app, owner, a, input)
      assert.ok(keywordId)
      const at = Date.now() - 500
      const searched = { kind: 'replaced', phrase: 'Gartenhaus bestellen' }
      const value = {
        depth: 2,
        searched,
        unknown: [1],
        results: [{ absolute: 2, organic: 2, url: 'https://rival.example/', title: null }],
      }
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth)
       VALUES($1,$2,'serp','manual',$3,$4::jsonb,2)`,
        [a, keywordId, at, value],
      )
      const page = await resultPage(app, owner, a, input)
      const list = await resultPages(app, owner, a, all)
      assert.deepEqual(page.searched, searched)
      assert.deepEqual(page.unknown, [1])
      assert.equal(page.position, null)
      assert.partialDeepStrictEqual(list.rows[0], {
        phrase: 'Gartenhaus kaufen',
        position: null,
        measuredAt: at,
        depth: 2,
        unknown: [1],
      })
      const hidden = { depth: 2, unknown: [1, 2], results: [] }
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth)
         VALUES($1,$2,'serp','manual',$3,$4::jsonb,2)`,
        [a, keywordId, at + 1, hidden],
      )
      assert.partialDeepStrictEqual(await resultPage(app, owner, a, input), {
        ...hidden,
        measuredAt: at + 1,
        expired: false,
        position: null,
      })
      const points = await t.admin.query(
        'SELECT FROM data.rank_point WHERE workspace_id=$1 AND keyword_id=$2 AND observed_at>=$3',
        [a, keywordId, at],
      )
      assert.equal(points.rowCount, 0)
    },
  )

  await suite.test('a phrase goes to the trash with all its pages and comes back', async () => {
    const carport = [subject('Carport')]
    const { entries } = await removeResults(app, owner, a, carport)
    assert.equal(entries.length, 2)
    assert.deepEqual(
      (await resultPages(app, owner, a, all)).rows.map(({ phrase }) => phrase),
      ['Gartenhaus kaufen'],
    )
    assert.equal((await resultPage(app, owner, a, subject('carport'))).measuredAt, null)
    await assert.rejects(removeResults(app, owner, a, carport), refusal('not_found'))
    await restoreResults(app, owner, a, entries)
    assert.equal((await resultPages(app, owner, a, all)).total, 2)
  })

  await suite.test('a file has one line per result', async () => {
    const [head, ...lines] = await resultsCsv(app, owner, a, [subject('carport'), subject('unbekannt')])
    assert.match(head ?? '', /"keyword"/)
    assert.equal(lines.length, 10)
    assert.ok(lines.every((line) => line.includes('"carport"')))
  })

  await suite.test('the course names the place of each website in each month', async () => {
    const place = { ...subject('carport'), device: 'mobile' } as const
    assert.deepEqual((await resultCourse(app, owner, a, place)).sites, [])
    const { offer } = await orders.quote(owner, a, {
      ...{ kind: 'serp_history', phrases: ['carport'], market: 'DE', language: 'de', fresh: false },
    })
    assert.ok(offer)
    assert.deepEqual(
      offer.lines.map(({ item, quantity }) => [item, quantity]),
      [['result_history', 1]],
    )
    const { id, priceVersion, maximumCents } = offer
    await orders.confirm(
      owner,
      a,
      randomUUID(),
      ConfirmResults.parse({ kind: 'serp_history', id, priceVersion, maximumCents, confirmed: true }),
    )
    assert.ok((await resultCourse(app, owner, a, place)).running)
    await t.drain()
    // A bought course belongs to the country, so every device reads it.
    const course = await resultCourse(app, owner, a, place)
    assert.deepEqual([course.running, course.months.length], [false, 12])
    assert.ok(course.months.filter(({ at, archive }) => at !== null && archive).length >= 10)
    const local = await resultCourse(app, owner, a, { ...place, location: 'Munich,Bavaria,Germany' })
    assert.deepEqual(local.months, course.months)
    assert.deepEqual(local.sites, course.sites)
    assert.ok(course.sites.every(({ positions }) => positions.length === 12))
    const [mine] = course.sites
    assert.deepEqual([mine?.host, mine?.own], [domain, true])
    assert.equal(course.sites.filter(({ own }) => own).length, 1)
    const [head, first] = await courseCsv(app, owner, a, place)
    assert.ok(head?.includes(course.months[0]?.month ?? '-') && first?.includes(domain))
  })

  await suite.test('other websites and other people see none of it', async () => {
    assert.equal((await resultPages(app, owner, b, all)).total, 0)
    assert.equal((await resultPage(app, owner, b, subject('carport'))).measuredAt, null)
    await assert.rejects(removeResults(app, owner, b, [subject('carport')]), refusal('not_found'))
    for (const attempt of [
      () => resultPages(app, other, a, all),
      () => resultPage(app, other, a, subject('carport')),
      () => resultCourse(app, other, a, subject('carport')),
      () => courseCsv(app, other, a, subject('carport')),
      () => resultsCsv(app, other, a, [subject('carport')]),
      () => removeResults(app, other, a, [subject('carport')]),
      () => orders.quote(other, a, wish),
    ])
      await assert.rejects(attempt, Fault)
  })
})
