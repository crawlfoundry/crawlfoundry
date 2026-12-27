// Checks of any domain: separation of organizations, order of the pages, reuse, adoption,
// removal and retention.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { organizations, type Principal } from '@crawlfoundry/database'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { setup } from '../setup.ts'

// Every function answers with one of these. A wrong field is undefined.
type Part = { day: string; rows: number; total: number }
type Answer = {
  id: string
  number: number
  total: number
  rows: number
  own: boolean
  state: string
  free: boolean
  body: unknown
  figures: unknown
  items: Answer[]
  modules: Record<string, Part>
}
const first = <T>(rows: T[]) => {
  assert.ok(rows[0])
  return rows[0]
}

// Only an order starts a check. These tests look at the storage alone, so they may call it.
async function store() {
  const t = await setup()
  await t.admin.query(`GRANT EXECUTE ON FUNCTION data.start_check(uuid,jsonb),
    data.extend_check(uuid,integer,jsonb,uuid),data.reuse_delivery(uuid,integer,text) TO cf_app`)
  return t
}

await test('a check belongs to the paying organization and nobody else', async () => {
  await using t = await store()
  const { owner, editor, reader, other, org, foreignOrg } = t.fixture
  const worker = await t.worker()
  try {
    const one = async (who: Principal, query: ReturnType<typeof sql>, write = false) =>
      first(
        (
          await (write
            ? t.app.write(who, (tx) => tx.execute<{ value: Answer }>(query))
            : t.app.read(who, (tx) => tx.execute<{ value: Answer }>(query)))
        ).rows,
      ).value
    const run = async (query: ReturnType<typeof sql>) =>
      first((await worker.process((tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const input = (extra = {}) =>
      JSON.stringify({
        kind: 'links',
        domain: 'fremd.example',
        market: 'global',
        simulated: true,
        scope: { modules: [{ module: 'links', rows: 3000 }] },
        ...extra,
      })
    const start = (who: Principal, team: string = org, extra = {}) =>
      one(who, sql`SELECT data.start_check(${team},${input(extra)}::jsonb) AS value`, true)
    const day = new Date().toISOString().slice(0, 10)
    const page = (id: string, n: number, domain = 'fremd.example', total = 48200) =>
      run(
        sql`SELECT data.store_check_page(${id},'links',${n},${JSON.stringify({ domain, date: day, links: [] })}::jsonb,1000,${total},'weiter') AS value`,
      )
    const current = (who: Principal, team: string = org) =>
      one(who, sql`SELECT data.current_check(${team},${input()}::jsonb) AS value`)
    const extend = (who: Principal, rows: number) =>
      one(
        who,
        sql`SELECT data.extend_check(${org},1,${JSON.stringify([{ module: 'links', rows }])}::jsonb,NULL) AS value`,
        true,
      )
    const list = (who: Principal, team: string = org) =>
      one(who, sql`SELECT data.list_checks(${team},20,0) AS value`)

    const check = await start(owner)
    assert.equal(check.number, 1)
    await assert.rejects(start(reader), { code: 'forbidden' })
    await assert.rejects(start(other), { code: 'forbidden' })
    await assert.rejects(start(owner, foreignOrg), { code: 'forbidden' })

    // Pages arrive in order, once, for the bought domain.
    assert.equal(await page(check.id, 2), false)
    assert.equal(await page(check.id, 1, 'andere.example'), false)
    assert.equal(
      await run(
        sql`SELECT data.store_check_page(${check.id},'anchors',1,'{"domain":"fremd.example"}'::jsonb,1,1,NULL) AS value`,
      ),
      false,
    )
    assert.equal(await page(check.id, 1), true)
    assert.equal(await page(check.id, 1), false)
    assert.equal(await page(check.id, 2), true)
    // An open check is neither reused nor removed.
    assert.equal(await current(owner), null)
    assert.equal(await one(owner, sql`SELECT data.remove_check(${org},1) AS value`, true), false)
    // A failure after two pages keeps them as an excerpt.
    assert.equal(
      await run(sql`SELECT data.finish_check(${check.id},'failed','rejected') AS value`),
      true,
    )
    assert.equal(await page(check.id, 3), false)
    const entry = first((await list(owner)).items)
    assert.equal(entry.own, true)
    // It says how far it got and that the list goes on.
    assert.deepEqual(
      [entry.state, entry.modules.links],
      ['partial', { day, rows: 2000, total: 48200, pages: 2, next: true }],
    )

    assert.deepEqual((await current(owner)).modules.links, { day, rows: 2000, total: 48200 })
    assert.equal(await current(other), null)
    assert.equal(await current(other, foreignOrg), null)
    // Loading more continues behind the last page. It never shrinks the order.
    assert.equal(await extend(owner, 2000), null)
    await assert.rejects(extend(other, 5000), { code: 'forbidden' })
    assert.equal(await extend(owner, 5000), check.id)
    assert.equal(await page(check.id, 3), true)
    assert.equal(await run(sql`SELECT data.finish_check(${check.id},'complete',NULL) AS value`), true)

    const read = (who: Principal, team: string = org) =>
      one(who, sql`SELECT data.read_check_page(${team},1,'links',1) AS value`)
    assert.equal((await read(owner)).total, 48200)
    assert.ok(!('cursor' in (await read(owner))))
    assert.equal(await read(other), null)
    assert.equal(await read(other, foreignOrg), null)
    assert.equal(await list(other), null)

    // Members limited to some websites see their own checks only.
    await t.admin.query(
      "UPDATE app.membership SET scope='site' WHERE organization_id=$1 AND role='member'",
      [org],
    )
    assert.equal((await list(editor)).total, 0)
    assert.equal((await start(editor)).number, 2)
    assert.equal((await list(editor)).total, 1)
    assert.equal((await list(owner)).total, 2)

    // Both roles stay inside their functions.
    await assert.rejects(t.app.read(owner, (tx) => tx.execute(sql`SELECT * FROM data.domain_check`)))
    await assert.rejects(
      t.app.read(owner, (tx) => tx.execute(sql`SELECT data.finish_check(${check.id},'complete',NULL)`)),
    )

    // Raw pages leave after 183 days, the numbers stay, the check leaves after 36 months.
    const age = (days: number) =>
      t.admin.query(
        'UPDATE data.domain_check SET created_at=created_at-$2::bigint*86400000,finished_at=finished_at-$2::bigint*86400000 WHERE id=$1',
        [check.id, days],
      )
    await age(184)
    assert.equal(await run(sql`SELECT data.maintain_checks() AS value`), 1)
    assert.equal((await read(owner)).body, null)
    assert.equal((await list(owner)).items.at(-1)?.modules.links?.rows, 3000)
    await age(1000)
    await run(sql`SELECT data.maintain_checks() AS value`)
    assert.equal((await list(owner)).total, 1)
  } finally {
    await worker.close()
  }
})

await test('a check without a domain, removal and switched off modules', async () => {
  await using t = await store()
  const { owner, editor, reader, other, org } = t.fixture
  const worker = await t.worker()
  try {
    const app = async (who: Principal, query: ReturnType<typeof sql>) =>
      first((await t.app.write(who, (tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const run = async (query: ReturnType<typeof sql>) =>
      first((await worker.process((tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const start = (kind: string, extra = {}) =>
      app(
        owner,
        sql`SELECT data.start_check(${org},${JSON.stringify({
          kind,
          market: 'DE|de',
          simulated: true,
          scope: { question: 'Wo kaufen?', modules: [{ module: 'chatgpt' }] },
          ...extra,
        })}::jsonb) AS value`,
      )
    const remove = (who: Principal, n: number) =>
      app(who, sql`SELECT data.remove_check(${org},${n}) AS value`)

    // A question needs no domain, a list of links does.
    const prompt = await start('prompt')
    await assert.rejects(start('links'))
    const today = new Date().toISOString().slice(0, 10)
    assert.equal(
      await run(
        sql`SELECT data.store_check_page(${prompt.id},'chatgpt',1,${JSON.stringify({ date: today })}::jsonb,1,1,NULL) AS value`,
      ),
      true,
    )
    assert.equal(await remove(owner, 1), false)
    assert.equal(await run(sql`SELECT data.finish_check(${prompt.id},'complete',NULL) AS value`), true)

    // Whoever cannot see it finds nothing. A colleague who sees it still cannot remove it.
    assert.equal(await remove(reader, 1), null)
    assert.equal(await remove(editor, 1), null)
    await t.admin.query(
      "UPDATE app.membership SET scope='all' WHERE organization_id=$1 AND user_id=$2",
      [org, editor.subject],
    )
    await assert.rejects(remove(editor, 1), { code: 'forbidden' })
    assert.equal(await remove(other, 1), null)
    assert.equal(await remove(owner, 1), true)
    assert.equal((await t.admin.query('SELECT 1 FROM data.domain_check_page')).rowCount, 0)

    // A module that is switched off neither starts nor shows a check.
    const links = { domain: 'fremd.example', market: 'global' }
    await start('links', links)
    await t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['backlinks'] WHERE id=$1", [
      org,
    ])
    await assert.rejects(start('links', links), { code: 'forbidden' })
    assert.equal((await app(owner, sql`SELECT data.list_checks(${org},20,0) AS value`)).total, 0)
  } finally {
    await worker.close()
  }
})

// Every module of the four tools passes the table, with and without a domain.
await test('all modules of the tools fit the storage', async () => {
  await using t = await store()
  const { owner, org } = t.fixture
  const worker = await t.worker()
  try {
    const app = async (query: ReturnType<typeof sql>) =>
      first((await t.app.write(owner, (tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const run = async (query: ReturnType<typeof sql>) =>
      first((await worker.process((tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const date = new Date().toISOString().slice(0, 10)
    const engines = ['chatgpt', 'gemini']
    const brand = ['brandKnown', 'brandFacts', 'brandTone', 'brandAdvice', 'brandJudgement', 'webMood']
    const kinds = [
      [
        'links',
        'fremd.example',
        'global',
        {},
        ['linkTotals', 'linkHistory', 'referrers', 'links', 'lostLinks', 'anchors', 'linkPages'],
      ],
      ['mentions', 'fremd.example', 'DE|de', { topic: 'Kaffee', rows: 100 }, ['storedAnswers']],
      ['brand', null, 'DE|de', { brand: 'X', engines }, brand],
      ['brand', 'fremd.example', 'DE|de', { brand: 'X', engines }, brand],
      ['prompt', null, 'DE|de', { question: 'Wo?', engines }, ['promptAnswers']],
    ] as const
    for (const [kind, domain, market, asked, names] of kinds) {
      const input = {
        kind,
        domain,
        market,
        simulated: true,
        scope: { ...asked, modules: names.map((module) => ({ module })) },
      }
      const current = (change = {}) =>
        app(
          sql`SELECT data.current_check(${org},${JSON.stringify({ ...input, ...change })}::jsonb) AS value`,
        )
      const check = await app(
        sql`SELECT data.start_check(${org},${JSON.stringify(input)}::jsonb) AS value`,
      )
      for (const module of names)
        for (const page of [1, 2])
          assert.equal(
            await run(
              sql`SELECT data.store_check_page(${check.id},${module},${page},${JSON.stringify({ domain, date })}::jsonb,1,2,NULL,'{"place":3}'::jsonb) AS value`,
            ),
            true,
            module,
          )
      assert.equal(await run(sql`SELECT data.finish_check(${check.id},'complete',NULL) AS value`), true)
      assert.deepEqual(Object.keys((await current()).modules).sort(), [...names].sort())
      if (kind !== 'links')
        assert.equal(
          await current({ scope: { ...input.scope, engines: ['claude'], topic: 'Tee' } }),
          null,
        )
      // The figures outlive the raw answer.
      await t.admin.query('UPDATE data.domain_check SET finished_at=$2,created_at=1 WHERE id=$1', [
        check.id,
        Date.now() - 200 * 86400000,
      ])
      await run(sql`SELECT data.maintain_checks() AS value`)
      const old = await app(
        sql`SELECT data.read_check_page(${org},${check.number},${names.at(-1)},1) AS value`,
      )
      assert.deepEqual([old.body, old.figures], [null, { place: 3 }])
    }
    // Mood and stored answers keep a month, live answers a week, links a week.
    const age = async (kind: string, module: string) =>
      first(
        (
          await t.admin.query<{ f: boolean }>(
            "SELECT data.check_fresh($1,$2,to_char(now()-interval '10 days','YYYY-MM-DD')) AS f",
            [kind, module],
          )
        ).rows,
      ).f
    assert.deepEqual(
      [
        await age('mentions', 'storedAnswers'),
        await age('brand', 'webMood'),
        await age('brand', 'brandTone'),
        await age('prompt', 'promptAnswers'),
        await age('links', 'lostLinks'),
      ],
      [true, true, false, false, false],
    )
  } finally {
    await worker.close()
  }
})

// A delivery that already exists at a website is free, but only for people who can
// open that website. Nobody else learns that it exists, not even in the preview.
await test('reuse from websites follows the access of the person', async () => {
  await using t = await store()
  const { owner, editor, reader, other, org, foreignOrg } = t.fixture
  const app = async (who: Principal, query: ReturnType<typeof sql>) =>
    first((await t.app.write(who, (tx) => tx.execute<{ value: Answer }>(query))).rows).value
  const day = new Date().toISOString().slice(0, 10)
  // One website the reader cannot open holds the delivery.
  const open = await t.app.read(reader, (tx) =>
    tx.execute<{ site: string }>(sql`SELECT site FROM app.sites()`),
  )
  const site = first(
    (
      await t.admin.query<{ id: string; customer_id: string }>(
        'SELECT id,customer_id FROM app.workspace WHERE organization_id=$1 AND NOT id=ANY($2) ORDER BY id LIMIT 1',
        [org, open.rows.map((row) => row.site)],
      )
    ).rows,
  )
  const body = {
    kind: 'linkReport',
    domain: 'fremd.example',
    date: day,
    report: { type: 'referrers', rows: [] },
  }
  // The rows are written directly, without the purchase that normally creates them.
  await t.admin.query(
    'ALTER TABLE data.document DISABLE TRIGGER USER; ALTER TABLE data.domain_observation DISABLE TRIGGER USER',
  )
  const document = first(
    (
      await t.admin.query<{ id: string }>(
        `INSERT INTO data.document(id,workspace_id,number,kind,title,body,version,fingerprint,created_at,updated_at)
     VALUES(gen_random_uuid(),$1,900001,'linkReport','Bericht',$2,1,repeat('a',64),1,1) RETURNING id`,
        [site.id, body],
      )
    ).rows,
  )
  const profile = first(
    (
      await t.admin.query<{ id: string }>(
        `INSERT INTO data.domain_profile(organization_id,customer_id,domain,created_at,updated_at)
     VALUES($1,$2,'fremd.example',1,1) RETURNING id`,
        [org, site.customer_id],
      )
    ).rows,
  )
  await t.admin.query(
    `INSERT INTO data.domain_observation(profile_id,workspace_id,document_id,kind,module,market_key,observed_day,fetched_at,source,label,rows,total,partial,simulated)
     VALUES($1,$2,$3,'linkReport','referrers','global',$4,1,'purchase','Bericht',1000,1930,true,true)`,
    [profile.id, site.id, document.id, day],
  )
  const preview = (who: Principal, team: string = org) =>
    app(who, sql`SELECT data.reusable_delivery(${team},'fremd.example','referrers',true) AS value`)
  assert.deepEqual(await preview(owner), { day, rows: 1000, total: 1930 })
  assert.equal(await preview(reader), null)
  assert.equal(await preview(other), null)
  assert.equal(await preview(other, foreignOrg), null)

  const start = (who: Principal) =>
    app(
      who,
      sql`SELECT data.start_check(${org},${JSON.stringify({
        kind: 'links',
        domain: 'fremd.example',
        market: 'global',
        simulated: true,
        scope: { modules: [{ module: 'referrers', rows: 1000 }] },
      })}::jsonb) AS value`,
    )
  const reuse = (who: Principal, n: number) =>
    app(who, sql`SELECT data.reuse_delivery(${org},${n},'referrers') AS value`)
  await start(owner)
  assert.equal(await reuse(editor, 1), null)
  assert.equal((await reuse(owner, 1)).rows, 1000)
  assert.equal(await reuse(owner, 1), null)
  const stored = await app(owner, sql`SELECT data.read_check_page(${org},1,'referrers',1) AS value`)
  assert.equal(stored.free, true)
  assert.ok(!JSON.stringify(stored).includes(site.id))
  await t.admin.query("UPDATE data.domain_observation SET observed_day='2026-01-01'")
  assert.equal(await preview(owner), null)
})

await test('the lists of a check move to a website once', async () => {
  await using t = await store()
  const { owner, reader, other, org, foreignOrg } = t.fixture
  const worker = await t.worker()
  try {
    const app = async (who: Principal, query: ReturnType<typeof sql>) =>
      first((await t.app.write(who, (tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const run = async (query: ReturnType<typeof sql>) =>
      first((await worker.process((tx) => tx.execute<{ value: Answer }>(query))).rows).value
    const site = async (team: string) =>
      first(
        (
          await t.admin.query<{ id: WorkspaceId }>(
            'SELECT id FROM app.workspace WHERE organization_id=$1 ORDER BY id LIMIT 1',
            [team],
          )
        ).rows,
      ).id
    const [own, foreign] = [await site(org), await site(foreignOrg)]
    const day = new Date().toISOString().slice(0, 10)
    const input = {
      kind: 'links',
      domain: 'fremd.example',
      market: 'global',
      simulated: true,
      scope: {
        modules: [
          { module: 'anchors', rows: 1000 },
          { module: 'lostLinks', rows: 1000 },
        ],
      },
    }
    const check = await app(
      owner,
      sql`SELECT data.start_check(${org},${JSON.stringify(input)}::jsonb) AS value`,
    )
    for (const type of ['anchors', 'lostLinks']) {
      const body = {
        kind: 'linkReport',
        source: 'fremd.example',
        domain: 'fremd.example',
        date: day,
        delivery: 'purchase',
        report: { type, rows: [] },
      }
      assert.equal(
        await run(
          sql`SELECT data.store_check_page(${check.id},${type},1,${JSON.stringify(body)}::jsonb,0,0,NULL) AS value`,
        ),
        true,
      )
    }
    assert.equal(await run(sql`SELECT data.finish_check(${check.id},'complete',NULL) AS value`), true)
    // The website names the organization, so a check of another one is never found.
    const checks = domainCheckService(t.app, () => undefined)
    const adopt = async (who: Principal, w: WorkspaceId) => (await checks.adopt(who, w, 1)).copied
    await assert.rejects(adopt(reader, own))
    await assert.rejects(adopt(other, own))
    await assert.rejects(adopt(owner, foreign))
    await assert.rejects(adopt(other, foreign), { code: 'not_found' })
    // Without a receipt nothing is taken over.
    assert.equal(await adopt(owner, own), 0)
    await t.admin.query(
      `WITH paid AS (INSERT INTO jobs.check_order(organization_id,check_id,epoch,actor,kind,input,payer,channel,
           scope_key,price_version,eur_per_usd,external_usd,external_cents,maximum_cents,simulated,state,
           created_at,expires_at,accepted_at,settled_at,charged_cents)
         VALUES($1,$2,$3,$4,'links','{}','operator','selfhost',repeat('a',64),1,1,1,100,0,true,'settled',1,2,1,2,0)
         RETURNING id)
       INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
       SELECT id,'anchors',1,1,1,'stored',0.1,2 FROM paid`,
      [org, check.id, t.epoch, owner.subject],
    )
    // Lost links stay behind, and repeating changes nothing.
    assert.equal(await adopt(owner, own), 1)
    assert.equal(await adopt(owner, own), 0)

    // Refused by the account of the installation: its operator learns whose account it is.
    await t.admin.query(
      `UPDATE data.domain_check c SET state='failed',reason='account',purchase_id=o.id
       FROM jobs.check_order o WHERE c.id=$1 AND o.check_id=c.id`,
      [check.id],
    )
    const stamp = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(stamp)
    const signed = { ...owner, expectedAccess: stamp.accessRevision }
    const entry = async () =>
      (await checks.list(signed, org, { kind: null, page: 1, site: null })).items.find(
        ({ number }) => number === check.number,
      )
    assert.equal((await entry())?.supplier, undefined, 'a simulated check has no account')
    await t.admin.query('UPDATE jobs.check_order SET simulated=false,daily_cents=1 WHERE check_id=$1', [
      check.id,
    ])
    assert.equal((await entry())?.supplier, undefined, 'the owner is no operator')
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    assert.partialDeepStrictEqual(await entry(), { reason: 'account', supplier: 'dataforseo' })
  } finally {
    await worker.close()
  }
})
