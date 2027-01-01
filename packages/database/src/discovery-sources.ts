import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { researchDevice } from '@crawlfoundry/contracts/keyword-discovery'
import { rankingSeries } from './keyword-library.ts'
import { sqlState, type Tx } from './connection.ts'

export async function trackedQueries(tx: Tx, site: string, market: string, language: string) {
  const { rows } = await tx.execute(sql`SELECT DISTINCT normalized FROM data.keyword
    WHERE workspace_id=${site} AND market=${market} AND language=${language} AND engine='google' AND tracked`)
  return rows.map(({ normalized }) => z.string().parse(normalized))
}

// Saved keywords of the market with their latest metrics reading, if any.
const Saved = z.object({
  id: z.uuid(),
  phrase: z.string(),
  metrics: z.unknown().nullable(),
  observed_at: z.coerce.number().nullable(),
  fetched_at: z.coerce.number().nullable(),
})
export async function savedKeywords(tx: Tx, site: string, market: string, language: string) {
  const result = await tx.execute(sql`SELECT k.id,k.phrase,r.value AS metrics,r.observed_at,r.fetched_at
    FROM data.keyword k LEFT JOIN LATERAL (SELECT value,observed_at,fetched_at FROM data.keyword_reading x
      WHERE x.workspace_id=k.workspace_id AND x.keyword_id=k.id AND x.kind='metrics'
      ORDER BY x.observed_at DESC LIMIT 1) r ON true
    WHERE k.workspace_id=${site} AND k.market=${market} AND k.language=${language} AND k.location=''
    ORDER BY k.created_at LIMIT 20000`)
  return z.array(Saved).parse(result.rows)
}
// Both the question and its answer must still be readable under visibility RLS.
export async function savedSearches(tx: Tx, site: string, market: string, language: string) {
  const { rows } = await tx.execute(sql`
    WITH latest AS (
      SELECT DISTINCT ON (a.prompt,a.provider,a.model)
        a.workspace_id,a.answer,a.question,a.provider,a.model,a.measured_at
      FROM data.visibility_answer a
      JOIN data.document q ON q.workspace_id=a.workspace_id AND q.id=a.prompt AND q.kind='prompt'
      WHERE a.workspace_id=${site} AND q.body->>'market'=${market} AND q.body->>'language'=${language}
        AND q.body->>'text'=a.question AND a.provider IS NOT NULL
      ORDER BY a.prompt,a.provider,a.model,a.measured_at DESC,a.answer
    )
    SELECT a.answer,a.question,a.provider,a.model,d.body->'followUps' AS searches
    FROM latest a JOIN data.document d ON d.workspace_id=a.workspace_id AND d.id=a.answer AND d.kind='answer'
    WHERE d.body->'followUps'<>'[]'::jsonb
    ORDER BY a.measured_at DESC,a.answer LIMIT 500`)
  return z
    .array(
      z.object({
        answer: z.uuid(),
        question: z.string(),
        provider: z.string(),
        model: z.string(),
        searches: z.array(z.string()),
      }),
    )
    .parse(rows)
}
// "People also ask" and related searches of the newest stored result page of
// each keyword. Older pages carry neither and yield nothing.
export async function serpPhrases(tx: Tx, site: string, ids: readonly string[]) {
  if (!ids.length) return []
  const result = await tx.execute(sql`SELECT DISTINCT ON (keyword_id) keyword_id,
      COALESCE(value->'questions','[]'::jsonb) AS questions,COALESCE(value->'related','[]'::jsonb) AS related
    FROM data.keyword_reading WHERE workspace_id=${site} AND kind='serp'
      AND keyword_id=ANY(${sql.param([...ids])}::uuid[])
    ORDER BY keyword_id,observed_at DESC`)
  return z
    .array(
      z.object({
        keyword_id: z.string(),
        questions: z.array(z.string()).catch([]),
        related: z.array(z.string()).catch([]),
      }),
    )
    .parse(result.rows)
}
export async function savedPositions(tx: Tx, site: string, ids: readonly string[]) {
  if (!ids.length) return []
  const selected = sql`SELECT id FROM data.keyword WHERE workspace_id=${site}
    AND engine='google' AND device=${researchDevice} AND location=''
    AND id=ANY(${sql.param([...ids])}::uuid[])`
  const result = await tx.execute(sql`SELECT DISTINCT ON (p.keyword_id) p.keyword_id,p.position,p.landing
    FROM (${rankingSeries(site, undefined, undefined, selected)}) p
    ORDER BY p.keyword_id,p.observed_at DESC,(p.source='provider') DESC`)
  return z
    .array(
      z.object({
        keyword_id: z.uuid(),
        position: z.coerce.number().nullable(),
        landing: z.string().nullable(),
      }),
    )
    .parse(result.rows)
}
export async function auditTitles(tx: Tx, site: string) {
  const result = await tx.execute(sql`SELECT data.discovery_audit_titles(${site}) AS value`)
  return z.array(z.string()).parse(result.rows[0]?.value ?? [])
}

