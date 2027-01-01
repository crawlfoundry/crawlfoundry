import { maintain } from '@crawlfoundry/database/operator'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { noticeOperator } from '@crawlfoundry/core/worker'
import { backupMessages } from '@crawlfoundry/contracts/session'
import { automaticBackup, requestBackup, operatorStatus, startAudit } from '@crawlfoundry/core'
import { mkdir, mkdtempDisposable, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { randomBytes, randomUUID } from 'node:crypto'
import { configureBackup } from '../../deploy/backup-role.ts'
import { makeKey } from '../../deploy/archive.ts'
import { logOutput } from '@crawlfoundry/core/log'
import {
  CheckStartFailure,
  createBackup,
  daily,
  tick,
  type Plan,
} from '../../deploy/automatic-backup.ts'
import { checkCounts, rowCounts } from '../../deploy/backup-counts.ts'
import { archiveName, inventory, prune } from '../../deploy/backup-files.ts'
import { setup, standard, type TestSystem } from '../setup.ts'
import { installation, work } from '@crawlfoundry/database'
import { inCloud } from './signup-fixture.ts'

await test('both status queries require the hosted operator’s second factor', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await using cloud = await inCloud(t)
  const { app } = cloud.system
  for (const release of [undefined, '1.0.0'])
    assert.equal(await installation.operatorStatus(app, owner, release), null)
  await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [owner.subject])
  for (const release of [undefined, '1.0.0']) assert.ok(await operatorStatus(app, owner, release))
})

await test('only the operator sees distinct crawl and isolated preview readiness', async () => {
  await using t = await setup()
  const { owner, editor, a } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const worker = await t.worker()
  try {
    const services = async () => {
      const { diagnostics } = await operatorStatus(t.app, owner)
      assert.ok(diagnostics)
      const { crawl, preview, http } = diagnostics
      return { crawl, preview, http }
    }
    await assert.rejects(operatorStatus(t.app, editor), { code: 'not_found' })
    await assert.rejects(operatorStatus(t.app, editor, '1.0.0'), { code: 'not_found' })
    await installation.heartbeat(worker, true, false)
    assert.deepEqual(await services(), { crawl: false, preview: null, http: false })
    await work.markSiteCrawl(worker, true)
    assert.deepEqual(await services(), { crawl: true, preview: null, http: false })
    await t.admin.query("UPDATE app.service_check SET seen=1 WHERE name='site_crawl'")
    await t.admin.query("UPDATE app.workspace SET origin='https://'||domain WHERE id=$1", [a])
    assert.deepEqual(await services(), { crawl: false, preview: null, http: false })
    await t.admin.query("UPDATE app.workspace SET origin='http://'||domain WHERE id=$1", [a])
    assert.deepEqual(await services(), { crawl: false, preview: false, http: false })
    await installation.heartbeat(worker, true, true)
    assert.deepEqual(await services(), { crawl: false, preview: true, http: true })
    await t.admin.query("UPDATE app.service_check SET seen=1 WHERE name='http'")
    assert.deepEqual(await services(), { crawl: false, preview: false, http: false })
  } finally {
    await worker.close()
  }
})

await test('an internal event never breaks the overview of the operator', async () => {
  await using t = await setup()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  // A delivery that is repeated after a restart writes its own event.
  await t.admin.query(
    "INSERT INTO app.system_event(at,event) VALUES (1000,'module_enabled'),(2000,'keyword_redelivered')",
  )
  const { events } = await operatorStatus(t.app, t.fixture.owner)
  assert.deepEqual(
    events.filter(({ at }) => at <= 2000),
    [{ event: 'module_enabled', at: 1000, by: null }],
  )
})

