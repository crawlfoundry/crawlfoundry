import assert from 'node:assert/strict'
import { operatorPreviewHeaders } from '@crawlfoundry/contracts/operator-board'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { Client } from 'pg'
import { issueCode, maintain, Maintenance } from '@crawlfoundry/database/operator'
import { UpdateNotice } from '@crawlfoundry/contracts/update-notice'
import { readOperatorInput } from '../../apps/server/src/operator-input.ts'
import { operatorInput } from '../../deploy/receipts.ts'
import { openDatabase, installation } from '@crawlfoundry/database'
import { policy, digest } from '@crawlfoundry/core'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { requestLanguage } from '../../apps/server/src/language.ts'
import { AccountState } from '@crawlfoundry/contracts/account'
import { ModuleDefaults, Modules } from '@crawlfoundry/contracts/modules'
import { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import {
  AutomaticBackup,
  Capabilities,
  SetupChecked,
  SetupServices,
  SetupProgress,
  OperatorStatus,
  OperatorDiagnostics,
} from '@crawlfoundry/contracts/session'
import { blankInstallation } from '../../tools/local.ts'
import { secret } from '../../tools/postgres.ts'
import { agentServer, origin } from '../agent.ts'
import { setup } from '../setup.ts'

await test('an empty installation can be claimed once with a live local ticket and remains free of work until confirmation', async () => {
  await using t = await blankInstallation({ worker: false })
  const admin = new Client({ connectionString: t.urls.migrate })
  const root = t.origin + '/api/v1'
  const headers = { origin: t.origin, 'content-type': 'application/json' }
  const post = (path: string, data: unknown) =>
    fetch(root + path, { method: 'POST', headers, body: JSON.stringify(data) })
  const status = async () => Capabilities.parse(await (await fetch(root + '/capabilities')).json())
  const owner = { email: 'first@owner.example', password: secret(), organization: 'Küstenorte' }
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  try {
    await admin.connect()
    assert.equal((await status()).setup, true)
    assert.equal((await post('/demo', { profile: 'owner' })).status, 404)
    assert.equal((await post('/login', owner)).status, 400)
    assert.equal((await post('/setup', owner)).status, 400)
    const check = (code: string) => post('/setup/check', { code })
    assert.equal((await check('a'.repeat(32))).status, 403)
    const claim = (code: string) => post('/setup', { ...owner, code })
    assert.equal((await claim(secret().slice(0, 32))).status, 403)
    await assert.rejects(issueCode(t.urls.app, t.epoch), /migration role/)
    await assert.rejects(issueCode(t.urls.migrate, crypto.randomUUID()), /closed/)
    const expired = await issueCode(t.urls.migrate, t.epoch)
    await admin.query('UPDATE app.installation SET setup_until=1')
    assert.equal((await check(expired)).status, 403)
    assert.equal((await claim(expired)).status, 403)
    const old = await issueCode(t.urls.migrate, t.epoch)
    const live = await issueCode(t.urls.migrate, t.epoch)
    assert.equal((await claim(old)).status, 403)
    const stored = await admin.query<{ setup_hash: string }>('SELECT setup_hash FROM app.installation')
    assert.equal(stored.rows[0]?.setup_hash, digest(live))
    await assert.rejects(installation.checkTicket(worker, digest(live)), { code: 'forbidden' })
    assert.equal((await check(old)).status, 403)
    for (let i = 0; i < 2; i++) {
      const checked = await check(live)
      assert.equal(checked.headers.has('set-cookie'), false)
      assert.deepEqual(SetupChecked.parse(await checked.json()), { valid: true })
    }
    assert.equal((await post('/setup/check?code=unused', { code: live })).status, 400)
    const attempts = await Promise.all([claim(live), claim(live), claim(live)])
    assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 403, 403])
    const won = attempts.find((r) => r.ok)
    assert.ok(won)
    const cookie = won.headers
      .getSetCookie()
      .map((s) => s.split(';')[0])
      .join('; ')
    assert.ok(cookie)
    assert.equal((await claim(live)).status, 403)
    assert.equal((await status()).setup, false)
    assert.equal((await check(live)).status, 403)
    await assert.rejects(issueCode(t.urls.migrate, t.epoch), /closed/)
    const get = (path: string) => fetch(root + path, { headers: { cookie } })
    const data = Dashboard.parse(await (await get('/dashboard')).json())
    assert.equal(data.sites.length, 1)
    assert.equal(data.sites[0]?.organization, owner.organization)
    assert.equal(data.sites[0]?.canStart, true)
    assert.equal(data.sites[0]?.latest, null)
    assert.equal((await admin.query('SELECT FROM pgboss.job')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM jobs.operation')).rowCount, 0)
    assert.equal(
      (
        await admin.query(
          'SELECT FROM app.installation WHERE setup_hash IS NOT NULL OR setup_until IS NOT NULL',
        )
      ).rowCount,
      0,
    )
    assert.equal((await admin.query('SELECT FROM auth."user"')).rowCount, 1)
    assert.equal(
      (await admin.query('SELECT FROM billing.wallet WHERE price=0 AND balance=0 AND reserved=0'))
        .rowCount,
      1,
    )
    assert.equal((await fetch(root + '/operator')).status, 401)
    const guideHeaders = { ...headers, cookie, 'X-Crawl-Session': data.identity.session }
    const guide = (path: string, body?: unknown) =>
      fetch(root + '/operator/setup' + path, {
        headers: guideHeaders,
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      })
    const state = async () => SetupProgress.parse(await (await guide('')).json())
    const initial = await state()
    assert.equal(initial.finished, false)
    const change = {
      ...initial,
      mode: 'platform',
      last: 'services',
      done: ['mode'],
      skipped: ['payments'],
    }
    assert.equal((await guide('', { ...change, token: 'private' })).status, 400)
    assert.equal((await guide('', { ...change, skipped: ['mode'] })).status, 400)
    assert.equal((await guide('', change)).status, 200)
    assert.equal((await guide('', change)).status, 409)
    assert.deepEqual(await state(), { ...change, version: 1 })
    assert.equal((await status()).signup, 'closed')
    assert.equal((await guide('', { ...change, version: 1, finished: true })).status, 200)
    assert.equal((await state()).finished, true)
    const sources = SetupSources.parse(await (await guide('/sources')).json())
    assert.equal(sources.connected, false)
    assert.deepEqual(sources.offers, {
      seo: false,
      answers: false,
      texts: false,
      agents: false,
      mail: false,
    })
    assert.deepEqual(sources.offersModels, [])
    assert.deepEqual(sources.offersSuppliers, [])
    assert.deepEqual(sources.uses, {
      seo: 'missing',
      answers: 'missing',
      texts: 'missing',
      agents: 'missing',
      mail: 'missing',
    })
    assert.deepEqual(sources.providers.find((p) => p.provider === 'openrouter')?.uses, [
      'answers',
      'agents',
    ])
    const healthView = async () => SetupServices.parse(await (await guide('/services')).json())
    const before = await healthView()
    assert.deepEqual(before.backup, { ready: false, reason: 'unavailable' })
    assert.equal(SetupServices.safeParse({ ...before, backup: undefined }).success, false)
    const now = Date.now()
    const automatic = { mode: 'on', seen: now, next: now + 60000, private: 'hidden' }
    const verified = { ...automatic, at: now - 1000, verified: now }
    for (const [snapshot, expected, reason] of [
      [{ mode: 'off' }, 'off', 'disabled'],
      [automatic, 'waiting', 'waiting'],
      [{ ...automatic, running: true }, 'running', 'waiting'],
      [verified, 'ok', null],
      [{ ...verified, requested: now }, 'waiting', null],
      [{ ...verified, running: true }, 'running', null],
      [{ ...verified, next: 1 }, 'overdue', 'overdue'],
      [automatic, 'failed', 'failed'],
    ] as const) {
      await admin.query('UPDATE app.installation SET backup_state=$1,backup_reason=$2', [
        snapshot,
        expected === 'failed' ? 'space' : null,
      ])
      const response = await fetch(root + '/operator/backup', { headers: guideHeaders })
      assert.equal(AutomaticBackup.parse(await response.json()).state, expected)
      assert.deepEqual((await healthView()).backup, { ready: reason === null, reason })
    }
    await admin.query('UPDATE app.installation SET backup_state=NULL,backup_reason=NULL')
    await admin.query('UPDATE app.autocomplete_pace SET enabled=false WHERE id')
    assert.equal((await healthView()).suggestions.reason, 'disabled')
    await admin.query('UPDATE app.autocomplete_pace SET enabled=true WHERE id')
    assert.equal(before.worker.ready, false)
    assert.equal(before.crawls.reason, 'worker')
    const diagnosticRequest = () =>
      fetch(root + '/operator', { headers: { cookie, 'X-Crawl-Diagnostics': '1' } })
    const requestPreview = () =>
      fetch(root + '/operator', {
        headers: { cookie, ...operatorPreviewHeaders },
      })
    const preview = async () => OperatorDiagnostics.parse(await (await requestPreview()).json()).update
    assert.equal(await preview(), undefined)
    const current = (await status()).release
    const target = '999.0.0'
    const checkedAt = Date.now()
    const lists = {
      fixes: [],
      security: [],
      breaking: [],
      steps: ['Review'],
      features: ['A'.repeat(500)],
    }
    const notice = UpdateNotice.parse({
      current,
      checkedAt,
      target,
      sequence: 1,
      expiresAt: checkedAt + 86400000 * 2,
      status: 'available',
      schema: 1,
      targetSchema: 2,
      notes: {
        version: target,
        automation: 'manual',
        downtimeMinutes: 12,
        published: '2025-01-01',
        en: lists,
        de: { ...lists, steps: ['Prüfen'], features: Array.from({ length: 10 }, () => 'Ä'.repeat(500)) },
      },
    })
    const wire = operatorInput({ action: 'update-notice', notice })
    assert.ok(wire.length > 4096)
    const cmd = Maintenance.parse(
      await readOperatorInput(Readable.from([wire.slice(0, 8), wire.slice(8, 4097), wire.slice(4097)])),
    )
    await assert.rejects(maintain(t.urls.app, t.epoch, cmd), /migration role/)
    await assert.rejects(maintain(t.urls.migrate, crypto.randomUUID(), cmd), /Epoch mismatch/)
    const save = () => maintain(t.urls.migrate, t.epoch, cmd)
    await save()
    await save()
    assert.deepEqual(await preview(), notice)
    const modules = async () =>
      Modules.parse(
        await (
          await fetch(root + '/workspaces/' + data.sites[0]!.workspaceId + '/settings/modules', {
            headers: guideHeaders,
          })
        ).json(),
      )
    const defaults = ModuleDefaults.parse(await (await guide('/modules')).json())
    const selected = { version: defaults.version, enabled: ['keywords'] }
    const saved = ModuleDefaults.parse(await (await guide('/modules', selected)).json())
    assert.deepEqual(saved.enabled, ['keywords'])
    const moduleEvents = () =>
      admin.query<{ event: string }>("SELECT event FROM app.system_event WHERE event LIKE 'module_%'")
    assert.deepEqual((await moduleEvents()).rows, [{ event: 'module_defaults_changed' }])
    assert.equal((await guide('/modules', selected)).status, 409)
    assert.deepEqual((await modules()).installation, defaults.enabled)
    const all = { ...selected, version: saved.version, applyExisting: true }
    await admin.query("UPDATE app.organization SET disabled_modules='{reports}'")
    assert.equal((await guide('/modules', all)).status, 200)
    assert.deepEqual((await modules()).installation, ['keywords'])
    assert.equal(
      (await moduleEvents()).rows.filter((row) => row.event === 'module_disabled').length,
      defaults.available.length - 1,
    )
    const reopen = { version: saved.version + 1, enabled: defaults.enabled }
    assert.equal((await guide('/modules', reopen)).status, 409)
    assert.deepEqual((await modules()).installation, ['keywords'])
    assert.equal(
      (await guide('/modules', { ...all, version: saved.version + 1, enabled: defaults.enabled }))
        .status,
      200,
    )
    assert.deepEqual((await modules()).installation, defaults.enabled)
    assert.ok(!(await modules()).organization.includes('reports'))
    const refreshed = Dashboard.parse(await (await get('/dashboard')).json())
    assert.equal(refreshed.sites[0]!.modules?.includes('reports'), false)
    // Owning this organization alone grants no installation diagnostics.
    await admin.query('UPDATE app.installation SET operator_id=NULL')
    assert.equal(Dashboard.parse(await (await get('/dashboard')).json()).sites.length, 1)
    assert.equal((await requestPreview()).status, 404)
    await admin.query('UPDATE app.installation SET operator_id=(SELECT id FROM auth."user")')
    assert.equal((await requestPreview()).headers.get('cache-control'), 'private, no-store')
    assert.equal(OperatorDiagnostics.parse(await (await get('/operator')).json()).update, undefined)
    assert.equal(OperatorDiagnostics.parse(await (await diagnosticRequest()).json()).update, undefined)
    assert.equal(
      (
        await admin.query(
          "SELECT 1 FROM app.update_notice WHERE NOT has_table_privilege('cf_app','app.update_notice','SELECT')",
        )
      ).rowCount,
      1,
    )
    await admin.query('UPDATE app.update_notice SET epoch=$1', [crypto.randomUUID()])
    assert.equal(await preview(), undefined)
    await save()
    await admin.query(
      "UPDATE app.update_notice SET value=value || jsonb_build_object('current','999.0.0')",
    )
    assert.equal(await preview(), undefined)
    await save()
    for (const patch of [{ expiresAt: checkedAt }, { checkedAt: checkedAt - 86400000 }]) {
      await admin.query('UPDATE app.update_notice SET value=value || $1::jsonb', [JSON.stringify(patch)])
      assert.deepEqual(await preview(), {
        current,
        checkedAt,
        status: 'unknown',
        reason: 'stale',
        ...('checkedAt' in patch && { checkedAt: patch.checkedAt }),
      })
      await save()
    }
    const failed = { current, checkedAt: Date.now(), status: 'unknown', reason: 'unverified' } as const
    await maintain(t.urls.migrate, t.epoch, { action: 'update-notice', notice: failed })
    assert.deepEqual(await preview(), failed)
    await assert.rejects(save(), /preview unavailable/)
    const diagnostic = async () =>
      OperatorDiagnostics.parse(await (await diagnosticRequest()).json()).diagnostics
    await installation.heartbeat(worker, true, true)
    assert.equal((await healthView()).worker.ready, true)
    const health = await diagnostic()
    assert.ok(health?.http && health.heartbeatAt && health.observedAt >= health.heartbeatAt)
    assert.equal(health.sourceBackupAt, null)
    assert.equal(health.recoveredAt, null)
    await installation.heartbeat(worker, true, false)
    assert.equal((await diagnostic())?.http, false)
    const details = OperatorStatus.parse(await (await get('/operator')).json())
    assert.ok(details.browser && details.worker)
    assert.equal(details.backupAt, null)
    assert.equal(details.verifiedAt, null)
    for (const value of [live, digest(live), owner.email, owner.password])
      assert.ok(!JSON.stringify(details).includes(value))
    await admin.query('UPDATE app.service_check SET seen=1')
    const stale = OperatorStatus.parse(await (await get('/operator')).json())
    assert.ok(!stale.browser && !stale.worker)
    assert.equal((await diagnostic())?.heartbeatAt, 1)
    // Failure health must survive subsequent activity outside the ten-event list.
    await admin.query("INSERT INTO app.system_event(at,event) VALUES (10,'backup_failed')")
    await admin.query(
      "INSERT INTO app.system_event(at,event) SELECT i,'backup_created' FROM generate_series(11,25) i",
    )
    const failure = OperatorStatus.parse(await (await get('/operator')).json())
    assert.equal(failure.events.length, 10)
    assert.ok(failure.events.some((e) => e.event === 'backup_failed'))
    await admin.query('UPDATE app.installation SET backup_at=26,verified_at=27')
    const healthy = OperatorStatus.parse(await (await get('/operator')).json())
    assert.ok(!healthy.events.some((e) => e.event === 'backup_failed'))
    await admin.query(
      'UPDATE app.installation SET recovered_at=30,source_backup_at=26,backup_at=NULL,verified_at=NULL',
    )
    const recovered = OperatorDiagnostics.parse(await (await diagnosticRequest()).json())
    assert.equal(recovered.diagnostics?.recoveredAt, 30)
    assert.equal(recovered.diagnostics?.sourceBackupAt, 26)
    assert.ok(recovered.events.every((e) => e.at >= 30))
    assert.equal(recovered.backupAt, null)
    assert.equal(recovered.verifiedAt, null)
    await admin.query('UPDATE app.membership SET active=false')
    assert.equal((await get('/operator')).status, 200)
    assert.deepEqual(await preview(), failed)
    await admin.query('UPDATE app.installation SET operator_id=NULL')
    assert.equal((await get('/operator')).status, 404)
    assert.equal((await requestPreview()).status, 404)
    assert.equal((await diagnosticRequest()).status, 404)
    const login = await post('/login', { email: owner.email, password: owner.password })
    assert.equal(login.status, 200)
    const second = login.headers
      .getSetCookie()
      .map((s) => s.split(';')[0])
      .join('; ')
    assert.equal(
      Dashboard.parse(await (await fetch(root + '/dashboard', { headers: { cookie: second } })).json())
        .sites.length,
      0,
    )
  } finally {
    await Promise.all([worker.close(), admin.end()])
  }
})

await test('guided setup keeps the owner language and works behind a shared proxy', async () => {
  await using t = await blankInstallation({ worker: false })
  const root = t.origin + '/api/v1'
  const headers = {
    origin: t.origin,
    'content-type': 'application/json',
    'accept-language': 'en-US,de;q=0.2',
  }
  const send = (path: string, body: unknown) =>
    fetch(root + path, { method: 'POST', headers, body: JSON.stringify(body) })
  const code = await issueCode(t.urls.migrate, t.epoch)
  const input = {
    code,
    email: 'first@studio.example',
    password: secret(),
    domain: 'studio.example',
    name: 'Nord',
    language: 'de',
  }
  assert.equal((await send('/setup', { ...input, language: 'fr' })).status, 400)
  for (let i = 0; i < 30; i++)
    assert.equal((await send('/setup/check', { code: 'x'.repeat(32) })).status, 403)
  assert.equal((await send('/setup/check', { code })).status, 200)
  const made = await send('/setup', input)
  assert.equal(made.status, 200)
  const cookie = made.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const get = (path: string) => fetch(root + path, { headers: { cookie } })
  const dashboard = Dashboard.parse(await (await get('/dashboard')).json())
  assert.equal(dashboard.sites[0]?.organization, 'Nord')
  const account = AccountState.parse(
    await (
      await fetch(root + '/account', {
        headers: { cookie, 'X-Crawl-Session': dashboard.identity.session },
      })
    ).json(),
  )
  assert.equal(account.name, 'Nord')
  assert.equal(account.appearance?.choice?.locale, 'de')
  assert.equal((await send('/setup/check', { code })).status, 403)
})

await test('with a trusted address both setup routes share the limit per visitor', async () => {
  await using t = await setup()
  await using server = await agentServer(t, { proxyAddress: true })
  const code = 'x'.repeat(32)
  const claim = { code, email: 'first@studio.example', password: secret() }
  const send = (path: string, address: string, body: unknown) =>
    server.request('/api/v1' + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-crawl-address': address },
      body: JSON.stringify(body),
    })
  for (let i = 0; i < 30; i++)
    assert.equal((await send('/setup/check', '192.0.2.1', { code })).status, 403)
  assert.equal((await send('/setup', '192.0.2.1', claim)).status, 429)
  assert.equal((await send('/setup/check', '192.0.2.2', { code })).status, 403)
})

await test('browser language respects regional tags, weights and excluded languages', () => {
  const language = (value: string) =>
    requestLanguage(new Request('https://studio.example', { headers: { 'accept-language': value } }))
  assert.equal(language('fr, de-AT;q=0.8, en;q=0.2'), 'de')
  assert.equal(language('de-CH  ; q=0.9 , en;q=0.4'), 'de')
  assert.equal(language('de;q=0, fr'), 'en')
  assert.equal(language('de;q=0.2,en-US'), 'en')
})
