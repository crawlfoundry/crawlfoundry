import assert from 'node:assert/strict'
import { test } from 'node:test'
import { importKeywords, library, modifyKeywords } from '@crawlfoundry/core'
import type { BulkKeywords } from '@crawlfoundry/contracts/keywords'
import { setup } from '../setup.ts'

const market = { market: 'DE', language: 'de', location: null, engine: 'google' } as const
const watched = (device: 'desktop' | 'mobile') =>
  ({ page: 1, order: 'phrase', desc: false, device, tracked: true }) as const

await test('another device takes over keywords with place, topic, tags and lists', async () => {
  await using t = await setup()
  const { a, b, editor, reader, other } = t.fixture
  const add = (phrases: string[], rest: { list?: string; location?: string; tags?: string[] }) =>
    importKeywords(t.app, editor, a, {
      ...{ ...market, device: 'desktop', source: 'manual', tracked: true, maximumCents: 0 },
      ...{ location: rest.location ?? null, list: rest.list ?? null, tags: rest.tags ?? [] },
      entries: phrases.map((phrase) => ({ phrase, topic: 'Garten' })),
    })
  const many = Array.from({ length: 200 }, (_, i) => 'rosen ' + i)
  await add(many, {})
  await add(['rosen 200', 'rosen 1'], { list: 'Kern', tags: ['Frühling'] })
  await add(['rosen 1'], { list: 'Zweite' })
  await add(['gärtnerei'], { location: 'Wien' })
  const take = (selection: BulkKeywords['selection'], actor = editor, site = a) =>
    modifyKeywords(t.app, actor, site, {
      kind: 'bulk',
      input: { selection, change: { type: 'watchOn', device: 'mobile' } },
    })
  const all = { kind: 'filter', filter: { device: 'desktop', tracked: true } } as const

  // Only people who may edit this website, and only its own keywords.
  await assert.rejects(take(all, reader), /forbidden/)
  await assert.rejects(take(all, other), /not_found/)
  const own = await library(t.app, editor, a, watched('desktop'))
  assert.equal(own.total, 202)
  const [one] = own.items
  assert.ok(one)
  await assert.rejects(take({ kind: 'ids', ids: [one.id] }, other, b), /not_found|forbidden/)
  // Somebody added a keyword since the window counted them.
  await assert.rejects(take({ ...all, expectedCount: 201 }), /conflict/)
  assert.equal((await library(t.app, editor, a, watched('mobile'))).total, 0)

  const single = await take({ kind: 'ids', ids: [one.id] })
  assert.deepEqual([single.ids.length, single.changed], [1, 1])
  const rest = await take({ ...all, expectedCount: 202 })
  // Every keyword of the device comes back, so all of them can be measured.
  assert.deepEqual([rest.ids.length, rest.changed], [202, 201])
  const mobile = await library(t.app, editor, a, watched('mobile'))
  assert.equal(mobile.total, 202)
  const found = async (phrase: string) => {
    const { items } = await library(t.app, editor, a, { ...watched('mobile'), text: phrase })
    return items.find((item) => item.phrase === phrase)
  }
  const both = await found('rosen 1')
  assert.deepEqual(both?.lists.toSorted(), ['Kern', 'Zweite'])
  assert.deepEqual([both.tags, both.topic], [['Frühling'], 'Garten'])
  assert.equal((await found('gärtnerei'))?.location, 'Wien')
  // The first device keeps its keywords, and a second time changes nothing.
  assert.equal((await library(t.app, editor, a, watched('desktop'))).total, 202)
  assert.deepEqual([(await take(all)).ids.length, (await take(all)).changed], [202, 0])
})