await test('only the operator queues once, stale jobs are overdue and a foreign login cannot certify them', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await assert.rejects(requestBackup(t.app, owner))
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  assert.equal((await automaticBackup(t.app, owner)).state, 'unavailable')
  await assert.rejects(requestBackup(t.app, owner))
  await t.admin.query('UPDATE app.installation SET backup_state=$1', [{ mode: 'off' }])
  assert.equal((await automaticBackup(t.app, owner)).state, 'off')
  await assert.rejects(requestBackup(t.app, owner), { code: 'not_configured' })
  const state = { mode: 'on', next: Date.now() + 60000, seen: Date.now(), private: 'hidden' }
  await t.admin.query('UPDATE app.installation SET backup_state=$1', [state])
  assert.equal((await automaticBackup(t.app, owner)).state, 'waiting')
  await requestBackup(t.app, owner)
  const queued = await automaticBackup(t.app, owner)
  assert.equal(queued.requested, true)
  assert.ok(!('private' in queued))
  await requestBackup(t.app, owner)
  assert.deepEqual(await automaticBackup(t.app, owner), queued)
  const app = new Client({ connectionString: t.urls.app })
  try {
    await app.connect()
    await assert.rejects(app.query("SELECT app.backup_report($1,'verified',1,1,NULL,1,1)", [t.epoch]), {
      code: '42501',
    })
  } finally {
    await app.end()
  }
  await t.admin.query('UPDATE app.installation SET backup_state=$1', [
    { ...state, seen: 1, next: 1, running: true },
  ])
  assert.equal((await automaticBackup(t.app, owner)).state, 'overdue')
  await t.admin.query("UPDATE app.installation SET backup_state=$1,backup_reason='space'", [
    { ...state, notice: 'space', failedAt: Date.now() },
  ])
  const failure = await automaticBackup(t.app, owner)
  assert.equal(failure.state, 'failed')
  assert.equal(failure.reason, 'space')
  assert.equal(failure.verifiedAt, null)
  const worker = await t.worker()
  try {
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), true)
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), false)
  } finally {
    await worker.close()
  }
})

