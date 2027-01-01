// Programs, people and the statements of a website: who may enter, confirm, read and buy.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import { readNote, trashService } from '@crawlfoundry/core'
import {
  addStatement,
  analysisStatus,
  listStatements,
  proposeStatements,
  reviewStatements,
} from '@crawlfoundry/core/website-knowledge'
import { without } from '../agent.ts'
import { buying } from '../purchases.ts'
import { setup } from '../setup.ts'
import { briefSystem, usage } from './company-brief-fixture.ts'
import { analysing, key } from './knowledge-analysis-fixture.ts'

const fresh = () => DocumentId.parse(randomUUID())

await test('what a person enters is confirmed in its area, once', async () => {
  await using t = await setup()
  const { owner, reader, other, a, b } = t.fixture
  const add = (area: StatementArea, text: string, id = fresh()) =>
    addStatement(t.app, owner, a, { id, area, text })
  const placed = {
    ...{ offer: ['offer', 'client'], questions: ['fact', 'client'], taboos: ['rule', 'client'] },
    ...{ products_prices: ['fact', 'client'], competitors: ['fact', 'competitor'] },
  }
  for (const [area, [category, chamber]] of Object.entries(placed)) {
    const entry = await add(area as StatementArea, `Text zu ${area}`)
    assert.partialDeepStrictEqual(entry, { area, state: 'confirmed', origin: 'person', page: null })
    const note = await readNote(t.app, owner, a, entry.id)
    assert.deepEqual([note.category, note.chamber, note.reviewed], [category, chamber, true])
  }
  // The answer got lost, so the browser sends it again.
  const id = fresh()
  const [one, two] = [await add('locations', 'Köln', id), await add('locations', 'Köln', id)]
  assert.deepEqual(one, two)
  await assert.rejects(add('locations', 'Bonn', id), { code: 'conflict' })
  const row = { area: 'locations' as const, text: 'Köln' }
  await assert.rejects(addStatement(t.app, reader, a, { id: fresh(), ...row }), { code: 'forbidden' })
  await assert.rejects(addStatement(t.app, other, a, { id: fresh(), ...row }))
  assert.equal((await listStatements(t.app, owner, b, {})).total, 0)
  // An open proposal with the same words is answered by it and leaves its evidence.
  const item = { area: 'questions' as const, text: 'Ab 50 € frei.', page: '/versand', quote: '50 €' }
  assert.equal((await proposeStatements(t.app, owner, a, { items: [item] })).added, 1)
  const entry = await add('products_prices', 'Ab 50 €  FREI.')
  assert.partialDeepStrictEqual(entry, { page: '/versand', quote: '50 €', evidenceMissing: null })
  assert.equal((await listStatements(t.app, owner, a, { state: 'proposed' })).total, 0)
  assert.equal((await proposeStatements(t.app, owner, a, { items: [item] })).added, 0)
})

await test('an answer keeps its question, and a title from the words follows them', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const row = { id: fresh(), area: 'questions' as const, text: 'Zwei Tage.' }
  const entry = await addStatement(t.app, owner, a, row, { title: 'Wie lange dauert der Versand?' })
  assert.partialDeepStrictEqual(entry, { title: 'Wie lange dauert der Versand?', state: 'confirmed' })
  const change = async (id: string, text: string) => {
    const { items } = await listStatements(t.app, owner, a, {})
    const item = items.find((one) => one.id === id) ?? assert.fail()
    await reviewStatements(t.app, owner, a, { items: [{ ...key(item), action: 'edit', text }] })
    return readNote(t.app, owner, a, DocumentId.parse(id))
  }
  assert.equal((await change(row.id, 'Drei Tage.')).title, 'Wie lange dauert der Versand?')
  const plain = await addStatement(t.app, owner, a, { id: fresh(), area: 'locations', text: 'Köln' })
  assert.equal(plain.title, null)
  assert.equal((await change(plain.id, 'Bonn')).title, 'Bonn')
})

