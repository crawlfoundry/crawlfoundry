import { sql } from 'drizzle-orm'
import {
  Feature,
  Modules,
  OverviewAreas,
  type ArrangeOverview,
  type Toggle,
} from '@crawlfoundry/contracts/modules'
import type { Scope } from './access.ts'
import { StorageError, type Tx } from './connection.ts'

export async function selection(tx: Tx, s: Scope) {
  const data = await tx.execute(sql`SELECT app.module_settings(${s.site}) AS value`)
  const value = data.rows[0]?.value
  if (!value) throw new StorageError('forbidden')
  return { ...Modules.parse(value), available: Feature.options }
}
export async function change(tx: Tx, s: Scope, input: Toggle) {
  const changed = await tx.execute(
    sql`SELECT app.toggle_module(${s.site},${input.feature},${input.level === 'installation'},${input.enabled},${input.version}) AS saved`,
  )
  if (changed.rows[0]?.saved !== true) return undefined
  return selection(tx, s)
}
export async function arrange(tx: Tx, s: Scope, { hide, show }: ArrangeOverview) {
  const areas = (list: string[]) => sql`${sql.param(list)}::text[]`
  const result = await tx.execute(
    sql`SELECT app.arrange_overview(${s.site},${areas(hide)},${areas(show)}) AS hidden`,
  )
  return OverviewAreas.parse(result.rows[0]?.hidden)
}
export async function ensure(tx: Tx, s: Scope, feature: Feature) {
  const result = await tx.execute(sql`SELECT app.module_site(${feature},false) AS site`)
  if (result.rows[0]?.site !== s.site) throw new StorageError('forbidden')
}
// Before lock, in a command that may buy or settle for this person.
export async function lockBuyer(tx: Tx, s: Scope) {
  await tx.execute(sql`SELECT billing.lock_buyer(${s.site})`)
}
export async function lock(tx: Tx, s: Scope, feature: Feature) {
  await tx.execute(sql`SELECT app.lock_module(${s.site},${feature})`)
}
