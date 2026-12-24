// What an order to the apps holds on to while limits, deadlines, accounts and services change around it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { VisibilityAction, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import { automationService, policy, visibilityService } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { processVisibilityApps } from '@crawlfoundry/core/worker'
import {
  listScopes,
  openDatabase,
  visibilityApp,
  visibilityRuns,
  type Principal,
} from '@crawlfoundry/database'
import { workspaceCommand } from '../../packages/core/src/access.ts'
import { setup } from '../setup.ts'
import { appPrices } from '../visibility-apps.ts'
import { distantTime } from '../visibility-suppliers.ts'
import { appRuns, consent, hour } from './visibility-app-runs.ts'

await test('an order to the apps keeps its limits, deadlines and account', async (suite) => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const runs = await appRuns(t, cleanup)
  const { a, owner, worker, ai, account, service, signal, key } = runs
  const { pass, rows, report, question, start, newest, later, settle, age } = runs
  const { b, editor } = t.fixture
  const { sent, reads, state } = service
  let texts = 0
  const fresh = (language: 'de' | 'en' = 'de') => question(`Hochbeet ${'I'.repeat(++texts)}?`, language)
  async function finish() {
    for (let n = 0; n < 10; n++) {
      await later()
      await pass()
      await settle()
      if ((await newest()).status !== 'running') return
    }
    assert.fail('the run did not end')
  }

  await suite.test('no question is ordered beyond the budget of the run', async () => {
    await start([await fresh(), await fresh(), await fresh()], 'chatgpt_app')
    await t.admin.query("UPDATE jobs.visibility_batch SET budget_micros=4800 WHERE state='running'")
    await pass()
    await later()
    await pass()
    assert.deepEqual(
      sent.map((tasks) => tasks.length),
      [2],
    )
    await finish()
    assert.partialDeepStrictEqual((await newest()).lines[0], {
      ...{ delivered: 2, missing: 1, costMicros: 4800, reason: 'limit' },
    })
  })

  await suite.test('the spending report names one run with the sum of its receipts', async () => {
    await start([await fresh(), await fresh(), await fresh()], 'chatgpt_app')
    await finish()
    assert.deepEqual(await report((await newest()).id), [{ result: 'delivered', usd: 0.0072, lost: 0 }])
  })

  await suite.test('after six hours only what was not ordered yet ends', async () => {
    // ChatGPT cannot be bought at this price, so its question waits beside the ordered one.
    state.prices = () => appPrices(0.0012, 0.0024, 10, 0.005)
    state.ready = false
    await start([await fresh('en')], 'chatgpt_app', 'gemini_app')
    await pass()
    state.prices = appPrices
    await t.admin.query(
      "UPDATE jobs.visibility_batch SET measured_at=measured_at-$1::bigint,served_at=0 WHERE state='running'",
      [6 * hour + 1000],
    )
    await settle()
    const open = async () =>
      rows(
        `SELECT provider,state,reason FROM jobs.visibility_ask WHERE run_id=(
           SELECT run_id FROM jobs.visibility_dispatch ORDER BY sent_at DESC LIMIT 1) ORDER BY provider`,
      )
    assert.deepEqual(await open(), [
      { provider: 'chatgpt_app', state: 'not_asked', reason: 'unavailable' },
      { provider: 'gemini_app', state: 'ordered', reason: null },
    ])
    state.ready = true
    await later()
    await pass()
    await settle()
    assert.partialDeepStrictEqual((await open())[1], { state: 'delivered' })
  })

  await suite.test('the check for interrupted requests leaves orders alone', async () => {
    state.ready = false
    await start([await fresh()], 'chatgpt_app')
    await pass()
    await t.admin.query(
      'UPDATE data.visibility_run SET started_at=started_at-$1::bigint,sent_at=sent_at-$1::bigint WHERE finished_at IS NULL',
      [180_000],
    )
    assert.equal(await t.app.entry(visibilityRuns.recover), 0)
    assert.partialDeepStrictEqual((await newest()).lines[0], { ordered: 1, unresolved: 0 })
    state.ready = true
    await finish()
    assert.partialDeepStrictEqual((await newest()).lines[0], { delivered: 1 })
  })

  await suite.test('only the account that ordered fetches the answer', async () => {
    const as = (accounts: Awaited<ReturnType<Parameters<typeof processVisibilityApps>[1]>>) =>
      processVisibilityApps(worker, () => Promise.resolve(accounts), signal, service.send)
    sent.length = reads.length = 0
    await start([await fresh()], 'chatgpt_app')
    await pass()
    await start([await fresh()], 'chatgpt_app')
    await later()
    const other = { ...account, hash: 'c'.repeat(64) }
    await as({ known: [other] })
    assert.equal(reads.length, 0)
    // The account is no longer chosen. What it ordered arrives, nothing new leaves.
    await as({ known: [account] })
    assert.equal(reads.length, 1)
    assert.equal(sent.length, 1)
    assert.partialDeepStrictEqual((await newest()).lines[0], { waiting: 1 })
    await finish()

    // With another account of its own the installation never sees the answer, and nobody pays the run.
    await start([await fresh()], 'chatgpt_app')
    await pass()
    reads.length = 0
    await later()
    await as({ current: other, known: [other] })
    await age(13 * hour)
    await settle()
    const run = await newest()
    assert.equal(reads.length, 0)
    assert.partialDeepStrictEqual(run.lines[0], { unresolved: 1 })
    assert.equal(run.costCents, 0)
  })

  await suite.test('without the market service nobody agrees to an order', async () => {
    const provider = {
      ...{ login: account.login, password: account.password, eurPerUsd: account.eurPerUsd },
      binding: account.binding,
    }
    const open = async (marketService: 'configured' | 'missing') => {
      const db = await openDatabase({
        ...{ url: t.urls.app, role: 'app', epoch: t.epoch, policy, marketService },
      })
      cleanup.defer(() => db.close())
      const own = visibilityService(db, {}, undefined, key)
      own.configure({ dataforseo: provider }, installationMeter(db))
      return own
    }
    const target = { action: 'run-batch', prompts: [await fresh()], providers: ['chatgpt_app'] }
    const quoting = VisibilityAction.parse({ action: 'quote', target })
    const quote = (await ai.change(owner, a, quoting, signal))?.quote
    assert.ok(quote)
    const count = async () => (await rows('SELECT id FROM jobs.visibility_batch')).length
    const before = await count()
    const stopped = await open('configured')
    await assert.rejects(stopped.change(owner, a, quoting, signal), { code: 'service_stopped' })
    await assert.rejects(
      stopped.change(owner, a, VisibilityAction.parse(consent(target, quote)), signal),
      { code: 'service_stopped' },
    )
    assert.equal(await count(), before)
    const offers = async (service: typeof ai) =>
      (await service.schedulePage(owner, a)).offers.map((line) => line.provider)
    assert.ok((await offers(ai)).includes('chatgpt_app'))
    const missing = await offers(await open('missing'))
    assert.ok(missing.includes('google_ai_overview'))
    assert.ok(!missing.includes('chatgpt_app') && !missing.includes('gemini_app'))
  })

  await suite.test('the account of a schedule belongs to its website and its buyers', async () => {
    const asked = await fresh()
    const offer = (await ai.schedulePage(owner, a)).offers.filter(
      (line) => line.provider === 'chatgpt_app',
    )
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const plans = automationService(t.app, undefined, undefined, undefined, ai.scheduleTerms)
    const schedule = await plans.createSchedule({ ...owner, expectedAccess: scope.stamp }, a, {
      toolKind: 'visibility',
      name: 'KI-Sichtbarkeit',
      scope: {
        ...{ kind: 'visibility', prompts: 'selected' },
        ...{ promptIds: [asked.prompt], providers: ['chatgpt_app'] },
      },
      rhythm: {
        ...{ frequency: 'daily', timeOfDay: distantTime(), timezone: 'Europe/Berlin' },
        ...{ startDate: day(0), endDate: day(60) },
      },
      capPerRunCents: Cents.parse(visibilityRunCents(offer, 1).advised),
      capPerMonthCents: Cents.parse(100),
    })
    const save = (who: Principal, site: WorkspaceId, id: string) =>
      workspaceCommand(t.app, who, site, (tx, s) => visibilityApp.saveAccount(tx, s, id, 'd'.repeat(64)))
    const changed = (site: WorkspaceId, id: string) =>
      workspaceCommand(t.app, owner, site, (tx, s) =>
        visibilityApp.accountChanged(tx, s, id, 'd'.repeat(64)),
      )
    // A schedule of another website looks like one that does not exist.
    for (const [site, id] of [
      [b, schedule.id],
      [a, randomUUID()],
    ] as const) {
      await assert.rejects(save(owner, site, id), { code: 'forbidden' })
      await assert.rejects(changed(site, id), { code: 'forbidden' })
    }
    await assert.rejects(save(editor, a, schedule.id), { code: 'forbidden' })
    assert.deepEqual(await rows('SELECT account_hash AS hash FROM jobs.visibility_schedule_account'), [
      { hash: account.hash },
    ])
    assert.equal(await changed(a, schedule.id), true)
  })
})
