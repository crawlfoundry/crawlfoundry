// The overview of the admin area only calls well what the server has confirmed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectView } from '@crawlfoundry/contracts/connect-installation'
import type { MailSettings } from '@crawlfoundry/contracts/mail'
import type { ProviderSetting } from '@crawlfoundry/contracts/provider-settings'
import { BackupFailure, type AutomaticBackup } from '@crawlfoundry/contracts/session'
import { adminChecks, mailState, marketDown, providerState } from '../../apps/web/src/admin-checks.ts'
import { backupView, lastBackup, type Status } from '../../apps/web/src/backup-state.ts'
import { translator } from '../../apps/web/src/messages.ts'
import { renderingView, serviceViews } from '../../apps/web/src/service-state.ts'

const now = 1_800_000_000_000
const healthy = {
  backupAt: now - 5000,
  verifiedAt: now - 4000,
  worker: true,
  browser: true,
  events: [],
}
const automatic = (change: Partial<AutomaticBackup> = {}): AutomaticBackup => ({
  state: 'ok',
  reason: null,
  backupAt: now - 5000,
  verifiedAt: now - 4000,
  nextAt: now + 5000,
  count: 7,
  bytes: 1000,
  second: false,
  copyState: 'off',
  requested: false,
  ...change,
})
// Without the automatic service the backups made by hand count.
const byHand = automatic({ state: 'unavailable', backupAt: null, verifiedAt: null, nextAt: null })
const mail: MailSettings = {
  kinds: [
    { kind: 'codes', way: 'off', reason: 'mail_unavailable', today: 0, limit: null },
    { kind: 'notices', way: 'off', reason: 'mail_unavailable', today: 0, limit: null },
    { kind: 'invitations', way: 'link', today: 0, limit: null },
    { kind: 'alerts', way: 'off', reason: 'mail_unavailable', today: 0, limit: null },
    { kind: 'reports', way: 'link', today: 0, limit: null },
  ],
  configured: false,
  version: 0,
  host: null,
  port: null,
  security: null,
  username: null,
  sender: null,
  passwordSet: false,
  test: null,
}
const provider = (change: Partial<ProviderSetting> = {}): ProviderSetting => ({
  kind: 'dataforseo',
  version: 1,
  settings: { dailyLimitCents: 500, monthlyLimitCents: 5000 },
  secretSet: true,
  hint: null,
  updatedAt: now,
  priceVersion: null,
  validUntil: null,
  testedAt: now,
  testOutcome: 'ok',
  usage: { dayCents: 0, monthCents: 0 },
  ...change,
})
const read = (items: ProviderSetting[] = []) => ({ items, fallback: [] })
const ids = (input: Parameters<typeof adminChecks>[0]) =>
  adminChecks(input, now).problems.map((problem) => problem.id)

await test('a source that could not be read is neither a problem nor healthy', () => {
  const all = adminChecks({ backup: byHand, status: healthy, providers: read(), mail }, now)
  assert.deepEqual([all.complete, all.problems.length], [true, 0])
  const none = adminChecks(
    { status: undefined, backup: undefined, providers: undefined, mail: undefined },
    now,
  )
  assert.equal(none.complete, false)
  for (const check of [none.services, none.backup, none.providers, none.mail])
    assert.deepEqual(check, { state: 'adUnread', tone: 'amber' })
})

await test('urgent problems come first and a silent worker hides its follow-up', () => {
  const status = { ...healthy, backupAt: null, verifiedAt: null, worker: false, browser: false }
  assert.deepEqual(ids({ backup: byHand, status, providers: read(), mail }), ['worker', 'backup'])
  assert.deepEqual(
    ids({ backup: byHand, status: { ...healthy, browser: false }, providers: read(), mail }),
    ['browser'],
  )
  const failed = { ...healthy, events: [{ event: 'backup_failed' as const, at: now, by: null }] }
  assert.deepEqual(ids({ backup: byHand, status: failed, providers: read(), mail }), ['backup'])
})