await test('a program buys an analysis only within its budget and confirms nothing', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const base = stack.use(await setup())
  const worker = stack.adopt(await base.worker(), (db) => db.close())
  const { owner, a, b } = base.fixture
  const site = await analysing({ app: base.app, worker, admin: base.admin, owner, a })
  const t = await buying(stack, {
    ...{ app: base.app, worker, admin: base.admin, fixture: base.fixture },
    // The server works on groups too, with the same played model.
    options: { connectionKey: site.secret, providers: { externalSend: site.options.send } },
    desk: { knowledgeHub: site.options.hub },
    source: () => assert.fail('No keyword order here'),
  })
  await site.pages(['/', '/preise', '/kontakt'])
  const program = await t.server.connect('mcp')
  const preview = async (who = program) =>
    t.data(PurchasePreview, await t.ask(who, '/knowledge/analysis/preview', 'knowledge_preview', {}))
  const runs = async () =>
    (await base.admin.query("SELECT FROM jobs.knowledge_analysis WHERE state<>'preview'")).rowCount

  await suite.test('a program can preview more than ten groups without buying', async () => {
    await site.pages(Array.from({ length: 102 }, (_, i) => '/info-' + i))
    const path = '/knowledge/analysis/preview'
    const offer = t.data(
      PurchasePreview,
      await t.ask(program, path, 'knowledge_preview', { pages: 101 }),
    )
    assert.equal(offer.analysis?.pages, 101)
    const paths = Array.from(
      { length: 500 },
      (_, i) => '/abc'.repeat(149) + '/' + String(i).padStart(3, '0'),
    )
    await site.pages(paths)
    const largest = t.data(
      PurchasePreview,
      await t.ask(program, path, 'knowledge_preview', { pages: 500 }),
    )
    assert.equal(largest.analysis?.pages, 500)
    const stored = await base.admin.query<{ bytes: number }>(
      'SELECT octet_length(terms::text) AS bytes FROM jobs.agent_offer WHERE id=$1',
      [largest.previewId],
    )
    assert.ok(stored.rows[0]!.bytes >= 300_000 && stored.rows[0]!.bytes <= 1_048_576)
    assert.deepEqual([await runs(), site.sent.length], [0, 0])
    await site.pages(['/', '/preise', '/kontakt'])
  })

  await suite.test('without a budget a person decides', async () => {
    const offer = await preview()
    assert.ok(offer.maximumCents > 0)
    assert.deepEqual(
      offer.analysis?.choices.map(({ group, pages }) => [group, pages]),
      [
        ['company', 2],
        ['offer', 1],
      ],
    )
    const asked = await t.confirm(program, offer.previewId)
    assert.equal(asked.state, 'waiting_approval')
    assert.deepEqual([await runs(), await usage(base.admin)], [0, []])
    const { number } = asked.approval ?? assert.fail()
    const { offerId, preview: now } = await t.people.price(owner, a, number)
    await t.people.approve(owner, a, number, {
      ...{ offerId: offerId ?? assert.fail(), maximumCents: now.maximumCents },
      ...{ supplierUsd: now.supplierUsd, confirmed: true },
    })
    assert.equal(await runs(), 1)
    const ended = await site.until(({ state }) => state === 'completed')
    assert.equal(ended.proposed, 3)
    assert.equal(site.sent.length, 1)
  })
  await suite.test('its proposals stay invisible to programs until a person decides', async () => {
    const api = await t.server.connect('api')
    const path = `/api/v1/sites/${a}/knowledge/statements`
    const read = async () => {
      const rest = await t.server.rest(api, 'GET', path)
      const tool = await t.server.call(program, 'knowledge_get', { site: a, view: 'statements' })
      assert.deepEqual([rest.status, tool.status], [200, 200], rest.text)
      assert.deepEqual(rest.body.data, tool.body.data)
      return rest.text
    }
    assert.doesNotMatch(await read(), /Satz von/)
    const notes = async () =>
      (await t.server.call(program, 'knowledge_get', { site: a, view: 'documents' })).text
    assert.doesNotMatch(await notes(), /Satz von/)
    const [first] = await site.list({ state: 'proposed' })
    await reviewStatements(base.app, owner, a, { items: [{ ...key(first!), action: 'confirm' }] })
    assert.equal((await read()).match(/Satz von [^"]+/g)?.[0], first!.text)
    assert.match(await notes(), /Satz von/)
    const other = await t.server.rest(api, 'GET', path.replace(a, b))
    assert.equal(other.status, 404)
    // The same state of the run for the app and for programs.
    const shown = await t.server.call(program, 'knowledge_get', { site: a, view: 'analysis' })
    assert.deepEqual(shown.body.data, await analysisStatus(base.app, owner, a, {}))
    const reader = await t.server.connect('mcp', { rights: without('knowledge', 'buy') })
    const limited = await t.server.call(reader, 'knowledge_get', { site: a, view: 'analysis' })
    const hidden = { state: 'completed', maximumCents: null, chargedCents: null }
    assert.partialDeepStrictEqual(limited.body.data, { run: hidden, completed: hidden })
    const readOnly = await t.server.connect('api', { rights: without('knowledge', 'buy') })
    const status = await t.server.rest(readOnly, 'GET', `/api/v1/sites/${a}/knowledge/analysis`)
    assert.deepEqual([limited.status, status.status], [200, 200])
    assert.deepEqual(status.body.data, limited.body.data)
  })
  await suite.test('no detour confirms', async () => {
    const call = (action: string, args: object) =>
      t.server.call(program, 'knowledge_save', { site: a, action, ...args })
    const added = await call('add', { documents: [{ title: 'A', text: 'Neu.', category: 'fact' }] })
    const { items } = added.body.data as { items: { id: string }[] }
    const documentId = items[0]!.id
    for (const change of [{ reviewed: true }, { text: 'Anders.', reviewed: true }])
      assert.equal((await call('change', { documentId, ...change })).status, 400)
    for (const change of [{ tags: ['neu'] }, { text: 'Anders.' }]) {
      const changed = await call('change', { documentId, ...change })
      assert.equal(changed.status, 200, changed.text)
    }
    const state = async (id: string) => (await site.list()).find((row) => row.id === id)?.state
    assert.equal(await state(documentId), 'proposed')
    // Out of the trash comes what went in.
    const api = await t.server.connect('api')
    const path = `/api/v1/sites/${a}/documents/${documentId}`
    assert.equal((await t.server.rest(api, 'DELETE', path)).status, 200)
    assert.equal(await state(documentId), undefined)
    assert.equal((await t.server.rest(api, 'POST', path + '/restore', {})).status, 200)
    assert.equal(await state(documentId), 'proposed')
    const [saved] = await site.list({ state: 'confirmed' })
    const trash = trashService(base.app)
    assert.equal((await t.server.rest(api, 'DELETE', path.replace(documentId, saved!.id))).status, 200)
    const found = await trash.named(owner, a, { kind: 'knowledge.document', items: [saved!.id] })
    await trash.restore(owner, a, { ids: found.map(({ id }) => id) })
    assert.equal(await state(saved!.id), 'confirmed')
    // A changed text is a new proposal, and changed tags leave it confirmed.
    await call('change', { documentId: saved!.id, tags: ['neu'] })
    assert.equal(await state(saved!.id), 'confirmed')
    await call('change', { documentId: saved!.id, text: 'Ganz anders.' })
    assert.equal(await state(saved!.id), 'proposed')
  })
  await suite.test('within a budget it starts, and the end of the budget stops it', async () => {
    await t.agree(program)
    site.html.set('/', '<p>Etwas Neues.</p>')
    await site.pages(['/', ...Array.from({ length: 11 }, (_, i) => `/neu-${i}`)])
    const { previewId } = await preview()
    const bought = await t.confirm(program, previewId)
    assert.notEqual(bought.state, 'waiting_approval')
    assert.deepEqual((await t.confirm(program, previewId)).runs, bought.runs)
    assert.equal(await runs(), 2)
    await site.until(({ processed }) => processed === 10)
    assert.equal(site.sent.length, 2)
    await t.setBudget(program, 'end')
    const ended = await site.until(({ state }) => state === 'failed')
    assert.equal(ended.reason, 'no_access')
    assert.equal(site.sent.length, 2)
    const again = await t.server.call(program, 'purchases_confirm', { previewId })
    assert.equal(t.data(Purchase, again).chargedCents, 1)
  })
  await suite.test('without the right to buy there is not even a price', async () => {
    for (const channel of ['api', 'mcp'] as const) {
      const poor = await t.server.connect(channel, { rights: without('knowledge', 'buy') })
      const draft = await t.ask(poor, '/knowledge/brief/preview', 'knowledge_site_buy', {
        language: 'de',
        source: { kind: 'stored' },
      })
      assert.equal(draft.status, 403, draft.text)
      const reply = await t.ask(poor, '/knowledge/analysis/preview', 'knowledge_preview', { site: a })
      assert.equal(reply.status, 403, reply.text)
    }
  })
})

await test('a paid draft needs its own mandate, and retrying an accepted preview sends once', async () => {
  await using stack = new AsyncDisposableStack()
  const base = stack.use(await setup())
  const worker = stack.adopt(await base.worker(), (db) => db.close())
  const { app, admin, fixture } = base
  const site = await briefSystem({ app, worker, admin, owner: fixture.owner }, false)
  const t = await buying(stack, {
    app,
    worker,
    admin,
    fixture,
    options: { connectionKey: site.key, providers: { externalSend: site.options.send } },
    desk: { knowledgeHub: site.options.hub },
    source: () => assert.fail('Unexpected keyword order'),
  })
  const api = await t.server.connect('api')
  const other = await t.server.connect('mcp')
  const draft = {
    language: 'de',
    source: { kind: 'document', text: 'Wir bauen Gartenmöbel aus Holz für Hausbesitzer in Tirol.' },
  }
  const preview = async () =>
    t.data(PurchasePreview, await t.ask(api, '/knowledge/brief/preview', 'knowledge_site_buy', draft))
  const blocked = await preview()
  assert.equal(blocked.state, 'check_unavailable')
  assert.equal(blocked.reason, 'no_budget')
  assert.ok(blocked.previewId)
  const confirm = (previewId: string) => t.ask(api, '/purchases', 'purchases_confirm', { previewId })
  const denied = await confirm(blocked.previewId)
  assert.equal(denied.body.error, 'limit_reached', denied.text)
  assert.equal(site.sent.length, 0)
  await t.agree(api, { groups: ['knowledge'] })
  const offer = await preview()
  assert.equal(offer.state, 'ready')
  assert.ok(offer.previewId)
  const foreign = await t.ask(other, '/purchases', 'purchases_confirm', { previewId: offer.previewId })
  assert.equal(foreign.status, 404, foreign.text)
  assert.equal(site.sent.length, 0)
  const first = t.data(Purchase, await confirm(offer.previewId))
  const again = t.data(Purchase, await confirm(offer.previewId))
  assert.equal(first.previewId, offer.previewId)
  assert.equal(again.previewId, first.previewId)
  assert.equal(site.sent.length, 1)
  assert.equal((await usage(admin)).length, 1)
})
