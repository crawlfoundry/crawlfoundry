// Failure reasons and operator notices (docs/adr/0013-errors.md, operator_notice.sql):
// every SQL check list of a stored reason equals the enum derived from its family
// map, and a purchase that failed for an operator reason leaves one activity entry
// and one mail per reason and day. Other reasons notify nobody.
import { ComparisonReason, PageReason } from '@crawlfoundry/contracts/content-comparison'
import { LabReason } from '@crawlfoundry/contracts/answer-lab'
import { BackupFailure } from '@crawlfoundry/contracts/session'
import { StudyReason } from '@crawlfoundry/contracts/competitor-study'
import { AnalysisReason } from '@crawlfoundry/contracts/website-knowledge'
import { ChatReason } from '@crawlfoundry/contracts/chat'
import { PaymentFailure, RefundFailure } from '@crawlfoundry/contracts/payments'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { MarketFailure } from '@crawlfoundry/contracts/backlinks'
import { KeywordFailure } from '@crawlfoundry/contracts/keyword-orders'
import { LocalVolumeFailure } from '@crawlfoundry/contracts/local-volume'
import { CodeDeliveryReason } from '@crawlfoundry/contracts/signup'
import { MailFailure } from '@crawlfoundry/contracts/mail'
import { PlaceFailure } from '@crawlfoundry/contracts/market-places'
import { VisibilityFailure } from '@crawlfoundry/contracts/orders'
import {
  ReportMailFailure,
  ReportPdfFailure,
  ReportSendFailure,
} from '@crawlfoundry/contracts/shared-reports'
import { AgentStartReason, operatorReasons } from '@crawlfoundry/contracts/reasons'
import { SourceFailure } from '@crawlfoundry/contracts/sources'
import { PingIssue } from '@crawlfoundry/contracts/index-ping'
import { LinkCheckReason } from '@crawlfoundry/contracts/link-checks'
import { noticeOperator, noticeVisibility } from '@crawlfoundry/core/worker'
import { setup, type TestSystem } from '../setup.ts'

const hex = () => createHash('sha256').update(randomUUID()).digest('hex')
const checks = [
  {
    table: 'jobs.knowledge_analysis',
    name: 'knowledge_analysis_reason_check',
    values: AnalysisReason.options,
  },
  { table: 'data.content_comparison', name: 'comparison_reason', values: ComparisonReason.options },
  {
    table: 'jobs.content_comparison_part',
    name: 'comparison_part_reason',
    values: ComparisonReason.options,
  },
  { table: 'jobs.content_comparison_page', name: 'comparison_page_reason', values: PageReason.options },
  { table: 'data.answer_lab', name: 'lab_reason', values: LabReason.options },
  { table: 'data.answer_lab_check', name: 'lab_check_reason', values: LabReason.options },
  { table: 'jobs.answer_lab', name: 'lab_job_reason', values: LabReason.options },
  { table: 'jobs.answer_lab_part', name: 'lab_part_reason', values: LabReason.options },
  { table: 'jobs.competitor_study', name: 'study_reason', values: StudyReason.options },
  { table: 'data.competitor_study_result', name: 'study_text_reason', values: StudyReason.options },
  { table: 'app.chat_turn', name: 'chat_turn_reason', values: ChatReason.options },
  { table: 'jobs.task_wake', name: 'task_wake_start_reason', values: AgentStartReason.options },
  { table: 'jobs.agent_start', name: 'agent_start_reason', values: AgentStartReason.options },
  { table: 'app.installation', name: 'backup_reason_bound', values: BackupFailure.options },
  { table: 'billing.payment_account', name: 'payment_check_reason', values: PaymentFailure.options },
  { table: 'billing.payment_delivery', name: 'payment_refund_reason', values: RefundFailure.options },
  { table: 'jobs.market_order', name: 'market_failure', values: MarketFailure.options },
  { table: 'jobs.keyword_order', name: 'keyword_failure', values: KeywordFailure.options },
  { table: 'jobs.local_volume_order', name: 'local_volume_failure', values: LocalVolumeFailure.options },
  { table: 'data.visibility_run', name: 'visibility_run_bound', values: VisibilityFailure.options },
  { table: 'app.mail_outbox', name: 'mail_code_reason', values: CodeDeliveryReason.options },
  { table: 'app.mail_outbox', name: 'mail_outbox_bound', values: MailFailure.options },
  { table: 'data.market_place_load', name: 'market_place_failure', values: PlaceFailure.options },
  { table: 'data.link_check_row', name: 'link_check_row_bound', values: LinkCheckReason.options },
  {
    ...{ table: 'data.serp_benchmark_page', name: 'serp_benchmark_page_bound' },
    values: LinkCheckReason.options,
  },
  {
    ...{ table: 'data.site_comparison_page', name: 'site_comparison_page_bound' },
    values: LinkCheckReason.options,
  },
  {
    table: 'app.report_delivery_recipient',
    name: 'report_pdf_failure',
    values: ReportPdfFailure.options,
  },
  {
    table: 'app.report_delivery_recipient',
    name: 'report_recipient_failure',
    values: ReportMailFailure.options,
  },
  { table: 'app.report_send', name: 'report_send_failure', values: ReportSendFailure.options },
  { table: 'data.chrome_speed', name: 'chrome_speed_reason', values: SourceFailure.options },
  { table: 'data.bing_site', name: 'bing_site_failure', values: SourceFailure.options },
  { table: 'data.index_ping', name: 'index_ping_reason', values: PingIssue.options },
  { table: 'data.index_ping_batch', name: 'index_ping_batch_reason', values: PingIssue.options },
]

