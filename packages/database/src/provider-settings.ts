import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  ProviderKind,
  ProviderSettings,
  ProviderTestOutcome,
  type ProviderSettingsInput,
} from '@crawlfoundry/contracts/provider-settings'
import { StorageError, type Database, type Principal, type Tx } from './connection.ts'

// The application and the supplier worker both run these without a user.
async function system<T>(db: Database, run: (tx: Tx) => Promise<T>) {
  try {
    return await db.entry(run)
  } catch (error) {
    if (error instanceof StorageError && error.code === 'forbidden') return db.process(run)
    throw error
  }
}

// Operator-facing reads return no secret. Only app.provider_runtime() returns
// the sealed values, and only to the processes that hold the provider key.
async function view(tx: Parameters<Parameters<Database['read']>[1]>[0]) {
  const value = (await tx.execute(sql`SELECT app.provider_settings() AS value`)).rows[0]?.value
  return z.strictObject({ items: ProviderSettings.shape.items }).parse(value)
}
export function settings(db: Database, actor: Principal) {
  return db.read(actor, view)
}
export type Stored = Pick<ProviderSettingsInput, 'kind' | 'version' | 'settings'> & {
  sealed: string | null
  hint: string | null
}
export function save(db: Database, actor: Principal, s: Stored) {
  return db.write(actor, async (tx) => {
    const r = await tx.execute(sql`SELECT app.save_provider_setting(${s.kind},${s.version},
      ${JSON.stringify(s.settings)}::jsonb,${s.sealed},${s.hint}) AS value`)
    const issue = z.enum(['ok', 'conflict', 'secret_required']).parse(r.rows[0]?.value)
    return { issue, settings: await view(tx) }
  })
}
export function remove(db: Database, actor: Principal, kind: ProviderKind, version: number) {
  return db.write(actor, async (tx) => {
    const r = await tx.execute(sql`SELECT app.remove_provider_setting(${kind},${version}) AS value`)
    const issue = z.enum(['ok', 'conflict', 'not_configured']).parse(r.rows[0]?.value)
    return { issue, settings: await view(tx) }
  })
}
export function recordTest(
  db: Database,
  actor: Principal,
  kind: ProviderKind,
  version: number,
  outcome: ProviderTestOutcome,
) {
  return db.write(actor, async (tx) => {
    const r = await tx.execute(
      sql`SELECT app.record_provider_test(${kind},${version},${ProviderTestOutcome.parse(outcome)}) AS ok`,
    )
    return { recorded: r.rows[0]?.ok === true, settings: await view(tx) }
  })
}

export const RuntimeRow = z.strictObject({
  kind: ProviderKind,
  version: z.int().positive(),
  settings: z.record(z.string(), z.unknown()),
  sealed: z.string().nullable(),
  grantId: z.uuid(),
  priceVersion: z.int().positive().nullable(),
  validUntil: z.int().positive().nullable(),
})
export type RuntimeRow = z.infer<typeof RuntimeRow>
const runtimeRows = z.array(RuntimeRow)
export function runtime(db: Database) {
  return system(db, async (tx) =>
    runtimeRows.parse((await tx.execute(sql`SELECT app.provider_runtime() AS value`)).rows[0]?.value),
  )
}
export const ScopeRow = z.strictObject({
  workspace_id: z.uuid(),
  organization_id: z.uuid(),
  customer_id: z.uuid(),
})
export function scopes(db: Database) {
  return system(db, async (tx) =>
    z
      .array(ScopeRow)
      .parse(
        (
          await tx.execute(
            sql`SELECT workspace_id,organization_id,customer_id FROM app.provider_scopes()`,
          )
        ).rows,
      )
      .map((row) => ({ site: row.workspace_id, org: row.organization_id, customer: row.customer_id })),
  )
}
export function reserve(db: Database, kind: string, ref: string, maximumCents: number) {
  return system(db, async (tx) =>
    z
      .enum(['ok', 'limit', 'not_configured', 'conflict'])
      .parse(
        (
          await tx.execute(
            sql`SELECT app.reserve_provider_usage(${kind},${z.uuid().parse(ref)},${maximumCents}) AS value`,
          )
        ).rows[0]?.value,
      ),
  )
}
export function settle(db: Database, ref: string, costCents: number) {
  return system(
    db,
    async (tx) =>
      (
        await tx.execute(
          sql`SELECT app.settle_provider_usage(${z.uuid().parse(ref)},${costCents}) AS ok`,
        )
      ).rows[0]?.ok === true,
  )
}
