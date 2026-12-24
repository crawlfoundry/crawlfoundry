import assert from 'node:assert/strict'
import { Client } from 'pg'
import type { maintain } from '@crawlfoundry/database/operator'
import type { recoveryProofs } from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'

export const email = 'owner@demo.example'
export type Command = Parameters<typeof maintain>[2]

export async function connect(url: string, run: (db: Client) => Promise<void>) {
  const db = new Client({ connectionString: url })
  await db.connect()
  try {
    await run(db)
  } finally {
    await db.end()
  }
}

export async function assertJournalMismatch(
  target: (cmd: Command) => ReturnType<typeof maintain>,
  changed: { email: string } & ReturnType<typeof recoveryProofs>,
) {
  await assert.rejects(target({ action: 'preflight', ...changed }), /journal mismatch/)
  await assert.rejects(
    target({ action: 'replay', ...changed, receipts: [secret()] }),
    /journal mismatch/,
  )
  await assert.rejects(
    target({ action: 'resume', ...changed, hash: secret(), reconciled: true, backupAt: 1 }),
    /journal mismatch/,
  )
}
