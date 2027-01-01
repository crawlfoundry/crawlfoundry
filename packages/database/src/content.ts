import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { AuditSummary, RunRetention } from '@crawlfoundry/contracts/audit'
import { AuditId, UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { recent, recentCtes, roomy, withRecent } from './keyword-library.ts'
import { BriefId, ContentBriefBody, ContentFeatures } from '@crawlfoundry/contracts/agent/content'
import { Observations, Rule, StructuredType, TechnicalFacts } from '@crawlfoundry/contracts/evidence'
import { KeywordId, Market, Phrase } from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import { runIndex } from './audit.ts'
import type { Scope } from './access.ts'
import { contentDecisions as d, workspaces as w } from './schema.ts'

// Pages of the newest audit, decisions about them and briefings (content_work.sql).
const count = z.int().nonnegative()
const { titles, title, description, noindex, canonicals } = Observations.shape
const Facts = z.object({
  ...{ titles, title, description, noindex, canonicals },
  heading: Observations.shape.heading,
  content: z
    .object({
      words: count,
      sentences: count,
      paragraphs: count,
      paragraphWords: count.optional(),
      subheadings: count,
    })
    .optional(),
  structured: z.object({ types: z.array(StructuredType) }).optional(),
  technical: z.object({ canonical: TechnicalFacts.shape.canonical }).optional(),
})
export const Page = z.object({
  ordinal: count,
  urlId: UrlId,
  readingKey: z.string().optional(),
  ignoredCare: z.array(z.string()).optional(),
  blockedCare: z.array(z.string()).optional(),
  path: z.string(),
  // Null for the main host of the website.
  host: z.string().nullable(),
  status: z.int().nullable(),
  incoming: count,
  outgoing: count,
  issues: z.array(Rule),
  facts: Facts.nullable(),
})
export type AuditedPage = z.infer<typeof Page>
// The details of an audit open to a read only. A command steps down to one while it looks, otherwise
// it finds no page and takes a suggestion that fits one for outdated. Only the action changes: binding
// the website again would ask an area opened for reading for its write right. A failed read rolls back
// to the savepoint and with it to the command.
export async function asRead<T>(tx: Tx, read: (tx: Tx) => Promise<T>) {
  const { rows } = await tx.execute(sql`SELECT app.config('action') AS action`)
  if (rows[0]?.action !== 'start') return read(tx)
  return tx.transaction(async (part) => {
    await part.execute(sql`SELECT set_config('cf.action','read',true)`)
    const value = await read(part)
    await part.execute(sql`SELECT set_config('cf.action','start',true)`)
    return value
  })
}
export async function pages(tx: Tx, s: Scope, audit: AuditId) {
  const result = await tx.execute(sql`SELECT data.content_pages(${s.site},${audit}) AS value`)
  return z.array(Page).parse(result.rows[0]?.value)
}
// The newest audit of the website itself. A recheck, a selected export, a list of addresses or an
// interrupted run stands in only while there is nothing else.
export async function basis(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.content_basis(${s.site}) AS id`)
  return AuditId.nullable().parse(result.rows[0]?.id)
}
const ContentRun = z.strictObject({
  summary: AuditSummary.pick({
    auditId: true,
    checkedAt: true,
    pagesChecked: true,
    coverage: true,
    source: true,
  }),
  ruleVersion: z.int().nullable(),
  retention: RunRetention,
})
export async function inventoryRun(tx: Tx, s: Scope) {
  // An agent's run and a chat's turn read the pages without access to the audit itself.
  if (/^(run|turn):/.test(s.binding)) {
    const { rows } = await tx.execute(sql`SELECT data.agent_content_run(${s.site}) AS value`)
    const run = ContentRun.nullable().parse(rows[0]?.value)
    return run ? { ...run, available: run.retention !== 'none' } : undefined
  }
  const id = await basis(tx, s)
  return id ? (await runIndex(tx, s, id))[0] : undefined
}
const { language, lix, claims, cited } = ContentFeatures.shape
const Reading = z
  .strictObject({
    audit: AuditId,
    checkedAt: z.coerce.number().int(),
    complete: z.boolean(),
    url: UrlId,
    // Same order as in 0097_content_scores.sql.
    // prettier-ignore
    score: z.tuple([z.string(), language, lix, claims, cited, z.string(), count.nullable(), count]),
    profile: ContentFeatures.nullable(),
    title: z.string().nullable(),
    types: z.array(StructuredType).nullable(),
    headings: count,
    words: count,
    subheadings: count,
    incoming: count.nullable(),
  })
  .transform(({ score, ...row }) => {
    const [, language, lix, claims, cited, terms, changedAt, since] = score
    return { ...row, text: { language, lix, claims, cited, terms }, changedAt, since }
  })
export type Reading = z.infer<typeof Reading>
export async function scores(tx: Tx, s: Scope, audit: AuditId, page?: UrlId) {
  const result = await tx.execute(
    sql`SELECT * FROM data.content_scores(${s.site},${audit},${page ?? null}::uuid)`,
  )
  return z.array(Reading).parse(result.rows)
}

const url = z.string().nullable()
const Target = z.object({
  keywordId: KeywordId,
  market: Market,
  phrase: Phrase,
  target: url,
  landing: url,
  figures: z.unknown(),
})
export type Target = z.infer<typeof Target>
export async function targets(tx: Tx, s: Scope) {
  await roomy(tx)
  const result = await tx.execute(sql`${withRecent(recentCtes(s, {}))}
    SELECT k.id AS "keywordId",jsonb_build_object('market',k.market,'language',k.language,
      'device',k.device,'location',nullif(k.location,''),'engine',k.engine) AS market,
      k.phrase,k.target_page AS target,(p.latest).url AS landing,
      CASE WHEN m.other_scale THEN jsonb_set(m.value,'{difficulty}','null') ELSE m.value END AS figures
    FROM data.keyword k ${recent(s, {})}
    JOIN app.workspace w ON w.id=k.workspace_id WHERE k.workspace_id=${s.site}
    ORDER BY (k.market=w.market AND k.language=w.language) DESC,
      (k.location='') DESC,(k.device='desktop') DESC,k.id`)
  return z.array(Target).parse(result.rows)
}

// Pairs [from, to] of ordinals around at most 50 pages.
export async function links(tx: Tx, s: Scope, audit: AuditId, ordinals: number[]) {
  const result = await tx.execute(
    sql`SELECT data.content_links(${s.site},${audit},${sql.param(ordinals)}::int[]) AS value`,
  )
  return z.array(z.tuple([count, count])).parse(result.rows[0]?.value)
}

export function decisions(tx: Tx, s: Scope, kind: 'page' | 'link') {
  return tx
    .select()
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, kind)))
}
export type Decision = Awaited<ReturnType<typeof decisions>>[number]
export async function decide(
  tx: Tx,
  s: Scope,
  change: {
    target: 'page' | 'link'
    // Page IDs, or source and target of a link.
    pairs: string[][]
    decision: string
    reason?: string | undefined
    until?: string | undefined
  },
) {
  const { target, pairs, decision, reason = null, until = null } = change
  const result = await tx.execute(
    sql`SELECT data.decide_content(${s.site},${target},${JSON.stringify(pairs)}::jsonb,${decision},${reason}::text,${until}::text) AS value`,
  )
  return z.enum(['saved', 'not_found', 'limit_reached']).parse(result.rows[0]?.value)
}

export async function saveBrief(tx: Tx, s: Scope, id: BriefId, body: ContentBriefBody) {
  const result = await tx.execute(
    sql`SELECT data.save_brief(${s.site},${id}::uuid,${body.keyword},${body.url}::text,${JSON.stringify(body)}::jsonb) AS value`,
  )
  return z.enum(['saved', 'conflict', 'limit_reached']).parse(result.rows[0]?.value)
}
const row = { briefId: BriefId, workspaceId: WorkspaceId, createdAt: count }
const StoredBrief = z.strictObject({
  ...row,
  // Parts that stay in the app on this way out, with the reason (content_opening.sql).
  withheld: z.partialRecord(
    z.enum(['intent', 'volume', 'results', 'questions', 'facts', 'overlaps']),
    z.enum(['no_right', 'not_shared']),
  ),
  body: ContentBriefBody,
})
export async function brief(tx: Tx, s: Scope, id: BriefId) {
  const result = await tx.execute(sql`SELECT data.read_brief(${s.site},${id}) AS value`)
  return StoredBrief.nullish().parse(result.rows[0]?.value) ?? undefined
}
const Briefs = z.strictObject({
  total: count,
  items: z.array(z.strictObject({ ...row, keyword: Phrase, url: z.string().nullable(), open: count })),
})
export async function briefs(
  tx: Tx,
  s: Scope,
  {
    keyword = '',
    limit,
    offset,
    latest = false,
  }: {
    keyword?: string | undefined
    limit: number
    offset: number
    latest?: boolean | undefined
  },
) {
  const result = await tx.execute(
    sql`SELECT data.list_briefs(${s.site},nullif(${keyword},''),${limit}::integer,${offset}::integer,${latest}) AS value`,
  )
  return Briefs.parse(result.rows[0]?.value)
}

// Market and language of the website, also for a connection.
export async function place(tx: Tx, s: Scope) {
  const [found] = await tx
    .select({ market: w.market, language: w.language })
    .from(w)
    .where(eq(w.id, s.site))
  return z.object({ market: Market.shape.market, language: Market.shape.language }).parse(found)
}
// Lets one transaction work in a part of another area. A connection needs the right there
// too, and SQL checks it with every statement as for a call in that area.
// Undefined without that right. A person in the app has modules instead.
export async function inArea<T>(
  tx: Tx,
  s: Scope,
  area: AgentArea,
  read: (tx: Tx) => Promise<T>,
  right: 'read' | 'write' = 'read',
) {
  const { rows } = await tx.execute(sql`SELECT app.channel()='app' AS person,
    app.config('credential') AS own,app.grant_allows(${s.site},${area},${right}) AS allowed`)
  const { person, own, allowed } = z
    .object({ person: z.boolean(), own: z.string(), allowed: z.boolean() })
    .parse(rows[0])
  if (person) return { value: await read(tx) }
  if (!allowed) return undefined
  const declare = (credential: string) =>
    tx.execute(sql`SELECT set_config('cf.credential',${credential},true)`)
  await declare(JSON.stringify({ ...(JSON.parse(own) as object), area, right }))
  const value = await read(tx)
  await declare(own)
  return { value }
}
