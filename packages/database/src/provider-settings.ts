import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  ProviderKind,
  ProviderSettings,
  ProviderTestOutcome,
  type ProviderSettingsInput,
} from '@crawlfoundry/contracts/provider-settings'
import type { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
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
  const row = (
    await tx.execute(sql`SELECT app.provider_settings() AS value,app.program_consent('dataforseo') AS programs,
      app.program_consent('seranking') AS second`)
  ).rows[0]
  const { items } = z.strictObject({ items: ProviderSettings.shape.items }).parse(row?.value)
  const consent = z.boolean().nullable()
  return { items, programs: consent.parse(row?.programs), second: consent.parse(row?.second) }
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
    // Older clients and the installation dialog omit the visibility search
    // policy. Keep it on edits. The write checks the same version under lock.
    let settings = s.settings
    if (s.version > 0 && 'models' in settings && settings.webSearch === undefined) {
      const current = (await view(tx)).items.find(
        (item) => item.kind === s.kind && item.version === s.version,
      )
      const webSearch = current?.settings.webSearch
      if (typeof webSearch === 'boolean') settings = { ...settings, webSearch } as typeof settings
    }
    const r = await tx.execute(sql`SELECT app.save_provider_setting(${s.kind},${s.version},
      ${JSON.stringify(settings)}::jsonb,${s.sealed},${s.hint}) AS value`)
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
// Whether programs may read and buy with one own account, confirmed in the given words.
export function allowPrograms(
  db: Database,
  actor: Principal,
  supplier: DataSupplier,
  allowed: boolean,
  version: number,
  wording: string,
) {
  return db.write(actor, async (tx) => {
    const r = await tx.execute(
      sql`SELECT app.set_program_consent(${supplier},${allowed},${version},${wording}) AS value`,
    )
    const issue = z.enum(['ok', 'conflict', 'not_configured']).parse(r.rows[0]?.value)
    return { issue, settings: await view(tx) }
  })
}
// Whether that is why programs get nothing. Anyone signed in may know it.
export async function programsUnconfirmed(tx: Tx) {
  const r = await tx.execute(sql`SELECT app.program_consent_missing() AS value`)
  return z.boolean().parse(r.rows[0]?.value)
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
  agentReady: z.boolean().optional(),
  version: z.int().positive(),
  settings: z.record(z.string(), z.unknown()),
  sealed: z.string().nullable(),
  grantId: z.uuid(),
  priceVersion: z.int().positive().nullable(),
  validUntil: z.int().positive().nullable(),
})
export type RuntimeRow = z.infer<typeof RuntimeRow>
const runtimeRows = z.array(RuntimeRow)
export const runtime = (db: Database) =>
  system(db, async (tx) =>
    runtimeRows.parse((await tx.execute(sql`SELECT app.provider_runtime() AS value`)).rows[0]?.value),
  )
// `resting` is the account that only finishes what was bought with it. The agent
// login may not read it.
export function accounts(db: Database) {
  return system(db, async (tx) =>
    z
      .object({ rows: runtimeRows, resting: runtimeRows })
      .parse(
        (
          await tx.execute(
            sql`SELECT app.provider_runtime() || app.ranking_runtime() AS rows,coalesce(jsonb_path_query_array(app.provider_former(),'$'),'[]') AS resting`,
          )
        ).rows[0],
      ),
  )
}
// Whether this order, or the open run of this schedule, was bought through Connect.
export function boughtThroughLink(db: Database, id: string) {
  return db.process(
    async (tx) =>
      (await tx.execute(sql`SELECT billing.connect_bought(${id}) AS value`)).rows[0]?.value === true,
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
export function priceBinding(
  profile: Pick<RuntimeRow, 'grantId' | 'version'> &
    Partial<Pick<RuntimeRow, 'priceVersion' | 'validUntil'>>,
) {
  const { grantId, version, priceVersion, validUntil } = profile
  return { grantId, version, priceVersion: priceVersion ?? version, validUntil: validUntil ?? null }
}
type PriceBinding = ReturnType<typeof priceBinding>
export async function available(kind: string, maximumCents: number, binding: PriceBinding, tx: Tx) {
  const result = await tx.execute(
    sql`SELECT app.visibility_capacity(${kind},${maximumCents},${JSON.stringify(binding)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
export function current(
  db: Database,
  kind: string,
  ref: string,
  maximumCents: number,
  binding: PriceBinding,
) {
  return system(db, async (tx) => {
    const result = await tx.execute(
      sql`SELECT app.visibility_current(${kind},${z.uuid().parse(ref)},${maximumCents},${JSON.stringify(binding)}::jsonb) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
export function reserve(
  db: Database,
  kind: string,
  ref: string,
  maximumCents: number,
  binding?: PriceBinding,
) {
  return system(db, async (tx) =>
    z
      .enum(['ok', 'limit', 'not_configured', 'conflict'])
      .parse(
        (
          await tx.execute(
            sql`SELECT app.reserve_provider_usage(${kind},${z.uuid().parse(ref)},${maximumCents},${JSON.stringify(binding ?? null)}::jsonb) AS value`,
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