await test('backup notices follow the operator language and keep both texts without a choice', async () => {
  await using t = await setup()
  const { owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,$1)`,
    [Date.now()],
  )
  const worker = await t.worker()
  try {
    const failedAt = Date.now()
    const day = new Date(failedAt).toISOString().slice(0, 10)
    for (const [locale, reason] of [
      [null, 'space'],
      ['de', 'key'],
      ['en', 'restore'],
      ['de', 'check_start'],
    ] as const) {
      if (locale)
        await t.admin.query(
          `INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,$2,'light')
           ON CONFLICT (user_id) DO UPDATE SET locale=excluded.locale`,
          [owner.subject, locale],
        )
      await t.admin.query('UPDATE app.installation SET backup_state=$1,backup_reason=$2', [
        { mode: 'on', seen: failedAt, notice: reason, failedAt },
        reason,
      ])
      assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), true)
      assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), false)
      const { rows } = await t.admin.query<{ subject: string; text_body: string }>(
        'SELECT subject,text_body FROM app.mail_outbox WHERE idempotency=$1',
        ['operator:backup:' + reason + ':' + day],
      )
      assert.equal(rows.length, 1)
      const [mail] = rows
      assert.ok(mail)
      assert.ok(mail.text_body.includes(day + ' (UTC)'))
      assert.equal(mail.text_body.includes(backupMessages.de[reason]), locale !== 'en')
      assert.equal(mail.text_body.includes(backupMessages.en[reason]), locale !== 'de')
      if (locale)
        assert.equal(
          mail.subject,
          'Crawl Foundry · ' + (locale === 'de' ? 'Sicherung prüfen' : 'Check backups'),
        )
    }
  } finally {
    await worker.close()
  }
})

await test('an active backup blocks an update before it can pause the installation', async () => {
  await using t = await setup()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  await t.admin.query("SELECT pg_advisory_lock(hashtextextended('cf.automatic_backup',0))")
  try {
    await assert.rejects(
      maintain(t.urls.migrate, t.epoch, { action: 'drain' }),
      /Wait for the automatic backup/,
    )
    const { rows } = await t.admin.query<{ paused: boolean }>('SELECT paused FROM app.installation')
    assert.equal(rows[0]?.paused, false)
  } finally {
    await t.admin.query('SELECT pg_advisory_unlock_all()')
  }
})

async function automaticFixture(t: TestSystem, root: string, second = false) {
  if ('installed' in t.pg) throw new Error('Expected private test server')
  const host = '127.0.0.1'
  const { port } = t.pg
  const database = t.name
  const password = randomBytes(32).toString('hex')
  const config = { host, port, database, user: 'test_admin', password: t.pg.ownerPassword }
  async function configure(enabled: boolean) {
    const owner = new Client(config)
    try {
      await owner.connect()
      await owner.query(configureBackup(enabled ? password : undefined, second))
    } finally {
      await owner.end()
    }
  }
  await configure(true)
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  const folder = join(root, 'archives')
  const key = join(root, 'key')
  const assets = join(root, 'web')
  await mkdir(folder)
  await mkdir(assets)
  await makeKey(key)
  let exports = 0
  let resets = 0
  const plan: Plan = {
    host,
    port,
    database,
    password,
    folder,
    key,
    assets,
    scratch: root,
    bin: '',
    epoch: t.epoch,
    profile: { version: '1.0.0', source: 'cf9234567890abcdef', schema: 1, at: Date.now() },
    ...(second && { second: join(root, 'second') }),
    prepare() {
      resets++
      return Promise.resolve()
    },
    startDump(args) {
      assert.ok(args.some((arg) => arg.startsWith('--snapshot=')))
      exports++
      const database = new PassThrough()
      database.end(Buffer.from('PGDMPtest'))
      return {
        database,
        finished: Promise.resolve(undefined),
        close() {
          database.destroy()
        },
      }
    },
    verify(archive, totals) {
      assert.equal(archive.info.source, plan.profile.source)
      assert.equal(totals.crawl.get('app.installation'), '1')
      return Promise.resolve()
    },
  }
  return {
    plan,
    disable: () => configure(false),
    calls: () => ({ exports, resets }),
    status: () => automaticBackup(t.app, t.fixture.owner),
    request: () => requestBackup(t.app, t.fixture.owner),
  }
}

async function staging() {
  const parent = resolve('.agent-work/staging')
  await mkdir(parent, { recursive: true })
  return mkdtempDisposable(join(parent, 'automatic-backup-'))
}

await test('local publication precedes the second copy, retries do not export and beats do not touch installation', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, calls } = await automaticFixture(t, dir.path, true)
  await t.admin.query(`UPDATE app.installation SET backup_state=backup_state||
    jsonb_build_object('next',floor(extract(epoch FROM statement_timestamp())*1000)+176400000)`)
  assert.equal((await status()).state, 'overdue')
  await tick(plan)
  const good = await status()
  assert.equal(good.state, 'ok')
  assert.equal(good.reason, null)
  assert.equal(good.copyState, 'failed')
  assert.equal(good.copyReason, 'copy')
  assert.ok(good.backupAt && good.verifiedAt && good.copyNextAt && plan.second)
  assert.ok(good.copyNextAt >= good.verifiedAt + 900000)
  const row = async () =>
    (await t.admin.query<{ xmin: string }>('SELECT xmin::text FROM app.installation')).rows
  const before = await row()
  await tick(plan)
  assert.deepEqual(await row(), before)
  assert.equal(
    (await t.admin.query("SELECT FROM app.service_check WHERE name='backup' AND ready")).rowCount,
    1,
  )
  await mkdir(plan.second)
  const future = join(plan.second, archiveName(plan.profile.source, Date.now() + 86400000))
  await writeFile(future, 'keep')
  await t.admin.query(`UPDATE app.installation SET backup_state=backup_state||'{"copyNext":1}'::jsonb`)
  await tick(plan)
  const copied = await status()
  assert.equal(copied.copyState, 'ok')
  assert.equal(copied.reason, 'future')
  assert.equal(join(plan.second, copied.futureFile!), future)
  assert.equal(await readFile(future, 'utf8'), 'keep')
  assert.equal(copied.copyReason, null)
  assert.equal(copied.backupAt, good.backupAt)
  const name = archiveName(plan.profile.source, good.backupAt)
  assert.deepEqual(await readFile(join(plan.folder, name)), await readFile(join(plan.second, name)))
  assert.deepEqual(calls(), { exports: 1, resets: 1 })
})

await test('bad and future archives survive a new verified run without pruning', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request, calls } = await automaticFixture(t, dir.path)
  const { source } = plan.profile
  const add = (at: number) => writeFile(join(plan.folder, archiveName(source, at)), 'broken')
  await add(Date.now() - 60000)
  await add(Date.now() - 30000)
  const interrupted = join(plan.folder, archiveName(source, Date.now() - 100000) + '.pending')
  await writeFile(interrupted, 'unfinished')
  await request()
  await tick(plan)
  assert.equal((await status()).state, 'ok')
  assert.equal((await status()).reason, 'archive')
  assert.equal((await readdir(plan.folder)).length, 3)
  await assert.rejects(readFile(interrupted), { code: 'ENOENT' })
  await add(Date.now() + 86400000)
  await request()
  await tick(plan)
  assert.equal((await status()).state, 'ok')
  assert.equal((await status()).reason, 'future')
  assert.equal((await inventory(plan.folder, source)).times.length, 5)
  assert.deepEqual(calls(), { exports: 2, resets: 2 })
})

await test('a future archive cannot stop retention on either disk on the second and tenth runs', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request } = await automaticFixture(t, dir.path, true)
  assert.ok(plan.second)
  await mkdir(plan.second)
  const folders = [plan.folder, plan.second]
  const { source } = plan.profile
  const reached = (Math.floor(Date.now() / 86400000) + 1) * 86400000 + 3600000
  const future = archiveName(source, reached)
  const interrupted = archiveName(source, Date.now() - 60000) + '.pending'
  for (const folder of folders) await writeFile(join(folder, future), 'keep')
  await t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
    VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,$1)`,
    [Date.now()],
  )
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const days = new Map<number, string>()
  for (let run = 1; run <= 10; run++) {
    for (const folder of folders) await writeFile(join(folder, interrupted), 'unfinished')
    await request()
    await tick(plan)
    const result = await status()
    assert.equal(result.reason, 'future')
    assert.equal(result.futureFile, future)
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), run === 1)
    assert.equal(result.copyState, 'ok')
    assert.ok(result.backupAt)
    days.set(Math.floor(result.backupAt / 86400000), archiveName(source, result.backupAt))
    if (run !== 2 && run !== 10) continue
    for (const folder of folders) {
      assert.equal(await readFile(join(folder, future), 'utf8'), 'keep')
      assert.deepEqual((await readdir(folder)).sort(), [...days.values(), future])
    }
  }
  const mails = await t.admin.query<{ text_body: string }>(
    "SELECT text_body FROM app.mail_outbox WHERE idempotency LIKE 'operator:backup:future:%'",
  )
  assert.equal(mails.rows.length, 1)
  assert.ok(mails.rows[0]?.text_body.includes(future))
  const remembered = await t.admin.query<{ files: string[] }>(
    "SELECT backup_state->'futureFiles' AS files FROM app.installation",
  )
  assert.deepEqual(remembered.rows[0]?.files, [future])
  const genuine = archiveName(source, reached - 1)
  for (const folder of folders) {
    await writeFile(join(folder, genuine), 'verified')
    await prune(folder, source, reached, new Set(remembered.rows[0]?.files))
    assert.equal(await readFile(join(folder, genuine), 'utf8'), 'verified')
    assert.equal(await readFile(join(folder, future), 'utf8'), 'keep')
  }
})

