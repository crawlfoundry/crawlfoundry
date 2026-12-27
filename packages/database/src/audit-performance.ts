import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AuditId, OperationId, UrlId } from '@crawlfoundry/contracts/access'
import {
  DesktopLabState,
  LabPages,
  LabResult,
  LabState,
  type PageResources,
} from '@crawlfoundry/contracts/audit-performance'
import type { Database, Tx } from './connection.ts'
import type { Scope } from './access.ts'

// See audit_performance.sql. Reads run as the bound session, writes as the
// worker that published the run. Every function checks scope again in SQL.
const Count = z.int().min(0).max(32767)
const Lab = z
  .tuple([
    z.enum(['measured', 'failed']),
    z.int().nullable(),
    z.int().nullable(),
    z.number().nullable(),
    z.int().nullable(),
    z.int().nullable(),
    z.int().nullable(),
  ])
  // Transferred bytes by type since audit_live_template.sql, null otherwise.
  .rest(z.unknown())
  .nullable()
const Row = z.tuple([
  z.uuid(),
  z.string(),
  z.int(),
  z.int().nullable(),
  z.int().nullable(),
  z.array(Count).length(11).nullable(),
  Lab,
  // The desktop profile since audit_devices.sql (rule set 13), null when not measured.
  Lab.optional(),
])
const Rows = z.strictObject({
  run: z
    .strictObject({
      state: LabState,
      pages: LabPages,
      browser: z.string().nullable(),
      desktop: DesktopLabState.optional(),
    })
    .nullable(),
  setting: LabPages.nullable(),
  rows: z.array(Row),
})
export type PerformanceRows = z.infer<typeof Rows>

export async function rows(tx: Tx, s: Scope, auditId: AuditId) {
  const result = await tx.execute(sql`SELECT data.performance_rows(${s.site},${auditId}) AS value`)
  const value = result.rows[0]?.value
  return value == null ? undefined : Rows.parse(value)
}

// Batch the same scoped readers as the individual page.
export async function sample(tx: Tx, s: Scope, auditId: AuditId, ids: UrlId[], desktop: boolean) {
  if (!ids.length) return []
  const read = desktop ? sql`data.performance_lab_desktop` : sql`data.performance_lab`
  const result =
    await tx.execute(sql`SELECT x.value AS "urlId", ${read}(${s.site},${auditId},x.value::uuid) AS detail
    FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) AS x(value)`)
  return result.rows
}

export async function lab(tx: Tx, s: Scope, auditId: AuditId, urlId: UrlId) {
  const result = await tx.execute(
    sql`SELECT data.performance_lab(${s.site},${auditId},${urlId}) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? null : LabResult.parse(value)
}

// The desktop view of one run (audit_devices.sql). Parsed by the core reader.
export async function devices(tx: Tx, s: Scope, auditId: AuditId): Promise<unknown> {
  const result = await tx.execute(sql`SELECT data.audit_devices(${s.site},${auditId}) AS value`)
  return result.rows[0]?.value ?? undefined
}

// The desktop lab result of one page (audit_devices.sql), or null.
export async function labDesktop(tx: Tx, s: Scope, auditId: AuditId, urlId: UrlId) {
  const result = await tx.execute(
    sql`SELECT data.performance_lab_desktop(${s.site},${auditId},${urlId}) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? null : LabResult.parse(value)
}

export async function labPages(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.lab_pages(${s.site}) AS value`)
  return LabPages.parse(result.rows[0]?.value)
}

export async function setLabPages(tx: Tx, s: Scope, pages: number) {
  const result = await tx.execute(
    sql`SELECT app.set_lab_pages(${s.site},${LabPages.parse(pages)}) AS value`,
  )
  return LabPages.parse(result.rows[0]?.value)
}

// Counts in the order of the table columns.
const columns = [
  'scripts',
  'inlineScripts',
  'stylesheets',
  'inlineStyles',
  'images',
  'fonts',
  'iframes',
  'thirdParty',
  'blockingScripts',
  'blockingStyles',
  'preloads',
] as const satisfies readonly (keyof PageResources)[]
export function counts(resources: PageResources) {
  return columns.map((key) => Math.min(32767, resources[key]))
}
export function resources(values: readonly number[]): PageResources {
  return Object.fromEntries(columns.map((key, i) => [key, values[i] ?? 0])) as PageResources
}

const Stored = z.union([
  z.null(),
  z.strictObject({ stored: z.literal(false) }),
  z.strictObject({ stored: z.literal(true), pages: LabPages }),
])
// undefined: the effect belongs to another operation.
export async function store(
  db: Database,
  operationId: OperationId,
  effectId: string,
  doc: { lab: boolean; pages: [string, ...number[]][] },
) {
  if (!z.uuid().safeParse(effectId).success) return undefined
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.store_audit_performance(${operationId},${effectId},${JSON.stringify(doc)}::jsonb) AS value`,
    )
    return Stored.parse(result.rows[0]?.value ?? null) ?? undefined
  })
}

export async function storeLab(
  db: Database,
  operationId: OperationId,
  effectId: string,
  doc: {
    state: Exclude<LabState, 'pending' | 'queued' | 'running' | 'disabled'>
    browser: string | null
    pages: [string, LabResult][]
  },
) {
  if (!z.uuid().safeParse(effectId).success) return false
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.store_audit_lab(${operationId},${effectId},${JSON.stringify(doc)}::jsonb) AS value`,
    )
    return result.rows[0]?.value === true
  })
}

// Starts a queued lab run. Returns the sample paths that reused a measurement of
// the same website younger than 24 hours, or null when the run was superseded,
// interrupted or already started (crawl_leniency.sql).
export async function startLab(
  db: Database,
  operationId: OperationId,
  effectId: string,
  paths: string[],
) {
  if (!z.uuid().safeParse(effectId).success) return null
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.start_audit_lab(${operationId},${effectId},${JSON.stringify(paths)}::jsonb) AS value`,
    )
    return z
      .array(z.string())
      .nullable()
      .parse(result.rows[0]?.value ?? null)
  })
}

// Stores one page result of a running lab at once, so progress is live.
export async function storeLabPage(
  db: Database,
  operationId: OperationId,
  effectId: string,
  path: string,
  result: LabResult,
  profile: 'mobile' | 'desktop' = 'mobile',
) {
  if (!z.uuid().safeParse(effectId).success) return false
  const doc = JSON.stringify(LabResult.parse(result))
  return db.process(async (tx) => {
    const stored = await tx.execute(
      profile === 'desktop'
        ? sql`SELECT data.store_audit_lab_desktop(${operationId},${effectId},${path},${doc}::jsonb) AS value`
        : sql`SELECT data.store_audit_lab_page(${operationId},${effectId},${path},${doc}::jsonb) AS value`,
    )
    return stored.rows[0]?.value === true
  })
}

// The state of the desktop pass, stored while the lab still runs (audit_devices.sql).
export async function storeDesktopLab(
  db: Database,
  operationId: OperationId,
  effectId: string,
  state: DesktopLabState,
) {
  if (!z.uuid().safeParse(effectId).success) return false
  return db.process(async (tx) => {
    const stored = await tx.execute(
      sql`SELECT data.store_audit_lab_desktop_state(${operationId},${effectId},${DesktopLabState.parse(state)}) AS value`,
    )
    return stored.rows[0]?.value === true
  })
}

// Ends labs of lost worker processes. Called by every worker's cleanup.
export async function expireLabs(db: Database) {
  await db.process(async (tx) => {
    await tx.execute(sql`SELECT data.expire_audit_lab()`)
  })
}
