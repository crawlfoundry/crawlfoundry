// The administrator of a self-hosted installation confirms once that the contract with DataForSEO
// lets programs read and buy its data. Nobody else can, and a withdrawal counts at once
// (program_consent.sql, docs/adr/0020-agent-access.md).
import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { consentWording } from '@crawlfoundry/contracts/provider-settings'
import { OperatorStatus } from '@crawlfoundry/contracts/session'
import {
  automationService,
  connectionBudgets,
  digest,
  keywordOrderService,
  scheduleService,
} from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { providerHub, providerSettingsService } from '@crawlfoundry/core/provider-settings'
import type { Transport } from '@crawlfoundry/core/providers'
import { runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { installation as installed, type Principal } from '@crawlfoundry/database'
import { origin, type Program, type Reply } from '../agent.ts'
import { expireLease, simulatedSupplier } from '../cloud-metrics.ts'
import { buying, figures, hosted } from '../purchases.ts'
import { setup } from '../setup.ts'
import { beforeMigration } from './before-migration.ts'
import { linkedInstallation } from './connect-linked-fixture.ts'

const login = 'api@studio.example'
const password = 'local-synthetic-password'
const account = (version: number, name = login, secret?: string) => ({
  ...{ kind: 'dataforseo' as const, version, ...(secret && { secret }) },
  settings: {
    ...{ login: name, eurPerUsd: '0.95', keywords: true, domainRows: 100, linkRows: 100 },
    ...{ aiSearch: false, dailyLimitCents: 5000, monthlyLimitCents: 50000 },
  },
})
const words = (language: 'de' | 'en') => {
  const { allow, confirm } = consentWording(language)
  return `${allow}. ${confirm}`
}
const refusal = ({ status, body }: Reply) => [status, body.error, body.reason]
const denied = { code: 'forbidden' }
const held = [403, 'not_shared', 'consent_missing']

// A self-hosted installation whose account was typed in by its administrator. Nothing is sent.
async function installation(resources: AsyncDisposableStack, operator?: 'editor') {
  const t = resources.use(await setup())
  const { a, owner, editor } = t.fixture
  const admin = operator ? editor : owner
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [admin.subject])
  const key = randomBytes(32)
  const hub = providerHub(t.app, key)
  const settings = providerSettingsService(t.app, key, hub, modelProbe)
  assert.ok((await settings.save(admin, account(0, login, password))).ok)
  const scope = (await hub.scopeOf(a)) ?? assert.fail()
  const supplier = hub.supplier(scope) ?? assert.fail()
  const source = (send: Transport) => keywordSource(supplier, send) ?? assert.fail()
  const { rates } = source(figures)
  // The epoch every connection of the app carries, for what this test asks in SQL.
  await t.admin.query("SELECT set_config('cf.epoch',$1,false)", [t.epoch])
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const allow = (allowed: boolean, version = 1, who: Principal = admin) =>
    settings.allowPrograms(who, { version, allowed, language: 'de', confirmed: true })
  const consents = async () =>
    (
      await t.admin.query<Record<string, unknown>>(
        `SELECT * FROM billing.supplier_agreement WHERE confirmed_by IS NOT NULL ORDER BY created_at,id`,
      )
    ).rows
  const log = async () =>
    (
      await t.admin.query<{ event: string; actor: string | null; target: string }>(
        `SELECT event,actor,target FROM app.system_event WHERE event LIKE 'program_consent_%' ORDER BY at,id`,
      )
    ).rows
  const options = { providers: { keywordRates: rates }, connectionKey: key }
  return {
    ...{ ...t, worker, source, options, settings, hub, person: admin, allow, consents, log, rates },
    accountHash: supplier.dataforseo
      ? digest(
          JSON.stringify([
            'dataforseo/installation/v1',
            hub.profile().dataforseo?.grantId ?? assert.fail(),
            login,
          ]),
        )
      : assert.fail(),
  }
}

