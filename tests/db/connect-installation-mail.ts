import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { agent } from './action-agent-fixture.ts'
import { agents, mail, type Database } from '@crawlfoundry/database'
import type { signupService } from '@crawlfoundry/core'
import { noticeOperator } from '@crawlfoundry/core/worker'
import { sendTestMail, type SmtpMessage } from '@crawlfoundry/core/mail'
import type { TestSystem } from '../setup.ts'

export async function checkOperatorMail(
  own: TestSystem,
  accounts: ReturnType<typeof signupService>,
  worker: Database,
  dispatch: () => Promise<void>,
  delivered: SmtpMessage[],
  cloud: TestSystem['admin'],
  link: string,
) {
  const { owner, other } = own.fixture
  const send = () => sendTestMail(own.app, owner)
  await assert.rejects(sendTestMail(own.app, other), { code: 'forbidden' })
  const verify = (ok: boolean) =>
    own.admin.query('UPDATE auth."user" SET "emailVerified"=$2 WHERE id=$1', [owner.subject, ok])
  await verify(false)
  assert.deepEqual(await send(), { ok: false, issue: 'not_configured' })
  await verify(true)
  // The earlier digest to this operator was over a minute ago.
  await cloud.query(
    "UPDATE billing.connect_send SET created_at=created_at-61000 WHERE grant_id=$1 AND template='digest'",
    [link],
  )
  const settings = () => mail.settings(own.app, owner)
  const codes = async () => (await settings()).kinds.find((row) => row.kind === 'codes')!
  const before = await codes()
  const pending = await send()
  assert.ok(pending.ok && pending.settings.test)
  const waiting = pending.settings.test.id
  assert.ok(await mail.claim(worker, waiting))
  const count = delivered.length
  await verify(false)
  try {
    await dispatch()
    assert.equal(await mail.noticeResult(worker, waiting, 1), 'failed')
    assert.equal(delivered.length, count)
    assert.equal((await settings()).test, null)
  } finally {
    await verify(true)
  }
  assert.equal((await codes()).poolUsed, before.poolUsed)
  await own.admin.query('UPDATE app.mail_outbox SET created_at=created_at-61000 WHERE id=$1', [waiting])
  const queued = await send()
  assert.ok(queued.ok && queued.settings.connectTest && queued.settings.test)
  const { id } = queued.settings.test
  const again = await send()
  assert.ok(again.ok && again.settings.test?.id === id)
  assert.ok(await mail.claim(worker, id))
  await dispatch()
  assert.equal(await mail.noticeResult(worker, id, 1), 'sent')
  assert.equal((await settings()).test?.state, 'sent')
  assert.equal(delivered.at(-1)?.to, 'owner@demo.example')
  assert.equal((await codes()).poolUsed, before.poolUsed! + 1)
  await assert.rejects(send(), { code: 'limit_reached' })

  await own.admin.query(
    `INSERT INTO app.mail_outbox(idempotency,purpose,recipient,subject,text_body,
       created_at,finished_at,state,connect_link,connect_team,connect_language,person_template)
     SELECT 'prior-test:'||n,'test',recipient,subject,'',created_at,finished_at,'sent',
       connect_link,connect_team,connect_language,person_template
     FROM app.mail_outbox CROSS JOIN generate_series(1,$2::integer) n WHERE id=$1`,
    [id, before.limit! - before.poolUsed! - 1],
  )
  await own.admin.query("UPDATE app.mail_outbox SET created_at=created_at-61000 WHERE purpose='test'")
  assert.equal((await codes()).poolUsed, before.limit)
  assert.equal((await codes()).codesFull, true)
  await assert.rejects(send(), { code: 'limit_reached' })
  const start = (email: string) =>
    accounts.start({ email, password: 'x'.repeat(16), proof: 'checked' }, '192.0.2.30', () =>
      Promise.resolve('z'.repeat(100)),
    )
  for (const address of ['waiting@example.org', 'owner@demo.example']) {
    const made = await start(address)
    assert.equal(made.step, 'approval')
    assert.deepEqual(await accounts.state(made.ticket), {
      step: 'approval',
      email: address,
      codeUntil: null,
    })
    await assert.rejects(start(address), { code: 'rate_limited' })
  }
  const { requests } = await accounts.requests(owner)
  assert.ok(requests.some((r) => !r.known && r.email === 'waiting@example.org'))
  assert.ok(requests.some((r) => r.known && r.email === 'owner@demo.example'))
  await start('last@example.org')
  await assert.rejects(start('too-many@example.org'), { code: 'rate_limited' })
  assert.equal((await accounts.requests(owner)).requests.length, requests.length + 1)
}

export async function checkAgentNotice(own: TestSystem, worker: Database) {
  const { a, c, owner, other, org, foreignOrg } = own.fixture
  for (const [site, user, team, prefix] of [
    [c, other, foreignOrg, '0'],
    [a, owner, org, 'f'],
  ] as const) {
    const lead = agent('strategist', 500, site)
    assert.equal(
      (await own.app.write(user, (tx) => agents.configureAgent(tx, team, lead))).status,
      'created',
    )
    await own.admin.query(
      `INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,environment,
       runner,provider,model,chosen_by,state,actor,request,generation,playbook_version,knowledge_version,
       input_digest,maximum_cents,charged_cents,price_version,created_at,finished_at,settled_at,failure)
     SELECT $1,organization_id,id,customer_id,$2,'crawlfoundry','platform','crawlfoundry','model','user',
       'failed',$3,gen_random_uuid(),1,'1','1',repeat('a',64),9,0,1,$4,$4,$4,'provider_balance'
     FROM app.workspace WHERE id=$5 AND organization_id=$6`,
      [prefix + randomUUID().slice(1), lead.agentId, 'user:' + user.subject, Date.now(), site, team],
    )
  }
  assert.ok(await noticeOperator(worker, 'agents'))
  const rows = await own.admin.query<{
    id: string
    key: string
    team: string
  }>(`SELECT id,idempotency AS key,connect_team AS team FROM app.mail_outbox
   WHERE idempotency LIKE 'operator:agent:provider_balance:%' AND state='pending'`)
  assert.equal(rows.rowCount, 1)
  assert.equal(rows.rows[0]!.team, org)
  assert.equal(await noticeOperator(worker, 'agents'), false)
  return rows.rows[0]!
}
