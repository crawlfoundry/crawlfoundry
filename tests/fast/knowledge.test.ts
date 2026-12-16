import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Stored, Note, DocumentInfo, documentPage } from '@crawlfoundry/contracts/documents'
import { noteTags, profileTitle, readKnowledgeFile } from '../../apps/web/src/knowledge-data.ts'

import {
  available,
  category,
  chamber,
  collectNotes,
  currentEntry,
  filterKey,
  matches,
  readFilters,
  sources,
  status,
} from '../../apps/web/src/knowledge-index.ts'

await test('knowledge files accept bounded UTF-8 text, preserve formatting and strip directory names', async () => {
  const text = 'Größe\n\n# Angebote\n\nÖffnungszeiten'
  assert.deepEqual(await readKnowledgeFile(new File(['\ufeff' + text], 'private/Frühjahr.MD')), {
    title: 'Frühjahr',
    origin: 'Frühjahr.MD',
    content: text,
  })
  for (const file of [
    new File(['ignored'], 'draft.html'),
    new File(['\n'], 'empty.txt'),
    new File(['mixed\u0000content'], 'binary.txt'),
    new File(['x'.repeat(150001)], 'large.txt'),
  ]) {
    assert.equal(await readKnowledgeFile(file), undefined)
  }
  await assert.rejects(readKnowledgeFile(new File([Uint8Array.of(0xff)], 'invalid.txt')), TypeError)
})

await test('one tag per line preserves commas and rejects duplicates and overflow', () => {
  assert.deepEqual(noteTags('  \n'), [])
  assert.deepEqual(noteTags('  Küche, Garten \r\n\nFrühling'), ['Küche, Garten', 'Frühling'])
  assert.equal(noteTags('HÖHE\nho\u0308he'), undefined)
  assert.equal(noteTags('a'.repeat(61)), undefined)
  assert.equal(noteTags(Array.from({ length: 13 }, (_, i) => String(i)).join('\n')), undefined)
})

await test('renaming a brand keeps an independently titled profile intact', () => {
  const record = Stored.parse({
    workspaceId: randomUUID(),
    id: randomUUID(),
    version: 0,
    kind: 'profile',
    title: 'Garten',
    createdAt: 1,
    updatedAt: 1,
    body: { kind: 'profile', brand: 'Garten', audience: 'Gärtner', offer: 'Samen', tone: null },
  })
  const { body } = record
  assert.ok(body.kind === 'profile')
  assert.equal(profileTitle('Garten Süd'), 'Garten Süd')
  assert.equal(profileTitle('Garten Süd', { ...record, body }), 'Garten Süd')
  assert.equal(profileTitle('Garten Süd', { ...record, body, title: 'Gärtnerei' }), 'Gärtnerei')
})

const workspaceId = DocumentInfo.shape.workspaceId.parse(randomUUID())
const body = {
  kind: 'note',
  category: 'fact',
  chamber: 'client',
  validFrom: '2026-03-01',
  validUntil: '2026-03-31',
  origin: '/kontakt',
  tags: ['Öffnungszeiten'],
  reviewed: true,
  content: 'Montag bis Freitag',
} as const
const note = Note.parse(body)
const entry = DocumentInfo.parse({
  workspaceId,
  id: randomUUID(),
  kind: 'note',
  title: 'Standorte',
  version: 1,
  createdAt: 1,
  updatedAt: 2,
  note: {
    category: note.category,
    chamber: note.chamber,
    origin: note.origin,
    tags: note.tags,
    reviewed: note.reviewed,
    validFrom: note.validFrom,
    validUntil: note.validUntil,
  },
})
await test('only reviewed knowledge within inclusive UTC dates is available for a brief', () => {
  assert.equal(available(entry, '2026-02-28'), false)
  assert.equal(status(note, '2026-02-28'), 'upcoming')
  assert.equal(available(entry, '2026-03-01'), true)
  assert.equal(available(entry, '2026-03-31'), true)
  assert.equal(status(note, '2026-04-01'), 'expired')
  assert.equal(status({ ...note, reviewed: false }, '2026-03-14'), 'open')
  assert.ok(!Note.safeParse({ ...body, validUntil: '2026-02-28' }).success)
  assert.ok(!Note.safeParse({ ...body, validFrom: '1989-12-31' }).success)
  assert.ok(!Note.safeParse({ ...body, validUntil: '2026-02-30' }).success)
  const legacy = DocumentInfo.parse({ ...entry, note: { reviewed: true, origin: null } })
  assert.equal(chamber(legacy), 'unknown')
  assert.equal(category(legacy.note), 'knNote')
  assert.equal(available(legacy, '2026-04-01'), true)
  assert.equal(available({ ...entry, note: undefined }, '2026-03-12'), false)
  assert.equal(available({ ...entry, kind: 'profile', note: undefined }, '2026-03-12'), true)
})

