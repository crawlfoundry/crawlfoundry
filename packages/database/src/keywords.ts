import { and, eq, inArray, sql } from 'drizzle-orm'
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
import { keywords as k } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import * as trash from './trash.ts'

export {
  library,
  questionSql,
  rankingsForPage,
  spellings,
  detail,
  results,
  snapshots,
  bulkSelect,
  matrix,
  scatter,
  spread,
} from './keyword-library.ts'
export { serpMoves } from './keyword-serp-moves.ts'
export { volumeCandidates } from './keyword-candidates.ts'
export { discoveryExportKeys, rankingExportAllowed, exportingQuestions } from './keyword-export.ts'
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
  note: sql<string | null>`note`,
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
// The saved keyword of each phrase in one country and language, by its normalized text. With
// several of one phrase the watched one, then the one for desktop and the whole country.
export async function byPhrase(
  tx: Tx,
  s: Scope,
  { market, language }: Pick<Market, 'market' | 'language'>,
  phrases: string[],
) {
  const { rows } = await tx.execute(sql`SELECT DISTINCT ON (normalized) normalized AS key,id
    FROM data.keyword WHERE workspace_id=${s.site} AND market=${market} AND language=${language}
      AND normalized=ANY(${sql.param(phrases.map(normalize))}::text[])
    ORDER BY normalized,tracked DESC,(device='desktop' AND location='') DESC,created_at,id`)
  const found = z.array(z.object({ key: z.string(), id: KeywordId })).parse(rows)
  return new Map(found.map(({ key, id }) => [key, id]))
}
// Same preference as byPhrase, across spelling variants and markets in a single batch.
export async function forQuestions(tx: Tx, s: Scope, keys: string[]) {
  const key = sql`rtrim(ltrim(normalized,'¿ '),'?¿？ ')`
  const { rows } = await tx.execute(sql`SELECT DISTINCT ON (market,language,${key})
    id,phrase,lists,market,language,engine,device,nullif(location,'') AS location
    FROM data.keyword WHERE workspace_id=${s.site} AND ${key}=ANY(${sql.param(keys)}::text[])
    ORDER BY market,language,${key},tracked DESC,(device='desktop' AND location='') DESC,created_at,id`)
  return z
    .array(
      Keyword.pick({
        id: true,
        phrase: true,
        lists: true,
        market: true,
        language: true,
        engine: true,
        device: true,
        location: true,
      }),
    )
    .parse(rows)
}
// Saves new keywords in one statement and returns their ids in the order of the entries.
export async function add(
  tx: Tx,
  s: Scope,
  request: ImportKeywords,
  entries: ImportKeywords['entries'],
  now: number,
) {
  if (!entries.length) return []
  const { market, language, engine, device, location, source, tracked, list, status, tags } = request
  const phrases = entries.map((entry) => entry.phrase)
  const normalized = phrases.map(normalize)
  const topics = entries.map((entry) => entry.topic)
  // Keep id and version server-generated. Drizzle's multi-column insert
  // would explicitly name these protected columns even for DEFAULT.
  const result =
    await tx.execute(sql`INSERT INTO data.keyword(workspace_id,phrase,normalized,topic,market,language,device,engine,location,source,tracked,lists,status,tags,created_at,updated_at,adopted_at)
  SELECT ${s.site}::uuid,v.phrase,v.normalized,v.topic,${market}::text,${language}::text,${device}::text,${engine}::text,${location ?? ''}::text,${source}::text,${tracked}::boolean,
    ${list ? sql`ARRAY[${list}]::text[]` : sql`'{}'::text[]`},${status ?? 'backlog'}::text,${sql.param(tags ?? [])}::text[],${now}::bigint,${now}::bigint,${now}::bigint
  FROM unnest(${sql.param(phrases)}::text[],${sql.param(normalized)}::text[],${sql.param(topics)}::text[])
    WITH ORDINALITY AS v(phrase,normalized,topic,n)
  ORDER BY v.n RETURNING id,normalized`)
  const ids = new Map(
    z
      .array(z.object({ id: KeywordId, normalized: z.string() }))
      .parse(result.rows)
      .map((row) => [row.normalized, row.id]),
  )
  return normalized.map((key) => KeywordId.parse(ids.get(key)))
}

