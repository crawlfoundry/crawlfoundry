import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  SearchKind,
  SearchPage,
  SearchPages,
  searchPageSize,
  SearchQuery,
  SearchResults,
} from '@crawlfoundry/contracts/search'
import { agentConnections, changeModule, getModules, personalExtract } from '@crawlfoundry/core'
import {
  forgetSearch,
  recentSearches,
  rememberSearch,
  searchExtract,
  searchPages,
  searchWebsite,
} from '@crawlfoundry/core/search'
import { createTask } from '@crawlfoundry/core/task-work'
import { bind, exportFiles, listScopes } from '@crawlfoundry/database'
import { agentServer, toQuery } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'
import { due, erase } from './closure-fixture.ts'
import { gardenAudit } from './content-fixture.ts'
import { signIn } from './route-access-fixture.ts'
import { accessServer } from './route-access-server.ts'

const privateText = 'PRIVATE-ADJACENT'
async function words(t: TestSystem, site: WorkspaceId, phrases: string[]) {
  const { rows } = await t.admin.query<{ id: string }>(
    `INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,
       source,tracked,lists,created_at,updated_at,adopted_at,note)
     SELECT $1,p,lower(p),'DE','de','desktop','google','','manual',false,'{}',1,1,1,$3
     FROM unnest($2::text[]) p RETURNING id`,
    [site, phrases, privateText],
  )
  return rows.map(({ id }) => ({ kind: 'keyword' as const, id }))
}

async function examples(t: TestSystem, more: string[] = []) {
  const { a, editor } = t.fixture
  const audit = await gardenAudit(t)
  const names = ['amros', 'rosen', 'rosa', 'rost', 'mit ros', 'rosenrot', ...more]
  await words(t, a, [...names, 'a%b', 'a_b', 'a\\b', 'axb', 'Ölung'])
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT $1,gen_random_uuid(),'report',p,jsonb_build_object('kind','report','draft',true,'intro',$3::text),
       repeat(md5(p),2),1,1 FROM unnest($2::text[]) p`,
    [a, names, privateText],
  )
  await t.admin.query(
    `WITH added AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/rosen-'||n FROM generate_series(10,16) n RETURNING workspace_id,id,path
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       SELECT workspace_id,$2,id,split_part(path,'-',2)::int,200,
         (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0),'{}',0,0 FROM added`,
    [a, audit],
  )
  for (const goal of names)
    await createTask(t.app, editor, a, {
      from: 'free',
      task: { goal, rationale: privateText, pages: [] },
    })
}

await test('only well-formed literal searches of 2 to 100 characters', () => {
  for (const text of [' a ', '🌷', 'ab\n', 'x\u0000y', 'a\ud800', 'ab\u200b', 'x'.repeat(101)])
    assert.equal(SearchQuery.safeParse({ text }).success, false)
  assert.equal(SearchQuery.safeParse({ text: 'ok', site: 'x' }).success, false)
  assert.equal(SearchQuery.parse({ text: '  OK ' }).text, 'OK')
  assert.equal(SearchQuery.parse({ text: 'a'.repeat(100) }).text.length, 100)
  assert.equal(SearchQuery.parse({ text: '🌷'.repeat(100) }).text, '🌷'.repeat(100))
})

await test('search limits each group, ranks words and never records typing', async () => {
  await using t = await setup()
  const { a, reader } = t.fixture
  await examples(t)
  const find = (text: string) => searchWebsite(t.app, reader, a, { text })
  const results = await find('  RoS ')
  assert.deepEqual(results.incomplete, [])
  for (const kind of SearchKind.options) assert.equal(results[kind]?.length, 4)
  for (const kind of ['keyword', 'report', 'task'] as const)
    assert.deepEqual(
      results[kind]?.map((row) => row.name),
      ['rosa', 'rost', 'rosen', 'mit ros'],
    )
  assert.equal(results.task?.[0]?.state, 'open')
  assert.equal(results.report?.[0]?.state, 'draft')
  assert.equal(results.keyword?.[0]?.position, null)
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
     SELECT $1,$2,'serp','manual',$3::bigint-n,
       '{"depth":10,"results":[{"absolute":1,"organic":1,"url":"https://rival.example/","title":null}]}',
       10,n,n,'https://garten.example/' FROM generate_series(3,4) n`,
    [a, results.keyword[0].id, Date.now()],
  )
  assert.equal((await find('rosa')).keyword?.[0]?.position, 3)
  assert.ok(results.page?.[0]?.title)
  assert.ok(!JSON.stringify(results).includes(privateText))
  assert.equal(
    SearchResults.safeParse({ ...results, keyword: [{ ...results.keyword?.[0], note: privateText }] })
      .success,
    false,
  )
  for (const text of ['a%', 'a_', 'a\\'])
    assert.deepEqual(
      (await find(text)).keyword?.map((row) => row.name),
      [text + 'b'],
    )
  assert.equal((await find('öl')).keyword?.[0]?.name, 'Ölung')
  // A word start counts wherever it stands, after any letter it is the middle of a word.
  await words(t, a, ['äkat', 'akat', 'akat KAT', '(kat)'])
  assert.deepEqual(
    (await find('kat')).keyword?.map((row) => row.name),
    ['(kat)', 'akat KAT', 'akat', 'äkat'],
  )
  assert.equal((await find('gestalten')).page?.[0]?.name, '/balkon')
  // Every page carries the domain. Only a pasted address is compared with it.
  assert.deepEqual((await find('garten.example')).page, [])
  assert.equal((await find('https://garten.example/balkon')).page?.[0]?.name, '/balkon')
  assert.deepEqual((await recentSearches(t.app, reader, a)).items, [])
})

