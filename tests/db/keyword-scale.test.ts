// Load test of the keyword database with 50,000 keywords in one workspace:
// table page, sorting, filters, matrix, scatter, list figures and smart-list
// counts. Run with CF_LOAD=1. Times are wall times of the core call, which
// include session setup, all queries and parsing (an upper bound of DB time).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keywordScatter, library, modifyKeywords, previewKeywordList } from '@crawlfoundry/core'
import { setup } from '../setup.ts'

const size = 50000
// Target 300 ms per read. The guard allows three times that for slower CI hosts.
const budget = 300

await test(
  'keyword database stays fast with 50,000 keywords',
  { skip: !process.env.CF_LOAD },
  async () => {
    await using t = await setup()
    const { a, editor, reader } = t.fixture
    const now = Date.now()
    await t.admin.query(
      `INSERT INTO data.keyword(workspace_id,phrase,normalized,topic,market,language,device,engine,location,source,
       tracked,lists,status,tags,created_at,updated_at,adopted_at)
     SELECT $1,'keyword '||i,'keyword '||i,CASE WHEN i%3=0 THEN 'Thema '||(i%40) END,'DE','de','desktop','google','',
       'manual',i%5=0,CASE WHEN i%4=0 THEN ARRAY['Liste '||(i%20)] ELSE '{}' END,
       (ARRAY['backlog','researched','in_progress','published','archived'])[1+i%5],
       CASE WHEN i%7=0 THEN ARRAY['tag '||(i%8)] ELSE '{}' END,$2,$2,$2
     FROM generate_series(1,$3) i`,
      [a, now, size],
    )
    // Seven of ten keywords carry metrics, every fifth one a measured position. They
    // arrive in parts, as an import saves them. The triggers would plan one large
    // statement for the empty table and read all earlier rows again for each new one.
    const term = `(SELECT id,workspace_id,row_number() OVER (ORDER BY id) n FROM data.keyword
       WHERE workspace_id=$1) k WHERE n>$3 AND n<=$3+$4`
    const part = 1000
    for (let from = 0; from < size; from += part) {
      const values = [a, now - 86400000, from, part]
      await t.admin.query('DISCARD PLANS')
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value)
       SELECT k.workspace_id,k.id,'metrics','manual',$2,jsonb_build_object(
         'volume',(10+(n*7919)%90000),'difficulty',(n*31)%100,'competition',NULL,
         'cpc',jsonb_build_object('minor',(n*13)%900,'currency','EUR'),
         'intent',(ARRAY['informational','navigational','commercial','transactional'])[1+n%4],
         'trend',jsonb_build_array(jsonb_build_object('month','2026-10-01','volume',100+n%50),
           jsonb_build_object('month','2026-11-01','volume',100+n%70)))
       FROM ${term} AND n%10<7`,
        values,
      )
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
       SELECT k.workspace_id,k.id,'serp','manual',$2,jsonb_build_object('depth',10,'results',jsonb_build_array(
         jsonb_build_object('absolute',1,'organic',1,'url','https://rival.example/'||n,'title',NULL))),
         10,1+n%10,1+n%10,'https://garten.example/'||n
       FROM ${term} AND n%5=0`,
        values,
      )
      // Autovacuum does this on a running server.
      if (from % 10000 === 0)
        await t.admin.query(
          'ANALYZE data.keyword,data.keyword_reading,data.rank_point,data.rank_hit,data.rank_latest',
        )
    }
    await t.admin.query('ANALYZE data.keyword,data.keyword_reading')
    for (let i = 0; i < 3; i++)
      await modifyKeywords(t.app, editor, a, {
        kind: 'createList',
        input: {
          mode: 'smart',
          name: 'Smart ' + i,
          rules: {
            match: 'all',
            conditions: [
              { field: 'difficulty', operator: 'lte', value: 30 + i * 10 },
              { field: 'volume', operator: 'gte', value: 500 },
            ],
          },
        },
      })
    const times: Record<string, number> = {}
    async function time(name: string, run: () => Promise<unknown>) {
      const runs = []
      for (let i = 0; i < 3; i++) {
        const start = performance.now()
        await run()
        runs.push(performance.now() - start)
      }
      times[name] = Math.round(runs.sort((x, y) => x - y)[1] ?? 0)
    }
    await time('table, volume', () =>
      library(t.app, reader, a, { page: 1, order: 'volume', desc: true, size: 50 }),
    )
    await time('table, page 40', () =>
      library(t.app, reader, a, { page: 40, order: 'momentum', desc: true, size: 25 }),
    )
    await time('table, filter', () =>
      library(t.app, reader, a, {
        page: 1,
        order: 'difficulty',
        desc: false,
        size: 25,
        status: 'researched',
        volumeMin: 1000,
        tag: 'tag 3',
      }),
    )
    await time('table, smart list', () =>
      library(t.app, reader, a, { page: 1, order: 'volume', desc: true, size: 25, list: 'Smart 1' }),
    )
    await time('matrix topic × status', () =>
      library(t.app, reader, a, { kind: 'matrix', input: { axis: 'status', filter: {} } }),
    )
    await time('scatter', () => keywordScatter(t.app, reader, a, { filter: {}, color: 'intent' }))
    await time('lists with figures', () => library(t.app, reader, a, { kind: 'lists' }))
    await time('smart preview', () =>
      previewKeywordList(t.app, reader, a, {
        rules: { match: 'any', conditions: [{ field: 'data', operator: 'missing' }] },
      }),
    )
    console.log(JSON.stringify(times))
    const total = await library(t.app, reader, a, { page: 1, order: 'volume', desc: true, size: 10 })
    assert.equal(total.total, size)
    for (const [name, ms] of Object.entries(times)) assert.ok(ms < budget * 3, `${name}: ${ms} ms`)
  },
)

await test('question filter on 100,000 stored keywords', { skip: !process.env.CF_LOAD }, async () => {
  await using t = await setup()
  const { a, reader } = t.fixture
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,status,tags,created_at,updated_at,adopted_at)
    SELECT $1,word,word,'DE','de','desktop','google','','manual',false,'{}','backlog','{}',$2,$2,$2
    FROM (SELECT (CASE WHEN i%5=0 THEN 'lohnt sich solar ' ELSE 'solaranlage ' END)||i AS word FROM generate_series(1,100000) i) words`,
    [a, Date.now()],
  )
  await t.admin.query('ANALYZE data.keyword')
  const times: number[] = []
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    const result = await library(t.app, reader, a, {
      question: true,
      page: 1,
      order: 'phrase',
      desc: false,
      size: 25,
    })
    assert.equal(result.total, 20000)
    times.push(performance.now() - start)
  }
  const median = times.sort((a, b) => a - b)[1]!
  console.log(JSON.stringify({ questions100k: Math.round(median) }))
  assert.ok(median < budget * 3)
})