await test('the automatic backup answers for itself, whatever was made by hand', () => {
  const input = (backup: AutomaticBackup | undefined, status: Status = healthy) =>
    adminChecks({ backup, status, providers: read(), mail }, now)
  const old = { ...healthy, backupAt: null, verifiedAt: null }
  assert.deepEqual(input(automatic(), old).problems, [])
  assert.equal(input(undefined).complete, false)
  assert.deepEqual(input(undefined).backup, { state: 'adUnread', tone: 'amber' })
  // Nothing to do while a backup is asked for, at work or still waiting for its turn.
  for (const change of [
    { state: 'waiting', requested: true },
    { state: 'waiting', backupAt: null },
    { state: 'waiting' },
    { state: 'running' },
  ] as const) {
    const checks = input(automatic(change))
    assert.deepEqual([checks.problems.length, checks.backup.tone], [0, 'neutral'])
  }
  // Every reason has words and a next step of its own in both languages.
  for (const locale of ['de', 'en'] as const) {
    const t = translator(locale)
    const titles = BackupFailure.options.map((reason) => {
      const [problem, ...rest] = input(automatic({ state: 'failed', reason })).problems
      assert.deepEqual([problem?.id, rest.length], ['backup', 0], reason)
      assert.ok(problem && t(problem.effect, { file: 'x.cfb' }).length > 20, reason)
      return t(problem.title)
    })
    assert.equal(new Set(titles).size, titles.length, locale)
  }
  const silent = automatic({ state: 'overdue', reason: 'archive' })
  assert.equal(backupView(silent, healthy, now)?.title, 'sySilent')
  assert.equal(
    backupView(automatic({ state: 'overdue', reason: 'overdue' }), healthy, now)?.title,
    'syLate',
  )
  // One command brings back the worker and the backup service, so one entry is enough.
  assert.deepEqual(
    input(silent, { ...healthy, worker: false }).problems.map((problem) => problem.id),
    ['worker'],
  )
  // A copy that failed only counts once the backup itself is fine.
  const copy = { second: true, copyState: 'failed', copyReason: 'copy' } as const
  assert.deepEqual(
    input(automatic(copy)).problems.map((problem) => problem.id),
    ['copy'],
  )
  assert.deepEqual(
    input(automatic({ ...copy, state: 'failed', reason: 'space' })).problems.map((p) => p.title),
    ['sySpace'],
  )
  // Switched off, a backup made by hand is enough. Without one somebody has to act.
  const off = automatic({ state: 'off', backupAt: null, verifiedAt: null, nextAt: null })
  assert.deepEqual(input(off).problems, [])
  assert.deepEqual(
    input(off, old).problems.map((p) => [p.title, p.effect]),
    [['adBackupMissing', 'syOffDo']],
  )
  // Archives from before are no reason to say that there is none.
  assert.deepEqual(
    input(automatic({ state: 'off' }), old).problems.map((p) => p.title),
    ['syOffTitle'],
  )
  assert.deepEqual(lastBackup(automatic({ backupAt: null, verifiedAt: null }), old), {
    at: undefined,
    verified: undefined,
  })
  assert.equal(lastBackup(automatic({ backupAt: now - 9000 }), healthy).at, now - 5000)
})

await test('a service that is not needed or rests on purpose is no disturbance', () => {
  const diagnostics = {
    observedAt: now,
    heartbeatAt: now,
    http: false,
    crawl: true,
    preview: null,
    recoveredAt: null,
    sourceBackupAt: null,
  }
  const status = (change: { crawl?: boolean; preview?: boolean | null } = {}, worker = true) => ({
    ...healthy,
    worker,
    diagnostics: { ...diagnostics, ...change },
  })
  const problems = (of: ReturnType<typeof status>) =>
    ids({ backup: byHand, status: of, providers: read(), mail })
  assert.deepEqual(problems(status()), [])
  assert.deepEqual(problems(status({ crawl: false })), ['crawls'])
  // Crawls and a preview of files exclude each other.
  assert.deepEqual(problems(status({ crawl: false, preview: true })), [])
  assert.equal(serviceViews(status({ crawl: false, preview: true })).crawls.state, 'syPaused')
  assert.deepEqual(problems(status({ crawl: false, preview: false })), ['preview'])
  assert.deepEqual(problems(status({ preview: false })), [])
  assert.equal(serviceViews(status({ preview: false })).preview.state, 'prvOff')
  // Without the worker nobody confirms the others.
  assert.deepEqual(problems(status({ crawl: false }, false)), ['worker'])
  assert.equal(serviceViews(status({}, false)).crawls.state, 'adUnread')
})

await test('an unavailable renderer is explained without an operator warning', () => {
  assert.equal(renderingView(undefined, true).state, 'adUnread')
  for (const reason of ['off', 'platform', 'cpu', 'memory', 'disk', 'sandbox', 'missing'] as const) {
    const providers = { ...read(), renderer: reason }
    assert.equal(renderingView(providers, true).tone, 'neutral')
    assert.deepEqual(ids({ backup: byHand, status: healthy, providers, mail }), [])
  }
  assert.equal(renderingView({ ...read(), renderer: 'cpu' }, true).text, 'syRenderCpu')
  assert.equal(renderingView({ ...read(), renderer: 'memory' }, true).text, 'syRenderMemory')
  assert.equal(renderingView({ ...read(), renderer: 'disk' }, true).text, 'syRenderDisk')
  const stopped = renderingView({ ...read(), renderer: 'stopped' }, true)
  assert.equal(stopped.state, 'syDown')
  assert.equal(stopped.help, 'start')
  assert.equal(renderingView({ ...read(), renderer: 'ready' }, true).state, 'syOn')
  assert.equal(renderingView({ ...read(), renderer: 'ready' }, false).state, 'adUnread')
})