// Search Console queries of the workspace. Null when that module is off for
// the person. The call runs in a savepoint: the refusal must not end the
// surrounding transaction. Any other failure propagates.
const SearchQuery = z.object({
  name: z.string(),
  clicks: z.coerce.number().catch(0),
  impressions: z.coerce.number().catch(0),
  position: z.coerce.number().nullable().catch(null),
  page: z.string().nullable().catch(null),
})
export type SearchQuery = z.infer<typeof SearchQuery>
const Snapshot = z.object({
  current: z.object({ period: z.object({ from: z.string(), to: z.string() }) }).optional(),
  groups: z.object({ query: z.array(z.unknown()).optional() }).optional(),
  queryPages: z.array(z.unknown()).optional(),
})
// Search Console queries of the website: the stored query rows of the newest
// row set, else the queries of the stored connection snapshot (the report the
// Search Console page shows). Each query carries its best page by clicks, then
// impressions. null: the module is off, the person has no access or the program may not
// read Search Console.
export async function searchQueries(tx: Tx, site: string) {
  const right = await tx.execute(
    sql`SELECT app.channel()='app' OR app.grant_allows(${site},'search_console','read') IS TRUE AS ok`,
  )
  if (!right.rows[0]?.ok) return null
  try {
    return await tx.transaction(async (sp) => {
      const stored = await sp.execute(sql`SELECT data.list_search_rows(${site},NULL,NULL,NULL,'query',
        NULL,'all','all',NULL,NULL,'impressions','desc',1,1000) AS value`)
      const rows = z
        .object({ items: z.array(z.unknown()), period: z.unknown().optional() })
        .nullable()
        .safeParse(stored.rows[0]?.value ?? null)
      const items = rows.success ? (rows.data?.items ?? []) : []
      if (items.length)
        return {
          fetchedAt: null,
          period: null,
          rows: items.flatMap((x) => SearchQuery.safeParse(x).data ?? []),
        }
      const status = await sp.execute(
        sql`SELECT s->'snapshot' AS snapshot,(s->>'fetchedAt')::bigint AS fetched_at
          FROM (SELECT data.source_status(${site},'googleSearch') AS s) x WHERE s->>'provider'='gsc'`,
      )
      const snap = Snapshot.safeParse(status.rows[0]?.snapshot ?? null)
      if (!snap.success) return { fetchedAt: null, period: null, rows: [] }
      const pages = new Map<string, { page: string; clicks: number; impressions: number }>()
      for (const raw of snap.data.queryPages ?? []) {
        const row = z
          .object({ name: z.string(), page: z.string(), clicks: z.number(), impressions: z.number() })
          .safeParse(raw).data
        if (!row) continue
        const best = pages.get(row.name)
        if (
          !best ||
          row.clicks > best.clicks ||
          (row.clicks === best.clicks && row.impressions > best.impressions)
        )
          pages.set(row.name, row)
      }
      return {
        fetchedAt: z.coerce
          .number()
          .nullable()
          .catch(null)
          .parse(status.rows[0]?.fetched_at ?? null),
        period: snap.data.current?.period ?? null,
        rows: (snap.data.groups?.query ?? []).flatMap((raw) => {
          const row = SearchQuery.omit({ page: true }).safeParse(raw).data
          return row ? [{ ...row, page: pages.get(row.name)?.page ?? null }] : []
        }),
      }
    })
  } catch (error) {
    if (sqlState(error) === '42501') return null
    throw error
  }
}
const Rival = z.object({
  domain: z.string(),
  label: z.string().nullable(),
  origins: z.array(z.string()),
  keywords: z.coerce.number().int(),
  shared: z.coerce.number().int(),
  best: z.coerce.number().int().nullable(),
  analyzed: z.string().nullable(),
})
// Competitor domains the website already knows, free of charge: named in the
// Brain, fixed for rankings, found in the newest stored result list of each
// saved keyword (top 20, last 60 days) or analyzed in a stored domain
// analysis. RLS of each table decides what the reader sees. Hosts compare
// without "www.". Platforms (social networks, video and image sites,
// marketplaces, encyclopedias) are no competitors and stay out.
export async function competitorSuggestions(
  tx: Tx,
  site: string,
  own: string,
  platforms: readonly string[],
  limit: number,
) {
  const result = await tx.execute(sql`WITH latest AS (
      SELECT DISTINCT ON (keyword_id) keyword_id,day,profile FROM data.rank_hit
      WHERE workspace_id=${site} AND day>=(extract(epoch FROM now())/86400)::int-60
      ORDER BY keyword_id,day DESC,profile),
    hits AS (
      SELECT regexp_replace(lower(h.host),'^www\.','') AS host,h.keyword_id,min(h.organic) AS pos
      FROM data.rank_hit h JOIN latest l ON l.keyword_id=h.keyword_id AND l.day=h.day AND l.profile=h.profile
      WHERE h.workspace_id=${site} AND h.organic IS NOT NULL AND h.organic<=20
      GROUP BY 1,2),
    mine AS (SELECT DISTINCT keyword_id FROM hits WHERE host=${own} OR host LIKE ${'%.' + own}),
    results AS (
      SELECT host,count(*) AS keywords,count(*) FILTER (WHERE keyword_id IN (SELECT keyword_id FROM mine)) AS shared,
        min(pos) AS best FROM hits WHERE host<>${own} AND host NOT LIKE ${'%.' + own} GROUP BY host),
    named AS (
      SELECT regexp_replace(lower(body->>'domain'),'^www\.','') AS host,'brain' AS origin,NULL::text AS label,NULL::text AS day
      FROM data.document WHERE workspace_id=${site} AND kind='competitor' AND body->>'domain' IS NOT NULL
      UNION ALL SELECT host,'ranking',label,NULL FROM data.competitor WHERE workspace_id=${site} AND state='confirmed'
      UNION ALL SELECT host,'results',NULL,NULL FROM results
      UNION ALL SELECT regexp_replace(lower(body->>'domain'),'^www\.',''),'analysis',NULL,max(body->>'date')
      FROM data.document WHERE workspace_id=${site} AND kind='domainSnapshot' AND body->>'domain' IS NOT NULL
      GROUP BY 1)
    SELECT n.host AS domain,max(n.label) AS label,array_agg(DISTINCT n.origin ORDER BY n.origin) AS origins,
      coalesce(max(r.keywords),0) AS keywords,coalesce(max(r.shared),0) AS shared,max(r.best) AS best,
      max(n.day) AS analyzed
    FROM named n LEFT JOIN results r ON r.host=n.host
    WHERE n.host<>${own} AND n.host NOT LIKE ${'%.' + own}
      AND NOT n.host=ANY(${sql.param([...platforms])}::text[])
      AND NOT EXISTS(SELECT FROM unnest(${sql.param([...platforms])}::text[]) p WHERE n.host LIKE '%.'||p)
    GROUP BY n.host
    ORDER BY bool_or(n.origin IN ('brain','ranking')) DESC,coalesce(max(r.shared),0) DESC,
      coalesce(max(r.keywords),0) DESC,n.host
    LIMIT ${limit}`)
  return z.array(Rival).parse(result.rows)
}

// The newest stored domain analysis of a domain in the market, within the window.
export async function storedSnapshot(
  tx: Tx,
  site: string,
  domain: string,
  market: string,
  language: string,
  sinceDay: string,
) {
  try {
    return await tx.transaction(async (sp) => {
      const result = await sp.execute(sql`SELECT body->'rows' AS rows,
          body->'partial' AS partial,body->>'date' AS day FROM data.document
        WHERE workspace_id=${site} AND kind='domainSnapshot' AND body->>'domain'=${domain}
          AND body#>>'{market,market}'=${market} AND body#>>'{market,language}'=${language}
          AND body->>'source' IS DISTINCT FROM 'Paid keywords'
          AND body->>'date'>=${sinceDay}
        ORDER BY body->>'date' DESC,created_at DESC,id LIMIT 1`)
      const snapshot = result.rows[0]
      if (!snapshot) return null
      return {
        rows: z.array(z.record(z.string(), z.unknown())).parse(snapshot.rows),
        partial: snapshot.partial !== false,
        measuredAt: Date.parse(z.iso.date().parse(snapshot.day)),
      }
    })
  } catch (error) {
    if (sqlState(error) === '42501') return null
    throw error
  }
}