async function failedOrder(t: TestSystem, failure: string | null, state = 'failed') {
  const { org, customerA, a, owner } = t.fixture
  const id = randomUUID()
  const now = Date.now()
  await t.admin.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
       access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,price,price_version,
       created_at,expires_at,accepted_at,settled_at,charged)
     VALUES ($1,$2,$3,$4,$5,$6,'x','x','x',$7,$8,$9,'marketLinks',$10,$11,6,1,$12,$13,$12,$14,$15)`,
    [
      id,
      a,
      org,
      customerA,
      randomUUID(),
      owner.subject,
      hex(),
      hex(),
      JSON.stringify({ selection: { kind: 'marketLinks', domain: 'garten.example' }, simulated: true }),
      state,
      failure,
      now,
      now + 600000,
      state === 'queued' ? null : now,
      state === 'queued' ? null : 0,
    ],
  )
  return id
}

await test('every SQL check list of a failure reason equals its enum', async () => {
  await using t = await setup()
  for (const check of checks) {
    const { rows } = await t.admin.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid=$1::regclass AND conname=$2`,
      [check.table, check.name],
    )
    const list = /(?:failure|reason) = ANY \(ARRAY\[([^\]]+)\]\)/.exec(rows[0]?.def ?? '')?.[1] ?? ''
    const values = [...list.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort()
    assert.deepEqual(values, [...check.values].sort(), check.table)
  }
})