await test('each module gates both search and reopened targets', async () => {
  await using t = await setup()
  const { a, reader, owner } = t.fixture
  await examples(t)
  const find = () => searchWebsite(t.app, reader, a, { text: 'ros' })
  const initial = await find()
  for (const kind of SearchKind.options) {
    const hit = initial[kind]?.[0]
    assert.ok(hit)
    await rememberSearch(t.app, reader, a, { kind, id: hit.id })
  }
  assert.equal((await recentSearches(t.app, reader, a)).items.length, 4)
  for (const [feature, kind] of [
    ['content', 'page'],
    ['keywords', 'keyword'],
    ['agents', 'task'],
    ['reports', 'report'],
  ] as const) {
    const toggle = async (enabled: boolean) => {
      const { organizationVersion } = await getModules(t.app, owner, a)
      await changeModule(t.app, owner, a, {
        level: 'organization',
        version: organizationVersion,
        feature,
        enabled,
      })
    }
    await toggle(false)
    const result = await find()
    assert.equal(Object.hasOwn(result, kind), false)
    assert.deepEqual(result.incomplete, [])
    const all = await searchPages(t.app, reader, a, SearchPage.parse({ text: 'ros' }))
    assert.deepEqual(Object.keys(all).sort(), Object.keys(result).sort())
    if (feature === 'keywords') assert.equal(result.page, undefined)
    const recent = await recentSearches(t.app, reader, a)
    assert.ok(!recent.items.some(({ hit }) => hit.kind === kind))
    assert.ok(!(await searchExtract(t.app, reader, a)).items.some((item) => item.kind === kind))
    await assert.rejects(rememberSearch(t.app, reader, a, { kind, id: initial[kind]![0]!.id }), {
      code: 'not_found',
    })
    await toggle(true)
  }
})

