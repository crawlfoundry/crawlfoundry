import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { listStatements, reviewStatements } from '@crawlfoundry/core/website-knowledge'
import { sample } from '@crawlfoundry/contracts/agent/knowledge-api'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { deleteDocument, readNote, searchNotes, trashService } from '@crawlfoundry/core'
import { companyOverview, decideCompany } from '@crawlfoundry/core/company'
import { agentServer, without, type Reply } from '../agent.ts'
import { prepare } from '../capabilities/knowledge.ts'
import { setup } from '../setup.ts'

const dataOf = <T>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
type Row = { id: string; title: string; reviewed: boolean; version: number }
type Rows = { items: Row[] }

await test('a connection keeps the knowledge about a client', async (suite) => {
  await using t = await setup()
  const { app: db } = t
  const { a, b, org, customerA, owner, reader } = t.fixture
  await prepare({ admin: t.admin, app: db, owner, site: a, org, customer: customerA })
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const call = (tool: string, args: object) => server.call(program, tool, { site: a, ...args })
  const save = (action: string, args: object) => call('knowledge_save', { action, ...args })
  const base = (site: string = a) => `/api/v1/sites/${site}/documents`

  await suite.test('what an agent writes waits for a person and says where it is from', async () => {
    const documents = [
      { title: 'Versandkosten', text: 'Ab 50 Euro frei.', category: 'fact', tags: ['versand'] },
      { title: 'Du oder Sie', text: 'Wir duzen.', category: 'rule' },
    ]
    const { items } = dataOf<Rows>(await save('add', { documents }))
    assert.deepEqual(
      items.map(({ title, reviewed, version }) => [title, reviewed, version]),
      [
        ['Versandkosten', false, 0],
        ['Du oder Sie', false, 0],
      ],
    )
    const open = dataOf<Rows>(await call('knowledge_get', { view: 'documents', state: 'open' }))
    assert.deepEqual(open.items, [])
    const context = await call('project_context', {})
    assert.equal(context.status, 200, context.text)
    assert.doesNotMatch(context.text, /Versandkosten|Wir duzen/)
    assert.equal(
      (await call('knowledge_get', { view: 'document', documentId: items[0]!.id })).status,
      404,
    )
    // All or none.
    const before = (await searchNotes(db, owner, a, {})).total
    const broken = [documents[0], { ...documents[1], validFrom: '2027-02-01', validUntil: '2027-01-01' }]
    assert.equal((await save('add', { documents: broken })).status, 400)
    assert.equal((await searchNotes(db, owner, a, {})).total, before)
  })

  await suite.test('REST and MCP share proposals and only people can confirm', async () => {
    const api = await server.connect('api')
    const root = '/api/v1/sites/' + a + '/knowledge'
    const items = [{ area: 'locations', text: 'Standort Köln', page: '/kontakt', quote: 'Köln' }]
    assert.deepEqual(dataOf(await server.rest(api, 'POST', root + '/statements', { items })), {
      added: 1,
    })
    assert.deepEqual(dataOf(await save('propose', { items })), { added: 0 })
    assert.doesNotMatch((await call('knowledge_get', { view: 'statements' })).text, /Standort Köln/)
    assert.equal((await save('propose', { items, confirmed: true })).status, 400)
    assert.equal(
      (await server.rest(api, 'GET', '/api/v1/sites/' + b + '/knowledge/statements')).status,
      404,
    )
    const offer = (await listStatements(db, owner, a, { area: 'locations' })).items.find(
      (row) => row.text === 'Standort Köln',
    )
    assert.ok(offer)
    const { id, version, field } = offer
    await reviewStatements(db, owner, a, {
      items: [{ id, version, field, action: 'confirm', text: 'Unser Standort ist Köln' }],
    })
    for (const result of [
      await server.rest(api, 'GET', root + '/statements?area=locations'),
      await call('knowledge_get', { view: 'statements', area: 'locations' }),
    ]) {
      const rows = dataOf<{ items: { text: string; edit?: string }[] }>(result).items
      assert.equal(rows.find((row) => row.text === 'Unser Standort ist Köln')?.edit, 'other')
      assert.doesNotMatch(result.text, /edited_by|editedBy/)
    }
    const quote = await call('knowledge_preview', { language: 'de' })
    assert.equal(quote.status, 200, quote.text)
    assert.match(quote.text, /no_audit/)
    const limited = await server.connect('api', { rights: without('knowledge', 'buy') })
    assert.equal((await server.rest(limited, 'POST', root + '/analysis/preview', {})).status, 403)
  })

  await suite.test('a change touches only its fields, and nobody is overwritten', async () => {
    const id = sample.document
    const read = () => readNote(db, owner, a, DocumentId.parse(id))
    const first = await read()
    assert.equal(first.reviewed, true)
    const [tagged] = dataOf<Rows>(
      await save('change', { documentId: id, version: first.version, tags: ['porto'] }),
    ).items
    assert.deepEqual([tagged?.reviewed, tagged?.version], [true, first.version + 1])
    const second = await read()
    assert.deepEqual([second.content, second.category], [first.content, first.category])
    const late = await save('change', { documentId: id, version: first.version, text: 'Neu.' })
    assert.deepEqual([late.status, late.body.error], [409, 'conflict'])
    // Sent twice, the second one finds nothing left to do.
    const again = { documentId: id, text: 'Versand ab 60 Euro frei.' }
    const [one] = dataOf<Rows>(await save('change', again)).items
    const [two] = dataOf<Rows>(await save('change', again)).items
    assert.deepEqual([one?.reviewed, two], [false, one])
  })

  await suite.test('a deleted entry is gone everywhere and comes back whole', async () => {
    const id = sample.second
    const names = async () => {
      const list = dataOf<Rows>(await call('knowledge_get', { view: 'documents' }))
      const context = await call('project_context', {})
      assert.equal(context.status, 200, context.text)
      const overview = await call('site_overview', {})
      const known = JSON.stringify(overview.body).match(/"entries","value":(\d+)/)?.[1]
      return { list: list.items.some((row) => row.id === id), context: context.text.includes(id), known }
    }
    const kept = dataOf<object>(await call('knowledge_get', { view: 'document', documentId: id }))
    const shown = await names()
    const writer = await server.connect('api')
    const gone = dataOf<{ kind: string; label: string }>(
      await server.rest(writer, 'DELETE', `${base()}/${id}`),
    )
    assert.deepEqual([gone.kind, gone.label], ['knowledge.document', 'Rückgabe'])
    assert.deepEqual(dataOf(await server.rest(writer, 'DELETE', `${base()}/${id}`)), gone)
    const hidden = await names()
    assert.deepEqual([shown.list, hidden.list, hidden.context], [true, false, false])
    if (shown.known) assert.equal(Number(hidden.known), Number(shown.known) - 1)
    const missing = await call('knowledge_get', { view: 'briefing', ids: [id] })
    assert.equal(missing.status, 404)
    dataOf(await server.rest(writer, 'POST', `${base()}/${id}/restore`, {}))
    assert.deepEqual(dataOf(await call('knowledge_get', { view: 'document', documentId: id })), kept)
    const keeper = await server.connect('api', { rights: without('knowledge', 'delete') })
    assert.equal((await server.rest(keeper, 'DELETE', `${base()}/${id}`)).status, 403)
    assert.equal((await server.rest(writer, 'DELETE', `${base(b)}/${id}`)).status, 404)
  })

  await suite.test('a note deleted in the app can be brought back by a connection', async () => {
    const id = DocumentId.parse(sample.spare)
    const { version } = await readNote(db, owner, a, id)
    await deleteDocument(db, owner, a, { id, kind: 'note', version, confirmed: true })
    const trash = await trashService(db).list(owner, a, { kinds: ['knowledge.document'] })
    assert.ok(trash.items.some(({ item }) => item === id))
    const writer = await server.connect('api')
    dataOf(await server.rest(writer, 'POST', `${base()}/${id}/restore`, {}))
    assert.equal((await readNote(db, reader, a, id)).title, 'Alte Preise')
  })

  await suite.test(
    'the first profile also waits for a person and programs cannot see a proposal',
    async () => {
      const profile = {
        ...{ brand: 'Gartenbau Beispiel', offer: 'Rosen und Stauden.', audience: 'Hobbygärtner.' },
      }
      type Saved = {
        result: string
        profile: { offer: string }
        proposal: { statements: object[] } | null
      }
      const store = async (fields: object) =>
        dataOf<Saved>(await call('knowledge_save', { action: 'profile', ...fields }))
      const source = { source: 'site_pages', ref: 'https://garten.example/', quote: profile.offer }
      const first = await store({ ...profile, sources: [source] })
      assert.deepEqual([first.result, first.profile, first.proposal], ['proposed', null, null])
      const pending = (await companyOverview(db, owner, a)).proposal
      assert.ok(pending)
      await decideCompany(db, owner, a, {
        decision: 'accept',
        proposalId: pending.id,
        documentId: DocumentId.parse(randomUUID()),
        version: null,
        title: profile.brand,
        profile: { ...profile, kind: 'profile', tone: null },
        goal: null,
      })
      assert.equal((await store(profile)).result, 'same')
      const change = { offer: 'Rosen, Stauden und Pflege.' }
      const unproven = await call('knowledge_save', { action: 'profile', ...change })
      assert.deepEqual(
        [unproven.status, unproven.body.fields],
        [400, [{ path: 'sources', issue: 'required' }]],
      )
      const sources = [
        { source: 'site_pages', ref: 'https://garten.example/pflege', quote: 'Wir pflegen Rosen' },
      ]
      const proposed = await store({ ...change, sources })
      assert.deepEqual([proposed.result, proposed.profile.offer], ['proposed', profile.offer])
      // The app shows it to a person, who decides.
      assert.ok((await companyOverview(db, owner, a)).proposal)
      const seen = dataOf<Saved>(await call('knowledge_get', { view: 'profile' }))
      assert.equal(seen.proposal, null)
      assert.equal(proposed.proposal, null)

      const words = [{ avoid: 'günstig', use: 'preiswert' }]
      const tooMany = Array.from({ length: 101 }, (_, i) => ({ avoid: 'word' + i, use: null }))
      assert.equal((await save('profile', { words: tooMany, sources })).status, 400)
      assert.equal((await store({ words, sources })).result, 'proposed')
      const review = (await companyOverview(db, owner, a)).proposal
      assert.ok(review)
      assert.deepEqual(review.body.wordList, { words, sources })
      assert.ok(!('words' in (await store(profile)).profile))
      const current = (await companyOverview(db, owner, a)).profile
      assert.ok(current)
      const oldEditor = {
        decision: 'accept',
        proposalId: review.id,
        documentId: current.id,
        version: current.version,
        title: profile.brand,
        profile: { ...profile, kind: 'profile', tone: null },
        goal: null,
      } as const
      await assert.rejects(decideCompany(db, owner, a, oldEditor), {
        code: 'invalid_request',
        details: { fields: [{ path: 'profile.words', issue: 'required' }] },
      })
      const unchanged = await companyOverview(db, owner, a)
      assert.deepEqual(unchanged.profile, current)
      assert.deepEqual(unchanged.proposal, review)
      await decideCompany(db, owner, a, {
        ...oldEditor,
        profile: { ...oldEditor.profile, words },
      })
      assert.equal((await store({ words })).result, 'same')
      const confirmed = dataOf<Saved>(await call('knowledge_get', { view: 'profile' }))
      assert.partialDeepStrictEqual(confirmed.profile, { words })
      const api = await server.connect('api')
      const root = '/api/v1/sites/' + a
      const read = dataOf<Saved>(await server.rest(api, 'GET', root + '/company-profile'))
      assert.deepEqual(read.profile, confirmed.profile)
      const oversized = Array.from({ length: 100 }, () => ({
        avoid: '花'.repeat(80),
        use: '字'.repeat(80),
      }))
      assert.equal((await save('profile', { words: oversized, sources })).status, 413)
      const input = { text: 'Das ist günstig.' }
      for (const reply of [
        await server.rest(api, 'POST', root + '/content/checks', input),
        await call('content_check', input),
      ]) {
        assert.partialDeepStrictEqual(dataOf<object>(reply), {
          conflicts: [
            {
              kind: 'word',
              avoid: 'günstig',
              use: 'preiswert',
              paragraph: 1,
              position: { start: 8, length: 7 },
              replacement: 'preiswert',
            },
          ],
        })
      }
    },
  )

  await suite.test('several entries at once share the room of one answer', async () => {
    const long = (title: string) => ({ title, text: title + ' ' + 'x'.repeat(30_000) })
    const { items } = dataOf<Rows>(await save('add', { documents: ['A', 'B', 'C'].map(long) }))
    const ids = [sample.document, ...items.map(({ id }) => id)]
    assert.equal((await call('knowledge_get', { view: 'briefing', ids })).status, 404)
    const current = await readNote(db, owner, a, DocumentId.parse(sample.document))
    await reviewStatements(db, owner, a, {
      items: [current, ...items.map(({ id, version }) => ({ documentId: id, version }))].map(
        ({ documentId, version }) => ({
          id: DocumentId.parse(documentId),
          field: null,
          version,
          action: 'confirm' as const,
        }),
      ),
    })
    const reply = await call('knowledge_get', { view: 'briefing', ids, includeProfile: true })
    assert.partialDeepStrictEqual(dataOf<object>(reply), {
      profile: { words: [{ avoid: 'günstig', use: 'preiswert' }] },
    })
    const { documents } = dataOf<{ documents: { shortened: boolean }[] }>(reply)
    assert.deepEqual(
      documents.map(({ shortened }) => shortened),
      [false, true, true, true],
    )
    assert.ok(JSON.stringify(reply.body).length < 60_000)
  })
})
