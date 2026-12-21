import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  type CreateListInput,
  KeywordId,
  KeywordList,
  ListId,
  listLimit,
  ListName,
  ListRules,
  type UpdateListInput,
  ListFigures,
  ListIcon,
  LookColor,
} from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import {
  volume,
  difficulty,
  focuses,
  withRecent,
  recentCtes,
  recent,
  rulesClause,
  roomy,
} from './keyword-library.ts'

const listRow = z.strictObject({
  id: ListId,
  name: ListName,
  mode: z.enum(['manual', 'smart']),
  rules: ListRules.nullable(),
  color: LookColor,
  icon: ListIcon,
  createdAt: z.coerce.number(),
  updatedAt: z.coerce.number(),
})
// Count, coverage and sums of the keywords matching one condition.
function figureColumns(condition: SQL, n: number) {
  const c = (name: string) => sql.raw(name + n)
  return sql`count(*) FILTER (WHERE ${condition})::int AS ${c('n')},
    count(${volume}) FILTER (WHERE ${condition})::int AS ${c('w')},
    coalesce(sum(${volume}) FILTER (WHERE ${condition}),0)::bigint AS ${c('v')},
    round(avg(${difficulty}) FILTER (WHERE ${condition}),1)::float8 AS ${c('d')},
    count(*) FILTER (WHERE ${condition} AND ${focuses.top10})::int AS ${c('t')}`
}
const figureRow = z.record(z.string(), z.coerce.number().nullable())
function readFigures(row: z.infer<typeof figureRow>, n: number) {
  return {
    count: row['n' + n] ?? 0,
    figures: ListFigures.parse({
      withVolume: row['w' + n] ?? 0,
      volume: row['v' + n] ?? 0,
      difficulty: row['d' + n] ?? null,
      topTen: row['t' + n] ?? 0,
    }),
  }
}
// Figures of up to 50 conditions in one pass over the workspace.
async function figuresOf(tx: Tx, s: Scope, conditions: SQL[]) {
  const out: ReturnType<typeof readFigures>[] = []
  for (let i = 0; i < conditions.length; i += 50) {
    const batch = conditions.slice(i, i + 50)
    const result = await tx.execute(
      sql`${withRecent(recentCtes(s, {}))}SELECT ${sql.join(
        batch.map((condition, n) => figureColumns(condition, n)),
        sql`, `,
      )} FROM data.keyword k ${recent(s, {})} WHERE k.workspace_id=${s.site}`,
    )
    const row = figureRow.parse(result.rows[0] ?? {})
    batch.forEach((_, n) => out.push(readFigures(row, n)))
  }
  return out
}
async function projectLists(tx: Tx, s: Scope, items: z.infer<typeof listRow>[]) {
  const figures = await figuresOf(
    tx,
    s,
    items.map((item) =>
      item.mode === 'smart' && item.rules ? rulesClause(item.rules) : sql`${item.name}=ANY(k.lists)`,
    ),
  )
  return items.map((item, i) => KeywordList.parse({ ...item, ...figures[i] }))
}
// Count, figures and the ten largest matches of rules not yet saved.
export async function previewList(tx: Tx, s: Scope, rules: ListRules) {
  await roomy(tx)
  const condition = rulesClause(rules)
  const joins = recent(s, {})
  const result =
    await tx.execute(sql`${withRecent(recentCtes(s, {}))}SELECT ${figureColumns(condition, 0)},
    (SELECT coalesce(jsonb_agg(top),'[]') FROM (
      SELECT k.id,k.phrase,${volume} AS volume,${difficulty} AS difficulty
      FROM data.keyword k ${joins} WHERE k.workspace_id=${s.site} AND ${condition}
      ORDER BY ${volume} DESC NULLS LAST,k.normalized LIMIT 10) top) AS items
    FROM data.keyword k ${joins} WHERE k.workspace_id=${s.site}`)
  const { items, ...figureValues } = z
    .object({ items: z.array(z.unknown()) })
    .catchall(z.coerce.number().nullable())
    .parse(result.rows[0])
  const { count, figures } = readFigures(figureValues, 0)
  return {
    workspaceId: s.site,
    count,
    figures,
    items: z
      .array(
        z.strictObject({
          id: KeywordId,
          phrase: z.string(),
          volume: z.coerce.number().nullable(),
          difficulty: z.coerce.number().nullable(),
        }),
      )
      .parse(items),
  }
}
export async function lists(tx: Tx, s: Scope) {
  await roomy(tx)
  const res = await tx.execute(
    sql`SELECT id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt" FROM data.keyword_list WHERE workspace_id=${s.site} ORDER BY lower(name),name LIMIT ${listLimit}`,
  )
  return projectLists(
    tx,
    s,
    res.rows.map((r) => listRow.parse(r)),
  )
}
export async function ensureManualList(tx: Tx, s: Scope, name: string, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT mode FROM data.keyword_list WHERE workspace_id=${s.site} AND name=${name}`,
  )
  const existingRow = found.rows[0]
  if (existingRow) return existingRow.mode === 'smart' ? ('smart_conflict' as const) : ('ok' as const)
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_list WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(totalRes.rows[0]?.n) >= listLimit) return 'limit_reached' as const
  await tx.execute(
    sql`INSERT INTO data.keyword_list(workspace_id,name,mode,rules,created_at,updated_at)
      VALUES(${s.site},${name},'manual',NULL,${now},${now}) ON CONFLICT (workspace_id,name) DO NOTHING`,
  )
  return 'ok' as const
}
export async function createList(tx: Tx, s: Scope, input: CreateListInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_list WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(totalRes.rows[0]?.n) >= listLimit) return { status: 'limit_reached' as const }
  const rulesJson = input.mode === 'smart' ? JSON.stringify(input.rules) : null
  const inserted = await tx.execute(
    sql`INSERT INTO data.keyword_list(workspace_id,name,mode,rules,color,icon,created_at,updated_at)
      VALUES(${s.site},${input.name},${input.mode},${rulesJson}::jsonb,${input.color ?? 'teal'},${input.icon ?? 'list'},${now},${now})
      ON CONFLICT (workspace_id,name) DO NOTHING
      RETURNING id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (inserted.rows.length === 0) return { status: 'conflict' as const }
  const [list] = await projectLists(tx, s, [listRow.parse(inserted.rows[0])])
  return { status: 'ok' as const, list: list! }
}
export async function updateList(tx: Tx, s: Scope, id: ListId, input: UpdateListInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt"
      FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${id} FOR UPDATE`,
  )
  const raw = found.rows[0]
  if (!raw) return { status: 'not_found' as const }
  const existingRow = listRow.parse(raw)
  if (existingRow.mode === 'manual' && input.rules !== undefined) return { status: 'invalid' as const }
  const nextName = input.name ?? existingRow.name
  if (nextName !== existingRow.name) {
    const clash = await tx.execute(
      sql`SELECT id FROM data.keyword_list WHERE workspace_id=${s.site} AND name=${nextName} AND id<>${id}`,
    )
    if (clash.rows.length > 0) return { status: 'conflict' as const }
  }
  const nextRules = existingRow.mode === 'smart' ? (input.rules ?? existingRow.rules) : null
  const updated = await tx.execute(
    sql`UPDATE data.keyword_list
      SET name=${nextName},rules=${nextRules ? JSON.stringify(nextRules) : null}::jsonb,
          color=${input.color ?? existingRow.color},icon=${input.icon ?? existingRow.icon},
          updated_at=greatest(created_at,${now})
      WHERE workspace_id=${s.site} AND id=${id}
      RETURNING id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (existingRow.mode === 'manual' && nextName !== existingRow.name) {
    await tx.execute(
      sql`UPDATE data.keyword
        SET lists=ARRAY(
          SELECT x FROM unnest(array_replace(lists,${existingRow.name},${nextName})) WITH ORDINALITY AS t(x,ord)
          GROUP BY x ORDER BY min(ord)
        ),
        updated_at=greatest(updated_at,${now}),
        version=version+1
        WHERE workspace_id=${s.site} AND ${existingRow.name}=ANY(lists)`,
    )
  }
  const [list] = await projectLists(tx, s, [listRow.parse(updated.rows[0])])
  return { status: 'ok' as const, list: list! }
}
export async function deleteList(tx: Tx, s: Scope, id: ListId, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT name,mode FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${id} FOR UPDATE`,
  )
  const row = found.rows[0]
  if (!row) return false
  const parsed = z.strictObject({ name: ListName, mode: z.enum(['manual', 'smart']) }).parse(row)
  if (parsed.mode === 'manual') {
    await tx.execute(
      sql`UPDATE data.keyword
        SET lists=array_remove(lists,${parsed.name}),
            updated_at=greatest(updated_at,${now}),
            version=version+1
        WHERE workspace_id=${s.site} AND ${parsed.name}=ANY(lists)`,
    )
  }
  const deleted = await tx.execute(
    sql`DELETE FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${id} RETURNING id`,
  )
  return deleted.rows.length === 1
}
