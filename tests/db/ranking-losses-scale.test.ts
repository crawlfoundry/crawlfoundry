// Load test of the list of losses with 5,000 watched keywords, six measured days and a large
// website. Run with CF_LOAD=1. Times are wall times of the core call.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rankingService } from '@crawlfoundry/core/rankings'
import { setup } from '../setup.ts'
import { at, iso, today } from './rankings-fixture.ts'

// CF_LOAD=1 or the number of keywords.
const size = Math.max(Number(process.env.CF_LOAD), 5) > 5 ? Number(process.env.CF_LOAD) : 5000
const budget = 1000

await test('losses stay fast with thousands of keywords', { skip: !process.env.CF_LOAD }, async () => {
  await using t = await setup()
  const { a, reader } = t.fixture
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,source,
       tracked,lists,status,tags,created_at,updated_at,adopted_at)
     SELECT $1,'keyword '||i,'keyword '||i,'DE','de','desktop','google','','manual',true,'{}','backlog','{}',$2,$2,$2
     FROM generate_series(1,$3) i`,
    [a, at(today - 40), size],
  )
  await t.admin.query(
    `INSERT INTO data.url_ref(workspace_id,id,normalization,path,host)
     SELECT $1,gen_random_uuid(),1,'/seite-'||i,0 FROM generate_series(1,20000) i`,
    [a],
  )
  // In parts, as an import saves them: one large statement would be planned for the empty table.
  const part = 1000
  for (let day = 5; day >= 0; day--)
    for (let from = 0; from < size; from += part) {
      await t.admin.query('DISCARD PLANS')
      // Every keyword moves by itself, every seventh one drops within the last days.
      await t.admin.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
         SELECT k.workspace_id,k.id,'serp','manual',$2,jsonb_build_object('depth',20,'types',jsonb_build_array('images'),
           'results',(SELECT jsonb_agg(jsonb_build_object('absolute',r,'organic',r,'title',NULL,'url',
             CASE WHEN r=pos THEN 'https://garten.example/seite-'||n ELSE 'https://rival'||((r+n+$3)%30)||'.example/' END))
             FROM generate_series(1,20) r)),20,pos,pos,'https://garten.example/seite-'||n
         FROM (SELECT id,workspace_id,n,1+(n+$3)%5+CASE WHEN n%7=0 AND $3<n%5 THEN 8 ELSE 0 END AS pos
           FROM (SELECT id,workspace_id,(row_number() OVER (ORDER BY id))::int n FROM data.keyword WHERE workspace_id=$1) x
           WHERE n>$4 AND n<=$4+$5) k`,
        [a, at(today - day * 5), day, from, part],
      )
      if (from % 3000 === 0)
        await t.admin.query(
          'ANALYZE data.keyword,data.keyword_reading,data.rank_point,data.rank_hit,data.rank_latest',
        )
    }
  await t.admin.query('ANALYZE data.url_ref')
  const service = rankingService(t.app)
  const period = { from: iso(today - 20), to: iso(today) }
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
  if (process.env.CF_DEBUG) {
    const l = await service.losses(reader, a, { period, baseline: 'start' })
    const tb = await service.table(reader, a, { period, baseline: 'start', page: 1, pageSize: 10 })
    console.log(JSON.stringify({ ...l, items: l.items.length }), JSON.stringify(tb.items.slice(6, 8)))
  }
  const [first] = (await service.losses(reader, a, { period, baseline: 'start' })).items
  assert.ok(first)
  await time('keyword table for comparison', () =>
    service.table(reader, a, { period, baseline: 'start', sort: 'change', page: 1, pageSize: 25 }),
  )
  await time('losses', () => service.losses(reader, a, { period, baseline: 'start' }))
  await time('losses, page 20', () => service.losses(reader, a, { period, page: 20 }))
  await time('losses, search', () =>
    service.losses(reader, a, { period, baseline: 'start', filter: { search: '77' }, sort: 'volume' }),
  )
  await time('one loss', () =>
    service.lossDetail(reader, a, { period, baseline: 'start', phrase: first.phrase }),
  )
  console.log(JSON.stringify(times))
  for (const [name, ms] of Object.entries(times)) assert.ok(ms < budget * 3, `${name}: ${ms} ms`)
})
