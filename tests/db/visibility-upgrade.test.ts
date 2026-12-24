// Answers, runs and imports from before keep every byte and get their countable rows.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { answerRule } from '@crawlfoundry/contracts/visibility'
import { countAnswers, policy } from '@crawlfoundry/core'
import { openDatabase, visibilityEvidence } from '@crawlfoundry/database'
import { beforeMigration } from './before-migration.ts'

await test('stored answers are counted in blocks after the upgrade', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, urls, epoch, upgrade } = await beforeMigration(resources, 'visibility_evidence.sql')
  const prompt = randomUUID()
  const at = Date.now()
  await db.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES ($1,$2,'prompt','Frage',$3,repeat('a',64),1,1)`,
    [
      f.a,
      prompt,
      { kind: 'prompt', text: 'Frage?', brand: 'Foundry', market: 'DE', language: 'de', tracked: true },
    ],
  )
  // Every second answer has a run, the others are imports. One run is still open.
  await db.query(
    `INSERT INTO data.visibility_run(id,workspace_id,prompt,request,actor,authority,provider,profile,model,maximum_cents,started_at)
     SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),$3,repeat('a',64),'openai',repeat('b',64),'gpt',0,$4 FROM generate_series(0,250)`,
    [f.a, prompt, f.owner.subject, at],
  )
  await db.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     SELECT $1,x.id,'answer','gpt',jsonb_build_object('kind','answer','prompt',$2::text,'model','gpt','observedAt',$3::bigint+x.n,
       'response','Foundry hilft.','citations',jsonb_build_array('https://dritte.de/'||x.n),'sources','[]'::jsonb,'followUps','[]'::jsonb),
       repeat('a',64),1,1
     FROM (
       (SELECT id,row_number() OVER (ORDER BY id) AS n FROM data.visibility_run ORDER BY id LIMIT 250)
       UNION ALL SELECT gen_random_uuid(),1000+g FROM generate_series(1,250) g
     ) x`,
    [f.a, prompt, at - 10_000],
  )
  await db.query('COMMIT')
  const digest = async () =>
    (
      await db.query<{ n: number; digest: string }>(
        "SELECT count(*)::int AS n,md5(string_agg(d::text,'|' ORDER BY d.id)) AS digest FROM data.document d",
      )
    ).rows[0]
  const before = await digest()
  await upgrade('all')
  assert.deepEqual(await digest(), before)

  const state = async () =>
    (
      await db.query<{ origin: string; counted: number; waiting: number }>(
        `SELECT origin,count(counted_at)::int AS counted,count(*) FILTER (WHERE counted_at IS NULL)::int AS waiting
         FROM data.visibility_answer GROUP BY origin ORDER BY origin`,
      )
    ).rows
  assert.deepEqual(await state(), [
    { origin: 'api', counted: 0, waiting: 250 },
    { origin: 'unknown', counted: 0, waiting: 250 },
  ])

  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  resources.defer(() => app.close())
  // Stopped after the first block. The next start continues with the rest.
  const [site] = await app.entry((tx) => visibilityEvidence.uncounted(tx, answerRule, 200))
  assert.equal(site?.answers.length, 200)
  const halt = new AbortController()
  await countAnswers(
    {
      ...app,
      entry: (run) =>
        app.entry(async (tx) => {
          const result = await run(tx)
          if (typeof result === 'number') halt.abort()
          return result
        }),
    },
    halt.signal,
  )
  assert.equal(
    (await state()).reduce((sum, row) => sum + row.counted, 0),
    200,
  )
  // Two servers at once.
  const { signal } = new AbortController()
  await Promise.all([countAnswers(app, signal), countAnswers(app, signal)])
  assert.deepEqual(await state(), [
    { origin: 'api', counted: 250, waiting: 0 },
    { origin: 'unknown', counted: 250, waiting: 0 },
  ])
  const { rows } = await db.query<{ links: number; brands: number }>(
    `SELECT (SELECT count(*)::int FROM data.visibility_citation) AS links,
       (SELECT count(*)::int FROM data.visibility_mention) AS brands`,
  )
  assert.deepEqual(rows, [{ links: 500, brands: 500 }])
})
