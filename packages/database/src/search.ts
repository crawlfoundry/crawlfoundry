import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { RuleLocale, ruleText } from '@crawlfoundry/contracts/audit-export'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { SearchHit, searchPageSize, SearchTarget, type SearchKind } from '@crawlfoundry/contracts/search'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { newest } from './keyword-library.ts'
import { searchPosition } from './search-position.ts'

type Selection = string | string[]
const titles = JSON.stringify(
  Object.fromEntries(
    RuleLocale.options.map((locale) => [
      locale,
      Object.fromEntries(Rule.options.map((rule) => [rule, ruleText(rule, locale).title])),
    ]),
  ),
)

const ranked = (id: SQL, name: SQL, text: string) =>
  sql`app.search_start(${name},${text}) DESC,length(${name}),
    lower(${name} COLLATE pg_catalog.pg_unicode_fast),${id}`
function choose(id: SQL, name: SQL, by: Selection) {
  if (typeof by !== 'string') return sql`${id}=ANY(${sql.param(by)}::uuid[]) LIMIT 20`
  return sql`${searchPosition(name, by)}>0 ORDER BY ${ranked(id, name, by)} LIMIT 4`
}

function statement(s: Scope, kind: SearchKind, by: Selection, page?: number) {
  const total = page === undefined ? sql`` : sql`,total`
  const number = sql`${page ?? null}::integer`
  const args = sql`${s.site},${typeof by === 'string' ? by : null}::text,
    ${sql.param(typeof by === 'string' ? null : by)}::uuid[]`
  switch (kind) {
    case 'keyword':
      // Resolve both stored and compacted readings only for the chosen words.
      return sql`WITH chosen AS MATERIALIZED (
        SELECT id,phrase FROM data.keyword WHERE workspace_id=${s.site}
        AND ${choose(sql`id`, sql`phrase`, by)})
        SELECT 'keyword' AS kind,k.id,k.phrase AS name,
          (SELECT position FROM (
            (SELECT observed_at,source,position FROM data.keyword_reading
             WHERE workspace_id=${s.site} AND keyword_id=k.id AND kind='serp'
             ORDER BY ${newest} LIMIT 1)
            UNION ALL
            SELECT observed_at,source,position FROM data.keyword_positions(
              ${s.site},ARRAY[k.id],NULL::bigint,NULL::integer,1)
          ) r ORDER BY ${newest} LIMIT 1) AS position FROM chosen k`
    case 'page':
      return sql`SELECT 'page' AS kind,id,name,title${total} FROM data.search_pages(${args},${number})`
    case 'task':
      return sql`SELECT 'task' AS kind,id,number,name,state${total} FROM data.search_tasks(${args},${titles}::jsonb,${number})`
    case 'report':
      if (typeof by === 'string' && s.binding.startsWith('grant:'))
        return sql`SELECT 'report' AS kind,id,name,state${total} FROM data.search_report_titles(${s.site},${by},${number})`
      return sql`SELECT 'report' AS kind,id,title AS name,
        CASE WHEN body->>'draft'='true' THEN 'draft' ELSE 'ready' END AS state
        FROM data.document WHERE workspace_id=${s.site} AND kind='report'
        AND ${choose(sql`id`, sql`title`, by)}`
  }
}

// Each moduleQuery owns a separate read transaction. A timeout rolls back only
// this group and SET LOCAL cannot change the next request on this connection.
const hurry = (tx: Tx) => tx.execute(sql`SET LOCAL statement_timeout = '400ms'`)
export async function hits(tx: Tx, s: Scope, kind: SearchKind, by: Selection) {
  await hurry(tx)
  const result = await tx.execute(statement(s, kind, by))
  return z
    .array(SearchHit)
    .max(typeof by === 'string' ? 4 : 20)
    .parse(result.rows)
}

// Connections may search by text, never reopen a person's targets by ID.
export const HitPage = z.strictObject({ total: z.int(), items: z.array(SearchHit).max(searchPageSize) })
export async function programPage(
  tx: Tx,
  s: Scope,
  kind: Exclude<SearchKind, 'keyword'>,
  text: string,
  page: number,
) {
  await hurry(tx)
  const read = (n: number) => tx.execute(statement(s, kind, text, n))
  const { rows } = await read(page)
  // An empty page beyond the end has no row carrying the count.
  const first = rows[0] ?? (page > 1 ? (await read(1)).rows[0] : undefined)
  const total = first?.total ?? 0
  const items = rows.map(({ total: counted, ...hit }) => {
    if (counted !== total) throw new Error('Inconsistent search total')
    return hit
  })
  return HitPage.parse({ total, items })
}

// How many rows match and which ones stand on one page, in the order of the first hits.
export const Matches = z.strictObject({ total: z.int(), ids: z.array(z.uuid()) })
export async function matches(
  tx: Tx,
  s: Scope,
  kind: 'keyword' | 'report',
  { text, limit, offset }: { text: string; limit: number; offset: number },
) {
  await hurry(tx)
  const rows =
    kind === 'keyword'
      ? sql`SELECT id,phrase AS name FROM data.keyword WHERE workspace_id=${s.site}`
      : sql`SELECT id,title AS name FROM data.document WHERE workspace_id=${s.site} AND kind='report'`
  const result = await tx.execute(sql`WITH found AS MATERIALIZED (
      SELECT id,name FROM (${rows}) r WHERE ${searchPosition(sql`name`, text)}>0)
    SELECT (SELECT count(*)::int FROM found) AS total,
      ARRAY(SELECT id FROM found ORDER BY ${ranked(sql`id`, sql`name`, text)}
        LIMIT ${limit} OFFSET ${offset}) AS ids`)
  return Matches.parse(result.rows[0])
}

export const RecentKeys = z.array(SearchTarget.extend({ openedAt: z.coerce.number().int() })).max(20)
export async function recent(tx: Tx, s: Scope) {
  const data = await tx.execute(sql`SELECT kind,target AS id,opened_at AS "openedAt"
    FROM app.recent_search WHERE organization_id=${s.org} AND workspace_id=${s.site}
    AND user_id=${s.actor} ORDER BY opened_at DESC LIMIT 20`)
  return RecentKeys.parse(data.rows)
}

export async function extract(tx: Tx, s: Scope) {
  const data = await tx.execute(sql`SELECT kind,target AS id,opened_at AS "openedAt"
    FROM app.personal_recent_search(${s.site})
    WHERE organization_id=${s.org} AND workspace_id=${s.site} AND user_id=${s.actor}
    ORDER BY opened_at DESC`)
  return { workspaceId: s.site, organizationId: s.org, items: RecentKeys.parse(data.rows) }
}

export async function change(tx: Tx, s: Scope, open: boolean, target?: SearchTarget) {
  const result = await tx.execute(sql`SELECT app.change_recent_search(
    ${s.site},${open},${target?.kind ?? null},${target?.id ?? null}::uuid) AS ok`)
  return result.rows[0]?.ok === true
}
