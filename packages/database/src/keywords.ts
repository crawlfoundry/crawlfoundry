import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  KeywordId,
  Keyword,
  type Priority,
  type ReadingInput,
  type KeywordStatus,
  normalize,
  type Market,
  type ImportKeywords,
  type Result,
} from '@crawlfoundry/contracts/keywords'
import { keywords as k, readings as r } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

export {
  rankingExportAllowed,
  discoveryExportKeys,
  library,
  rankingsForPage,
  detail,
  results,
  snapshots,
  bulkSelect,
  matrix,
  scatter,
  serpMoves,
} from './keyword-library.ts'
export * from './keyword-lists.ts'
export * from './keyword-catalog.ts'

const columns = {
  id: k.id,
  phrase: k.phrase,
  market: k.market,
  language: k.language,
  device: k.device,
  engine: k.engine,
  location: sql<string | null>`nullif(${k.location},'')`,
  topic: k.topic,
  targetPage: sql<string | null>`target_page`,
  priority: sql<Priority | null>`priority`,
  lists: k.lists,
  status: sql<KeywordStatus>`status`,
  tags: sql<string[]>`tags`,
  source: k.source,
  adoptedAt: k.adoptedAt,
  tracked: k.tracked,
  createdAt: k.createdAt,
  updatedAt: k.updatedAt,
  version: k.version,
}
export async function selected(tx: Tx, s: Scope, ids: KeywordId[]) {
  const rows = await tx
    .select(columns)
    .from(k)
    .where(and(eq(k.workspaceId, s.site), inArray(k.id, ids)))
  return z.array(Keyword).parse(rows)
}
export async function existing(tx: Tx, s: Scope, market: Market, phrases: string[]) {
  const rows = await tx
    .select(columns)
    .from(k)
    .where(
      and(
        eq(k.workspaceId, s.site),
        eq(k.market, market.market),
        eq(k.language, market.language),
        eq(k.device, market.device),
        eq(k.location, market.location ?? ''),
        eq(k.engine, market.engine),
        inArray(k.normalized, phrases.map(normalize)),
      ),
    )
  return z.array(Keyword).parse(rows)
}
export async function add(
  tx: Tx,
  s: Scope,
  request: ImportKeywords,
  entry: ImportKeywords['entries'][number],
  now: number,
) {
  const { market, language, engine, device, location, source, tracked, list, status, tags } = request
  // Keep id and version server-generated. Drizzle's multi-column insert
  // would explicitly name these protected columns even for DEFAULT.
  const result =
    await tx.execute(sql`INSERT INTO data.keyword(workspace_id,phrase,normalized,topic,market,language,device,engine,location,source,tracked,lists,status,tags,created_at,updated_at,adopted_at)
  VALUES(${s.site},${entry.phrase},${normalize(entry.phrase)},${entry.topic},${market},${language},${device},${engine},${location ?? ''},${source},${tracked},
  ${list ? sql`ARRAY[${list}]::text[]` : sql`'{}'::text[]`},${status ?? 'backlog'},${sql.param(tags ?? [])}::text[],${now},${now},${now}) RETURNING id`)
  return KeywordId.parse(result.rows[0]?.id)
}

export async function replace(tx: Tx, s: Scope, entry: Keyword, now: number) {
  const rows = await tx.execute(sql`UPDATE data.keyword
    SET lists=${sql.param(entry.lists)}::text[],
      tracked=${entry.tracked},
      topic=${entry.topic},
      target_page=${entry.targetPage ?? null},
      priority=${entry.priority ?? null},
      status=coalesce(${entry.status ?? null},status),
      tags=coalesce(${entry.tags ? sql`${sql.param(entry.tags)}::text[]` : null},tags),
      updated_at=greatest(created_at,${now}),
      version=version+1
    WHERE workspace_id=${s.site} AND id=${entry.id} AND version=${entry.version}
    RETURNING id`)
  return rows.rows.length === 1
}
export async function replaceBatch(tx: Tx, s: Scope, entries: Keyword[], now: number) {
  let updated = 0
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500).map((entry) => ({
      id: entry.id,
      version: entry.version,
      lists: entry.lists,
      tracked: entry.tracked,
      topic: entry.topic,
      target_page: entry.targetPage ?? null,
      priority: entry.priority ?? null,
      status: entry.status ?? null,
      tags: entry.tags ?? null,
    }))
    const res = await tx.execute(sql`UPDATE data.keyword k
      SET lists=ARRAY(SELECT jsonb_array_elements_text(v.lists)),
        tracked=v.tracked,
        topic=v.topic,
        target_page=v.target_page,
        priority=v.priority,
        status=coalesce(v.status,k.status),
        tags=CASE WHEN v.tags IS NULL THEN k.tags ELSE ARRAY(SELECT jsonb_array_elements_text(v.tags)) END,
        updated_at=greatest(k.created_at,${now}),
        version=k.version+1
      FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
        AS v(id uuid,version integer,lists jsonb,tracked boolean,topic text,target_page text,priority text,status text,tags jsonb)
      WHERE k.workspace_id=${s.site} AND k.id=v.id AND k.version=v.version
      RETURNING k.id`)
    if (res.rows.length !== chunk.length) return -1
    updated += res.rows.length
  }
  return updated
}
export async function remove(tx: Tx, s: Scope, ids: KeywordId[]) {
  if (ids.length === 0) return false
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100)
    const result = await tx.execute(
      sql`SELECT data.erase_keywords(${s.site},${sql.param(batch)}::uuid[]) AS erased`,
    )
    if (result.rows[0]?.erased !== true) return false
  }
  return true
}

export async function record(
  tx: Tx,
  s: Scope,
  id: KeywordId,
  reading: ReadingInput,
  best: Result | undefined,
) {
  const { kind, source, observedAt, value } = reading
  const where = and(eq(r.workspaceId, s.site), eq(r.keywordId, id), eq(r.kind, kind), eq(r.profile, ''))
  const [previous] = await tx
    .select({ same: sql<boolean>`${r.source}=${source} and ${r.value}=${JSON.stringify(value)}::jsonb` })
    .from(r)
    .where(and(where, eq(r.observedAt, observedAt)))
  if (previous) return previous.same ? 'same' : 'conflict'
  const limit = kind === 'metrics' ? 24 : 365
  const [boundary] = await tx
    .select({ at: r.observedAt })
    .from(r)
    .where(where)
    .orderBy(desc(r.observedAt))
    .offset(limit - 1)
    .limit(1)
  if (boundary && boundary.at > observedAt) return 'conflict'
  await tx.insert(r).values({
    workspaceId: s.site,
    keywordId: id,
    kind,
    source,
    observedAt,
    value,
    depth: reading.kind === 'serp' ? reading.value.depth : null,
    position: best?.organic ?? null,
    absolute: best?.absolute ?? null,
    landing: best?.url ?? null,
  })
  return 'stored'
}