await test('a broken verification service and an unusable archive have distinct safe diagnostics', async (context) => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request } = await automaticFixture(t, dir.path)
  const lines: string[] = []
  context.mock.method(logOutput, 'write', (line: string) => lines.push(line))
  for (const [reason, error] of [
    ['check_start', new CheckStartFailure('private diagnostic')],
    ['restore', new Error('private diagnostic')],
  ] as const) {
    plan.verify = () => Promise.reject(error)
    await request()
    await tick(plan)
    const result = await status()
    assert.equal(result.reason, reason)
    assert.equal(result.verifiedAt, null)
    assert.ok(
      lines.some(
        (line) =>
          line.includes('backup.verification_failed') && line.includes('"code":"' + reason + '"'),
      ),
    )
    assert.doesNotMatch(lines.join(''), /private diagnostic/)
  }
})

await test('an interrupted export frees the space needed for a retry before inspecting a damaged archive', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request, calls } = await automaticFixture(t, dir.path)
  const file = archiveName(plan.profile.source, Date.now() - 60000)
  await writeFile(join(plan.folder, file), 'damaged')
  await writeFile(join(plan.folder, file + '.pending'), 'unfinished')
  const skewed = archiveName(plan.profile.source, Date.now() + 60000)
  await writeFile(join(plan.folder, skewed + '.pending'), 'unfinished')
  let checks = 0
  plan.requireSpace = async () => {
    checks++
    if ((await readdir(plan.folder)).some((name) => name.endsWith('.pending')))
      throw new Error('Insufficient free space')
  }
  await request()
  await tick(plan)
  assert.equal(checks, 2)
  assert.equal((await status()).reason, 'archive')
  assert.ok((await status()).verifiedAt)
  assert.equal(calls().exports, 1)
  assert.equal(await readFile(join(plan.folder, file), 'utf8'), 'damaged')
})

