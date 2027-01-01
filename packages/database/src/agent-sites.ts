import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { AddressTiming, TrackingDefaults, Preferences } from '@crawlfoundry/contracts/settings'
import { Feature, OverviewArea } from '@crawlfoundry/contracts/modules'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Websites and the own client of a connection (sites_opening.sql).
async function read<S extends z.ZodType>(tx: Tx, schema: S, query: SQL) {
  return schema.parse((await tx.execute(sql`SELECT ${query} AS value`)).rows[0]?.value)
}
export const Card = z.strictObject({
  revision: Preferences.shape.revision,
  tracking: TrackingDefaults,
  modules: z.array(Feature),
  addressTiming: AddressTiming.nullable(),
  sources: z.array(z.string()),
  project: z.string().nullable(),
  hidden: z.array(OverviewArea),
})
export const card = (tx: Tx, s: Scope) => read(tx, Card, sql`app.site_card(${s.site})`)

const Added = z.union([
  z.strictObject({ error: z.literal('limit_reached') }),
  z.strictObject({
    error: z.literal('conflict'),
    reason: z.enum(['domain_unavailable', 'site_price']),
  }),
  z.strictObject({ id: z.uuid(), domain: z.string(), connected: z.boolean() }),
])
export const add = (tx: Tx, domain: string) => read(tx, Added, sql`app.connection_add_site(${domain})`)
export const renameCustomer = (tx: Tx, id: string | null, name: string) =>
  read(tx, z.uuid().nullable(), sql`app.connection_rename_customer(${id}::uuid,${name})`)

export const Changed = z.strictObject({
  id: z.uuid(),
  domain: z.string(),
  name: z.string().nullable(),
  hidden: z.array(OverviewArea),
})
export type SiteChange = { name?: string | null | undefined; hidden?: OverviewArea[] | undefined }
export const change = (tx: Tx, s: Scope, cmd: SiteChange) =>
  read(tx, Changed, sql`app.connection_change_site(${s.site},${JSON.stringify(cmd)}::jsonb)`)
