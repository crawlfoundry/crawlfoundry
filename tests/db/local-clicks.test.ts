// Clicks of the locally measured keywords: loaded from Search Console by the view, free and bounded.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { shiftDay, windowEnding } from '@crawlfoundry/contracts/monitoring'
import { ProviderError, readLocalDays, storeDocument, websiteSources } from '@crawlfoundry/core'
import { seal, sourceContext } from '../../packages/core/src/sources.ts'
import type { TermReading, TermRequest } from '../../packages/core/src/providers/search-console-terms.ts'
import { areaFixture } from '../area-fixture.ts'
import { setup } from '../setup.ts'
import { connectSearch } from './index-fixture.ts'
import { search, searchSeries } from './measured-fixture.ts'

const day = 86_400_000
const today = Math.floor(Date.now() / day) * day
const through = new Date(today - day).toISOString().slice(0, 10)
const { current } = windowEnding(Date.parse(through), 30)
// Google delivers final days late.
const delivered = shiftDay(through, -2)
const from = shiftDay(through, -364)
const window = { ...current, surface: 'organic' as const }

async function connected() {
  const t = await setup()
  const { a, owner, org } = t.fixture
  const measure = async (phrase: string, age: number, location = 'Mitte') => {
    const first = areaFixture(today - age * day + 1)
    const body = { ...first, phrase, market: { ...first.market, location } }
    const draft = { id: DocumentId.parse(randomUUID()), title: phrase, version: null, body }
    await storeDocument(t.app, owner, a, { ...draft, maximumCents: 0 })
  }
  const id = await connectSearch(t, a, owner.subject)
  const { rows } = await t.admin.query<{ customer: string; domain: string; account: string }>(
    `SELECT customer_id AS customer,domain,(SELECT account FROM data.google_binding WHERE source=$2) AS account
     FROM app.workspace WHERE id=$1`,
    [a, id],
  )
  const { customer, domain, account } = rows[0]!
  const key = randomBytes(32)
  const context = sourceContext({ org, site: a, customer, domain }, id, 'gsc', 'sc-domain:' + domain)
  await t.admin.query('UPDATE data.measurement_source SET sealed=$2 WHERE id=$1', [
    id,
    seal(key, { provider: 'gsc', account }, context),
  ])
  const report = async (at = Date.now() - 60_000, daily?: object) => {
    const snapshot = { ...search, current: searchSeries(current, 4), previous: null, ...daily }
    await t.admin.query('UPDATE data.measurement_source SET snapshot=$2,fetched_at=$3 WHERE id=$1', [
      ...[id, snapshot, at],
    ])
  }
  const requests: TermRequest[] = []
  const google: { answer: (request: TermRequest) => TermReading } = {
    answer: ({ terms }) => ({
      ...{ from, to: delivered },
      // Day 340 is inside the window, every term has the same figures there.
      terms: terms.map((term) => ({ term, days: [[340, 2, 100]] })),
    }),
  }
  const refuse = () => Promise.reject(new Error('unexpected'))
  const sources = websiteSources(t.app, {
    ...{ origin: 'http://127.0.0.1:3000', key, providers: ['gsc'] },
    ...{ candidates: refuse, read: refuse, authorize: () => Promise.resolve('token') },
    termDays: async (_, request, authorize) => {
      requests.push(request)
      assert.equal(await authorize(), true)
      return google.answer(request)
    },
  })
  // The next attempt waits half a minute.
  const later = () =>
    t.admin.query(`UPDATE data.dashboard_period SET attempted_at=attempted_at-60000 WHERE source=$1`, [
      id,
    ])
  const read = async (by = owner) => (await readLocalDays(t.app, by, a, window)).clicks
  const close = () => t[Symbol.asyncDispose]()
  return {
    ...{ t, id, measure, report, requests, google, sources, later, read },
    [Symbol.asyncDispose]: close,
  }
}

