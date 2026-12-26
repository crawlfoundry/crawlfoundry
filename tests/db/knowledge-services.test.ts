import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { KnowledgeSave } from '@crawlfoundry/contracts/agent/knowledge'
import { CompanyProposalId } from '@crawlfoundry/contracts/company'
import { DocumentId, Note } from '@crawlfoundry/contracts/documents'
import {
  changeModule,
  changeNotes,
  exportNotes,
  exportService,
  exportSources,
  importNote,
  knowledgeProfile,
  readNote,
  saveNotes,
  saveProfile,
  searchNotes,
  storeDocument,
  trashService,
} from '@crawlfoundry/core'
import { decideCompany } from '@crawlfoundry/core/company'
import { readCompanyPage } from '@crawlfoundry/core/company-brief'
import { work } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

await test('knowledge is found, written, changed and exported, and only people mark it as reviewed', async (suite) => {
  await using t = await setup()
  const { app: db } = t
  const { a, b, owner, editor, reader, other } = t.fixture
  type Draft = KnowledgeSave['documents'][number]
  const write = async (...documents: Draft[]) =>
    (await saveNotes(db, editor, a, { documents })).documents
  const review = async (id: DocumentId) => {
    const { version, title, ...row } = await readNote(db, owner, a, id)
    const body = Note.parse({
      ...{ kind: 'note', category: row.category ?? undefined, chamber: row.chamber ?? undefined },
      ...{ content: row.content, origin: row.origin, tags: row.tags, reviewed: true },
    })
    await storeDocument(db, owner, a, { id, version, title, body, maximumCents: 0 })
  }

  await suite.test('search puts the title before the text and names the place', async () => {
    await write(
      { title: 'Lieferung', content: 'Wir liefern in ganz Tirol.', tags: ['versand'], category: 'fact' },
      {
        title: 'Werkstatt',
        content:
          'Eigene Werkstatt.\n\n' + 'Holz aus der Region. '.repeat(40) + 'Lieferung nach Absprache.',
        category: 'fact',
      },
      { title: '100 % Teakholz', content: 'Nur geprüftes Holz.', chamber: 'industry' },
    )
    const found = await searchNotes(db, reader, a, { q: 'lieferung' })
    assert.deepEqual(
      found.items.map(({ title }) => title),
      ['Lieferung', 'Werkstatt'],
    )
    assert.match(found.items[1]!.excerpt, /Lieferung nach Absprache/)
    const titles = async (query: Parameters<typeof searchNotes>[3]) =>
      (await searchNotes(db, reader, a, query)).items.map(({ title }) => title).sort()
    assert.deepEqual(await titles({ tag: 'versand' }), ['Lieferung'])
    assert.deepEqual(await titles({ chamber: 'industry' }), ['100 % Teakholz'])
    assert.deepEqual(await titles({ category: 'unknown' }), ['100 % Teakholz'])
    // The sign is text here, not a placeholder.
    assert.deepEqual(await titles({ q: '100 %' }), ['100 % Teakholz'])
    assert.deepEqual(await titles({ q: 'holz region' }), ['Werkstatt'])
    const page = await searchNotes(db, reader, a, { limit: 1, offset: 1 })
    assert.deepEqual([page.total, page.items.length], [3, 1])
    assert.equal((await searchNotes(db, owner, b, {})).total, 0)
    await assert.rejects(searchNotes(db, other, a, {}), { code: 'not_found' })
  })

  await suite.test('a long note opens in parts', async () => {
    const [note] = await write({ title: 'Lang', content: 'a'.repeat(24_000) + 'Ende' })
    const read = (part?: number) => readNote(db, reader, a, note!.documentId, part)
    assert.deepEqual([(await read()).parts, (await read(2)).content], [2, 'Ende'])
    await assert.rejects(read(3), { code: 'not_found' })
    await assert.rejects(readNote(db, owner, b, note!.documentId), { code: 'not_found' })
  })

  await suite.test('a replaced note needs a new review, and all are stored or none', async () => {
    const [note] = await write({ title: 'Öffnungszeiten', content: 'Montag bis Freitag.' })
    const id = note!.documentId
    assert.equal(note!.reviewed, false)
    await review(id)
    assert.equal((await readNote(db, owner, a, id)).reviewed, true)
    const next = { documentId: id, title: 'Öffnungszeiten', content: 'Auch Samstag.' }
    await assert.rejects(write({ title: 'Neu', content: 'Nie gespeichert.' }, { ...next, version: 0 }), {
      code: 'conflict',
    })
    assert.equal((await searchNotes(db, owner, a, { q: 'nie gespeichert' })).total, 0)
    const [stored] = await write({ ...next, version: 1 })
    assert.deepEqual([stored!.version, stored!.reviewed], [2, false])
    await assert.rejects(saveNotes(db, reader, a, { documents: [{ title: 'Neu', content: 'Text' }] }), {
      code: 'forbidden',
    })
  })

  await suite.test('bulk changes keep a review for tags and drop it for a new meaning', async () => {
    const [one, two] = await write(
      { title: 'Eins', content: 'Eins', tags: ['alt', 'team'] },
      { title: 'Zwei', content: 'Zwei' },
    )
    const ids = [one!.documentId, two!.documentId]
    await review(ids[0]!)
    const change = async (values: Omit<Parameters<typeof changeNotes>[3], 'ids'>, of = ids) =>
      (await changeNotes(db, editor, a, { ids: of, ...values })).documents.map(
        ({ version, reviewed }) => [version, reviewed],
      )
    assert.deepEqual(await change({ addTags: ['neu'], removeTags: ['alt'] }), [
      [2, true],
      [1, false],
    ])
    assert.deepEqual((await readNote(db, owner, a, ids[0]!)).tags, ['team', 'neu'])
    // Nothing to do, so no new version.
    assert.deepEqual(await change({ addTags: ['neu'] }), [
      [2, true],
      [1, false],
    ])
    assert.deepEqual(await change({ validUntil: '2027-01-31', category: 'fact' }), [
      [3, false],
      [2, false],
    ])
    assert.deepEqual(await change({ validUntil: null }, [ids[0]!]), [[4, false]])
    await assert.rejects(change({ validFrom: '2027-02-01' }), { code: 'invalid_request' })
    await assert.rejects(change({ addTags: ['x'] }, [ids[0]!, DocumentId.parse(randomUUID())]), {
      code: 'not_found',
    })
    assert.ok(!(await readNote(db, owner, a, ids[0]!)).tags.includes('x'))
  })

  await suite.test('a file and a page become an unreviewed note with their source', async () => {
    const bytes = Buffer.from('# Über uns\n\nFamilienbetrieb in Tirol.')
    const { documents } = await importNote(
      db,
      editor,
      a,
      { name: 'firma.md', bytes },
      { tags: ['datei'] },
    )
    const file = await readNote(db, owner, a, documents[0]!.documentId)
    assert.deepEqual(
      [file.title, file.origin, file.tags, file.reviewed],
      ['firma', 'firma.md', ['datei'], false],
    )
    await assert.rejects(importNote(db, reader, a, { name: 'a.md', bytes }), { code: 'forbidden' })
    await assert.rejects(importNote(db, editor, a, { name: 'a.exe', bytes: Buffer.from([1, 0, 2]) }), {
      code: 'invalid_request',
    })
    await assert.rejects(
      importNote(db, editor, a, { name: 'a.txt', bytes: Buffer.alloc(5_000_001, 97) }),
      { code: 'too_large' },
    )
    await assert.rejects(
      importNote(db, editor, a, { name: 'a.txt', bytes: Buffer.alloc(150_001, 97) }),
      { code: 'too_large' },
    )

    const worker = await t.worker()
    await work.markSiteCrawl(worker, true)
    const stop = new AbortController()
    const loop = (async () => {
      while (!stop.signal.aborted)
        if (
          !(await readCompanyPage(
            worker,
            ({ path }) =>
              Promise.resolve({
                ...{ ok: true, path, status: 200, redirects: 0 },
                html: '<title>Presse</title><nav>Menü</nav><main><h2>Preis</h2><p>Bester Betrieb 2025.</p></main>',
              }),
            stop.signal,
          ))
        )
          await delay(50)
    })()
    try {
      // Knowledge may come from another website, a check of a text may not.
      const { documents } = await importNote(db, editor, a, { url: 'https://presse.auditfixture/preis' })
      const page = await readNote(db, owner, a, documents[0]!.documentId)
      assert.deepEqual([page.title, page.origin], ['Presse', 'https://presse.auditfixture/preis'])
      assert.match(page.content, /## Preis\n\nBester Betrieb 2025\./)
      await assert.rejects(importNote(db, editor, a, { url: 'https://10.0.0.1/' }), {
        code: 'invalid_request',
      })
    } finally {
      stop.abort()
      await loop
      await worker.close()
    }
  })

  await suite.test('the same filters lead to Markdown, JSON and a table', async () => {
    const md = await exportNotes(db, reader, a, { tag: 'versand' }, 'md')
    assert.match(md.text, /^---\ntitle: "Lieferung"\ncategory: "fact"\n[\s\S]*\n---\n\nWir liefern/)
    const json: unknown = JSON.parse((await exportNotes(db, reader, a, {}, 'json')).text)
    assert.ok(Array.isArray(json))
    assert.equal(json.length, (await searchNotes(db, reader, a, {})).total)
    const files = exportService(db, exportSources(db))
    const file = await files.create(reader, a, {
      ...{ kind: 'knowledge.documents', format: 'xlsx', filter: { tag: 'versand' } },
    })
    assert.equal(file.rows, 1)
  })

  await suite.test('the trash hides a note everywhere and gives it back unchanged', async () => {
    const [note] = await write({ title: 'Weg damit', content: 'Zum Löschen.' })
    const id = note!.documentId
    const trash = trashService(db)
    const put = (actor = owner, ids = [id]) =>
      trash.put(actor, a, { kind: 'knowledge.document', items: ids })
    await assert.rejects(put(reader), { code: 'forbidden' })
    // As in the app, only an owner or administrator takes knowledge away.
    await assert.rejects(put(editor), { code: 'not_found' })
    await put()
    await assert.rejects(readNote(db, owner, a, id), { code: 'not_found' })
    assert.equal((await searchNotes(db, owner, a, { q: 'Weg damit' })).total, 0)
    await assert.rejects(write({ documentId: id, version: 0, title: 'Weg', content: 'Neu' }), {
      code: 'conflict',
    })
    await assert.rejects(changeNotes(db, editor, a, { ids: [id], addTags: ['x'] }), {
      code: 'not_found',
    })
    const [entry] = (await trash.list(owner, a, { kinds: ['knowledge.document'] })).items
    await trash.restore(owner, a, { ids: [entry!.id] })
    assert.equal((await readNote(db, owner, a, id)).content, 'Zum Löschen.')
  })

  await suite.test(
    'the first profile is created, every later change is a proposal with sources',
    async () => {
      assert.equal((await knowledgeProfile(db, reader, a)).profile, null)
      const first = {
        ...{ brand: 'Garten Beispiel', audience: 'Privatkunden', offer: 'Wir pflegen Gärten.' },
        goal: 'Mehr Anfragen aus Innsbruck',
      }
      await assert.rejects(saveProfile(db, editor, a, first), { code: 'forbidden' })
      await assert.rejects(saveProfile(db, owner, a, { brand: 'Nur Name' }), { code: 'invalid_request' })
      const created = await saveProfile(db, owner, a, first)
      assert.equal(created.result, 'created')
      assert.equal(created.profile?.brand, 'Garten Beispiel')
      assert.deepEqual(
        created.goals.map(({ content, reviewed }) => [content, reviewed]),
        [['Mehr Anfragen aus Innsbruck', false]],
      )
      // The profile counts as knowledge but cannot go into the trash.
      await assert.rejects(
        trashService(db).put(owner, a, { kind: 'knowledge.document', items: [created.profile.id] }),
        { code: 'not_found' },
      )

      const offer = 'Wir pflegen Gärten und Terrassen. '.repeat(30).trim()
      await assert.rejects(saveProfile(db, editor, a, { offer }), { code: 'invalid_request' })
      const sources = [
        { source: 'site_pages', ref: 'https://garten.example/', quote: 'Terrassen' },
      ] as const
      const proposed = await saveProfile(db, editor, a, { offer, sources: [...sources] })
      assert.equal(proposed.result, 'proposed')
      assert.equal(proposed.profile?.offer, 'Wir pflegen Gärten.')
      const { proposal } = proposed
      assert.ok(proposal && proposal.body.statements.length > 1)
      assert.ok(proposal.body.statements.every(({ text }) => text.length <= 600))
      assert.equal(proposal.body.statements.map(({ text }) => text).join(' '), offer)
      // The same proposal twice stays one. Only a person decides about it.
      assert.equal(
        (await saveProfile(db, editor, a, { offer, sources: [...sources] })).proposal?.id,
        proposal.id,
      )
      await decideCompany(db, owner, a, {
        ...{ proposalId: CompanyProposalId.parse(proposal.id), decision: 'reject', note: null },
      })
      assert.equal((await knowledgeProfile(db, owner, a)).proposal, null)
    },
  )

  await suite.test('a closed knowledge area answers nothing', async () => {
    await changeModule(db, owner, a, {
      ...{ feature: 'knowledge', level: 'organization', enabled: false, version: 0 },
    })
    await assert.rejects(searchNotes(db, owner, a, {}), { code: 'forbidden' })
    await assert.rejects(write({ title: 'Neu', content: 'Text' }), { code: 'forbidden' })
    await assert.rejects(knowledgeProfile(db, owner, a), { code: 'forbidden' })
  })
})