await test('a database beyond the 19-hour budget fails before preparing or exporting', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, calls } = await automaticFixture(t, dir.path)
  const bytes = 19 * 3600 * 5 * 1048576
  const run = (size: number) =>
    createBackup(t.admin, plan, Date.now(), new AbortController().signal, {
      bytes: size,
      largest: 0,
    })
  assert.deepEqual(await run(bytes + 1), { ok: false, reason: 'too_large' })
  assert.deepEqual(calls(), { resets: 0, exports: 0 })
  plan.requireSpace = () => Promise.reject(new Error('Insufficient free space'))
  assert.deepEqual(await run(bytes), { ok: false, reason: 'space' })
  assert.deepEqual(calls(), { resets: 1, exports: 0 })
})

await test('space is checked before reading the previous archive, then estimated again if damaged', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request } = await automaticFixture(t, dir.path)
  await request()
  await tick(plan)
  const { backupAt } = await status()
  assert.ok(backupAt)
  const last = join(plan.folder, archiveName(plan.profile.source, backupAt))
  const bytes = (await readFile(last)).length
  const checks: number[] = []
  plan.requireSpace = async (allocations) => {
    checks.push(allocations[0]![1])
    if (checks.length === 1) await writeFile(last, 'damaged')
  }
  await request()
  await tick(plan)
  assert.equal(checks[0], bytes)
  assert.equal(checks.length, 2)
  assert.ok(checks[1]! > bytes)
  assert.equal((await status()).reason, 'archive')
})

await test('a paid crawl blocks the snapshot and the next attempt skips archive preparation', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request, calls } = await automaticFixture(t, dir.path)
  const { owner, a } = t.fixture
  const prepare = plan.prepare
  plan.prepare = async () => {
    await prepare?.()
    await startAudit(t.app, owner, a, randomUUID(), standard)
    await t.admin.query("UPDATE jobs.operation SET price=1,status='acceptance_unknown'")
  }
  await request()
  await tick(plan)
  assert.equal((await status()).state, 'waiting')
  assert.deepEqual(calls(), { resets: 1, exports: 0 })
  await t.admin.query(`UPDATE app.installation SET backup_state=backup_state||
    jsonb_build_object('pendingSince',floor(extract(epoch FROM statement_timestamp())*1000)-21600000)`)
  await request()
  await tick(plan)
  assert.equal((await status()).reason, 'operation')
  assert.deepEqual(calls(), { resets: 1, exports: 0 })
})

