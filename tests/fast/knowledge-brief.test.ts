import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Statement, type StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import { CompanyOverview } from '@crawlfoundry/contracts/company'
import { countOf, keyOf } from '../../apps/web/src/knowledge-brief-api.ts'
import {
  editLabel,
  isLong,
  isOpen,
  marked,
  openRows,
  pageLink,
  replaced,
  rowsOf,
  suggestions,
} from '../../apps/web/src/knowledge-brief-view.ts'
import {
  bulks,
  confirmations,
  inParts,
  partSize,
  type Confirmation,
} from '../../apps/web/src/knowledge-confirm.ts'

const row = (area: StatementArea, text: string, change: object = {}) =>
  Statement.parse({
    ...{ id: randomUUID(), field: null, version: 0, area, text, shortened: false },
    ...{ page: '/shop', quote: text, readAt: 1, evidenceMissing: null },
    ...{ state: 'proposed', origin: 'analysis', updatedAt: 1, previous: null, ...change },
  })
const key = ({ id, field, version }: Statement) => ({ id, field, version })
const board = (items: Statement[]) => ({
  items,
  counts: [...Map.groupBy(items, (item) => item.area + ' ' + item.state).values()].map((group) => ({
    area: group[0]!.area,
    state: group[0]!.state,
    count: group.length,
  })),
})
const texts = (rows: Statement[]) => rows.map(({ text }) => text)

await test('old statements have no editor and a change identifies only the viewer', () => {
  assert.equal(row('offer', 'Rosen').edit, undefined)
  assert.equal(editLabel(row('offer', 'Rosen', { edit: 'mine' })), 'kxEditedByYou')
  assert.equal(editLabel(row('offer', 'Rosen', { edit: 'other' })), 'kxEdited')
})

await test('a changed statement leads its area and stands in for the old one', () => {
  const profile = row('offer', 'Rosen', { state: 'confirmed', field: 'offer', updatedAt: 9 })
  const old = row('offer', 'Balkonset ab 39 €', { state: 'confirmed', updatedAt: 2 })
  const note = row('offer', 'Beratung', { state: 'confirmed', updatedAt: 3 })
  const fresh = row('offer', 'Abo')
  const change = row('offer', 'Balkonset ab 44 €', { previous: { ...key(old), text: old.text } })
  const gone = row('offer', 'Falsch', { state: 'rejected' })
  const brand = row('brand', 'Seit 1987')
  const items = [note, gone, fresh, old, profile, change, brand]
  assert.deepEqual(texts(rowsOf(items, 'offer')), ['Balkonset ab 44 €', 'Abo', 'Rosen', 'Beratung'])
  assert.deepEqual(replaced(items), [old])
  assert.deepEqual(replaced(items, 'brand'), [])
  // One statement after the other goes by the order of the areas.
  assert.deepEqual(texts(openRows(items)), ['Seit 1987', 'Balkonset ab 44 €', 'Abo'])

  // Keeping the old one brings its row back at once, before the server has answered.
  const kept = marked(board(items), new Map([[keyOf(change), { version: 0, state: 'rejected' }]]))
  assert.deepEqual(texts(rowsOf(kept.items, 'offer')), ['Abo', 'Rosen', 'Balkonset ab 39 €', 'Beratung'])
  assert.equal(countOf(kept.counts, 'proposed'), 2)
  assert.equal(countOf(kept.counts, 'rejected', 'offer'), 2)
  // Taking it over leaves one statement at once, without waiting for the server.
  const taken = marked(board(items), new Map([[keyOf(change), { version: 0, state: 'confirmed' }]]))
  assert.ok(!texts(rowsOf(taken.items, 'offer')).includes('Balkonset ab 39 €'))
  assert.equal(countOf(taken.counts, 'confirmed'), countOf(board(items).counts, 'confirmed'))
})

await test('a decision shows at once and ends with the next version of the statement', () => {
  const open = row('locations', 'Kiel', { version: 4 })
  const other = row('brand', 'Seit 1987')
  const mark = { version: 4, state: 'confirmed', text: 'Kiel und Lübeck', area: 'brand' } as const
  const marks = new Map([[open.id, mark]])
  const shown = marked(board([open, other]), marks)
  assert.deepEqual(
    shown.items.map(({ area, state, text }) => [area, state, text]),
    [
      ['brand', 'confirmed', 'Kiel und Lübeck'],
      ['brand', 'proposed', 'Seit 1987'],
    ],
  )
  assert.equal(countOf(shown.counts, 'confirmed', 'brand'), 1)
  assert.equal(countOf(shown.counts, 'proposed', 'locations'), 0)
  const newer = board([{ ...open, version: 5 }, other])
  assert.deepEqual(marked(newer, marks), newer)
})

