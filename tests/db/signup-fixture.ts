// Shared by signup, welcome-live and free-audit.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { sql } from 'drizzle-orm'
import { deliverMail, mailKey } from '@crawlfoundry/core/mail'
import { policy } from '@crawlfoundry/core'
import { openDatabase, type Principal } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'

type Json = Record<string, unknown>
export const sha = (text: string) => createHash('sha256').update(text).digest('hex')
export const visit = (t: TestSystem, query: ReturnType<typeof sql>) =>
  t.app.entry(async (tx) => (await tx.execute(query)).rows[0]?.v as Json & string)
export const as = (t: TestSystem, who: Principal, query: ReturnType<typeof sql>) =>
  t.app.write(who, async (tx) => (await tx.execute(query)).rows[0]?.v as Json & string)
export const denied = { code: 'forbidden' }

// Read the message at the simulated SMTP boundary, never from plaintext in storage.
export async function delivered(t: TestSystem, key: Buffer, id: string) {
  const worker = await t.worker()
  try {
    let text = ''
    const result = await deliverMail(worker, id, mailKey(key), {}, (_, sent) => {
      text = sent.text
      return Promise.resolve()
    })
    assert.equal(result, 'sent')
    assert.ok(text)
    return text
  } finally {
    await worker.close()
  }
}

export async function people(t: TestSystem) {
  const { reader, owner } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1 WHERE operator_id IS NULL', [
    owner.subject,
  ])
  const { rows } = await t.admin.query<{ id: string }>('SELECT operator_id AS id FROM app.installation')
  assert.equal(rows[0]?.id, owner.subject)
  return { operator: owner, reader }
}
export async function sweep(t: TestSystem, query: ReturnType<typeof sql>) {
  const db = await t.worker()
  try {
    await db.process((tx) => tx.execute(query))
  } finally {
    await db.close()
  }
}
// A real cloud is set up as one, an existing installation never becomes one. The
// throwaway database skips that guard. A connection is bound to its mode.
export async function inCloud(t: TestSystem) {
  await t.admin.query('ALTER TABLE app.installation DISABLE TRIGGER service_mode_fixed')
  await t.admin.query(`UPDATE app.installation SET service_mode='cloud'`)
  await t.admin.query('ALTER TABLE app.installation ENABLE TRIGGER service_mode_fixed')
  const connect = (role: 'app' | 'worker') =>
    openDatabase({
      url: t.urls[role],
      role,
      epoch: t.epoch,
      policy,
      serviceMode: 'cloud',
      onError: () => {},
    })
  const app = await connect('app')
  return {
    system: { ...t, app, worker: () => connect('worker') },
    [Symbol.asyncDispose]: () => app.close(),
  }
}