await test('a stopped purchase service counts once an account for SEO data exists', () => {
  const market = (state: 'ready' | 'stopped' | 'missing', items = [provider()]) => ({
    ...read(items),
    market: state,
  })
  for (const state of ['stopped', 'missing'] as const) {
    const checks = adminChecks({ backup: byHand, status: healthy, providers: market(state), mail }, now)
    assert.deepEqual(
      checks.problems.map(({ id, tone }) => [id, tone]),
      [['market', 'red']],
    )
    assert.equal(checks.providers.state, 'adDisturbed')
    assert.deepEqual(ids({ backup: byHand, status: healthy, providers: market(state, []), mail }), [])
  }
  assert.equal(marketDown({ ...market('stopped', []), fallback: ['dataforseo'] }), 'stopped')
  assert.equal(marketDown(market('ready')), undefined)
  // Local development does not report the service.
  assert.equal(marketDown(read([provider()])), undefined)
  assert.equal(providerState(provider(), false, 'stopped').state, 'adMarketOff')
})

await test('providers report a refused access and a reached limit, never a deliberate stop', () => {
  const stop = provider({ settings: { dailyLimitCents: 0, monthlyLimitCents: 0 } })
  assert.deepEqual(providerState(stop, false), { state: 'gvNotOn', tone: 'neutral' })
  assert.deepEqual(ids({ backup: byHand, status: healthy, providers: read([stop]), mail }), [])
  const full = provider({ usage: { dayCents: 500, monthCents: 600 } })
  assert.deepEqual(ids({ backup: byHand, status: healthy, providers: read([full]), mail }), [
    'dataforseo-limit',
  ])
  const refused = provider({ testOutcome: 'auth' })
  assert.deepEqual(ids({ backup: byHand, status: healthy, providers: read([refused]), mail }), [
    'dataforseo',
  ])
  // The supplier answered, so nobody reads that it was out of reach.
  const empty = provider({ testOutcome: 'unavailable', testReason: 'balance' })
  assert.deepEqual(providerState(empty, false), { state: 'prvEmpty', tone: 'amber' })
  assert.deepEqual(
    adminChecks({ backup: byHand, status: healthy, providers: read([empty]), mail }, now).problems.map(
      (p) => p.title,
    ),
    ['adProviderEmpty'],
  )
  assert.equal(providerState(undefined, true).state, 'prvFile')
  assert.equal(mailState(mail).state, 'prvOff')
  const kinds = mail.kinds.map((row) =>
    row.kind === 'codes' ? { kind: row.kind, way: 'connect' as const, today: 0, limit: 100 } : row,
  )
  assert.deepEqual(mailState({ ...mail, kinds }), { state: 'mailViaConnect', tone: 'teal' })
})

await test('a failed Connect test appears on the desk only for the active mail route', () => {
  const failed: MailSettings = {
    ...mail,
    connectTest: true,
    kinds: mail.kinds.map((row) =>
      row.kind === 'codes' ? { kind: row.kind, way: 'connect', today: 1, limit: 100 } : row,
    ),
    test: {
      id: '00000000-0000-4000-8000-000000000001',
      state: 'failed',
      failure: 'unavailable',
      attempts: 1,
      createdAt: now - 1000,
      finishedAt: now,
    },
  }
  const check = (mail: MailSettings) =>
    adminChecks({ backup: byHand, status: healthy, providers: read(), mail }, now)
  const result = check(failed)
  assert.deepEqual(result.mail, { state: 'adMailFailed', tone: 'amber' })
  assert.deepEqual(
    result.problems.map(({ id, at }) => [id, at]),
    [['mail', now]],
  )
  assert.deepEqual(check({ ...failed, connectTest: false }).problems, [])
})

await test('a stopped balance names its own reason and never asks for money without need', () => {
  const connect = (link: Partial<NonNullable<ConnectView['link']>>): ConnectView => ({
    at: now,
    available: true,
    reachable: true,
    attempt: null,
    link: {
      id: '00000000-0000-4000-8000-000000000001',
      payer: 'Studio Nord',
      state: 'active',
      ended: null,
      since: now,
      contactAt: now,
      availableCents: 0,
      stopped: null,
      fundsUrl: null,
      monthlyLimit: 10000,
      payerLimit: 10000,
      products: [],
      ...link,
    },
    monthCents: 0,
    waiting: 0,
    organizations: [],
    uses: {},
    sources: {
      data: { source: 'connect', revision: 1, login: null },
      answers: { source: 'own_key', revision: 0, stored: false },
    },
  })
  const title = (link: Parameters<typeof connect>[0]) =>
    adminChecks(
      { backup: byHand, status: healthy, providers: read(), mail, connect: connect(link) },
      now,
    ).problems.map((problem) => problem.title)
  assert.deepEqual(title({ stopped: 'held' }), ['cnHeld'])
  assert.deepEqual(title({ stopped: 'debt' }), ['cnDebt'])
  assert.deepEqual(title({ stopped: 'balance' }), ['cnEmpty'])
  assert.deepEqual(title({ stopped: 'month', availableCents: 5000 }), ['cnMonthFull'])
  // Nobody here can end a break in sales, and an ended connection buys nothing.
  assert.deepEqual(title({ stopped: 'sales' }), [])
  assert.deepEqual(title({ state: 'ended', ended: 'payer' }), [])
  // The state of the connection comes before the balance.
  assert.deepEqual(title({ state: 'paused', stopped: 'held' }), ['cnPaused'])
})
