import { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { LocalSetting, type LocalChange } from '@crawlfoundry/contracts/chat'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  AiProviderKind,
  ModelName,
  ProviderModelProblem,
  ProviderKind,
  ProviderSetupReason,
  GoogleReason,
  SignInImpact,
  SignInProvider,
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
  impact?: SignInImpact
  fileClient?: string
}
export const MeasurementTariff = z.strictObject({
  price: AgentModelPrice,
  endpoint: z.string().regex(/^[a-z0-9_-]+(?:\/[a-z0-9._-]+)*$/),
  // The database refuses NUL and halves of a character.
  host: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u),
  context: z.int().positive().max(100_000_000),
  retention: z.enum(['none', 'safety', 'unknown']).optional(),
  worstInput: DecimalAmount,
  worstOutput: DecimalAmount,
  reasoningUsd: DecimalAmount.optional(),
  searchUsd: DecimalAmount,
  fetchedAt: z.int().positive(),
})
export type MeasurementTariff = z.infer<typeof MeasurementTariff>
const AnswerPrices = z.strictObject({
  typical: DecimalAmount,
  search: DecimalAmount,
  plain: DecimalAmount.nullable(),
})
const ListedModel = z.strictObject({
  unpriced: z.boolean().optional(),
  prices: AnswerPrices.optional(),
  fallback: AnswerPrices.optional(),
  name: z.string().min(1).max(120).optional(),
  maker: z.string().min(1).max(64).optional(),
  tariff: MeasurementTariff.optional(),
  model: ModelName,
  createdAt: z.int().positive().nullable(),
  since: z.int().positive().optional(),
  known: z.strictObject({ release: ModelName, retention: z.string().optional() }).optional(),
  misses: z.int().min(1).max(2).optional(),
})
const Listing = z.strictObject({
  models: z.array(ListedModel).max(128),
  fetchedAt: z.int().positive().nullable(),
  nextAt: z.int().positive(),
  problem: ProviderModelProblem.nullable(),
})
const Evidence = z.strictObject({
  result: z.union([z.literal('funded'), ProviderSetupReason]).nullable(),
  list: Listing.nullable(),
})
export type Evidence = z.infer<typeof Evidence>
export function setupData(db: Database, actor: Principal) {
  return db.read(actor, async (tx) => {
    const row = (
      await tx.execute(sql`SELECT app.provider_settings() AS settings,
      app.provider_checks() AS checks`)
    ).rows[0]
    const { items } = z.strictObject({ items: ProviderSettings.shape.items }).parse(row?.settings)
    return { items, checks: z.partialRecord(ProviderKind, Evidence).parse(row?.checks) }
  })
}
export function githubInstallation(db: Database, actor: Principal) {
  return db.read(actor, async (tx) => {
    const row = (
      await tx.execute(sql`SELECT app.github_setup() AS value,app.github_hook_setting() AS version`)
    ).rows[0]
    return {
      installed: z.strictObject({ at: z.int().positive().nullable() }).nullable().parse(row?.value),
      version: z.int().nonnegative().parse(row?.version),
    }
  })
}
export function setGithubHook(db: Database, actor: Principal, version: number, sealed: string | null) {
  return db.write(actor, async (tx) => {
    const row = (await tx.execute(sql`SELECT app.set_github_hook(${version},${sealed}) AS saved`))
      .rows[0]
    return row?.saved === true
  })
}
export function githubHookKey(db: Database) {
  return db.entry(async (tx) => {
    const row = (await tx.execute(sql`SELECT app.github_hook_key() AS value`)).rows[0]
    return z.strictObject({ grant: z.uuid(), sealed: z.string() }).nullable().parse(row?.value)
  })
}
export function revokeGithub(
  db: Database,
  grant: string,
  installation: number,
  delivery: string,
  hash: string,
  repositories: number[] | null,
  reported: number | null,
) {
  return db.entry(async (tx) => {
    const projects = repositories ? JSON.stringify(repositories) : null
    await tx.execute(sql`SELECT app.revoke_github(${grant}::uuid,${installation}::bigint,${delivery}::uuid,${hash},
      CASE WHEN ${projects}::jsonb IS NOT NULL THEN ARRAY(SELECT jsonb_array_elements_text(${projects}::jsonb)::bigint) END,
      ${reported}::bigint)`)
  })
}
export type ModelFetch =
  | { models: Omit<z.infer<typeof ListedModel>, 'misses'>[]; problem: null }
  | { models: null; problem: z.infer<typeof ProviderModelProblem> }