await test('every match once in pages of eight, in the order of the short list', async () => {
  await using t = await setup()
  const { a, b, reader, other } = t.fixture
  await examples(t)
  await words(
    t,
    a,
    Array.from({ length: 15 }, (_, i) => 'rosenbeet ' + (i + 10)),
  )
  const read = (input: { text: string; kind?: SearchKind; page?: number }) =>
    searchPages(t.app, reader, a, SearchPage.parse(input))
  const first = await read({ text: '  RoS ' })
  const short = await searchWebsite(t.app, reader, a, { text: 'ros' })
  assert.deepEqual(first.incomplete, [])
  for (const kind of SearchKind.options) {
    const { total, items } = first[kind]!
    assert.equal(items.length, Math.min(total, searchPageSize), kind)
    const seen = new Set(items.map(({ id }) => id))
    for (let page = 2; page <= Math.ceil(total / searchPageSize) + 1; page++) {
      const next = await read({ text: 'ros', kind, page })
      // Only the group that was asked for.
      assert.deepEqual(Object.keys(next).sort(), ['incomplete', kind, 'workspaceId'].sort())
      assert.equal(next[kind]?.total, total)
      for (const { id } of next[kind].items) seen.add(id)
    }
    assert.equal(seen.size, total, kind)
    for (const hit of short[kind]!) assert.ok(seen.has(hit.id))
  }
  // Six examples of each kind contain the text, and the keywords have fifteen more.
  assert.equal(first.keyword?.total, 21)
  assert.equal(first.report?.total, 6)
  assert.equal(first.task?.total, 6)
  // The best matches lead both lists.
  for (const kind of ['keyword', 'report'] as const)
    assert.deepEqual(
      first[kind]?.items.slice(0, 3).map(({ name }) => name),
      ['rosa', 'rost', 'rosen'],
    )
  assert.ok(!JSON.stringify(first).includes(privateText))
  const none = await read({ text: 'gibt es nicht' })
  for (const kind of SearchKind.options) assert.deepEqual(none[kind], { total: 0, items: [] })
  assert.deepEqual((await recentSearches(t.app, reader, a)).items, [])
  for (const [who, site] of [
    [other, a],
    [reader, b],
  ] as const)
    await assert.rejects(searchPages(t.app, who, site, SearchPage.parse({ text: 'ros' })), {
      code: 'not_found',
    })
  for (const page of [0, 1.5, 10_001])
    assert.equal(SearchPage.safeParse({ text: 'ros', page }).success, false)
})

await test('REST and MCP page through all four readable groups without recording the search', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, owner, org } = t.fixture
  await examples(t, ['rosen eins', 'rosen zwei', 'rosen drei'])
  await words(t, b, ['rosen fremde website'])
  const short = await searchWebsite(t.app, owner, a, { text: 'ros' })
  for (const channel of ['api', 'mcp'] as const) {
    const program = await server.connect(channel, {
      rights: {
        sites: ['read'],
        keywords: ['read'],
        content: ['read'],
        actions: ['read'],
        reports: ['read'],
      },
    })
    const read = async (page: number, kind?: SearchKind) => {
      const input = { text: 'ros', page, ...(kind && { kind }) }
      const reply =
        channel === 'api'
          ? await server.rest(program, 'GET', `/api/v1/sites/${a}/search/pages` + toQuery(input))
          : await server.call(program, 'project_context', { view: 'search_pages', site: a, ...input })
      assert.equal(reply.status, 200, reply.text)
      assert.ok(!reply.text.includes(privateText))
      return SearchPages.parse(reply.body.data)
    }
    const first = await read(1)
    assert.deepEqual(first.incomplete, [])
    for (const kind of SearchKind.options) {
      const { total, items } = first[kind] ?? assert.fail(kind)
      assert.equal(items.length, searchPageSize)
      assert.deepEqual(items.slice(0, 4), short[kind])
      const next = await read(2, kind)
      assert.deepEqual(Object.keys(next).sort(), ['incomplete', kind, 'workspaceId'].sort())
      const rest = next[kind] ?? assert.fail(kind)
      assert.equal(rest.total, total)
      assert.ok(rest.items.length > 0)
      assert.equal(new Set([...items, ...rest.items].map(({ id }) => id)).size, total)
    }
    const beyond = await read(3)
    for (const kind of SearchKind.options)
      assert.deepEqual(beyond[kind], { total: first[kind]?.total, items: [] })
    const last = await read(2, 'keyword')
    assert.equal(last.keyword?.total, 9)
    assert.equal(last.keyword.items.length, 1)
    await agentConnections.changeConnection(t.app, owner, org, program.connection.id, {
      rights: { sites: ['read'], keywords: ['read'] },
    })
    assert.deepEqual(await read(2), last)
    for (const kind of ['page', 'task', 'report'] as const)
      assert.deepEqual(await read(2, kind), { workspaceId: a, incomplete: [] })
    await agentConnections.changeConnection(t.app, owner, org, program.connection.id, {
      rights: { sites: ['read'] },
    })
    assert.deepEqual(await read(2, 'keyword'), { workspaceId: a, incomplete: [] })
  }
  assert.deepEqual((await recentSearches(t.app, owner, a)).items, [])
})

