import assert from 'node:assert/strict'
import { test } from 'node:test'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { agentServer, type Reply } from '../agent.ts'
import { setup } from '../setup.ts'
import { world } from './keyword-discovery-fixture.ts'

// What a program changes about the keywords of a research: hidden ones, topics of its own and a note.
type Topic = { id: string; name: string; own: boolean; count: number }
type Edited = { changed: number; topic: { id: string; name: string } | null }
const data = <T = Record<string, unknown>>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
const refused = ({ status, body }: Reply) => [status, body.error]

await test('a program hides keywords and keeps topics of its own while the research grows', async () => {
  await using t = await setup()
  await using w = await world(t)
  await using server = await agentServer(t, { discovery: { autocomplete: { direct: 'google-web' } } })
  const mcp = await server.connect('mcp')
  const api = await server.connect('api')
  const call = (name: string, args: object, program = mcp) => server.call(program, name, args)
  const site = `/api/v1/sites/${t.fixture.a}`
  const seeds = { seeds: ['Kaffeemaschine'], market: 'DE', language: 'de' }
  const { run } = data<{ run: number }>(await call('research_start', { action: 'start', ...seeds }))
  await w.drain()
  const base = `${site}/research-runs/${run}`
  const edit = async (action: string, args: object) =>
    data<Edited>(await call('research_save', { action, run, ...args }))
  const keywords = async (filter = {}) => {
    const reply = await call('research_get', { view: 'keywords', run, filter, limit: 100 })
    return data<{ items: { phrase: string; topic: string | null }[] }>(reply).items
  }
  const names = async (filter = {}) => (await keywords(filter)).map(({ phrase }) => phrase.toLowerCase())
  const topics = async () => {
    const reply = await call('research_get', { view: 'topics', run, limit: 100 })
    return data<{ unassigned: number; items: Topic[] }>(reply)
  }
  const summary = async () => data(await call('research_get', { view: 'summary', run }))

  const all = await names()
  const one = 'kaffeemaschine test'
  assert.ok(all.includes(one) && all.length > 4, all.join())
  const members = async () => {
    const { unassigned, items } = await topics()
    return items.reduce((sum, { count }) => sum + count, unassigned)
  }
  assert.equal(await members(), all.length)

  const withoutOne = all.filter((phrase) => phrase !== one)
  assert.deepEqual(await names({ except: [one.toUpperCase()] }), withoutOne)
  assert.deepEqual(await names({ tab: 'new' }), all)
  const unassigned = (await keywords()).filter((row) => row.topic === null)
  assert.deepEqual(await keywords({ topics: [null] }), unassigned)
  for (const filter of [{ tab: 'unknown' }, { topics: Array(21).fill(null) }, { except: [''] }]) {
    const invalid = await call('research_get', { view: 'keywords', run, filter })
    assert.deepEqual(refused(invalid), [400, 'invalid_request'])
  }

  // Hidden keywords are gone everywhere and nothing is lost.
  assert.equal((await edit('mark', { phrases: [one], hidden: true })).changed, 1)
  assert.equal((await edit('mark', { phrases: [one], hidden: true })).changed, 0)
  assert.deepEqual(
    await names(),
    all.filter((phrase) => phrase !== one),
  )
  assert.deepEqual(await names({ hidden: true }), [one])
  assert.equal(await members(), all.length - 1)
  const { keywords: shown, hidden } = await summary()
  assert.deepEqual([shown, hidden], [all.length - 1, 1])
  const file = data<{ rows: number }>(await server.rest(api, 'GET', base + '/export?format=csv'))
  assert.equal(file.rows, all.length - 1)
  const detail = await server.rest(api, 'GET', `${base}/keywords/${encodeURIComponent(one)}`)
  assert.equal(data<{ keyword: { hidden: boolean } }>(detail).keyword.hidden, true)
  const saved = await call('research_save', {
    action: 'save',
    run,
    filter: { include: ['kaffeemaschine'] },
  })
  assert.equal(data<{ added: number }>(saved).added, all.length - 1)
  assert.deepEqual(await names({ tab: 'new' }), [])
  const shownAgain = await server.rest(api, 'PATCH', base + '/keywords', {
    filter: { hidden: true },
    hidden: false,
  })
  assert.equal(data<Edited>(shownAgain).changed, 1)
  assert.deepEqual((await names()).sort(), [...all].sort())

  // A topic of its own takes keywords from the computed ones, once.
  const tests = { topicName: 'Tests', filter: { include: ['test'] } }
  const added = await edit('topic_add', tests)
  const own = added.topic ?? assert.fail()
  assert.ok(added.changed > 0)
  assert.deepEqual(await edit('topic_add', tests), { changed: 0, topic: own })
  const tested = async () =>
    (await keywords()).filter(({ topic }) => topic === 'Tests').map(({ phrase }) => phrase.toLowerCase())
  assert.deepEqual((await tested()).sort(), all.filter((phrase) => phrase.includes('test')).sort())
  assert.deepEqual((await names({ topics: [own.id] })).sort(), (await tested()).sort())
  const skipped = await server.rest(api, 'PATCH', base + '/keywords', {
    filter: { topics: [own.id], except: await tested() },
    hidden: true,
  })
  assert.equal(data<Edited>(skipped).changed, 0)
  const mine = (await topics()).items.filter((topic) => topic.own)
  assert.deepEqual(
    mine.map(({ id, name, count }) => [id, name, count]),
    [[own.id, 'Tests', added.changed]],
  )
  assert.equal(await members(), all.length)
  data(await call('research_start', { action: 'extend', run, seeds: ['Espressomaschine'] }))
  await w.drain()
  assert.ok((await names()).length > all.length)
  assert.equal((await tested()).length, added.changed)

  // An empty topic exists too. A name belongs to one topic.
  const empty = data<Edited>(await server.rest(api, 'POST', base + '/topics', { topicName: 'Später' }))
  assert.equal(empty.changed, 0)
  const later = `${base}/topics/${empty.topic?.id}`
  assert.deepEqual(refused(await server.rest(api, 'PATCH', later, { topicName: 'tests' })), [
    409,
    'duplicate',
  ])
  assert.equal(data(await server.rest(api, 'PATCH', later, { topicName: 'Ideen' })).name, 'Ideen')

  // Deleted, its keywords show the computed topic. Back from the trash it has them again, except
  // for one that got another topic of its own meanwhile.
  const tag = `${base}/topics/${own.id}`
  const other = data<{ run: number }>(
    await call('research_start', { action: 'start', ...seeds, seeds: ['Zaun'] }),
  )
  const elsewhere = `${site}/research-runs/${other.run}/topics/${own.id}`
  const gone = [404, 'not_found']
  assert.deepEqual(refused(await server.rest(api, 'DELETE', elsewhere)), gone)
  assert.equal(data(await server.rest(api, 'DELETE', tag)).label, 'Tests')
  assert.deepEqual(refused(await server.rest(api, 'DELETE', tag)), gone)
  assert.deepEqual(refused(await server.rest(api, 'PATCH', tag, { topicName: 'Neu' })), gone)
  assert.deepEqual(await tested(), [])
  assert.deepEqual(refused(await server.rest(api, 'POST', elsewhere + '/restore', {})), gone)
  assert.equal((await edit('mark', { phrases: [one], topic: 'Ideen' })).topic?.id, empty.topic?.id)
  data(await server.rest(api, 'POST', tag + '/restore', {}))
  assert.equal((await tested()).length, added.changed - 1)
  assert.equal((await edit('mark', { phrases: [one], topic: null })).changed, 1)
  const back = (await keywords()).find(({ phrase }) => phrase.toLowerCase() === one)
  assert.ok(back?.topic !== 'Ideen' && back?.topic !== 'Tests')

  const noted = await call('research_save', { action: 'run', run, note: 'Für den Ratgeber.\nTeil 1' })
  assert.equal(data(noted).note, 'Für den Ratgeber.\nTeil 1')
  assert.equal((await summary()).note, 'Für den Ratgeber.\nTeil 1')
  assert.equal(data(await server.rest(api, 'PATCH', base, { note: null })).note, null)
})