export function models(db: Database, actor: Principal, kind: AiProviderKind) {
  return db.read(actor, async (tx) => {
    const { items } = await view(tx)
    const current = items.find((item) => item.kind === kind)
    const routed = kind === 'perplexity' ? items.find((item) => item.kind === 'openrouter') : undefined
    const listing = async (provider: AiProviderKind) => {
      const result = await tx.execute(sql`SELECT app.provider_models(${provider}) AS value`)
      return Listing.nullable().parse(result.rows[0]?.value)
    }
    const list = await listing(kind)
    const routes = routed && (await listing('openrouter'))
    return { current, routed, list, routes }
  })
}
type Access = Pick<RuntimeRow, 'grantId' | 'version'>
const Outdated = z.strictObject({
  kind: AiProviderKind.exclude(['perplexity']),
  model: ModelName,
  grant: z.uuid(),
  version: z.int().positive(),
  fetched: z.int().positive(),
})
export async function staleMeasurements(tx: Tx, schedule: string, slot: number) {
  const result = await tx.execute(sql`SELECT jobs.stale_measurements(${schedule},${slot}) AS items`)
  return z.array(Outdated).max(10).parse(result.rows[0]?.items)
}
export async function renewMeasurement(
  tx: Tx,
  schedule: string,
  slot: number,
  prior: z.infer<typeof Outdated>,
  item: z.infer<typeof ListedModel>,
) {
  await tx.execute(sql`SELECT jobs.renew_measurement(${schedule},${slot},
    ${JSON.stringify(prior)}::jsonb,${JSON.stringify(item)}::jsonb)`)
}

export function claimModels(
  db: Database,
  actor: Principal | undefined,
  kind: AiProviderKind,
  access: Access,
) {
  const run = async (tx: Tx) => {
    const result = await tx.execute(sql`SELECT app.claim_provider_models(${kind},${access.grantId},
      ${access.version},${!!actor})::text AS value`)
    return z.coerce.number().int().positive().nullable().parse(result.rows[0]?.value)
  }
  return actor ? db.write(actor, run) : db.entry(run)
}
async function putModels(
  tx: Tx,
  kind: AiProviderKind,
  version: number,
  result?: ModelFetch,
  grant?: string,
  attempt?: number,
) {
  const saved =
    await tx.execute(sql`SELECT app.store_provider_models(${kind},${version},${grant ?? null},
    ${attempt ?? null},${result?.models ? JSON.stringify(result.models) : null}::jsonb,${result?.problem ?? null}) AS ok`)
  return saved.rows[0]?.ok === true
}
export function finishModels(
  db: Database,
  actor: Principal | undefined,
  kind: AiProviderKind,
  access: Access,
  attempt: number,
  result: ModelFetch,
) {
  const run = (tx: Tx) => putModels(tx, kind, access.version, result, access.grantId, attempt)
  return actor ? db.write(actor, run) : db.entry(run)
}