await test('one timed out query leaves three groups usable', async () => {
  await using t = await setup()
  const { a, reader } = t.fixture
  await examples(t)
  await t.admin.query('BEGIN')
  try {
    await t.admin.query('LOCK TABLE data.audit_page IN ACCESS EXCLUSIVE MODE')
    const result = await searchWebsite(t.app, reader, a, { text: 'ros' })
    assert.deepEqual(result.incomplete, ['page'])
    assert.equal(result.page, undefined)
    for (const kind of ['keyword', 'task', 'report'] as const) assert.equal(result[kind]?.length, 4)
  } finally {
    await t.admin.query('ROLLBACK')
  }
})

await test('person, site, role and current names are checked again', async () => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const [first] = await words(t, a, ['Rose'])
  const [second] = await words(t, b, ['Rose'])
  assert.ok(first && second)
  await assert.rejects(rememberSearch(t.app, { ...reader, subject: owner.subject }, a, first), {
    code: 'unauthorized',
  })
  await rememberSearch(t.app, reader, a, first)
  await assert.rejects(rememberSearch(t.app, owner, a, second), { code: 'not_found' })
  assert.deepEqual((await recentSearches(t.app, owner, a)).items, [])
  const copy = await searchExtract(t.app, reader, a)
  assert.deepEqual(
    copy.items.map(({ id }) => id),
    [first.id],
  )
  assert.deepEqual((await searchExtract(t.app, owner, a)).items, [])
  await t.app.read(owner, async (tx) => {
    const [scope] = await listScopes(tx, a)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    assert.equal((await tx.execute(sql`SELECT target FROM app.recent_search`)).rows.length, 0)
  })
  for (const [who, site] of [
    [other, a],
    [reader, b],
    [reader, WorkspaceId.parse(randomUUID())],
  ] as const) {
    await assert.rejects(searchWebsite(t.app, who, site, { text: 'rose' }), { code: 'not_found' })
    await assert.rejects(recentSearches(t.app, who, site), { code: 'not_found' })
  }
  await t.admin.query("UPDATE data.keyword SET phrase='Tulpe',normalized='tulpe' WHERE id=$1", [
    first.id,
  ])
  assert.equal((await recentSearches(t.app, reader, a)).items[0]?.hit.name, 'Tulpe')
  await t.admin.query(
    'UPDATE data.keyword SET removal=gen_random_uuid(),removed_tracked=false WHERE id=$1',
    [first.id],
  )
  assert.deepEqual((await recentSearches(t.app, reader, a)).items, [])
  assert.deepEqual((await searchExtract(t.app, reader, a)).items, [])
  await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [reader.subject])
  await assert.rejects(recentSearches(t.app, reader, a), { code: 'not_found' })
  await assert.rejects(searchWebsite(t.app, reader, a, { text: 'tu' }), { code: 'not_found' })
})

await test('20 distinct targets, move to front, individual and complete removal, expiry and cleanup', async () => {
  await using t = await setup()
  const { a, reader } = t.fixture
  const targets = await words(
    t,
    a,
    Array.from({ length: 21 }, (_, i) => 'Rose ' + i),
  )
  for (const target of targets) await rememberSearch(t.app, reader, a, target)
  const recent = async () => (await recentSearches(t.app, reader, a)).items.map(({ hit }) => hit.id)
  assert.deepEqual(
    await recent(),
    targets
      .slice(1)
      .reverse()
      .map(({ id }) => id),
  )
  await Promise.all([targets[1]!, targets[1]!].map((target) => rememberSearch(t.app, reader, a, target)))
  assert.equal((await recent())[0], targets[1]!.id)
  assert.equal((await recent()).length, 20)
  await forgetSearch(t.app, reader, a, targets[1]!)
  assert.equal((await recent()).length, 19)
  await t.admin.query(
    'UPDATE app.recent_search SET opened_at=floor(extract(epoch FROM statement_timestamp())*1000)-7776000000 WHERE target=$1',
    [targets[2]!.id],
  )
  assert.equal((await recent()).length, 18)
  const worker = await t.worker()
  try {
    await exportFiles.expire(worker)
  } finally {
    await worker.close()
  }
  assert.equal((await t.admin.query('SELECT FROM app.recent_search')).rowCount, 18)
  await forgetSearch(t.app, reader, a, { all: true })
  assert.deepEqual(await recent(), [])
})

