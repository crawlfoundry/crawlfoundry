// The daily fetch of Bing and the weekly one of Chrome (webmaster_timers.sql): what is due, what is
// left alone, how failures end and what stays when access ends meanwhile.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { bingService, chromeSpeedService } from '@crawlfoundry/core'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { noticeWebmasters } from '@crawlfoundry/core/worker'
import { bing, chromeSpeed, type Principal } from '@crawlfoundry/database'
import { bingApp, bingWorld } from '../bing.ts'
import { chromeKey, chromeReport, refusal } from '../chrome-ux.ts'
import { setup, type TestSystem } from '../setup.ts'

const minute = 60_000
const day = 86_400_000
const running = new AbortController().signal
const near = (value: number | null | undefined, expected: number, message?: string) => {
  assert.ok(value && Math.abs(value - Date.now() - expected) < minute, message ?? String(value))
}
async function row<T extends object>(t: TestSystem, query: string, values: unknown[] = []) {
  const { rows } = await t.admin.query<T>(query, values)
  return rows[0]
}
const archive = (t: TestSystem, site: WorkspaceId) =>
  t.admin.query(
    `INSERT INTO app.closure(kind,target,organization_id,state,actor,epoch,at)
     VALUES('site',$1,$2,'archived',$3,$4,1)`,
    [site, t.fixture.org, t.fixture.owner.subject, t.epoch],
  )
