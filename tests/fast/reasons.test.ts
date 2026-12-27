import { test } from 'node:test'
import { PaymentFailure } from '@crawlfoundry/contracts/payments'
import assert from 'node:assert/strict'
import type { Job } from 'pg-boss'
import { FailureFamily, Problem, problemBody } from '@crawlfoundry/contracts/errors'
import { ImpactReason } from '@crawlfoundry/contracts/agents'
import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { ModuleReason } from '@crawlfoundry/contracts/domain-profile'
import { SourceFailure } from '@crawlfoundry/contracts/sources'
import { SearchRowFailure } from '@crawlfoundry/contracts/analytics'
import { MailFailure } from '@crawlfoundry/contracts/mail'
import { PlaceFailure } from '@crawlfoundry/contracts/market-places'
import { LocalVolumeFailure } from '@crawlfoundry/contracts/local-volume'
import { LinkCheckReason } from '@crawlfoundry/contracts/link-checks'
import { SupplierFailure } from '@crawlfoundry/contracts/data-suppliers'
import { ReportSendFailure } from '@crawlfoundry/contracts/shared-reports'
import { PingIssue } from '@crawlfoundry/contracts/index-ping'
import { FetchFailure } from '@crawlfoundry/contracts/fetch'
import { RenderFailure } from '@crawlfoundry/contracts/render'
import { LabFailure } from '@crawlfoundry/contracts/audit-performance'
import { DiscoveryIssue, SourceIssue } from '@crawlfoundry/contracts/keyword-discovery'
import { KeywordFailure } from '@crawlfoundry/contracts/keyword-orders'
import { AnalysisReason } from '@crawlfoundry/contracts/website-knowledge'
import { BackupFailure } from '@crawlfoundry/contracts/session'
import { VisibilityFailure } from '@crawlfoundry/contracts/orders'
import { BlockedReason } from '@crawlfoundry/contracts/cancellation'
import {
  AgentStartReason,
  familyOf,
  operatorReasons,
  reasonFamilies,
  type ReasonArea,
} from '@crawlfoundry/contracts/reasons'
import { activityKinds } from '@crawlfoundry/contracts/organization'
import { Fault } from '@crawlfoundry/core'
import { toolFailure } from '../../apps/server/src/mcp-errors.ts'
import { logEvent, logOutput } from '@crawlfoundry/core/log'
import { reportDatabase, setDatabaseLog } from '../../packages/database/src/log.ts'
import { operatorMail, operatorRemedies } from '@crawlfoundry/core/worker'
import { logged, RetryLater, runJob } from '../../apps/worker/src/job.ts'

const enums = {
  agentStart: AgentStartReason,
  backup: BackupFailure,
  market: MarketFailure,
  keyword: KeywordFailure,
  knowledge: AnalysisReason,
  module: ModuleReason,
  source: SourceFailure,
  mail: MailFailure,
  fetch: FetchFailure,
  render: RenderFailure,
  lab: LabFailure,
  discovery: DiscoveryIssue,
  discoverySource: SourceIssue,
  visibility: VisibilityFailure,
  blocked: BlockedReason,
  impact: ImpactReason,
  place: PlaceFailure,
  localVolume: LocalVolumeFailure,
  linkCheck: LinkCheckReason,
  reportSend: ReportSendFailure,
  indexPing: PingIssue,
  supplier: SupplierFailure,
  payment: PaymentFailure,
} satisfies Record<ReasonArea, { options: readonly string[] }>

function capture() {
  const lines: Record<string, unknown>[] = []
  const write = logOutput.write
  logOutput.write = (line) => void lines.push(JSON.parse(line) as Record<string, unknown>)
  return { lines, restore: () => (logOutput.write = write) }
}

await test('every reason enum is its family map, and every value has a family', () => {
  for (const [area, schema] of Object.entries(enums) as [ReasonArea, { options: string[] }][]) {
    assert.deepEqual(schema.options, Object.keys(reasonFamilies[area]), area)
    for (const reason of schema.options)
      assert.ok(FailureFamily.safeParse(familyOf(area, reason as never)).success, area + reason)
  }
  // Stored values keep their order and names. The search rows read the same list.
  assert.deepEqual(MarketFailure.options, [
    'unfunded',
    'rejected',
    'unreadable',
    'oversized',
    'late',
    'tariff',
    'balance',
    'rates',
    'account',
    'busy',
    'expired',
    'revoked',
    'undelivered',
    'declined',
  ])
  assert.equal(SearchRowFailure, SourceFailure)
  assert.deepEqual(ModuleReason.options.slice(0, MarketFailure.options.length), MarketFailure.options)
  assert.equal(familyOf('market', 'busy'), 'transient')
  assert.equal(familyOf('module', 'stalled'), 'transient')
  assert.equal(familyOf('source', 'setup'), 'operator')
  assert.equal(familyOf('fetch', 'robots'), 'site')
})

