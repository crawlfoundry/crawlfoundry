import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SearchPage } from '@crawlfoundry/contracts/search'
import { changeModule, getModules } from '@crawlfoundry/core'
import { searchPages, searchWebsite } from '@crawlfoundry/core/search'
import { setup } from '../setup.ts'
import { gardenAudit } from './content-fixture.ts'

await test('website search with 50,000 keywords and 5,000 pages', async (ctx) => {
  await using t = await setup()
  const { a, b, owner, reader } = t.fixture
  const audit = await gardenAudit(t)
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,
       source,tracked,lists,created_at,updated_at,adopted_at)
     SELECT CASE WHEN n=50001 THEN $2::uuid ELSE $1::uuid END,
       'garten '||n,'garten '||n,'DE','de','desktop','google','','manual',false,'{}',1,1,1
     FROM generate_series(1,50001) n`,
    [a, b],
  )
  await t.admin.query(
    `WITH added AS (
       INSERT INTO data.url_ref(workspace_id,normalization,path)
       SELECT $1,1,'/garten-'||n FROM generate_series((
         SELECT count(*)::int FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2),4999) n
       RETURNING workspace_id,id,path
     ) INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
       SELECT workspace_id,$2,id,split_part(path,'-',2)::int,200,
         (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0),'{}',0,0 FROM added`,
    [a, audit],
  )
  const counts = await t.admin.query(
    `SELECT (SELECT count(*)::int FROM data.keyword WHERE workspace_id=$1) AS words,
      (SELECT count(*)::int FROM data.audit_page WHERE workspace_id=$1 AND audit_id=$2) AS pages`,
    [a, audit],
  )
  assert.deepEqual(counts.rows, [{ words: 50000, pages: 5000 }])
  await t.admin.query('ANALYZE data.keyword, data.url_ref, data.audit_page')
  // Wall time includes admission, four groups, validation and the fresh access checks.
  for (const text of ['ga', 'arten', '4999', 'missing']) {
    const start = performance.now()
    const result = await searchWebsite(t.app, reader, a, { text })
    const elapsed = performance.now() - start
    ctx.diagnostic(
      `${text}: ${elapsed.toFixed(1)} ms (${elapsed < 150 ? 'under' : 'over'} 150 ms target)`,
    )
    assert.deepEqual(result.incomplete, [])
    assert.equal(result.keyword?.length, text === 'missing' ? 0 : 4)
    assert.equal(result.page?.length, text === 'missing' ? 0 : text === '4999' ? 1 : 4)
    assert.ok(elapsed < 400, `${text} took ${elapsed.toFixed(1)} ms`)
  }
  // Three pages have the word only in the domain, which every page shares.
  const found = 4997
  // The bar opens once, not with every letter. The last page is as quick as the first.
  for (const [kind, page] of [
    [undefined, 1],
    ['keyword', 6250],
    ['page', 600],
    ['page', 625],
  ] as const) {
    const start = performance.now()
    const input = SearchPage.parse({ text: 'garten', page, ...(kind && { kind }) })
    const result = await searchPages(t.app, reader, a, input)
    const elapsed = performance.now() - start
    ctx.diagnostic(`${kind ?? 'all'}, page ${page}: ${elapsed.toFixed(1)} ms`)
    assert.deepEqual(result.incomplete, [])
    if (kind !== 'page') assert.equal(result.keyword?.total, 50_000)
    if (kind !== 'keyword') assert.equal(result.page?.total, found)
    const length = page === 625 ? found - 624 * 8 : 8
    assert.equal(result[kind ?? 'page']?.items.length, length)
    assert.equal(new Set(result[kind ?? 'page']?.items.map(({ id }) => id)).size, length)
    assert.ok(elapsed < 1500, `${kind ?? 'all'} took ${elapsed.toFixed(1)} ms`)
  }
  const pages = (page: number) => searchPages(t.app, reader, a, { text: 'garten', kind: 'page', page })
  assert.deepEqual((await pages(626)).page, { total: found, items: [] })
  const disable = async (feature: 'content' | 'keywords') => {
    const { organizationVersion } = await getModules(t.app, owner, a)
    await changeModule(t.app, owner, a, {
      level: 'organization',
      version: organizationVersion,
      feature,
      enabled: false,
    })
  }
  await disable('content')
  assert.deepEqual(await pages(625), { workspaceId: a, incomplete: [] })
  const end = { text: 'garten', page: 6250 }
  const remaining = await searchPages(t.app, reader, a, end)
  assert.equal(remaining.page, undefined)
  assert.equal(remaining.keyword?.total, 50000)
  assert.deepEqual(
    remaining.keyword.items.map(({ name }) => name),
    Array.from({ length: 8 }, (_, i) => 'garten ' + (49993 + i)),
  )
  await assert.rejects(searchPages(t.app, reader, b, end), { code: 'not_found' })
  await disable('keywords')
  assert.deepEqual(await searchPages(t.app, reader, a, { ...end, kind: 'keyword' }), {
    workspaceId: a,
    incomplete: [],
  })
})