await test('after startup connection errors a manual request runs within a minute', async (context) => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request } = await automaticFixture(t, dir.path)
  await request()
  const stop = new AbortController()
  const connect = context.mock.method(Client.prototype, 'connect', () =>
    Promise.reject(new Error('Starting')),
  )
  const waits: number[] = []
  await daily(plan, stop.signal, (ms) => {
    waits.push(ms)
    if (waits.length === 2) connect.mock.restore()
    if (waits.length === 3) stop.abort()
    return Promise.resolve()
  })
  assert.deepEqual(waits, [20000, 20000, 20000])
  assert.equal((await status()).state, 'ok')
})

await test('open orders wait quietly for six hours and a stopped backup service is reported once after 36 hours', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, status, request, disable } = await automaticFixture(t, dir.path)
  const worker = await t.worker()
  const service = new Client({
    host: plan.host,
    port: plan.port,
    database: plan.database,
    user: 'cf_backup',
    password: plan.password,
  })
  try {
    await service.connect()
    const pending = async (reason = 'pending') => {
      await request()
      for (const phase of ['start', 'failed']) {
        const result = await service.query<{ ok: boolean }>(
          'SELECT app.backup_report($1,$2,NULL,NULL,$3,NULL,NULL) AS ok',
          [t.epoch, phase, phase === 'failed' ? reason : null],
        )
        assert.equal(result.rows[0]?.ok, true)
      }
    }
    await pending('connect_sent')
    assert.equal((await status()).reason, null)
    await pending('connect')
    assert.equal((await status()).reason, null)
    await pending()
    assert.equal((await status()).state, 'waiting')
    assert.equal((await status()).reason, null)
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), false)
    await t.admin.query(`UPDATE app.installation SET backup_state=backup_state||
      jsonb_build_object('pendingSince',floor(extract(epoch FROM statement_timestamp())*1000)-21600000)`)
    await pending()
    assert.equal((await status()).reason, 'pending')
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), true)
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), false)
    await pending('connect_sent')
    assert.equal((await status()).reason, 'connect_sent')
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), true)
    await pending('connect')
    assert.equal((await status()).reason, 'connect')
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), true)
    await pending('too_large')
    assert.equal((await status()).reason, 'too_large')
    assert.equal(await noticeOperator(worker, { kind: 'backup', uptimeMs: 0 }), true)
    await t.admin.query(
      `UPDATE app.installation SET backup_state='{"mode":"on","since":1,"next":1}',backup_reason=NULL`,
    )
    const notify = (uptimeMs: number) => noticeOperator(worker, { kind: 'backup', uptimeMs })
    assert.equal(await notify(0), false)
    const firstSeen = async () =>
      (
        await t.admin.query<{ at: string | null }>(
          "SELECT backup_state->>'overdueSince' AS at FROM app.installation",
        )
      ).rows[0]?.at
    const first = await firstSeen()
    assert.ok(first)
    assert.equal(await notify(7199999), false)
    assert.equal(await firstSeen(), first)
    assert.equal(await notify(7200000), true)
    assert.equal((await status()).reason, 'overdue')
    assert.equal(await notify(7200001), false)
    await tick(plan)
    assert.equal((await status()).state, 'ok')
    assert.equal(await firstSeen(), null)
    assert.equal(await notify(7200002), false)
    await t.admin.query(`UPDATE app.installation SET backup_state=backup_state||'{"verified":1}'::jsonb`)
    assert.equal(await notify(7200003), true)
    await t.admin.query(`UPDATE app.installation SET backup_state=(backup_state-'late')||
      jsonb_build_object('overdueSince',floor(extract(epoch FROM statement_timestamp())*1000)-7200000)`)
    assert.equal(await notify(0), true)
    assert.equal(await notify(0), false)
    await disable()
    assert.equal((await status()).state, 'off')
    assert.equal(await firstSeen(), null)
    assert.equal(await notify(7200000), false)
  } finally {
    await service.end()
    await worker.close()
  }
})