await test('only who may change research edits it, and only on its website', async () => {
  await using t = await setup()
  await using w = await world(t)
  await using server = await agentServer(t, { discovery: { autocomplete: { direct: 'google-web' } } })
  const mcp = await server.connect('mcp')
  const seeds = { seeds: ['Kaffeemaschine'], market: 'DE', language: 'de' }
  const start = await server.call(mcp, 'research_start', { action: 'start', ...seeds })
  const { run } = data<{ run: number }>(start)
  await w.drain()
  const hide = { action: 'mark', run, phrases: ['kaffeemaschine test'], hidden: true }
  const reader = await server.connect('mcp', { rights: presetRights('view') })
  assert.deepEqual(refused(await server.call(reader, 'research_save', hide)), [403, 'forbidden'])
  const unknown = { ...hide, phrases: ['kaffeemaschine test', 'teekanne'] }
  assert.deepEqual(refused(await server.call(mcp, 'research_save', unknown)), [404, 'not_found'])
  for (const wrong of [
    { action: 'mark', run, hidden: true },
    { action: 'mark', run, phrases: ['kaffeemaschine test'] },
    { ...hide, filter: {} },
    { action: 'topic_add', run, topicName: 'x'.repeat(65) },
  ])
    assert.deepEqual(refused(await server.call(mcp, 'research_save', wrong)), [400, 'invalid_request'])
  const { rows } = await t.admin.query<{ hidden: number }>(
    'SELECT count(*) FILTER (WHERE hidden)::int AS hidden FROM data.discovery_candidate',
  )
  assert.deepEqual(rows, [{ hidden: 0 }])
  // The same number in another website is another research.
  const foreign = await server.rest(
    await server.connect('api'),
    'PATCH',
    `/api/v1/sites/${t.fixture.b}/research-runs/${run}/keywords`,
    { phrases: ['kaffeemaschine test'], hidden: true },
  )
  assert.equal(foreign.status, 404, foreign.text)
})
