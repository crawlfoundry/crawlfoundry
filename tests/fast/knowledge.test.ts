import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import {
  GoogleUpdate,
  googleUpdateCoverage,
  googleUpdates,
  updatesIn,
} from '@crawlfoundry/contracts/rankings'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  Stored,
  Note,
  DocumentInfo,
  KnowledgePage,
  KnowledgeSelection,
  documentPage,
} from '@crawlfoundry/contracts/documents'
import { googleEvents } from '../../apps/web/src/google-events.ts'
import {
  knowledgeFileKind,
  noteTags,
  profileTitle,
  readKnowledgeFile,
} from '../../apps/web/src/knowledge-data.ts'

import {
  available,
  category,
  chamber,
  collectNotes,
  currentEntry,
  filterKey,
  matches,
  readFilters,
  selectedEntries,
  sourceKey,
  status,
} from '../../apps/web/src/knowledge-index.ts'

await test('only PDF and Word go to the server and only up to five MB', () => {
  for (const name of ['file.PDF', 'file.Docx'])
    assert.equal(knowledgeFileKind(new File(['x'], name)), 'document')
  for (const name of ['file.MD', 'file.txt'])
    assert.equal(knowledgeFileKind(new File(['x'], name)), 'text')
  assert.equal(knowledgeFileKind(new File(['x'], 'file.pdf.html')), 'knSourceUnsupported')
  assert.equal(knowledgeFileKind(new File([], 'empty.pdf')), 'knSourceNoText')
  const limit = new Uint8Array(5_000_000)
  assert.equal(knowledgeFileKind(new File([limit], 'ok.pdf')), 'document')
  assert.equal(knowledgeFileKind(new File([limit, 'x'], 'big.docx')), 'kxFileBig')
})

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
  // A text from a PDF tool has a form feed between its pages, one from Word a vertical tab.
  const pages = new File(['Seite 1\fSeite 2\vEnde'], 'Angebot.txt')
  assert.equal((await readKnowledgeFile(pages))?.content, 'Seite 1\nSeite 2\nEnde')
  // Windows calls UTF-16 "Unicode" when it saves a text file.
  const little = Buffer.from('\ufeff' + text, 'utf16le')
  for (const bytes of [little, Buffer.from(little).swap16()])
    assert.equal((await readKnowledgeFile(new File([bytes], 'Angebot.txt')))?.content, text)
  await assert.rejects(readKnowledgeFile(new File([Uint8Array.of(0xff)], 'invalid.txt')), TypeError)
})