await test('only the administrator in the browser gives the consent', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources, 'editor')
  const t = await buying(resources, site)
  const { owner, editor, reader, org, grant, apiKey } = t.fixture
  const program = await t.server.connect('mcp')
  const key = await t.server.connect('api')
  const as = ({ token, channel, address }: Program) =>
    ({
      ...{ kind: channel, digest: digest(token), client: '', area: 'any', right: 'buy' },
      resource: new URL(address, origin).href,
    }) as Principal

  await suite.test('nobody else, in the service and in SQL', async () => {
    const others: Principal[] = [owner, reader, grant.identity, apiKey.identity, as(program), as(key)]
    for (const who of others) {
      for (const allowed of [true, false])
        await assert.rejects(site.allow(allowed, 1, who), { code: 'forbidden' })
      // Also past the service: the database refuses.
      for (const query of [
        sql`SELECT app.set_program_consent(true,1,'x')`,
        sql`SELECT app.set_program_consent(false,1,'x')`,
        sql`SELECT app.program_consent()`,
      ])
        await assert.rejects(
          t.app.write(who, (tx) => tx.execute(query)),
          ({ code }: { code: string }) => ['forbidden', 'unauthorized'].includes(code),
        )
    }
    for (const who of [program, key]) {
      const body = { version: 1, allowed: true, language: 'de', confirmed: true }
      const reply = await t.server.rest(who, 'POST', '/api/v1/operator/providers/programs', body)
      assert.ok([401, 403].includes(reply.status), reply.text)
    }
    assert.deepEqual(await site.consents(), [])
  })
  await suite.test('not past the function either', async () => {
    const forged = (who: string | null) => [
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,
         starts_at,created_at,wording,confirmed_by)
       VALUES($1,'selfhost','dataforseo',$2,ARRAY['all'],ARRAY['api','mcp'],'program-consent',repeat('e',64),1,1,$3,$4)`,
      [t.admin && site.epoch, site.accountHash, who && 'x', who],
    ]
    // The command line may record contracts. A consent is never one of them.
    for (const who of [editor.subject, null])
      await assert.rejects(t.admin.query(...(forged(who) as [string, unknown[]])))
    // The server reaches the table only through the function.
    await assert.rejects(
      t.app.write(editor, (tx) => tx.execute(sql`DELETE FROM billing.supplier_agreement`)),
      denied,
    )
  })
  await suite.test('the owner hears who can', async () => {
    const payer = await connectionBudgets.purchasePayer(t.app, owner, org)
    assert.deepEqual(payer.consent, { mine: false, name: 'Jana Wolf' })
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [editor.subject])
    const hidden = await connectionBudgets.purchasePayer(t.app, owner, org)
    assert.deepEqual(hidden.consent, { mine: false, name: null })
    await t.admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [editor.subject])
  })

  await suite.test('what is kept: the words, the person, the time and the account', async () => {
    const before = await site.settings.view(editor)
    assert.equal(before.programs, false)
    assert.deepEqual(await site.allow(true, 2), { ok: false, issue: 'conflict' })
    const result = await site.allow(true)
    assert.ok(result.ok)
    assert.equal(result.settings.programs, true)
    const [row, ...rest] = await site.consents()
    assert.ok(row && !rest.length)
    assert.partialDeepStrictEqual(row, {
      ...{ epoch: site.epoch, channel: 'selfhost', supplier: 'dataforseo' },
      ...{ account_hash: site.accountHash, products: ['all'], uses: ['api', 'mcp'] },
      ...{ wording: words('de'), evidence_hash: digest(words('de')), confirmed_by: editor.subject },
      ...{ ends_at: null, revoked_at: null, revoked_by: null },
    })
    assert.ok(Math.abs(Number(row.created_at) - Date.now()) < 60_000)
    // The answer names neither the account nor the row.
    for (const secret of [site.accountHash, String(row.id)])
      assert.ok(!JSON.stringify(result).includes(secret))
    // Once more changes nothing.
    assert.ok((await site.allow(true)).ok)
    assert.equal((await site.consents()).length, 1)
    assert.deepEqual(await site.log(), [
      { event: 'program_consent_given', actor: editor.subject, target: row.id },
    ])
    const payer = await connectionBudgets.purchasePayer(t.app, owner, org)
    assert.equal(payer.consent, null)
  })
  await suite.test('the log names who gave and who withdrew it', async () => {
    assert.ok((await site.allow(false)).ok)
    const status = OperatorStatus.strip().parse(await installed.operatorStatus(t.app, editor))
    assert.deepEqual(
      status.events
        .filter(({ event }) => event.startsWith('program_consent_'))
        .map(({ event, by }) => [event, by])
        .toSorted(),
      [
        ['program_consent_given', 'Jana Wolf'],
        ['program_consent_withdrawn', 'Jana Wolf'],
      ],
    )
    const [row] = await site.consents()
    assert.equal(row?.revoked_by, editor.subject)
    assert.ok(Number(row.revoked_at) >= Number(row.created_at))
  })
})

await test('programs read and buy with the consent and not without it', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources)
  const t = await buying(resources, site)
  const { owner, org, a } = t.fixture
  const program = await t.server.connect('mcp')
  const key = await t.server.connect('api')
  await t.agree(program)
  await t.agree(key)
  const read = async (who = program) => {
    const reply =
      who.channel === 'mcp'
        ? await t.server.call(who, 'keywords_list', { site: a, fields: ['all'] })
        : await t.server.rest(who, 'GET', `/api/v1/sites/${a}/keywords?fields=all`)
    assert.equal(reply.status, 200, reply.text)
    const { items } = reply.body.data as { items: { phrase: string; volume: number | null }[] }
    const missing = reply.body.missing as { reason: string; next?: string }[]
    return {
      volumes: Object.fromEntries(items.map(({ phrase, volume }) => [phrase, volume])),
      held: missing.filter(({ reason }) => reason === 'not_shared'),
      text: reply.text,
    }
  }
  const offer = (who: Program, keywordIds: string[]) =>
    t.ask(who, '/keywords/data/preview', 'keyword_data_preview', { keywordIds })
  const confirm = (who: Program, previewId: string | null) =>
    t.ask(who, '/purchases', 'purchases_confirm', { previewId })

  // A person buys in the app before anybody has thought of programs.
  const orders = keywordOrderService(t.app, site.rates)
  const [early] = await t.add(['früher gekauft'])
  const quote = await orders.quote(owner, a, {
    ...{ kind: 'metrics', depth: null, fresh: false },
    targets: [{ id: early ?? assert.fail(), version: 0 }],
  } as never)
  const { id, priceVersion, maximumCents, externalUsd } = quote
  await orders.admit(owner, a, randomUUID(), {
    ...{ id, priceVersion, maximumCents, externalUsd, confirmed: true },
  })
  assert.equal(await t.deliver(id), 'completed')

  await suite.test('without it nothing leaves and the reason is named', async () => {
    for (const who of [program, key]) {
      const { volumes, held: missing, text } = await read(who)
      assert.equal(volumes['früher gekauft'] ?? null, null)
      assert.equal(missing.length, 1)
      assert.match(missing[0]?.next ?? '', /settings, Operator, Providers.*box "Connected programs/)
      assert.ok(!text.includes(site.accountHash) && !text.includes(login))
      const reply = await offer(who, await t.add(['neu']))
      assert.deepEqual(refusal(reply), held)
      if (who.channel === 'mcp') assert.match(reply.text, /settings, Operator, Providers/)
      assert.ok(!reply.text.includes(site.accountHash) && !reply.text.includes(login))
    }
  })
  await suite.test('with it also what was bought before', async () => {
    assert.ok((await site.allow(true)).ok)
    for (const who of [program, key]) {
      const { volumes, held: missing } = await read(who)
      assert.ok(Number(volumes['früher gekauft']) > 0, JSON.stringify(volumes))
      assert.deepEqual(missing, [])
    }
    const purchase = await t.buy(program, ['rosen'])
    assert.equal(purchase.state, 'accepted')
    assert.equal(await t.deliver(purchase.runs[0] ?? assert.fail()), 'completed')
  })
  await suite.test('it opens nothing but the two ways of programs', async () => {
    const { rows } = await t.admin.query<{ use: string; open: boolean }>(
      `SELECT u.use,billing.agreement_covers('selfhost','dataforseo',$1,'keywordMetrics',u.use) AS open
       FROM unnest(ARRAY['api','mcp','report','export','reuse','wallet','connect','app']) u(use)`,
      [site.accountHash],
    )
    assert.deepEqual(
      rows.filter(({ open }) => open).map(({ use }) => use),
      ['api', 'mcp'],
    )
    const foreign = await t.admin.query<{ open: boolean }>(
      `SELECT billing.agreement_covers('selfhost','dataforseo',$1,'keywordMetrics','mcp') AS open`,
      ['a'.repeat(64)],
    )
    assert.equal(foreign.rows[0]?.open, false)
  })

  await suite.test('withdrawn between the preview and the confirmation', async () => {
    const { previewId } = await t.preview(program, { keywordIds: await t.add(['nelken']) })
    const waiting = await t.preview(key, { keywordIds: await t.add(['astern']) })
    assert.ok((await site.allow(false)).ok)
    assert.deepEqual(refusal(await confirm(program, previewId)), held)
    assert.deepEqual(refusal(await confirm(key, waiting.previewId)), held)
    assert.deepEqual(refusal(await offer(program, await t.add(['malven']))), held)
    const { volumes } = await read()
    assert.equal(volumes['rosen'] ?? null, null)
    assert.equal(volumes['früher gekauft'] ?? null, null)
  })
  await suite.test('a person who answers a question reads the reason too', async () => {
    assert.ok((await site.allow(true)).ok)
    const asking = await t.server.connect('mcp')
    const { approval, previewId } = await t.buy(asking, ['dahlien'])
    const number = approval?.number ?? assert.fail()
    const { offerId, preview } = await t.people.price(owner, a, number)
    assert.ok((await site.allow(false)).ok)
    const why = { code: 'not_shared', details: { reason: 'consent_missing' } }
    await assert.rejects(t.people.price(owner, a, number), why)
    const consent = { offerId: offerId ?? assert.fail(), confirmed: true as const }
    const { maximumCents, supplierUsd } = preview
    await assert.rejects(
      t.people.approve(owner, a, number, { ...consent, maximumCents, supplierUsd }),
      why,
    )
    assert.ok((await site.allow(true)).ok)
    assert.equal((await t.confirm(asking, previewId)).state, 'waiting_approval')
  })
  await suite.test('withdrawn before the request: nothing is sent and nothing is charged', async () => {
    const { runs, previewId } = await t.buy(program, ['tulpen'])
    const asked = t.requests.length
    assert.ok((await site.allow(false)).ok)
    assert.notEqual(await t.deliver(runs[0] ?? assert.fail()), 'completed')
    assert.equal(t.requests.length, asked)
    assert.ok((await site.allow(true)).ok)
    assert.equal((await t.confirm(program, previewId)).chargedCents, 0)
  })
  await suite.test('withdrawn after the request: what was paid is settled once', async () => {
    const { runs, previewId } = await t.buy(program, ['verlust'])
    const order = runs[0] ?? assert.fail()
    const requests: string[] = []
    const send = simulatedSupplier(requests, () => undefined)
    await t.deliver(order, send)
    assert.ok((await site.allow(false)).ok)
    await expireLease(t.admin, order)
    await t.deliver(order, send)
    assert.equal(requests.filter((path) => path.endsWith('/keyword_overview/live')).length, 1)
    const { rows } = await t.admin.query<{ settled: boolean }>(
      'SELECT settled_at IS NOT NULL AS settled FROM jobs.keyword_order WHERE id=$1',
      [order],
    )
    assert.deepEqual(rows, [{ settled: true }])
    assert.ok((await site.allow(true)).ok)
    assert.ok(((await t.confirm(program, previewId)).chargedCents ?? 0) > 0)
  })
  await suite.test('withdrawn before a date: the schedule of a program does not start', async () => {
    const getRates = () => site.rates
    const plans = scheduleService(t.app, { automation: automationService(t.app, getRates), getRates })
    const plan = await t.server.call(program, 'schedules_preview', {
      ...{ site: a, kind: 'rankings', rhythm: { frequency: 'daily' } },
    })
    const { previewId } = plan.body.data as { previewId: string }
    const { scheduleId } = await t.confirm(program, previewId)
    const schedule = scheduleId ?? assert.fail(plan.text)
    const run = async () => {
      const at = Date.now()
      await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
        schedule,
        at - 60_000,
      ])
      await runAutomationPlannerTick(t.worker, getRates, () => at)
      const { rows } = await t.admin.query<{ state: string; reason: string | null; runs: number }>(
        `SELECT state,last_result->>'reason' AS reason,
           (SELECT count(*)::int FROM jobs.keyword_order o JOIN jobs.agent_order l ON l.order_id=o.id
            JOIN jobs.agent_order s ON s.offer_id=l.offer_id AND s.order_id=$1) AS runs
         FROM jobs.automation_schedule WHERE id=$1`,
        [schedule],
      )
      return rows[0] ?? assert.fail()
    }
    assert.ok((await site.allow(false)).ok)
    assert.deepEqual(await run(), { state: 'paused', reason: 'agent_access', runs: 0 })
    assert.equal((await plans.get(owner, a, schedule)).state, 'paused')
    assert.ok((await site.allow(true)).ok)
  })

  await suite.test('a withdrawal waits for what is just being sent', async () => {
    const { runs } = await t.buy(program, ['primeln'])
    const order = runs[0] ?? assert.fail()
    let done = false
    await t.admin.query('BEGIN')
    await t.admin.query("SELECT jobs.agent_may_send('keyword',$1)", [order])
    const withdrawn = site.allow(false).then(() => (done = true))
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(done, false)
    await t.admin.query('COMMIT')
    await withdrawn
    const { rows } = await t.admin.query<{ may: boolean }>(
      "SELECT jobs.agent_may_send('keyword',$1) AS may",
      [order],
    )
    assert.equal(rows[0]?.may, false)
    assert.ok((await site.allow(true)).ok)
  })
  assert.equal((await connectionBudgets.purchasePayer(t.app, owner, org)).consent, null)
})

await test('the consent belongs to one account and ends with it', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources)
  const { owner } = site.fixture
  const allowed = async () => (await site.settings.view(owner)).programs
  const save = async (version: number, name: string, secret?: string) => {
    const saved = await site.settings.save(owner, account(version, name, secret))
    assert.ok(saved.ok, JSON.stringify(saved))
  }
  assert.ok((await site.allow(true)).ok)

  await suite.test('a new password keeps it', async () => {
    await save(1, login, 'another-synthetic-password')
    assert.equal(await allowed(), true)
  })
  await suite.test('another login ends it for good', async () => {
    await save(2, 'other@studio.example', password)
    assert.equal(await allowed(), false)
    // Back to the first login: the old consent does not return.
    await save(3, login, password)
    assert.equal(await allowed(), false)
    const [row] = await site.consents()
    assert.equal(row?.revoked_by, owner.subject)
    const log = await site.log()
    assert.deepEqual(
      log.map(({ event, actor }) => [event, actor]),
      [
        ['program_consent_given', owner.subject],
        ['program_consent_lapsed', owner.subject],
      ],
    )
  })
  await suite.test('so does removing the account', async () => {
    assert.ok((await site.allow(true, 4)).ok)
    const removed = await site.settings.remove(owner, {
      kind: 'dataforseo',
      version: 4,
      confirmed: true,
    })
    assert.ok(removed.ok)
    assert.equal(removed.settings.programs, false)
    assert.deepEqual(await site.allow(true, 4), { ok: false, issue: 'not_configured' })
    await save(0, login, password)
    assert.equal(await allowed(), false)
  })
  await suite.test('a withdrawal does not wait for the current version', async () => {
    assert.ok((await site.allow(true)).ok)
    assert.ok((await site.allow(false, 99)).ok)
    assert.equal(await allowed(), false)
  })
})

await test('Cloud decides with its own agreement', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation: cloud } = await hosted(resources)
  const { owner, org } = cloud.fixture
  await cloud.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const key = randomBytes(32)
  const settings = providerSettingsService(cloud.app, key, providerHub(cloud.app, key))
  const ask = { version: 1, allowed: true, language: 'de', confirmed: true }
  await assert.rejects(settings.allowPrograms(owner, ask), { code: 'forbidden' })
  for (const allowed of [true, false])
    await assert.rejects(
      cloud.app.write(owner, (tx) => tx.execute(sql`SELECT app.set_program_consent(${allowed},1,'x')`)),
      denied,
    )
  assert.equal((await connectionBudgets.purchasePayer(cloud.app, owner, org)).consent, null)
})

await test('while Crawl Foundry supplies the data the consent rests', async () => {
  await using resources = new AsyncDisposableStack()
  const uses = ['wallet', 'connect', 'app', 'export', 'api', 'mcp']
  const nobody: Transport = () => Promise.reject(new Error('Nothing is bought here'))
  const { own } = await linkedInstallation(resources, ['keywordMetrics', 'organic'], nobody, uses)
  const { owner, org } = own.fixture
  await own.admin.query("SELECT set_config('cf.epoch',$1,false)", [own.epoch])
  const key = randomBytes(32)
  const settings = providerSettingsService(own.app, key, providerHub(own.app, key), modelProbe)
  const ask = (allowed: boolean, version = 1) =>
    settings.allowPrograms(owner, { version, allowed, language: 'en', confirmed: true })
  const choose = async (source: 'own_key' | 'connect') => {
    const { rows } = await own.admin.query<{ revision: number }>(
      "SELECT revision FROM app.supply_setting WHERE area='data'",
    )
    const chosen = await own.app.write(owner, (tx) =>
      tx.execute(sql`SELECT app.set_supply_source('data',${source},${rows[0]?.revision ?? 0}) AS value`),
    )
    assert.equal(chosen.rows[0]?.value, 'changed')
  }
  for (const allowed of [true, false]) await assert.rejects(ask(allowed), { code: 'forbidden' })
  assert.equal((await settings.view(owner)).programs, undefined)
  assert.equal((await connectionBudgets.purchasePayer(own.app, owner, org)).consent, null)

  await choose('own_key')
  assert.ok((await settings.save(owner, account(0, login, password))).ok)
  const given = await ask(true)
  assert.ok(given.ok && given.settings.programs)
  const covers = async () =>
    (
      await own.admin.query<{ open: boolean }>(
        `SELECT coalesce(bool_or(billing.agreement_covers('selfhost','dataforseo',a.account_hash,NULL,'mcp')),false) AS open
         FROM billing.supplier_agreement a WHERE a.confirmed_by IS NOT NULL`,
      )
    ).rows[0]?.open
  assert.equal(await covers(), true)
  await choose('connect')
  assert.equal(await covers(), false)
  await assert.rejects(ask(false), { code: 'forbidden' })
  // The same account under the same contract as before.
  await choose('own_key')
  assert.equal(await covers(), true)
  assert.equal((await settings.view(owner)).programs, true)
})

await test('an update keeps the contracts recorded before it', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, epoch, upgrade } = await beforeMigration(
    resources,
    'program_consent.sql',
    'supplier_agreement_consent',
  )
  await db.query(
    `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
     VALUES($1,'selfhost','dataforseo',$2,ARRAY['organic'],ARRAY['api'],'contract-2026-1',$3,1,1)`,
    [epoch, 'a'.repeat(64), 'e'.repeat(64)],
  )
  await db.query('COMMIT')
  const rows = async () =>
    (await db.query<Record<string, unknown>>('SELECT * FROM billing.supplier_agreement')).rows
  const covered = async () =>
    (
      await db.query<{ open: boolean }>(
        `SELECT billing.agreement_covers('selfhost','dataforseo',$1,p,u) AS open
         FROM (VALUES('organic','api'),('organic','mcp'),('links','api')) AS x(p,u)`,
        ['a'.repeat(64)],
      )
    ).rows.map(({ open }) => open)
  const before = await rows()
  assert.deepEqual([before.length, await covered()], [1, [true, false, false]])
  await upgrade('next')
  const added = { wording: null, confirmed_by: null, revoked_by: null }
  assert.deepEqual(await rows(), [{ ...before[0], ...added }])
  assert.deepEqual(await covered(), [true, false, false])
})