await test('an operator reason leaves one activity entry and one mail per reason and day', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    assert.deepEqual(operatorReasons('market').sort(), ['account', 'balance', 'rates', 'tariff'])
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,$1)`,
      [Date.now()],
    )
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
    await t.admin.query("INSERT INTO app.appearance(user_id,locale,theme) VALUES($1,'en','light')", [
      t.fixture.owner.subject,
    ])
    const first = await failedOrder(t, 'balance')
    const second = await failedOrder(t, 'balance')
    assert.equal(await noticeOperator(worker, first, 'balance'), true)
    assert.equal(await noticeOperator(worker, second, 'balance'), true)
    // A transient or user reason notifies nobody, and the stored reason must match.
    const busy = await failedOrder(t, 'busy')
    assert.equal(await noticeOperator(worker, busy, 'busy'), false)
    assert.equal(await noticeOperator(worker, busy, 'balance'), false)
    assert.equal(await noticeOperator(worker, await failedOrder(t, null, 'queued'), 'account'), false)

    const events = await t.admin.query<{
      actor: string
      target: string
      after: string
      subject: string
    }>(
      `SELECT actor,target,after,subject FROM app.organization_event
       WHERE organization_id=$1 AND action='operatorIssue'`,
      [t.fixture.org],
    )
    assert.deepEqual(events.rows, [
      { actor: t.fixture.owner.subject, target: 'balance', after: 'market', subject: t.fixture.a },
    ])
    const mails = await t.admin.query<{ idempotency: string; recipient: string; text_body: string }>(
      `SELECT idempotency,recipient,text_body FROM app.mail_outbox WHERE idempotency LIKE 'operator:%'`,
    )
    assert.equal(mails.rows.length, 1)
    const [mail] = mails.rows
    assert.match(mail?.idempotency ?? '', /^operator:market:balance:\d{4}-\d{2}-\d{2}$/)
    assert.match(mail?.recipient ?? '', /@demo\.example$/)
    assert.match(mail?.text_body ?? '', /DataForSEO/)
    assert.match(mail?.text_body ?? '', /Data provider balance too low/)
    assert.doesNotMatch(mail?.text_body ?? '', /Guthaben/)

    // Another operator reason on the same day is its own notice.
    assert.equal(await noticeOperator(worker, await failedOrder(t, 'account'), 'account'), true)
    const reasons = await t.admin.query<{ target: string }>(
      `SELECT target FROM app.organization_event WHERE action='operatorIssue' ORDER BY target`,
    )
    assert.deepEqual(
      reasons.rows.map((r) => r.target),
      ['account', 'balance'],
    )
    // Only the worker may record a notice.
    const app = new Client({ connectionString: t.urls.app })
    await app.connect()
    try {
      await assert.rejects(app.query('SELECT jobs.market_notice($1,$2)', [first, 'balance']), {
        code: '42501',
      })
    } finally {
      await app.end()
    }
  } finally {
    await worker.close()
  }
})

await test('an AI provider that refuses for the operator leaves one entry and one mail per reason and day', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    const { a, org, owner } = t.fixture
    await t.admin.query(
      `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
       VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,$1)`,
      [Date.now()],
    )
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const now = Date.now()
    const refused = (provider: string, failure: string, at = now) =>
      t.admin.query(
        `INSERT INTO data.visibility_run(workspace_id,prompt,request,actor,authority,provider,profile,model,
           maximum_cents,started_at,sent_at,finished_at,failure)
         VALUES ($1,gen_random_uuid(),gen_random_uuid(),$2,repeat('a',64),$3,repeat('b',64),$3,0,$4,$4,$4,$5)`,
        [a, owner.subject, provider, at, failure],
      )
    // An overload passes by itself, and what is older than a day was reported before.
    await refused('openai', 'busy')
    await refused('openai', 'access', now - 2 * 86400000)
    assert.equal(await noticeVisibility(worker), 0)
    await refused('openai', 'balance')
    await refused('openai', 'balance')
    await refused('anthropic', 'provider_limit')
    assert.equal(await noticeVisibility(worker), 2)
    assert.equal(await noticeVisibility(worker), 2)

    const events = await t.admin.query<Record<string, string>>(
      `SELECT actor,target,after,subject FROM app.organization_event
       WHERE organization_id=$1 AND action='operatorIssue' ORDER BY target`,
      [org],
    )
    const entry = { actor: owner.subject, after: 'visibility', subject: a }
    assert.deepEqual(events.rows, [
      { ...entry, target: 'anthropic:provider_limit' },
      { ...entry, target: 'openai:balance' },
    ])
    const mails = await t.admin.query<{ idempotency: string; text_body: string }>(
      `SELECT idempotency,text_body FROM app.mail_outbox WHERE idempotency LIKE 'operator:%' ORDER BY idempotency`,
    )
    assert.equal(mails.rows.length, 2)
    const day = new Date(now).toISOString().slice(0, 10)
    assert.equal(mails.rows[1]?.idempotency, 'operator:visibility:openai:balance:' + day)
    assert.match(mails.rows[1]?.text_body ?? '', /ChatGPT: Guthaben aufgebraucht/)
    assert.match(mails.rows[1]?.text_body ?? '', /ChatGPT: balance used up/)
    await assert.rejects(noticeVisibility(t.app))
  } finally {
    await worker.close()
  }
})