await test('a service stop lets the active verification finish once and starts no further work', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, request, status, calls } = await automaticFixture(t, dir.path, true)
  assert.ok(plan.second)
  await mkdir(plan.second)
  const stop = new AbortController()
  await request()
  const graceful = {
    ...plan,
    shutdownGraceMs: 240_000,
    verify: async (...args: Parameters<Plan['verify']>) => {
      stop.abort()
      await plan.verify(...args)
    },
  }
  await daily(graceful, stop.signal, () => assert.fail('service already stopping'))
  const saved = await status()
  assert.equal(saved.state, 'ok')
  assert.equal(saved.reason, null)
  assert.ok(saved.backupAt && saved.verifiedAt && saved.verifiedAt >= saved.backupAt)
  assert.deepEqual((await inventory(plan.folder, plan.profile.source)).times, [saved.backupAt])
  assert.ok(saved.copyNextAt)
  assert.deepEqual((await inventory(plan.second, plan.profile.source)).times, [])
  await tick(plan)
  assert.equal((await status()).copyState, 'ok')
  assert.deepEqual((await inventory(plan.second, plan.profile.source)).times, [saved.backupAt])
  await t.admin.query(`UPDATE app.installation SET backup_state=backup_state||'{"next":1}'::jsonb`)
  await tick(graceful, undefined, stop.signal)
  assert.equal(calls().exports, 1)
})

await test('a verification outlasting the shutdown grace is interrupted without publication', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, request, status } = await automaticFixture(t, dir.path)
  await request()
  const stop = new AbortController()
  const start = Date.now()
  let elapsed = -1
  await tick(
    {
      ...plan,
      shutdownGraceMs: 30,
      verify: (_archive, _totals, signal) =>
        new Promise<void>((resolve) => {
          const before = performance.now()
          signal.addEventListener('abort', () => {
            elapsed = performance.now() - before
            resolve()
          })
          stop.abort()
        }),
    },
    10_000,
    stop.signal,
  )
  assert.ok(elapsed >= 20 && elapsed < 5000)
  const result = await status()
  assert.equal(result.reason, 'interrupted')
  assert.ok(result.nextAt && result.nextAt >= start + 900000)
  assert.equal(result.backupAt, null)
  assert.deepEqual((await inventory(plan.folder, plan.profile.source)).times, [])
})

await test('an interrupted verification backs off, never publishes and checks exact table counts', async () => {
  await using t = await setup({}, { own: true })
  await using dir = await staging()
  const { plan, request, status } = await automaticFixture(t, dir.path)
  const counts = await rowCounts(t.admin)
  await checkCounts(t.admin, counts)
  counts.set('app.installation', '2')
  await assert.rejects(checkCounts(t.admin, counts), /row count mismatch/)
  await request()
  const start = Date.now()
  await tick(
    {
      ...plan,
      verify: (_archive, _totals, signal) =>
        new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        ),
    },
    1000,
  )
  const first = await status()
  assert.equal(first.reason, 'interrupted')
  assert.ok(first.nextAt && first.nextAt >= start + 900000)
  assert.equal(first.backupAt, null)
  assert.deepEqual((await inventory(plan.folder, plan.profile.source)).times, [])
  for (const seconds of [1800, 3600, 7200, 14400, 21600, 21600]) {
    await t.admin.query(
      `UPDATE app.installation SET backup_state=backup_state||'{"running":true}'::jsonb`,
    )
    const now = Date.now()
    await tick(plan)
    const result = await status()
    assert.ok(result.nextAt && result.nextAt >= now + seconds * 1000)
    assert.ok(result.nextAt <= Date.now() + seconds * 1000)
  }
})