await test('everything is confirmed in parts, a refused one never holds up the others', async () => {
  const profile = row('offer', 'Rosen', { state: 'confirmed', field: 'offer' })
  const old = row('locations', 'Kiel', { state: 'confirmed' })
  const plain = Array.from({ length: 243 }, (_, i) => row('questions', 'Frage ' + i))
  const change = (from: Statement, text: string) =>
    row(from.area, text, { previous: { ...key(from), text: from.text } })
  const rows = [
    ...plain,
    change(profile, 'Rosen und Tulpen'),
    change(old, 'Kiel, Hafen'),
    change(old, 'Lübeck'),
  ]
  const manager = confirmations(rows, true)
  assert.deepEqual([manager.items.length, manager.choice, manager.managers], [244, 2, 0])
  assert.ok(manager.items.every((item) => item.replace?.id !== old.id))
  // The fields of the profile share a version, so they go together and first.
  assert.deepEqual(manager.items[0]?.replace, key(profile))
  const editor = confirmations(rows, false)
  assert.deepEqual([editor.items.length, editor.choice, editor.managers], [243, 2, 1])

  const conflict = new Error('conflict')
  const changed = new Set([plain[5]!.id, plain[180]!.id])
  const run = async (fails: (part: Confirmation[]) => Error | undefined) => {
    const sent: number[] = []
    const confirmed: string[] = []
    let done = 0
    const left = await inParts(
      manager.items,
      (part) => {
        sent.push(part.length)
        const error = fails(part)
        if (error) return Promise.reject(error)
        confirmed.push(...part.map(({ id }) => id))
        return Promise.resolve()
      },
      (error) => error === conflict,
      (count) => (done += count),
    )
    assert.equal(done, confirmed.length)
    assert.equal(new Set(confirmed).size, confirmed.length)
    assert.ok(sent.every((size) => size <= partSize))
    return { left, done, sent }
  }
  assert.deepEqual(await run(() => undefined), { left: 0, done: 244, sent: [100, 100, 44] })
  const some = await run((part) => (part.some(({ id }) => changed.has(id)) ? conflict : undefined))
  assert.deepEqual([some.left, some.done], [2, 242])
  assert.ok(some.sent.length < 35, 'halving needs few requests: ' + some.sent.length)
  // Anything else than a conflict ends it.
  await assert.rejects(
    run(() => new Error('offline')),
    { message: 'offline' },
  )
})

await test('what runs in the background tells every page of its website', () => {
  const site = randomUUID()
  let told = 0
  const end = bulks.subscribe(() => told++)
  const bulk = { state: 'running', total: 3, done: 1, changed: 0, choice: 0, managers: 0 } as const
  bulks.set(site, bulk)
  assert.deepEqual([bulks.get(site), bulks.get(randomUUID())], [bulk, undefined])
  bulks.set(site, undefined)
  end()
  bulks.set(site, undefined)
  assert.deepEqual([bulks.get(site), told], [undefined, 2])
})

await test('only an address on the website or a full one becomes a link', () => {
  const site = { origin: 'https://garten.example/', domain: 'garten.example' }
  assert.equal(pageLink('/shop', site), 'https://garten.example/shop')
  assert.equal(pageLink('/shop', { domain: 'garten.example' }), 'https://garten.example/shop')
  assert.equal(pageLink('https://partner.example/a', site), 'https://partner.example/a')
  for (const page of [null, 'Telefonat', '//fremd.example', 'javascript:alert(1)', 'https://'])
    assert.equal(pageLink(page, site), undefined, String(page))
  assert.equal(isLong(row('offer', 'a'.repeat(600))), false)
  assert.equal(isLong(row('offer', 'a'.repeat(601))), true)
  assert.equal(isLong(row('offer', 'a', { shortened: true })), true)
})

await test('a proposal of the agents fills gaps and never overrules what a person wrote', () => {
  const source = { source: 'site_pages' as const, ref: 'https://garten.example/', quote: 'Rosen' }
  const { proposal } = CompanyOverview.pick({ proposal: true }).parse({
    proposal: {
      ...{ id: randomUUID(), createdAt: 1, packageId: null, changedSince: false },
      body: {
        statements: [
          { field: 'brand', text: 'Garten Nord', sources: [source] },
          { field: 'offer', text: 'Rosen', sources: [source] },
          { field: 'offer', text: 'Tulpen', sources: [source] },
          { field: 'goals', text: 'Mehr Verkäufe', sources: [source] },
        ],
        questions: [{ field: 'audience', text: 'Wer kauft bei dir?' }],
      },
    },
  })
  const list = suggestions({ proposal }, { brand: 'Garten Nord', offer: 'Rosen', goals: 'Anfragen' })
  assert.deepEqual(
    list.map(({ id, text, before, question }) => [id, text, before, question]),
    [
      ['brand', 'Garten Nord', undefined, undefined],
      ['offer', 'Rosen\nTulpen', 'Rosen', undefined],
      ['audience', '', undefined, 'Wer kauft bei dir?'],
      ['tone', '', undefined, undefined],
      ['goals', 'Anfragen', undefined, undefined],
    ],
  )
  assert.deepEqual(
    list.filter(isOpen).map(({ id }) => id),
    ['offer', 'audience'],
  )
  assert.deepEqual(suggestions({ proposal: null }, {}), [])
})