await test('the view loads missing clicks once and shows them for the whole website', async () => {
  await using system = await connected()
  const { t, id, measure, report, requests, sources, later, read } = system
  const { a, b, owner, reader, other } = t.fixture
  await measure('Gartenschere  Kaufen', 20)
  await measure('Gartenschere Kaufen', 20, 'West')
  await measure('Rosen', 13)
  await report()
  assert.partialDeepStrictEqual(await read(), {
    ...{ reason: 'not_loaded', scope: null, keywords: 2, loaded: 0, canLoad: true, days: [] },
  })
  assert.equal((await read(reader)).canLoad, false)
  await assert.rejects(sources.localClicks(reader, a), { code: 'forbidden' })
  await assert.rejects(sources.localClicks(other, a))
  await assert.rejects(sources.localClicks(owner, b), { code: 'conflict' })
  assert.equal(requests.length, 0)

  assert.deepEqual(await sources.localClicks(owner, a), { workspaceId: a, state: 'loaded', issue: null })
  assert.deepEqual(requests, [{ through, terms: ['rosen', 'gartenschere kaufen'] }])
  const found = await read(reader)
  assert.partialDeepStrictEqual(found, {
    ...{ reason: null, scope: 'all', keywords: 2, loaded: 2, issue: null, canLoad: false },
  })
  // Two days are not delivered yet. A delivered day without a row has no clicks.
  assert.equal(found.days.length, 28)
  assert.equal(found.days.at(-1)?.day, delivered)
  const busy = found.days.filter((row) => row.impressions > 0)
  assert.deepEqual(busy, [{ day: shiftDay(from, 340), clicks: 4, impressions: 200 }])

  assert.equal((await sources.localClicks(owner, a)).state, 'current')
  assert.equal(requests.length, 1)
  assert.equal((await readLocalDays(t.app, owner, b, window)).clicks.reason, 'not_measured')

  // Another keyword and a newer report are reasons to load again. The stored days stay until then.
  await measure('Tulpen', 6)
  assert.partialDeepStrictEqual(await read(), { keywords: 3, loaded: 2, canLoad: true })
  assert.equal((await sources.localClicks(owner, a)).state, 'busy')
  await later()
  assert.equal((await sources.localClicks(owner, a)).state, 'loaded')
  assert.partialDeepStrictEqual(await read(), { keywords: 3, loaded: 3, canLoad: false })
  await report(Date.now() + 1)
  const kept = await read()
  assert.partialDeepStrictEqual(kept, { loaded: 3, canLoad: true })
  assert.equal(kept.days.length, 28)

  // Another property starts from scratch.
  await t.admin.query(`UPDATE data.measurement_source SET fingerprint=repeat('a',64) WHERE id=$1`, [id])
  assert.partialDeepStrictEqual(await read(), { loaded: 0, days: [], reason: 'not_loaded' })
})

await test('a refused request keeps the stored days and is not repeated at once', async () => {
  await using system = await connected()
  const { t, measure, report, google, sources, later, read } = system
  const { a, owner, org } = t.fixture
  await measure('Rosen', 13)
  await report()
  await sources.localClicks(owner, a)
  await measure('Tulpen', 6)
  await later()
  google.answer = () => {
    throw new ProviderError('quota')
  }
  assert.partialDeepStrictEqual(await sources.localClicks(owner, a), { state: 'failed', issue: 'quota' })
  const found = await read()
  assert.partialDeepStrictEqual(found, { loaded: 1, issue: 'quota', canLoad: false })
  assert.equal(found.days.length, 28)
  await t.admin.query(`UPDATE app.organization SET disabled_modules='{googleSearch}' WHERE id=$1`, [org])
  assert.partialDeepStrictEqual(await read(), {
    reason: 'no_right',
    loaded: 0,
    days: [],
    canLoad: false,
  })
})

await test('a country is named only when it had every impression', async () => {
  await using system = await connected()
  const { t, measure, report, sources, read } = system
  const { a, owner } = t.fixture
  await measure('Rosen', 13)
  const part = (impressions: number) => ({
    daily: {
      country: {
        from: current.from,
        parts: [
          {
            ...{ name: 'deu', clicks: Array<number>(30).fill(4) },
            impressions: Array<number>(30).fill(impressions),
          },
        ],
      },
    },
  })
  await report(undefined, part(100))
  await sources.localClicks(owner, a)
  assert.equal((await read()).scope, 'country')
  await report(undefined, part(99))
  assert.equal((await read()).scope, 'all')
})