await test('web search update windows and official sources match the knowledge log', async () => {
  const path = '../../packages/knowledge/content/knowledge/algorithm-updates-log.md'
  const log = await readFile(new URL(path, import.meta.url), 'utf8')
  const sources = new Map(
    Array.from(
      log.matchAll(/^\| (S\d+) \| official .*?\[link\]\((https:\/\/[^)]+)\)/gm),
      ([, id, url]) => [id, url] as const,
    ),
  )
  const updates = log.split('\n').flatMap((line) => {
    const source = line.match(/\[A; (S\d+)/)?.[1]
    if (!source) return []
    const dated =
      /([A-Z][a-z]+ \d{4} (?:core|spam) update)(?:: | \()(\d{4}-\d\d-\d\d)(?: \d\d:\d\d)?(?: to (about )?(\d{4}-\d\d-\d\d)| \(ongoing\))/g
    return Array.from(line.matchAll(dated), ([, name, from, about, to]) => ({
      name,
      from,
      to: to ?? null,
      approximateEnd: !!about,
      source: sources.get(source),
    }))
  })
  assert.deepEqual(googleUpdates, updates)
  assert.deepEqual(googleUpdateCoverage, { from: '2024-03-05', asOf: '2026-12-09' })
  assert.ok(log.includes('| S48 | official | A | ' + googleUpdateCoverage.asOf))
  const ongoing = GoogleUpdate.parse({ ...googleUpdates[0], to: null })
  assert.deepEqual(updatesIn({ from: '2026-12-11', to: '2026-12-12' }, [ongoing]), [ongoing])
  assert.deepEqual(updatesIn({ from: '2026-12-01', to: '2026-12-07' }, [ongoing]), [])
  const markers = googleEvents((key) => key, ['2024-03-19', '2024-03-21', '2024-04-20'])
  assert.deepEqual([...markers.byDay.keys()], ['2024-03-19'])
  assert.match(markers.byDay.get('2024-03-19')!, /core update.*spam update/)
  assert.equal(googleEvents((key) => key, ['2026-12-11'], [ongoing]).byDay.size, 1)
  const day = (date: string) => updatesIn({ from: date, to: date })
  assert.equal(day('2024-03-20').length, 2)
  assert.equal(day('2024-03-21').length, 1)
  assert.deepEqual(day('2026-02-15'), [])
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

await test('source keys isolate scopes, preserve exact paths and keep filter text out of navigation', () => {
  const make = (delta: Partial<Note>) =>
    DocumentInfo.parse({ ...entry, id: randomUUID(), note: { ...entry.note, ...delta } })
  const competitor = make({ chamber: 'competitor' })
  const rows = [entry, make({}), competitor, make({ origin: '/Kontakt' }), make({ origin: null })]
  const keys = rows.map((row) =>
    sourceKey({ kind: 'note', chamber: chamber(row), origin: row.note?.origin ?? null }),
  )
  assert.equal(new Set(keys).size, 4)
  assert.equal(keys[0], keys[1])
  assert.notEqual(keys[0], keys[2])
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
    collectNotes(workspaceId, async (n) => ({ ...(await page(n)), revision: n }), 1, true),
    { code: 'conflict' },
  )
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

await test('a brief never exposes partial results, mixed revisions or a draft on the wire', async () => {
  const rows = Array.from({ length: documentPage + 1 }, () =>
    DocumentInfo.parse({ ...entry, id: randomUUID(), note: { origin: '/shop', reviewed: true } }),
  )
  const page = (query: KnowledgeSelection, revision = 1) =>
    KnowledgePage.parse({
      workspaceId,
      revision,
      entries: query.entries.map(({ id }) => ({
        ...entry,
        id,
        body: { kind: 'note', origin: '/shop', tags: [], reviewed: true, content: 'Private' },
      })),
    })
  const seen: KnowledgeSelection[] = []
  const signal = new AbortController().signal
  const result = await selectedEntries(
    workspaceId,
    rows,
    (query) => {
      seen.push(KnowledgeSelection.parse(query))
      return Promise.resolve(page(query))
    },
    signal,
  )
  assert.deepEqual(
    seen.map((q) => q.entries.length),
    [documentPage, 1],
  )
  assert.deepEqual(
    seen.map((q) => q.revision),
    [undefined, 1],
  )
  assert.deepEqual(
    result.map((row) => row.id),
    rows.map((row) => row.id),
  )
  assert.doesNotMatch(JSON.stringify(seen), /Private|Standorte|shop|content|reviewed/)
  await assert.rejects(
    selectedEntries(workspaceId, rows, (q) => Promise.resolve(page(q, q.entries.length)), signal),
    { code: 'conflict' },
  )
  await assert.rejects(
    selectedEntries(
      workspaceId,
      rows,
      (q) =>
        q.entries.length === 1 ? Promise.reject(new Error('forbidden')) : Promise.resolve(page(q)),
      signal,
    ),
    { message: 'forbidden' },
  )
  const cancelled = new AbortController()
  await assert.rejects(
    selectedEntries(
      workspaceId,
      rows,
      (q) => {
        cancelled.abort()
        return Promise.resolve(page(q))
      },
      cancelled.signal,
    ),
    { name: 'AbortError' },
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