// check: what the provider said about a new key. Without it the last answer still counts.
export type Verified = {
  check?: { outcome: ProviderTestOutcome; result: Evidence['result'] }
  list?: ModelFetch
}
export function save(db: Database, actor: Principal, s: Stored, { check, list }: Verified = {}) {
  return db.write(actor, async (tx) => {
    if (s.kind === 'google' || s.kind === 'bing') {
      const issue = await changeSignIn(
        tx,
        s.kind,
        s.version,
        s.settings,
        s.sealed,
        s.fileClient,
        s.impact,
      )
      return { issue, settings: await view(tx) }
    }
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
    if (issue === 'ok') {
      const version = s.version + 1
      if (check) await record(tx, s.kind, version, check.outcome, check.result)
      const ai = AiProviderKind.safeParse(s.kind)
      if (ai.success) await putModels(tx, ai.data, version, list)
    }
    return { issue, settings: await view(tx) }
  })
}
export function remove(
  db: Database,
  actor: Principal,
  kind: ProviderKind,
  version: number,
  fileClient?: string,
  impact?: SignInImpact,
) {
  return db.write(actor, async (tx) => {
    if (kind === 'google' || kind === 'bing') {
      const issue = await changeSignIn(tx, kind, version, null, null, fileClient, impact)
      return { issue, settings: await view(tx) }
    }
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
// The grant names the checked key. Without it the key was saved in this transaction.
async function record(
  tx: Tx,
  kind: ProviderKind,
  version: number,
  outcome: ProviderTestOutcome,
  result: Evidence['result'],
  grant?: string,
) {
  const r = await tx.execute(sql`SELECT app.record_provider_check(${kind},${grant ?? null},${version},
    ${ProviderTestOutcome.parse(outcome)},${result}) AS ok`)
  return r.rows[0]?.ok === true
}
export function recordTest(
  db: Database,
  actor: Principal,
  kind: ProviderKind,
  version: number,
  outcome: ProviderTestOutcome,
  result: Evidence['result'] = null,
  grant?: string,
) {
  return db.write(actor, async (tx) => ({
    recorded: await record(tx, kind, version, outcome, result, grant),
    settings: await view(tx),
  }))
}

export const RuntimeRow = z.strictObject({
  kind: ProviderKind,
  checkAi: z.boolean().optional(),
  checkApps: z.boolean().optional(),
  tariffAt: z.int().positive().optional(),
  tariffs: z.record(ModelName, MeasurementTariff).optional(),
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
            sql`SELECT app.measurement_runtime() || app.ranking_runtime() AS rows,coalesce(jsonb_path_query_array(app.provider_former(),'$'),'[]') AS resting`,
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
      .map((row) => ({
        site: row.workspace_id,
        org: row.organization_id,
        customer: row.customer_id,
      })),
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
export function priced(db: Database, binding: PriceBinding) {
  return db.entry(
    async (tx) =>
      (await tx.execute(sql`SELECT app.measurement_current(${JSON.stringify(binding)}::jsonb) AS ok`))
        .rows[0]?.ok === true,
  )
}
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
  return system(db, async (tx) => {
    // Take the account lock before the settings row, as settings writers do.
    // Once it holds the row, the reservation can only try the lock or refuse a parallel line.
    if (kind === 'dataforseo')
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'))`)
    const result = await tx.execute(
      sql`SELECT app.reserve_provider_usage(${kind},${z.uuid().parse(ref)},${maximumCents},${JSON.stringify(binding ?? null)}::jsonb) AS value`,
    )
    return z.enum(['ok', 'limit', 'not_configured', 'conflict']).parse(result.rows[0]?.value)
  })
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

async function changeSignIn(
  tx: Tx,
  kind: SignInProvider,
  version: number,
  settings: Stored['settings'] | null,
  sealed: string | null,
  fileClient?: string,
  impact?: SignInImpact,
) {
  const r =
    await tx.execute(sql`SELECT app.change_oauth(${kind},${version},${settings ? JSON.stringify(settings) : null}::jsonb,
  ${sealed},${fileClient ?? null},${impact ? JSON.stringify(impact) : null}::jsonb) AS value`)
  return z.enum(['ok', 'conflict', 'secret_required', 'not_configured']).parse(r.rows[0]?.value)
}

export type SignInRevision = {
  kind: SignInProvider
  stamp: string
  grantId: string | null
  version: number | null
}
const observations = z.record(
  z.string(),
  z.strictObject({ checkedAt: z.int().positive(), reason: GoogleReason.nullable() }),
)
const LegacyAccount = z.strictObject({
  account: z.uuid(),
  org: z.uuid(),
  provider: z.enum(['gsc', 'ga4', 'bing']),
  sealed: z.string(),
})
export type LegacyAccount = z.infer<typeof LegacyAccount>

export function bindLegacy(
  db: Database,
  actor: Principal,
  kind: SignInProvider,
  identify: (row: LegacyAccount) => string | null,
) {
  return db.write(actor, async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT account,org,provider,sealed FROM app.oauth_legacy(${kind})`,
    )
    if (!rows.length) return
    const bindings = z
      .array(LegacyAccount)
      .max(100)
      .parse(rows)
      .map((row) => ({
        account: row.account,
        sealed: row.sealed,
        client: identify(row),
      }))
    await tx.execute(sql`SELECT app.oauth_bind_legacy(${kind},${JSON.stringify(bindings)}::jsonb)`)
  })
}

export function signInStatuses(
  db: Database,
  actor: Principal,
  requests: { kind: SignInProvider; stamp: string; target: string | null }[],
) {
  return db.read(actor, async (tx) => {
    const result = await tx.execute(sql`SELECT kind,app.oauth_checks(kind,stamp) AS checks,
      app.oauth_impact(kind,target) AS impact
      FROM jsonb_to_recordset(${JSON.stringify(requests)}::jsonb) AS r(kind text,stamp text,target text)`)
    return z
      .array(
        z.strictObject({
          kind: SignInProvider,
          checks: observations,
          impact: SignInImpact,
        }),
      )
      .parse(result.rows)
  })
}

export async function observeSignIn(
  tx: Tx,
  revision: SignInRevision,
  part: string,
  reason: GoogleReason | null,
  request?: string,
) {
  const { kind, stamp, grantId, version } = revision
  const result = await tx.execute(
    sql`SELECT app.observe_oauth(${kind},${part},${stamp},${grantId},${version},${reason},${request ?? null}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function bindClient(
  tx: Tx,
  account: string,
  provider: string,
  sealed: string,
  clientId: string,
) {
  await tx.execute(sql`SELECT app.oauth_account(${account},${provider},${sealed},${clientId})`)
}

export function localChat(db: Database, actor: Principal, change?: LocalChange, tokens?: number) {
  return change
    ? db.write(actor, async (tx) => {
        const endpoint = change.endpoint && { endpoint: change.endpoint, contextTokens: tokens }
        const result = await tx.execute(sql`SELECT app.set_local_chat(${change.version},
      ${endpoint && JSON.stringify(endpoint)}::jsonb) AS value`)
        return LocalSetting.nullable().parse(result.rows[0]?.value)
      })
    : db.read(actor, async (tx) => {
        const result = await tx.execute(sql`SELECT app.local_chat() AS value`)
        return LocalSetting.parse(result.rows[0]?.value)
      })
}
