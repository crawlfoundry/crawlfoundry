import { randomInt } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { AccountState, PurchasePreference, type AccountChange } from '@crawlfoundry/contracts/account'
import { StorageError, type Database, type Principal, type Tx } from './connection.ts'

export async function read(tx: Tx) {
  const result = await tx.execute(
    sql`SELECT app.personal_account() || jsonb_strip_nulls(jsonb_build_object('appearance',app.personal_appearance(),
      'purchases',app.personal_purchases())) AS value`,
  )
  const value = AccountState.nullable().parse(result.rows[0]?.value)
  if (!value) throw new StorageError('forbidden')
  return value
}

// Serialize preference changes with direct purchases across sessions, even
// before the person's first settings row exists. A workspace does not own it.
async function lockPurchases(tx: Tx, write: boolean) {
  const lock = write ? sql`pg_advisory_xact_lock` : sql`pg_advisory_xact_lock_shared`
  const result = await tx.execute(sql`
    SELECT ${lock}(hashtextextended('cf.purchase-preference:' || actor, 0))
    FROM app.identity() WHERE granted_site IS NULL`)
  if (!result.rows.length) throw new StorageError('forbidden')
}

async function purchases(tx: Tx) {
  // A separate READ COMMITTED statement sees a change committed while waiting.
  const result = await tx.execute(sql`SELECT app.personal_purchases() AS value`)
  const value = PurchasePreference.nullable().parse(result.rows[0]?.value)
  if (!value) throw new StorageError('forbidden')
  return value
}

export async function lockedPurchases(tx: Tx) {
  await lockPurchases(tx, false)
  return purchases(tx)
}

export async function credential(tx: Tx) {
  const result = await tx.execute(sql`SELECT app.personal_password() AS value`)
  const hash = z.string().min(64).max(512).nullable().parse(result.rows[0]?.value)
  if (!hash) throw new StorageError('forbidden')
  return hash
}

// Neither the current nor the proposed plaintext password crosses the database boundary.
type Change =
  | Exclude<AccountChange, { action: 'password' }>
  | { action: 'password'; previousHash: string; replacement: string }

export async function update(db: Database, actor: Principal, change: Change) {
  if (change.action === 'appearance')
    return db.write(actor, async (tx) => {
      const { appearance, expected } = change
      const saved = await tx.execute(
        sql`SELECT app.choose_appearance(${appearance?.locale ?? null},${appearance?.theme ?? null},${expected}) AS status`,
      )
      return z.enum(['saved', 'conflict']).parse(saved.rows[0]?.status) === 'saved' ? read(tx) : null
    })
  if (change.action === 'purchases')
    return db.write(actor, async (tx) => {
      await lockPurchases(tx, true)
      const { expected } = change
      if (expected) {
        const current = await purchases(tx)
        if (current.quiet !== expected.quiet || current.limitCents !== expected.limitCents) return null
      }
      await tx.execute(
        sql`SELECT app.choose_purchases(${change.purchases.quiet},${change.purchases.limitCents})`,
      )
      return read(tx)
    })
  const name = change.action === 'profile' ? change.name : null
  const previous = change.action === 'password' ? change.previousHash : null
  const replacement = change.action === 'password' ? change.replacement : null
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await db.write(actor, async (tx) => {
      const saved = await tx.execute(
        sql`SELECT app.change_account(${change.action},${name},${previous},${replacement}) AS status`,
      )
      const status = z.enum(['busy', 'saved', 'conflict']).parse(saved.rows[0]?.status)
      return status === 'saved' ? read(tx) : status
    })
    if (result !== 'busy') return result === 'conflict' ? null : result
    // Let pending logins finish, and break ties between simultaneous lock upgrades.
    await delay(randomInt(20, 100))
  }
  return null
}
