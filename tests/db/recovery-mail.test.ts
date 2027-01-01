import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { deliverMail, mailKey } from '@crawlfoundry/core/mail'
import { openDatabase } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { hashPassword } from '@crawlfoundry/server/auth'
import { recoveryProofs } from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { recoveryReview } from '../recovery-review.ts'

await test('recovery cannot resend mail delivered after the backup, even after a new relay is set', async () => {
  await using pg = await sharedPostgres()
  const source = await testDatabase(pg)
  const hash = await hashPassword(secret())
  const { owner, org, a } = await seed(source.urls.migrate, source.epoch, { passwordHash: hash })
  const admin = async (url: string, run: (c: Client) => Promise<void>) => {
    const c = new Client({ connectionString: url })
    await c.connect()
    try {
      await run(c)
    } finally {
      await c.end()
    }
  }
  const route = `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
      VALUES ('smtp.example.org',587,'starttls','studio@example.org',1,1)`
  const queue = `INSERT INTO app.mail_outbox(id,idempotency,purpose,recipient,subject,text_body,html_body,created_at)
      VALUES ($1,$2,'message','team@example.org','Report','Notice','<p>Notice</p>',1)`
  const pending = randomUUID(),
    later = randomUUID(),
    code = randomUUID(),
    doc = randomUUID()
  await admin(source.urls.migrate, async (c) => {
    await c.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await c.query(route)
    await c.query(queue, [pending, 'before'])
    await c.query(
      `INSERT INTO app.mail_outbox(id,idempotency,purpose,recipient,subject,text_body,created_at,person_template,code_until)
       VALUES($1,'password-reset:old','message','team@example.org','Reset','cf-handover-v1:sealed',1,'reset',$2)`,
      [code, Date.now() + 900000],
    )
    await c.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,created_at,updated_at,fingerprint)
      VALUES ($1,$2,'report','Report','{}',1,1,repeat('a',64))`,
      [a, doc],
    )
    await c.query(
      `INSERT INTO app.report_plan(workspace_id,document_id,organization_id,recipients,origin,updated_by,updated_at)
      VALUES ($1,$2,$3,'["team@example.org"]','https://studio.example',$4,1)`,
      [a, doc, org, owner.subject],
    )
  })
  const backupAt = Date.now()
  const copy = await pg.create(source.name)
  const delivered: string[] = []
  const dispatch = async (url: string, epoch: string, id: string) => {
    const worker = await openDatabase({ url, epoch, role: 'worker', policy })
    try {
      return await deliverMail(worker, id, mailKey(randomBytes(32)), {}, () => {
        delivered.push(id)
        return Promise.resolve()
      })
    } finally {
      await worker.close()
    }
  }
  assert.equal(await dispatch(source.urls.worker, source.epoch, pending), 'sent')
  const epoch = await restore(copy.urls.migrate, policy)
  await maintain(copy.urls.migrate, epoch, {
    action: 'resume',
    email: 'owner@demo.example',
    backupAt,
    hash,
    reconciled: true,
    ...recoveryProofs({ mode: 'manual' }, org, owner.subject, org + ':' + owner.subject),
    review: recoveryReview(epoch, backupAt, owner.subject, org),
  })
  assert.equal(await dispatch(copy.urls.worker, epoch, pending), 'same')
  await admin(copy.urls.migrate, async (c) => {
    assert.equal((await c.query('SELECT FROM app.mail_setting')).rowCount, 0)
    assert.deepEqual(
      (
        await c.query(
          'SELECT state,failure,text_body,html_body,attempts FROM app.mail_outbox WHERE id=$1',
          [pending],
        )
      ).rows,
      [{ state: 'failed', failure: 'setup', text_body: '', html_body: null, attempts: 0 }],
    )
    assert.deepEqual(
      (await c.query('SELECT recipients FROM app.report_plan WHERE document_id=$1', [doc])).rows,
      [{ recipients: [] }],
    )
    await c.query(route)
    assert.deepEqual(
      (await c.query('SELECT state,text_body,delivery_reason FROM app.mail_outbox WHERE id=$1', [code]))
        .rows,
      [{ state: 'failed', text_body: '', delivery_reason: 'code_undelivered' }],
    )
    await c.query(queue, [later, 'after'])
  })
  assert.equal(await dispatch(copy.urls.worker, epoch, pending), 'same')
  assert.equal(await dispatch(copy.urls.worker, epoch, code), 'same')
  assert.equal(await dispatch(copy.urls.worker, epoch, later), 'sent')
  assert.deepEqual(delivered, [pending, later])
})
