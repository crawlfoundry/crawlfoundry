import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  SavedView,
  SavedViewId,
  savedViewLimit,
  type SaveViewInput,
  KeywordStatus,
  type SaveStagesInput,
  StageName,
  defaultStages,
  stageLimit,
  type DefaultStage,
  TagName,
  LookColor,
  KeywordTag,
  TagId,
  tagCatalogLimit,
  type CreateTagInput,
  type UpdateTagInput,
} from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const savedViewRow = z.strictObject({
  id: SavedViewId,
  name: SavedView.shape.name,
  state: SavedView.shape.state,
  createdAt: z.coerce.number(),
  updatedAt: z.coerce.number(),
})
export async function savedViews(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT id,name,state,created_at AS "createdAt",updated_at AS "updatedAt"
      FROM data.keyword_saved_view WHERE workspace_id=${s.site} ORDER BY lower(name),name LIMIT ${savedViewLimit}`,
  )
  return res.rows.map((r) => SavedView.parse(savedViewRow.parse(r)))
}
export async function createSavedView(tx: Tx, s: Scope, input: SaveViewInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_saved_view WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(totalRes.rows[0]?.n) >= savedViewLimit) return { status: 'limit_reached' as const }
  const inserted = await tx.execute(
    sql`INSERT INTO data.keyword_saved_view(workspace_id,name,state,created_at,updated_at)
      VALUES(${s.site},${input.name},${JSON.stringify(input.state)}::jsonb,${now},${now})
      ON CONFLICT (workspace_id,name) DO NOTHING
      RETURNING id,name,state,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (inserted.rows.length === 0) return { status: 'conflict' as const }
  return { status: 'ok' as const, view: SavedView.parse(savedViewRow.parse(inserted.rows[0])) }
}
export async function updateSavedView(
  tx: Tx,
  s: Scope,
  id: SavedViewId,
  input: SaveViewInput,
  now: number,
) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const clash = await tx.execute(
    sql`SELECT id FROM data.keyword_saved_view WHERE workspace_id=${s.site} AND name=${input.name} AND id<>${id}`,
  )
  if (clash.rows.length > 0) return { status: 'conflict' as const }
  const updated = await tx.execute(
    sql`UPDATE data.keyword_saved_view
      SET name=${input.name},state=${JSON.stringify(input.state)}::jsonb,updated_at=greatest(created_at,${now})
      WHERE workspace_id=${s.site} AND id=${id}
      RETURNING id,name,state,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (updated.rows.length === 0) return { status: 'not_found' as const }
  return { status: 'ok' as const, view: SavedView.parse(savedViewRow.parse(updated.rows[0])) }
}
export async function deleteSavedView(tx: Tx, s: Scope, id: SavedViewId) {
  const deleted = await tx.execute(
    sql`DELETE FROM data.keyword_saved_view WHERE workspace_id=${s.site} AND id=${id} RETURNING id`,
  )
  return deleted.rows.length === 1
}

const tagRow = z.strictObject({
  id: TagId,
  name: TagName,
  color: LookColor,
  count: z.coerce.number().int().nonnegative(),
})
const tagSelect = sql`t.id,t.name,t.color`
async function tagCounts(tx: Tx, s: Scope, names: string[] | null) {
  const res =
    await tx.execute(sql`SELECT tag,count(*)::int AS n FROM data.keyword k CROSS JOIN LATERAL unnest(k.tags) tag
    WHERE k.workspace_id=${s.site} AND k.tags<>'{}' ${names ? sql`AND tag=ANY(${sql.param(names)}::text[])` : sql``}
    GROUP BY tag`)
  return new Map(res.rows.map((row) => [String(row.tag), Number(row.n)]))
}
export async function tags(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT ${tagSelect} FROM data.keyword_tag t WHERE t.workspace_id=${s.site} ORDER BY lower(t.name),t.name LIMIT ${tagCatalogLimit}`,
  )
  const counts = await tagCounts(tx, s, null)
  return res.rows.map((row) =>
    KeywordTag.parse(tagRow.parse({ ...row, count: counts.get(String(row.name)) ?? 0 })),
  )
}
async function tagLock(tx: Tx, s: Scope) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-tag:' + s.site}, 0))`)
}
// Tags given to keywords join the catalog with the neutral color.
export async function ensureTags(tx: Tx, s: Scope, names: string[], now: number) {
  if (!names.length) return 'ok' as const
  await tagLock(tx, s)
  await tx.execute(sql`INSERT INTO data.keyword_tag(workspace_id,name,color,created_at,updated_at)
    SELECT ${s.site},n,'slate',${now},${now} FROM unnest(${sql.param(names)}::text[]) n
    ON CONFLICT (workspace_id,name) DO NOTHING`)
  const total = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_tag WHERE workspace_id=${s.site}`,
  )
  return z.int().parse(total.rows[0]?.n) > tagCatalogLimit ? ('limit_reached' as const) : ('ok' as const)
}
async function readTag(tx: Tx, s: Scope, id: TagId) {
  const res = await tx.execute(
    sql`SELECT ${tagSelect} FROM data.keyword_tag t WHERE t.workspace_id=${s.site} AND t.id=${id}`,
  )
  const row = res.rows[0]
  if (!row) return undefined
  const counts = await tagCounts(tx, s, [String(row.name)])
  return KeywordTag.parse(tagRow.parse({ ...row, count: counts.get(String(row.name)) ?? 0 }))
}
export async function createTag(tx: Tx, s: Scope, input: CreateTagInput, now: number) {
  await tagLock(tx, s)
  const total = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_tag WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(total.rows[0]?.n) >= tagCatalogLimit) return { status: 'limit_reached' as const }
  const inserted =
    await tx.execute(sql`INSERT INTO data.keyword_tag(workspace_id,name,color,created_at,updated_at)
    VALUES(${s.site},${input.name},${input.color},${now},${now})
    ON CONFLICT (workspace_id,name) DO NOTHING RETURNING id`)
  const id = inserted.rows[0]?.id
  if (!id) return { status: 'conflict' as const }
  return { status: 'ok' as const, tag: (await readTag(tx, s, TagId.parse(id)))! }
}
export async function updateTag(tx: Tx, s: Scope, id: TagId, input: UpdateTagInput, now: number) {
  await tagLock(tx, s)
  const current = await readTag(tx, s, id)
  if (!current) return { status: 'not_found' as const }
  const name = input.name ?? current.name
  if (name !== current.name) {
    const clash = await tx.execute(
      sql`SELECT 1 FROM data.keyword_tag WHERE workspace_id=${s.site} AND name=${name} AND id<>${id}`,
    )
    if (clash.rows.length) return { status: 'conflict' as const }
    // A keyword that already carries the new name keeps it once.
    await tx.execute(sql`UPDATE data.keyword
      SET tags=ARRAY(SELECT x FROM unnest(array_replace(tags,${current.name},${name})) WITH ORDINALITY AS t(x,ord)
        GROUP BY x ORDER BY min(ord)),
        updated_at=greatest(updated_at,${now}),version=version+1
      WHERE workspace_id=${s.site} AND tags @> ARRAY[${current.name}]::text[]`)
  }
  await tx.execute(sql`UPDATE data.keyword_tag SET name=${name},color=${input.color ?? current.color},
    updated_at=greatest(created_at,${now}) WHERE workspace_id=${s.site} AND id=${id}`)
  return { status: 'ok' as const, tag: (await readTag(tx, s, id))! }
}
export async function deleteTag(tx: Tx, s: Scope, id: TagId, now: number) {
  await tagLock(tx, s)
  const current = await readTag(tx, s, id)
  if (!current) return false
  await tx.execute(sql`UPDATE data.keyword SET tags=array_remove(tags,${current.name}),
    updated_at=greatest(updated_at,${now}),version=version+1
    WHERE workspace_id=${s.site} AND tags @> ARRAY[${current.name}]::text[]`)
  const deleted = await tx.execute(
    sql`DELETE FROM data.keyword_tag WHERE workspace_id=${s.site} AND id=${id} RETURNING id`,
  )
  return deleted.rows.length === 1
}

// Board columns of a website. Without stored rows the five standard columns apply.
const defaultLook = {
  backlog: 'slate',
  researched: 'blue',
  in_progress: 'amber',
  published: 'teal',
  archived: 'red',
} as const satisfies Record<DefaultStage, LookColor>
const stageRow = z.strictObject({ key: KeywordStatus, name: StageName.nullable(), color: LookColor })
export async function stages(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT key,name,color FROM data.keyword_stage WHERE workspace_id=${s.site} ORDER BY position,key LIMIT ${stageLimit}`,
  )
  const rows = res.rows.map((row) => stageRow.parse(row))
  return rows.length ? rows : defaultStages.map((key) => ({ key, name: null, color: defaultLook[key] }))
}
export async function stageCounts(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT status,count(*)::int AS n FROM data.keyword WHERE workspace_id=${s.site} GROUP BY status`,
  )
  return new Map(res.rows.map((row) => [String(row.status), Number(row.n)]))
}
async function stageLock(tx: Tx, s: Scope) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-stage:' + s.site}, 0))`)
}
// Saves the whole column list: new columns get a fresh key, removed columns hand
// their keywords to the chosen target. Keywords never keep a missing column.
export async function saveStages(
  tx: Tx,
  s: Scope,
  input: z.output<typeof SaveStagesInput>,
  now: number,
) {
  await stageLock(tx, s)
  const before = await stages(tx, s)
  const known = new Set(before.map((stage) => stage.key))
  if (input.stages.some((stage) => stage.key && !known.has(stage.key)))
    return { status: 'not_found' as const }
  const next = input.stages.map((stage) => ({
    ...stage,
    key: stage.key ?? 's' + randomUUID().replaceAll('-', '').slice(0, 10),
  }))
  const kept = new Set(next.map((stage) => stage.key))
  const moves = new Map(input.moves.map((move) => [move.from, move.to]))
  for (const [from, to] of moves)
    if (kept.has(from) || !kept.has(to)) return { status: 'invalid' as const }
  for (const stage of before)
    if (!kept.has(stage.key))
      await tx.execute(sql`UPDATE data.keyword SET status=${moves.get(stage.key) ?? 'backlog'},
        updated_at=greatest(updated_at,${now}),version=version+1
        WHERE workspace_id=${s.site} AND status=${stage.key}`)
  // Keywords of a column that no longer exists anywhere join the backlog.
  await tx.execute(sql`UPDATE data.keyword SET status='backlog',updated_at=greatest(updated_at,${now}),version=version+1
    WHERE workspace_id=${s.site} AND NOT (status=ANY(${sql.param([...kept])}::text[]))`)
  await tx.execute(sql`DELETE FROM data.keyword_stage WHERE workspace_id=${s.site}`)
  for (const [position, stage] of next.entries())
    await tx.execute(sql`INSERT INTO data.keyword_stage(workspace_id,key,name,color,position,created_at,updated_at)
      VALUES(${s.site},${stage.key},${stage.name},${stage.color},${position},${now},${now})`)
  return { status: 'ok' as const }
}
export async function stageExists(tx: Tx, s: Scope, key: string) {
  return (await stages(tx, s)).some((stage) => stage.key === key)
}
