// What may happen between a measurement and its second one: a new password, changed
// rights, technical errors. Nothing is bought that the buyer did not confirm.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeAccount } from '@crawlfoundry/core'
import { exampleRates } from '../keyword-orders.ts'
import { doubtSuite } from '../rank-doubt.ts'

type Suite = Awaited<ReturnType<typeof doubtSuite>>
const posts = (t: Suite) => t.source.calls.filter((method) => method === 'POST').length
const stored = async (t: Suite) =>
  (await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM jobs.keyword_order')).rows[0]?.n

// A measurement on its way whose keyword was known at position 3 and is now missing.
async function sent(t: Suite, phrase = 'Esche') {
  const [term] = (await t.add([phrase])).map((k) => k.id)
  assert.ok(term)
  await t.measure([term], { position: 3 })
  t.source.next({ position: null })
  const { version } = (await t.detail(term)).entry
  const quote = await t.offer([{ id: term, version }], { kind: 'tracking', depth: 10, fresh: true })
  assert.equal((await t.order(quote)).status, 202)
  await t.send(quote.id)
  return { term, first: quote.id }
}

await test('a new password stops the second measurement unless the buying session stays', async (suites) => {
  for (const moment of ['before the first order ends', 'while the second one waits'] as const)
    for (const own of [false, true])
      await suites.test(moment + (own ? ' · buying session' : ' · other session'), async () => {
        await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
        const { term, first } = await sent(t)
        const waits = moment === 'while the second one waits'
        if (waits) assert.equal(await t.run(first), 'completed')
        const { owner } = t.site.fixture
        await t.db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
        const buying = (
          await t.db.query<{ id: string }>(
            `SELECT s.id FROM auth.session s JOIN jobs.keyword_order o ON o.actor=s."userId"
               AND o.session_hash=encode(sha256(convert_to(s.id,'UTF8')),'hex') WHERE o.id=$1`,
            [first],
          )
        ).rows[0]?.id
        assert.ok(buying && buying !== owner.sessionId)
        const changed = await changeAccount(
          t.site.db,
          own ? { ...owner, sessionId: buying } : owner,
          { action: 'password', current: 'altes Passwort', password: 'neues Passwort 1' },
          false,
          {
            verifyPassword: () => Promise.resolve(true),
            hashPassword: () => Promise.resolve('c'.repeat(100)),
          },
        )
        assert.equal(changed.ok, true)
        if (!waits) assert.equal(await t.run(first), 'completed')
        const [recheck] = await t.second(first)
        assert.equal(!!recheck, own || waits)
        const before = posts(t)
        if (recheck) await t.run(recheck.id)
        assert.equal(posts(t), before + (own ? 1 : 0))
        assert.deepEqual(await t.doubts(term), [[own ? 'confirmed' : 'open', 3]])
        assert.equal((await t.wallet()).reserved, 0)
      })
})

await test('changed rights stop a waiting second measurement', async (suites) => {
  const changes = {
    membership: 'UPDATE app.membership SET revision=revision+1 WHERE organization_id=$1',
    website: 'UPDATE app.workspace SET access_revision=access_revision+1 WHERE organization_id=$1',
    modules: 'UPDATE app.organization SET modules_version=modules_version+1 WHERE id=$1',
  }
  for (const [name, change] of Object.entries(changes))
    await suites.test(name, async () => {
      await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
      const { term, first } = await sent(t)
      assert.equal(await t.run(first), 'completed')
      const [recheck] = await t.second(first)
      assert.ok(recheck)
      const [before, { balance }] = [posts(t), await t.wallet()]
      await t.db.query(change, [t.site.fixture.org])
      await t.run(recheck.id)
      assert.equal(posts(t), before)
      const { rows } = await t.db.query(
        'SELECT failure,charged,sent_at IS NOT NULL AS sent FROM jobs.keyword_order WHERE id=$1',
        [recheck.id],
      )
      assert.deepEqual(rows, [{ failure: 'revoked', charged: 0, sent: false }])
      assert.deepEqual(await t.doubts(term), [['open', 3]])
      const after = await t.wallet()
      assert.deepEqual([after.balance, after.reserved], [balance, 0])
    })
})

await test('a technical error never costs the first result and leaves nothing half done', async (suites) => {
  const faults = {
    order: `CREATE TRIGGER test_fault BEFORE INSERT ON jobs.keyword_order FOR EACH ROW
      WHEN (NEW.verifies IS NOT NULL) EXECUTE FUNCTION public.test_fault()`,
    delivery: `CREATE TRIGGER test_fault BEFORE INSERT ON pgboss.job FOR EACH ROW
      WHEN (NEW.name='keyword-data-v1') EXECUTE FUNCTION public.test_fault()`,
  }
  for (const [name, trigger] of Object.entries(faults))
    await suites.test(name, async () => {
      await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
      const { term, first } = await sent(t)
      const orders = await stored(t)
      await t.db.query(`CREATE FUNCTION public.test_fault() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'simulated fault'; END $$`)
      await t.db.query(trigger)
      assert.equal(await t.run(first), 'completed')
      assert.equal(await stored(t), orders)
      assert.deepEqual(await t.doubts(term), [['open', 3]])
      assert.deepEqual(await t.readings(term), [3])
      assert.equal((await t.wallet()).reserved, 0)
    })

  await suites.test('a deadlock repeats both and orders one second measurement', async () => {
    await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
    const { term, first } = await sent(t)
    // A sequence keeps its value when the transaction is rolled back.
    await t.db.query('CREATE SEQUENCE public.test_attempts')
    await t.db.query(`CREATE FUNCTION public.test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF nextval('public.test_attempts')=1 THEN
        RAISE EXCEPTION 'simulated deadlock' USING ERRCODE='40P01'; END IF;
      RETURN NEW; END $$`)
    await t.db.query(faults.order)
    assert.equal(await t.run(first), 'completed')
    const { rows } = await t.db.query<{ n: number }>(
      'SELECT last_value::int AS n FROM public.test_attempts',
    )
    assert.equal(rows[0]?.n, 2)
    assert.equal((await t.second(first)).length, 1)
    assert.deepEqual(await t.doubts(term), [['checking', 3]])
  })
})

await test('only the confirmed second measurement passes the check of the database', async () => {
  await using t = await doubtSuite(exampleRates({ channel: 'cloud' }))
  const { term, first } = await sent(t)
  assert.equal(await t.run(first), 'completed')
  const [recheck] = await t.second(first)
  const [foreign] = (await t.add(['Fremd'])).map((k) => k.id)
  assert.ok(recheck && foreign)
  await t.db.query('BEGIN')
  // The moment of the check, before the case is marked as being measured.
  await t.db.query("UPDATE data.rank_doubt SET state='open',recheck_order_id=NULL WHERE keyword_id=$1", [
    term,
  ])
  type Plan = {
    purchases: string[]
    quote: Record<string, unknown> & { items: Record<string, unknown>[] }
  }
  const row = (
    await t.db.query<{ plan: Plan; price: number; exposure: number }>(
      'SELECT plan,price::int,exposure::int FROM jobs.keyword_order WHERE id=$1',
      [recheck.id],
    )
  ).rows[0]
  assert.ok(row)
  const { plan } = row
  const quote = (change: object) => ({ plan: { ...plan, quote: { ...plan.quote, ...change } } })
  const covered = async (change: object) =>
    (
      await t.db.query<{ ok: boolean }>(
        `SELECT jobs.recheck_covered(jsonb_populate_record(o,$2::jsonb)) AS ok
         FROM jobs.keyword_order o WHERE id=$1`,
        [recheck.id, JSON.stringify(change)],
      )
    ).rows[0]?.ok
  assert.equal(await covered({}), true)
  const { b, foreignOrg, other } = t.site.fixture
  const digest = 'a'.repeat(64)
  const id = '00000000-0000-4000-8000-000000000001'
  const refused: Record<string, object> = {
    person: { actor: other.subject },
    organization: { organization_id: foreignOrg },
    website: { workspace_id: b },
    account: { scope_key: digest },
    'price version': { price_version: 99 },
    session: { session_hash: digest },
    rights: { access_stamp: digest },
    modules: { modules_stamp: '[9,9]' },
    schedule: { automation_schedule_id: id },
    'schedule date': { scheduled_at: 1 },
    campaign: { campaign_id: id },
    'first order': { verifies: id },
    'a second measurement as first order': { verifies: recheck.id },
    kind: quote({ kind: 'serp' }),
    depth: quote({ depth: 100 }),
    channel: quote({ channel: 'selfhost' }),
    'without protection': quote({ protect: false }),
    'a third measurement': quote({ recheck: {} }),
    'foreign keyword': quote({ items: plan.quote.items.map((item) => ({ ...item, id: foreign })) }),
    'more keywords': { plan: { ...plan, purchases: [...plan.purchases, digest] } },
    price: { price: row.price + 1 },
    exposure: { exposure: row.exposure + 1 },
  }
  for (const [name, change] of Object.entries(refused)) assert.equal(await covered(change), false, name)
  // Nothing of the confirmed amount is left.
  await t.db.query('UPDATE jobs.keyword_order SET charged=price WHERE id=$1', [first])
  assert.equal(await covered({}), false)
  await t.db.query('ROLLBACK')
})