await test('the personal extract uses each current site and excludes other people and private fields', async () => {
  await using t = await setup()
  const { a, org, owner, reader } = t.fixture
  const [first, second] = await words(t, a, ['Owner', 'Reader'])
  assert.ok(first && second)
  await rememberSearch(t.app, owner, a, first)
  await rememberSearch(t.app, reader, a, second)
  await t.admin.query(
    `INSERT INTO data.domain_visit(workspace_id,organization_id,user_id,domain,last_at)
    VALUES($1,$2,$3,'owner.example',1),($1,$2,$4,'reader.example',2)`,
    [a, org, owner.subject, reader.subject],
  )
  await t.admin.query('INSERT INTO app.alert_opt_out(user_id) VALUES($1)', [reader.subject])
  const data = await personalExtract(t.app, reader)
  assert.deepEqual(data.searches, [await searchExtract(t.app, reader, a)])
  assert.equal(data.account.name, reader.name)
  assert.equal(data.alertsByEmail, false)
  assert.deepEqual(data.openings, [
    { workspaceId: a, organizationId: org, domain: 'reader.example', lastAt: 2 },
  ])
  for (const omitted of [privateText, first.id, 'owner.example', 'pendingEmail', reader.sessionId])
    assert.ok(!JSON.stringify(data).includes(omitted))
  const foreign = { ...reader, viewAs: owner.subject }
  await assert.rejects(personalExtract(t.app, foreign), { code: 'forbidden' })
  await assert.rejects(personalExtract(t.app, { ...reader, subject: owner.subject }), {
    code: 'unauthorized',
  })
  const other = await personalExtract(t.app, owner)
  assert.equal(other.alertsByEmail, true)
  assert.deepEqual(other.searches, [await searchExtract(t.app, owner, a)])
  await t.admin.query('SELECT app.forget_person($1,$1)', [reader.subject])
  assert.deepEqual((await t.admin.query('SELECT domain FROM data.domain_visit')).rows, [
    { domain: 'owner.example' },
  ])
})

await test('account and website erasure also remove personal targets', async () => {
  await using t = await setup()
  const { a, reader, owner, org } = t.fixture
  const [target] = await words(t, a, ['Garten'])
  assert.ok(target)
  for (const who of [reader, owner]) await rememberSearch(t.app, who, a, target)
  await t.admin.query('SELECT app.forget_person($1,$1)', [reader.subject])
  assert.deepEqual((await t.admin.query('SELECT user_id FROM app.recent_search')).rows, [
    { user_id: owner.subject },
  ])
  const result = await erase(t, await due(t, 'site', a, org, owner.subject))
  assert.equal(result.state, 'erased')
  assert.equal((await t.admin.query('SELECT FROM app.recent_search')).rowCount, 0)
  await assert.rejects(searchWebsite(t.app, owner, a, { text: 'ga' }), { code: 'not_found' })
})

await test('the sixth search in a session returns a wait time', async () => {
  await using t = await setup()
  const sessions = await signIn(t)
  const server = await accessServer(t, t.app, sessions, 'full')
  try {
    const ask = (_: unknown, i: number) =>
      server.send(sessions.reader, 'POST', 'site/search' + (i % 2 ? '/pages' : ''), { text: 'ga' })
    const replies = await Promise.all(Array.from({ length: 6 }, ask))
    assert.equal(replies.filter(({ status }) => status === 200).length, 5)
    const limited = replies.find(({ status }) => status === 429)
    assert.ok(limited)
    assert.match(limited.text, /"retryAfter":1/)
    assert.equal((await server.send(sessions.owner, 'POST', 'site/search', { text: 'ga' })).status, 200)
  } finally {
    await server.close()
  }
})
