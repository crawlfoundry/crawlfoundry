import { sql, type SQLWrapper } from 'drizzle-orm'

export function searchPosition(value: SQLWrapper, term: string | SQLWrapper | null | undefined) {
  return sql`strpos(lower((${value}) COLLATE pg_catalog.pg_unicode_fast),
    lower(${term ?? null}::text COLLATE pg_catalog.pg_unicode_fast))`
}
