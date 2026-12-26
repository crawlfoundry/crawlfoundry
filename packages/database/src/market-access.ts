import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { StorageError, type Tx } from './connection.ts'
import type { Scope } from './access.ts'

// What people and connections may know about a website alike. Its settings stay with people
// (settings.preferences).
const Place = Preferences.pick({ market: true, language: true })
export async function siteMarket(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT market,language FROM app.site_market(${s.site})`)
  if (!rows[0]) throw new StorageError('forbidden')
  return Place.parse(rows[0])
}
// Whether the caller may take saved lists and imports of this website away.
export async function manages(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT data.market_manager(${s.site}) AS value`)
  return rows[0]?.value === true
}
// Bought parts of these domains that exist and may not leave for a program. Empty for people.
export async function withheld(tx: Tx, s: Scope, domains: readonly string[] | null) {
  const targets =
    domains &&
    sql`ARRAY[${sql.join(
      domains.map((domain) => sql`${domain}`),
      sql`,`,
    )}]::text[]`
  const { rows } = await tx.execute(
    sql`SELECT domain,module FROM data.market_withheld(${s.site},${targets ?? sql`NULL::text[]`})`,
  )
  return z.array(z.strictObject({ domain: z.string(), module: z.string() })).parse(rows)
}
// What the balance still pays for. Null for whoever does not see it.
export async function balance(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(
    sql`SELECT (billing.available(${s.org})->>'availableCents')::bigint AS cents`,
  )
  return z.coerce
    .number()
    .int()
    .nullable()
    .parse(rows[0]?.cents ?? null)
}