await test('start reasons and IDs survive the common HTTP and tool problem shape', () => {
  const requestId = 'c4b1373d-f355-47fa-8a8b-467535b183ed'
  const start = { provider: 'openrouter' as const, agentId: requestId, at: 123 }
  const problem = Problem.parse(
    problemBody('conflict', requestId, { reason: 'provider_balance', start }),
  )
  assert.equal(problem.reason, 'provider_balance')
  assert.deepEqual(problem.start, start)
  const tool = toolFailure(new Fault('conflict', { reason: 'provider_balance', start }), 'agents_list')
  assert.deepEqual(tool.structuredContent, { ...problem, requestId: tool.structuredContent.requestId })
  assert.equal(problemBody('not_found', requestId, { reason: 'task_removed' }).reason, 'task_removed')
  assert.equal(Problem.safeParse({ ...problem, start: { ...start, raw: 'private' } }).success, false)
  assert.equal(familyOf('agentStart', 'acceptance_unknown'), 'operator')
  assert.equal(familyOf('agentStart', 'operator_not_owner'), 'owner')
  assert.equal(familyOf('agentStart', 'provider_busy'), 'transient')
  assert.equal(familyOf('agentStart', 'task_removed'), 'user')
})

await test('only operator reasons notify the operator, each with its remedy', () => {
  const reasons = operatorReasons('market').sort()
  assert.deepEqual(reasons, Object.keys(operatorRemedies).sort())
  assert.ok(activityKinds.includes('operatorIssue'))
  for (const reason of reasons) {
    const mail = operatorMail(reason, '2026-12-19')
    assert.match(mail.subject, /^Crawl Foundry · .+ · 2026-12-19$/)
    assert.match(mail.text, new RegExp('\\(' + reason + '\\)'))
    assert.ok(mail.subject.length <= 200)
  }
})

const job = (id: string, retryCount = 0): Job<object> => ({
  id,
  name: 'market-data-v1',
  data: {},
  retryCount,
  expireInSeconds: 60,
  heartbeatSeconds: null,
  signal: new AbortController().signal,
})

await test('the job frame logs queue, job and attempt, and throws again for pg-boss', async () => {
  const log = capture()
  try {
    const id = '7f3a9c12-5d0e-4b8a-9a11-2f6c0f1e9b40'
    await assert.rejects(
      runJob('market-data-v1', job(id, 2), () => Promise.reject(new Error('Unexpected state'))),
      /Unexpected state/,
    )
    await assert.rejects(
      runJob('mail-v1', job(id), () => Promise.reject(new RetryLater())),
      RetryLater,
    )
    await runJob('mail-v1', job(id), () => Promise.resolve())
    const [failed, retry] = log.lines
    assert.equal(log.lines.length, 2)
    assert.equal(failed?.event, 'job_failed')
    assert.equal(failed?.queue, 'market-data-v1')
    assert.equal(failed?.jobId, id)
    assert.equal(failed?.attempt, 2)
    assert.ok(Array.isArray((failed?.error as { frames: unknown }).frames))
    assert.equal(retry?.event, 'job_retry')
    assert.equal(retry?.level, 'warn')
    assert.equal(retry?.error, undefined)
    log.lines.length = 0
    logged('limits.roll_failed')(new TypeError('secret value'))
    assert.equal(log.lines[0]?.event, 'limits.roll_failed')
    assert.doesNotMatch(JSON.stringify(log.lines), /secret value/)
  } finally {
    log.restore()
  }
})

await test('an origin keeps only scheme, host and port, and the database reports through its hook', (t) => {
  const log = capture()
  try {
    for (const origin of [
      'https://garten.example',
      'http://10.0.0.1:8080',
      'https://garten.example/private?token=x',
      'https://user:pass@garten.example',
    ])
      logEvent('warn', 'site_crawl.refused', { code: 'redirect_away', origin })
    assert.deepEqual(
      log.lines.map((line) => line.origin),
      ['https://garten.example', 'http://10.0.0.1:8080', undefined, undefined],
    )
  } finally {
    log.restore()
  }
  // Without a hook one line names the event, never the message with the connection string.
  const lines: string[] = []
  t.mock.method(process.stderr, 'write', (line: string) => lines.push(line) > 0)
  reportDatabase('database.unavailable', new Error('postgres://cf:secret@db.example'))
  t.mock.restoreAll()
  assert.equal(lines.length, 1)
  assert.equal((JSON.parse(lines[0] ?? '{}') as { event?: string }).event, 'database.unavailable')
  assert.doesNotMatch(lines[0] ?? '', /secret/)
  const seen: unknown[] = []
  setDatabaseLog((event, error) => void seen.push(event, error instanceof Error))
  try {
    reportDatabase('identity.unavailable', new Error('x'))
  } finally {
    setDatabaseLog(undefined)
  }
  assert.deepEqual(seen, ['identity.unavailable', true])
})