export async function replace(tx: Tx, s: Scope, entry: Keyword, now: number) {
  const rows = await tx.execute(sql`UPDATE data.keyword
    SET lists=${sql.param(entry.lists)}::text[],
      tracked=${entry.tracked},
      topic=${entry.topic},
      target_page=${entry.targetPage ?? null},
      priority=${entry.priority ?? null},
      note=${entry.note ?? null},
      status=coalesce(${entry.status ?? null},status),
      tags=coalesce(${entry.tags ? sql`${sql.param(entry.tags)}::text[]` : null},tags),
      updated_at=greatest(created_at,${now}),
      version=version+1
    WHERE workspace_id=${s.site} AND id=${entry.id} AND version=${entry.version}
    RETURNING id`)
  return rows.rows.length === 1
}
// The connection may still hold plans from a change of one row or from when the
// tables were almost empty. Triggers and foreign keys would then compare every row
// with every other one or read the whole website for each of them.
const replan = (tx: Tx) => tx.execute(sql`DISCARD PLANS`)
// Returns the saved ids. An entry changed in the meantime is missing there.
export async function replaceBatch(tx: Tx, s: Scope, entries: Keyword[], now: number) {
  const saved = new Set<KeywordId>()
  if (entries.length > 1) await replan(tx)
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500).map((entry) => ({
      id: entry.id,
      version: entry.version,
      lists: entry.lists,
      tracked: entry.tracked,
      topic: entry.topic,
      target_page: entry.targetPage ?? null,
      priority: entry.priority ?? null,
      note: entry.note ?? null,
      status: entry.status ?? null,
      tags: entry.tags ?? null,
    }))
    const res = await tx.execute(sql`UPDATE data.keyword k
      SET lists=ARRAY(SELECT jsonb_array_elements_text(v.lists)),
        tracked=v.tracked,
        topic=v.topic,
        target_page=v.target_page,
        priority=v.priority,
        note=v.note,
        status=coalesce(v.status,k.status),
        tags=CASE WHEN v.tags IS NULL THEN k.tags ELSE ARRAY(SELECT jsonb_array_elements_text(v.tags)) END,
        updated_at=greatest(k.created_at,${now}),
        version=k.version+1
      FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
        AS v(id uuid,version integer,lists jsonb,tracked boolean,topic text,target_page text,priority text,note text,status text,tags jsonb)
      WHERE k.workspace_id=${s.site} AND k.id=v.id AND k.version=v.version
      RETURNING k.id`)
    for (const row of res.rows) saved.add(KeywordId.parse(row.id))
  }
  return saved
}
// Into the trash (keyword_trash.sql). Several keywords are one entry there and come back together.
// Answers that entry, or undefined when nothing was deleted.
export async function remove(tx: Tx, s: Scope, ids: KeywordId[]) {
  const [first] = ids
  if (first && ids.length === 1) {
    const entry = await trash.put(tx, s, 'keywords.keyword', first)
    return 'error' in entry ? undefined : entry.id
  }
  const result = await tx.execute(
    sql`SELECT data.remove_keywords(${s.site},${sql.param(ids)}::uuid[]) AS entry`,
  )
  return z.object({ id: z.uuid() }).safeParse(result.rows[0]?.entry).data?.id
}
// Phrases that lie in the trash come back with their history when somebody adds them again.
export async function recall(tx: Tx, s: Scope, market: Market, phrases: string[]) {
  const result = await tx.execute(sql`SELECT data.recall_keywords(${s.site},${market.market},
    ${market.language},${market.device},${market.location ?? ''},${market.engine},
    ${sql.param(phrases.map(normalize))}::text[]) AS ids`)
  return new Set(z.array(KeywordId).parse(result.rows[0]?.ids))
}

const Checked = z.object({
  n: z.int(),
  round: z.coerce.number().int(),
  same: z.boolean().nullable(),
  full: z.boolean(),
})
// Stores at most one reading per keyword and answers in the order of the entries.
export async function record(
  tx: Tx,
  s: Scope,
  entries: { id: KeywordId; phrase: string; reading: ReadingInput; best?: Result | undefined }[],
) {
  if (!entries.length) return []
  const input = entries.map(({ id, phrase, reading, best }, n) => ({
    n,
    id,
    key: normalize(phrase),
    kind: reading.kind,
    source: reading.source,
    at: reading.observedAt,
    value: reading.value,
    depth: reading.kind === 'serp' ? reading.value.depth : null,
    position: best?.organic ?? null,
    absolute: best?.absolute ?? null,
    landing: best && !best.cut ? best.url : null,
  }))
  const values = (rows: typeof input) => sql`jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
    AS v(n integer,id uuid,key text,kind text,source text,at bigint,value jsonb,depth integer,position integer,absolute integer,landing text)`
  // full: the history is complete and starts after this reading. LIMIT keeps every
  // lookup on its own index entry, also while a new table has no statistics.
  const checked = z.array(Checked).parse(
    (
      await tx.execute(sql`SELECT v.n,p.same,coalesce(b.at>v.at,false) AS full,
      row_number() OVER (PARTITION BY data.rank_fold(v.key) ORDER BY v.n) AS round
    FROM ${values(input)}
    LEFT JOIN LATERAL (SELECT r.source=v.source AND r.value=v.value AS same FROM data.keyword_reading r
      WHERE r.workspace_id=${s.site} AND r.keyword_id=v.id AND r.kind=v.kind AND r.profile='' AND r.observed_at=v.at LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT r.observed_at AS at FROM data.keyword_reading r
      WHERE r.workspace_id=${s.site} AND r.keyword_id=v.id AND r.kind=v.kind AND r.profile=''
      ORDER BY r.observed_at DESC OFFSET CASE WHEN v.kind='metrics' THEN 23 ELSE 364 END LIMIT 1) b ON true
    ORDER BY v.n`)
    ).rows,
  )
  const results = checked.map(({ same, full }) => {
    if (same === null) return full ? 'conflict' : 'stored'
    return same ? 'same' : 'conflict'
  })
  if (results.includes('stored')) await replan(tx)
  // Spellings with one research key go one after another: the trigger that marks
  // copies of purchased metrics must not take the other spelling as their proof.
  const last = Math.max(...checked.map(({ round }) => round))
  for (let round = 1; round <= last; round++) {
    const rows = input.filter(({ n }) => results[n] === 'stored' && checked[n]?.round === round)
    if (!rows.length) continue
    await tx.execute(sql`INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
      SELECT ${s.site}::uuid,v.id,v.kind,v.source,v.at,v.value,v.depth,v.position,v.absolute,v.landing
      FROM ${values(rows)} ORDER BY v.n`)
  }
  return results
}