const restore = (t: TestSystem) => t.admin.query('DELETE FROM app.closure')
async function archived(t: TestSystem, site: WorkspaceId, run: () => Promise<void>) {
  await archive(t, site)
  await run()
  await restore(t)
}
async function withoutModule(t: TestSystem, name: string, run: () => Promise<void>) {
  await t.admin.query('UPDATE app.organization SET disabled_modules=ARRAY[$1::text]', [name])
  await run()
  await t.admin.query("UPDATE app.organization SET disabled_modules='{}'")
}
async function mails(t: TestSystem) {
  const { rows } = await t.admin.query<{ idempotency: string; text_body: string }>(
    "SELECT idempotency,text_body FROM app.mail_outbox WHERE idempotency LIKE 'operator:webmaster:%' ORDER BY 1",
  )
  return rows
}
async function withMail(t: TestSystem) {
  await t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,1)`,
  )
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
}

await test('Bing is read once a day by itself', async (suite) => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const world = bingWorld()
  const key = randomBytes(32)
  let app: typeof bingApp | undefined = bingApp
  const service = bingService(t.app, 'https://app.example', key, { app: () => app, send: world.send })
  async function signIn(actor: Principal, site: WorkspaceId, shared = false) {
    const { url } = await service.begin(actor, site, { shared })
    const state = new URL(url).searchParams.get('state') ?? ''
    assert.equal((await service.finish(actor, state, 'one')).outcome, 'connected')
  }
  type State = {
    due_at: string | null
    attempts: number
    failure: string | null
    fetched_at: string | null
    lease: string | null
  }
  async function state(site: WorkspaceId = a) {
    const found = await row<State>(t, 'SELECT * FROM data.bing_site WHERE workspace_id=$1', [site])
    assert.ok(found)
    const { due_at, fetched_at, ...rest } = found
    return { ...rest, due: due_at && Number(due_at), fetched: fetched_at && Number(fetched_at) }
  }
  const due = (site: WorkspaceId = a) =>
    t.admin.query('UPDATE data.bing_site SET due_at=1 WHERE workspace_id=$1', [site])
  const stored = () =>
    row(
      t,
      'SELECT (SELECT count(*)::int FROM data.bing_day) AS days,(SELECT count(*)::int FROM data.bing_row) AS rows',
    )
  const quiet = async (message: string) => {
    const sent = world.calls.length
    assert.equal(await service.work(running), false, message)
    assert.equal(world.calls.length, sent, message)
  }

  await suite.test('nothing is due before a website is connected and a day has passed', async () => {
    await quiet('no website')
    await signIn(owner, a)
    // The person who connects reads at once. Otherwise the timer does it a little later.
    near((await state()).due as number, 5 * minute)
    await quiet('just connected')
    await service.refresh(owner, a)
    near((await state()).due as number, day)
    await quiet('just read')
  })

  await suite.test('a due website is read once, and again the next day without doubles', async () => {
    const before = await stored()
    await t.admin.query('UPDATE data.bing_site SET fetched_at=1')
    await due()
    // Two processes at the same moment.
    assert.deepEqual((await Promise.all([service.work(running), service.work(running)])).sort(), [
      false,
      true,
    ])
    assert.equal(world.calls.filter(({ method }) => method === 'GetQueryStats').length, 2)
    const { fetched, due: next, attempts, lease } = await state()
    near(fetched as number, 0)
    near(next as number, day)
    assert.deepEqual([attempts, lease], [0, null])
    assert.deepEqual(await stored(), before)
    await quiet('read today')
    // A stopped server asks nothing, one without an access to Bing neither.
    await due()
    assert.equal(await service.work(AbortSignal.abort()), false)
    app = undefined
    await quiet('no access')
    app = bingApp
    assert.equal((await state()).attempts, 0)
  })

  await suite.test(
    'a failure that may pass is asked three times and then leaves its reason',
    async () => {
      world.state.down = 'GetQueryStats'
      for (const wait of [10 * minute, 60 * minute]) {
        await due()
        assert.equal(await service.work(running), true)
        const { failure, due: next } = await state()
        assert.equal(failure, null)
        near(next as number, wait)
        await quiet('waits')
      }
      await due()
      assert.equal(await service.work(running), true)
      const ended = await state()
      assert.deepEqual([ended.failure, ended.attempts], ['unavailable', 0])
      near(ended.due as number, day)
      assert.equal((await service.read(owner, a)).connection?.to, '2026-12-20')
      // The next day begins anew.
      delete world.state.down
      await due()
      await service.work(running)
      assert.equal((await state()).failure, null)
    },
  )

  await suite.test('a lost process ends with a reason too', async () => {
    const lost = (attempts: number, age: number) =>
      t.admin.query(
        'UPDATE data.bing_site SET due_at=1,attempts=$1,lease=gen_random_uuid(),attempted_at=$2',
        [attempts, Date.now() - age],
      )
    await lost(1, minute)
    await quiet('somebody is still reading')
    await lost(1, 3 * minute)
    assert.equal(await service.work(running), true)
    assert.equal((await state()).failure, null)
    await lost(3, 3 * minute)
    await quiet('the last attempt was lost')
    assert.deepEqual([(await state()).failure, (await state()).lease], ['unavailable', null])
  })

  await suite.test('archived websites and those without the module are left alone', async () => {
    const left = async (message: string) => {
      await due()
      await quiet(message)
      const { attempts, due: next, lease } = await state()
      near(next as number, 60 * minute, message)
      assert.deepEqual([attempts, lease], [0, null], message)
    }
    await archived(t, a, () => left('archived'))
    await withoutModule(t, 'googleSearch', () => left('module of the organization'))
    await t.admin.query("UPDATE app.installation SET disabled_modules=ARRAY['googleSearch']")
    await left('module of the installation')
    await t.admin.query("UPDATE app.installation SET disabled_modules='{}'")
    await due()
    assert.equal(await service.work(running), true)
  })

  await suite.test('nothing is stored when the website closes meanwhile', async () => {
    await due()
    const { fetched } = await state()
    const sent = world.calls.length
    world.state.during = async () => {
      delete world.state.during
      await archive(t, a)
    }
    assert.equal(await service.work(running), true)
    // The token was on its way, nothing after it.
    assert.deepEqual(
      world.calls.slice(sent).map(({ method }) => method),
      ['token'],
    )
    const after = await state()
    assert.deepEqual([after.fetched, after.failure, after.lease], [fetched, null, null])
    await restore(t)
  })

  await suite.test('an ended sign-in waits for a person, who repairs every website of it', async () => {
    await t.admin.query("UPDATE app.workspace SET domain='fremd.example' WHERE id=$1", [b])
    await service.connect(owner, b)
    world.revoked.add('one')
    for (const site of [a, b]) {
      await due(site)
      assert.equal(await service.work(running), true)
      const { failure, due: next } = await state(site)
      assert.deepEqual([failure, next], ['access', null])
    }
    await quiet('only a sign-in helps')
    world.revoked.clear()
    await signIn(owner, a)
    for (const site of [a, b]) {
      const { failure, due: next } = await state(site)
      assert.equal(failure, null)
      near(next as number, 5 * minute)
    }
    await service.disconnect(owner, b)
  })

  await suite.test('a sign-in of somebody who lost the right to manage is not used', async () => {
    await due()
    await t.admin.query(
      "UPDATE app.membership SET role='member',level='read' WHERE user_id=$1 AND organization_id=$2",
      [owner.subject, t.fixture.org],
    )
    await quiet('no right any more')
    await t.admin.query(
      "UPDATE app.membership SET role='owner',level='manage' WHERE user_id=$1 AND organization_id=$2",
      [owner.subject, t.fixture.org],
    )
    // The sign-in went with the right, the values stayed.
    const { connection } = await service.read(owner, a)
    assert.deepEqual([connection?.signedIn, connection?.to], [false, '2026-12-20'])
    await signIn(owner, a)
  })

  await suite.test('three websites at a time for the whole installation', async () => {
    await due()
    await t.admin.query(
      `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
       SELECT gen_random_uuid(),organization_id,customer_id,'weitere.example' FROM app.workspace WHERE id=$1`,
      [a],
    )
    await t.admin.query(
      `INSERT INTO data.bing_site(workspace_id,address,linked_at,attempted_at,lease)
       SELECT id,'https://x.example/',1,$1,gen_random_uuid() FROM app.workspace WHERE id<>$2 LIMIT 3`,
      [Date.now(), a],
    )
    await quiet('enough are being read')
    await t.admin.query(
      'DELETE FROM data.bing_site WHERE workspace_id=(SELECT workspace_id FROM data.bing_site WHERE lease IS NOT NULL LIMIT 1)',
    )
    assert.equal(await service.work(running), true)
    await t.admin.query('DELETE FROM data.bing_site WHERE workspace_id<>$1', [a])
  })

  await suite.test('a refused access of the installation is for the operator', async () => {
    await withMail(t)
    await using worker = await t.worker().then((db) => ({
      db,
      [Symbol.asyncDispose]: () => db.close(),
    }))
    assert.equal(await noticeWebmasters(worker.db), 0)
    app = { ...bingApp, clientSecret: 'changed-by-somebody' }
    await due()
    assert.equal(await service.work(running), true)
    app = bingApp
    const { failure, due: next } = await state()
    assert.equal(failure, 'setup')
    near(next as number, day)
    assert.equal(await noticeWebmasters(worker.db), 1)
    await noticeWebmasters(worker.db)
    const sent = await mails(t)
    assert.equal(sent.length, 1)
    assert.match(sent[0]?.idempotency ?? '', /^operator:webmaster:bing:\d{4}-\d{2}-\d{2}$/)
    assert.match(sent[0]?.text_body ?? '', /Bing Webmaster Tools/)
    // A reason of yesterday is not sent again.
    await t.admin.query('UPDATE data.bing_site SET attempted_at=attempted_at-$1::bigint', [day])
    assert.equal(await noticeWebmasters(worker.db), 0)
    // Neither the worker nor the server may do the work of the other.
    await assert.rejects(bing.take(worker.db))
    await assert.rejects(noticeWebmasters(t.app))
  })
})

await test('the loading times of Chrome are read once a week by themselves', async (suite) => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const newest = new Date(Date.now() - 3 * day).toISOString().slice(0, 10)
  const weeks = [2400, 2300, 2200]
  const phone = { ALL: { lcp: weeks }, PHONE: { lcp: weeks }, DESKTOP: { lcp: weeks } }
  const api = chromeReport(
    {
      ...{ 'https://garten.example': phone, 'https://garten.example/beet': phone },
      'https://beet.example': phone,
    },
    newest,
  )
  let key: string | undefined = chromeKey
  const service = chromeSpeedService(t.app, { key: () => key, send: api.send })
  const week = () => t.admin.query('UPDATE data.chrome_speed SET checked_at=checked_at-$1', [8 * day])
  const nextWeek = async () => {
    await week()
    await t.admin.query('UPDATE data.chrome_speed_turn SET week=week-1,next_at=NULL')
    await t.admin.query('DELETE FROM data.chrome_speed_use')
  }
  // Everything that is due, by the addresses that were asked for.
  async function drain() {
    const from = api.calls.length
    while (await service.work(running));
    return [...new Set(api.calls.slice(from).map(({ target }) => target))].sort()
  }
  const turn = (host = 'garten.example') =>
    row<{ attempts: number; next_at: string | null; lease: string | null }>(
      t,
      'SELECT * FROM data.chrome_speed_turn WHERE host=$1',
      [host],
    )
  const again = () => t.admin.query('UPDATE data.chrome_speed_turn SET next_at=1 WHERE next_at>1')
  const reasons = async () =>
    (await service.read(owner, a, {})).host.readings.map(({ reason }) => reason).sort()

  await suite.test('only where somebody asked for them, and once a week', async () => {
    assert.deepEqual(await drain(), [])
    await service.refresh(owner, a, {})
    await service.refresh(owner, a, { page: '/beet' })
    assert.deepEqual(await drain(), [])
    await nextWeek()
    const count = () => row(t, 'SELECT count(*)::int AS n FROM data.chrome_speed_week')
    const before = await count()
    // Pages are never asked for, and the weeks of last time do not double.
    assert.deepEqual(await drain(), ['https://garten.example'])
    assert.deepEqual(await count(), before)
    assert.partialDeepStrictEqual(await turn(), { attempts: 0, next_at: null, lease: null })
    assert.deepEqual(await drain(), [])
  })

  await suite.test('confirmed competitors only, and only with their module', async () => {
    for (const [host, state] of [
      ['beet.example', 'confirmed'],
      ['vorschlag.example', 'suggested'],
    ])
      await t.admin.query(
        `INSERT INTO data.competitor(workspace_id,host,state,sources,created_at,updated_at,confirmed_at)
         VALUES($1,$2,$3,ARRAY['manual'],1,1,CASE WHEN $3::text='confirmed' THEN 1 END)`,
        [a, host, state],
      )
    await withoutModule(t, 'competition', async () => {
      assert.deepEqual(await drain(), [])
    })
    assert.deepEqual(await drain(), ['https://beet.example'])
    await nextWeek()
    await archived(t, a, async () => {
      assert.deepEqual(await drain(), [])
    })
    assert.deepEqual(await drain(), ['https://beet.example', 'https://garten.example'])
    await t.admin.query("DELETE FROM data.competitor WHERE host='beet.example'")
    await nextWeek()
    assert.deepEqual(await drain(), ['https://garten.example'])
    assert.equal(await turn('beet.example'), undefined)
  })

  await suite.test('two processes share the work and people keep half of every minute', async () => {
    await nextWeek()
    assert.deepEqual((await Promise.all([service.work(running), service.work(running)])).sort(), [
      false,
      true,
    ])
    await nextWeek()
    await t.admin.query('INSERT INTO data.chrome_speed_use VALUES($1,57),($1+1,57)', [
      Math.floor(Date.now() / minute),
    ])
    assert.deepEqual(await drain(), [])
    await t.admin.query('DELETE FROM data.chrome_speed_use')
    key = undefined
    assert.deepEqual(await drain(), [])
    key = chromeKey
    assert.deepEqual(await drain(), ['https://garten.example'])
  })

  await suite.test(
    'a failure that may pass is asked three times and then leaves its reason',
    async () => {
      await nextWeek()
      api.fail(new ProviderResponse(503))
      for (const wait of [10 * minute, 60 * minute]) {
        assert.equal(await service.work(running), true)
        near(Number((await turn())?.next_at), wait)
        assert.deepEqual(await reasons(), [null, null, null])
        assert.equal(await service.work(running), false)
        await again()
      }
      assert.equal(await service.work(running), true)
      assert.deepEqual(await reasons(), ['unavailable', 'unavailable', 'unavailable'])
      near(Number((await turn())?.next_at), day)
      assert.ok(
        (await service.read(owner, a, {})).host.readings.every((entry) => entry.weeks.length === 3),
      )
      api.fail()
      await again()
      assert.deepEqual(await drain(), ['https://garten.example'])
      assert.deepEqual(await reasons(), [null, null, null])
      // A process that was lost with the last attempt.
      await nextWeek()
      await t.admin.query(
        'UPDATE data.chrome_speed_turn SET week=week+1,attempts=3,next_at=1,lease=gen_random_uuid()',
      )
      assert.deepEqual(await drain(), [])
      assert.deepEqual(await reasons(), ['unavailable', 'unavailable', 'unavailable'])
    },
  )

  await suite.test('nothing is stored once the website no longer belongs to it', async () => {
    await again()
    const ticket = await chromeSpeed.take(t.app, 4)
    assert.equal(ticket?.host, 'garten.example')
    assert.ok(ticket)
    const stranger = { ...ticket, lease: randomUUID() }
    const nothing = [{ device: 'all' as const, origin: null, reason: 'empty' as const, weeks: [] }]
    assert.equal(await chromeSpeed.active(t.app, stranger), false)
    assert.equal(await chromeSpeed.finish(t.app, stranger, nothing), false)
    assert.equal(await chromeSpeed.active(t.app, ticket), true)
    await archived(t, a, async () => {
      assert.equal(await chromeSpeed.active(t.app, ticket), false)
      assert.equal(await chromeSpeed.finish(t.app, ticket, nothing), false)
    })
    assert.deepEqual(await reasons(), ['unavailable', 'unavailable', 'unavailable'])
  })

  await suite.test('a refused key is for the operator', async () => {
    await withMail(t)
    await again()
    await t.admin.query('DELETE FROM data.chrome_speed_use')
    api.fail(refusal(400, 'INVALID_ARGUMENT', 'API key not valid.'))
    assert.equal(await service.work(running), true)
    assert.deepEqual(await reasons(), ['setup', 'setup', 'setup'])
    near(Number((await turn())?.next_at), day)
    const worker = await t.worker()
    try {
      assert.equal(await noticeWebmasters(worker), 1)
      await assert.rejects(chromeSpeed.take(worker, 4))
    } finally {
      await worker.close()
    }
    const [mail, ...more] = await mails(t)
    assert.match(mail?.idempotency ?? '', /^operator:webmaster:chrome:/)
    assert.equal(more.length, 0)
  })

  await suite.test('another domain starts without turns of the old one', async () => {
    await t.admin.query("UPDATE app.workspace SET domain='neu.example' WHERE id=$1", [a])
    assert.equal(
      (await row<{ n: number }>(t, 'SELECT count(*)::int AS n FROM data.chrome_speed_turn'))?.n,
      0,
    )
    assert.deepEqual(await drain(), [])
  })
})
