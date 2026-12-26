import { sql } from 'drizzle-orm'

// Whose thing it is: a website or an organization, never both. SQL takes the two as (website,organization).
export type Owner = { site: string } | { org: string }
export const ownerArguments = (o: Owner) =>
  'site' in o ? sql`${o.site}::uuid,NULL::uuid` : sql`NULL::uuid,${o.org}::uuid`