await test('source grouping isolates scopes and preserves exact source paths, metadata searches stay local', () => {
  const make = (delta: Partial<Note>) =>
    DocumentInfo.parse({ ...entry, id: randomUUID(), note: { ...entry.note, ...delta } })
  const competitor = make({ chamber: 'competitor' })
  const rows = [entry, make({}), competitor, make({ origin: '/Kontakt' }), make({ origin: null })]
  const groups = sources(rows)
  assert.equal(groups.length, 4)
  assert.deepEqual(
    groups.map((g) => g.entries.length),
    [2, 1, 1, 1],
  )
  assert.equal(groups[1]?.entries[0]?.id, competitor.id)
  const filters = readFilters('fact.client.ready')
  assert.equal(filterKey(filters), 'fact.client.ready')
  assert.equal(filterKey(readFilters('private.untrusted.invalid')), undefined)
  assert.ok(matches(entry, filters, 'o\u0308ffnungs', '2026-03-14'))
  assert.ok(matches(entry, filters, '/KONTAKT', '2026-03-14'))
  assert.equal(matches(competitor, filters, '', '2026-03-14'), false)
  assert.equal(matches(entry, filters, '', '2026-04-01'), false)
  assert.equal(matches(entry, readFilters('..missing'), '', '2026-03-14'), false)
  assert.ok(matches(make({ origin: null }), readFilters('..missing'), '', '2026-03-14'))
})

await test('metadata pagination rejects changing, duplicate, incomplete or foreign pages', async () => {
  const rows = Array.from({ length: documentPage + 1 }, () =>
    DocumentInfo.parse({ ...entry, id: randomUUID() }),
  )
  const pages: number[] = []
  const page = (n: number) => {
    pages.push(n)
    return Promise.resolve({
      workspaceId,
      total: rows.length,
      items: rows.slice((n - 1) * documentPage, n * documentPage),
    })
  }
  assert.equal((await collectNotes(workspaceId, page, 2, false)).items.length, 1)
  assert.deepEqual(pages, [2])
  pages.length = 0
  assert.deepEqual((await collectNotes(workspaceId, page, 2, true)).items, rows)
  assert.deepEqual(pages, [1, 2])
  await assert.rejects(collectNotes(randomUUID(), page, 1, true))
  await assert.rejects(collectNotes(workspaceId, () => page(1), 1, true))
  await assert.rejects(collectNotes(workspaceId, () => page(2), 1, true))
  await assert.rejects(
    collectNotes(workspaceId, async (n) => ({ ...(await page(n)), total: rows.length + n }), 1, true),
  )
  await assert.rejects(
    collectNotes(
      workspaceId,
      () =>
        Promise.resolve({
          workspaceId,
          total: 1,
          items: [DocumentInfo.parse({ ...entry, workspaceId: randomUUID() })],
        }),
      1,
      true,
    ),
  )
})

await test('briefs re-check the selected version, identity, workspace, kind, review and dates', () => {
  const doc = Stored.parse({ ...entry, body })
  const day = '2026-03-18'
  assert.ok(currentEntry(entry, doc, day))
  assert.equal(currentEntry(entry, doc, '2026-04-01'), false)
  for (const changed of [
    { version: 2 },
    { workspaceId: randomUUID() },
    { id: randomUUID() },
    { body: { ...body, chamber: 'competitor' } },
    { body: { ...body, reviewed: false } },
    { body: { ...body, validFrom: '2026-03-21' } },
  ]) {
    assert.equal(currentEntry(entry, Stored.parse({ ...doc, ...changed }), day), false)
  }
  assert.equal(currentEntry({ ...entry, kind: 'profile' }, doc, day), false)
})
