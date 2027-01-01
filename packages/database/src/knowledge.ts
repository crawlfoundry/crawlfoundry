import { searchPosition } from './search-position.ts'
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { CompanyProposal } from '@crawlfoundry/contracts/company'
import { DocumentId, Note, Profile } from '@crawlfoundry/contracts/documents'
import {
  KnowledgeProfile,
  type KnowledgeFilter,
  type KnowledgeItem,
} from '@crawlfoundry/contracts/agent/knowledge'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { chamber, info, knowledgeFilter, ready } from './documents.ts'
import { documents as d } from './schema.ts'

// Notes and the profile of a website. Row security hides everything of another website and
// notes in the trash (content_work.sql).
const knowledge = (s: Scope) => and(eq(d.workspaceId, s.site), inArray(d.kind, ['profile', 'note']))
const columns = { ...info, body: d.body }
const Row = z.object({
  id: DocumentId,
  title: z.string(),
  version: z.int(),
  createdAt: z.int(),
  updatedAt: z.int(),
  body: z.discriminatedUnion('kind', [Profile, Note]),
})
export type Row = z.infer<typeof Row>
const rows = z.array(Row)

export function factCount(tx: Tx, s: Scope) {
  return tx.$count(d, and(knowledge(s), ready, eq(chamber, 'client')))
}

// Only sessions can see module settings. Other credentials learn nothing about them.
export async function disabled(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT NOT (
    (settings->'installation') ? 'knowledge' AND (settings->'organization') ? 'knowledge'
  ) AS disabled FROM (SELECT app.module_settings(${s.site}) AS settings) m`)
  return result.rows[0]?.disabled === true
}

// Only confirmed client knowledge. Prioritise rules and matches before the row limit.
export async function facts(
  tx: Tx,
  s: Scope,
  limit = 100,
  keyword?: string,
  mode: 'check' | 'brief' = 'check',
) {
  const relevant = match(keyword)
  const priority = sql`CASE ${d.body}->>'category' WHEN 'rule' THEN 0 WHEN 'tone' THEN 1 ELSE 2 END`
  const order = [
    ...(keyword === undefined ? [] : [priority]),
    ...(relevant ? [desc(relevant.where), desc(relevant.rank)] : []),
    desc(d.updatedAt),
    d.id,
  ]
  // Alternate guidance and matching notes before either limit can exclude a whole group.
  const rank = sql.join(order, sql`, `)
  const selection =
    mode === 'brief' && relevant
      ? [
          desc(sql`(${priority}<2 OR ${relevant.where})`),
          sql`row_number() OVER (PARTITION BY ${d.kind},(${priority}<2) ORDER BY ${rank})`,
          priority,
        ]
      : order
  const found = await tx
    .select(columns)
    .from(d)
    .where(and(knowledge(s), ready, eq(chamber, 'client')))
    .orderBy(sql`${d.kind}<>'profile'`, ...selection)
    .limit(limit)
  const sorted = rows.parse(found)
  if (keyword === undefined) return sorted
  let remaining = 90_000
  return sorted.filter(({ body }) => {
    const size =
      body.kind === 'note'
        ? body.content.length
        : body.brand.length + body.offer.length + body.audience.length + (body.tone?.length ?? 0)
    if (size > remaining) return false
    remaining -= size
    return true
  })
}
export function unreviewed(tx: Tx, s: Scope) {
  return tx.$count(d, and(knowledge(s), knowledgeFilter({ state: 'open' })))
}

const text = sql`CASE WHEN ${d.kind}='profile'
  THEN concat_ws(E'\n',${d.body}->>'brand',${d.body}->>'offer',${d.body}->>'audience',${d.body}->>'tone')
  ELSE ${d.body}->>'content' END`
// A word counts in the title three times as much as in the text. Unknown words of a
// compound still match as a plain part of the title, the tags or the text.
const vector = sql`(setweight(to_tsvector('simple',${d.title}),'A')
  || setweight(to_tsvector('simple',coalesce(${d.body}->>'tags','')),'B')
  || setweight(to_tsvector('simple',${text}),'D'))`
function match(q: string | undefined) {
  const terms = q?.normalize('NFKC').match(/[\p{L}\p{N}]+/gu)
  if (!q || !terms) return undefined
  const query = sql`to_tsquery('simple',${terms.map((term) => term + ':*').join(' & ')})`
  const part = (value: SQL) => sql`${searchPosition(value, q.trim())}>0`
  const title = part(sql`${d.title}`)
  return {
    query,
    where: sql`(${vector} @@ ${query} OR ${title} OR ${part(sql`coalesce(${d.body}->>'tags','')`)} OR ${part(text)})`,
    rank: sql`ts_rank_cd('{0.1,0.2,0.6,1.0}',${vector},${query})+(${title})::int`,
  }
}
const filtered = (s: Scope, { tag, category, chamber: about, state }: KnowledgeFilter) =>
  and(
    knowledge(s),
    sql`(app.channel()='app' OR ${ready})`,
    knowledgeFilter({ category, chamber: about, state }),
    tag ? sql`${d.body}->'tags' @> ${JSON.stringify([tag])}::jsonb` : undefined,
  )
export function item({ id, body, ...row }: Row): Omit<KnowledgeItem, 'excerpt'> {
  const { version, title, createdAt, updatedAt } = row
  const base = { documentId: id, version, title, createdAt, updatedAt }
  if (body.kind === 'profile')
    return {
      ...{ ...base, kind: 'profile', category: 'brand', chamber: 'client', origin: null, tags: [] },
      ...{ reviewed: true, validFrom: null, validUntil: null },
    }
  const { category = null, origin, tags, reviewed, validFrom = null, validUntil = null } = body
  return {
    ...{ ...base, kind: 'note', category, chamber: body.chamber ?? null, origin, tags },
    ...{ reviewed, validFrom, validUntil },
  }
}
export async function list(
  tx: Tx,
  s: Scope,
  { limit, offset, ...filter }: KnowledgeFilter & { limit: number; offset: number },
) {
  const found = match(filter.q)
  // Only signs without a word: nothing can match them.
  if (filter.q && !found) return { total: 0, items: [] }
  const where = and(filtered(s, filter), found?.where)
  const page = await tx
    .select({
      ...columns,
      excerpt: (found
        ? sql<string>`left(ts_headline('simple',${text},${found.query},'MaxWords=35,MinWords=15,StartSel="",StopSel=""'),500)`
        : sql<string>`left(${text},240)`
      ).as('excerpt'),
    })
    .from(d)
    .where(where)
    .orderBy(...(found ? [desc(found.rank)] : []), desc(d.updatedAt), d.id)
    .limit(limit)
    .offset(offset)
  return {
    total: await tx.$count(d, where),
    items: page.map(({ excerpt, ...row }) => ({ ...item(Row.parse(row)), excerpt })),
  }
}
// Whole documents of a filter, in the order of the list without a search.
export async function entire(tx: Tx, s: Scope, filter: KnowledgeFilter, limit: number, offset = 0) {
  const found = await tx
    .select(columns)
    .from(d)
    .where(and(filtered(s, filter), match(filter.q)?.where))
    .orderBy(desc(d.updatedAt), d.id)
    .limit(limit)
    .offset(offset)
  return rows.parse(found)
}
export async function byId(tx: Tx, s: Scope, ids: DocumentId[], editing = false) {
  const found = await tx
    .select(columns)
    .from(d)
    .where(
      and(
        knowledge(s),
        inArray(d.id, ids),
        editing ? undefined : sql`(app.channel()='app' OR ${ready})`,
      ),
    )
  return rows.parse(found)
}

export async function profile(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.profile_state(${s.site}) AS value`)
  return KnowledgeProfile.parse(result.rows[0]?.value)
}
export async function propose(tx: Tx, s: Scope, id: string, body: CompanyProposal) {
  const result = await tx.execute(
    sql`SELECT data.suggest_company(${s.site},${id}::uuid,${JSON.stringify(body)}::jsonb) AS value`,
  )
  return z.enum(['open', 'same', 'conflict', 'too_large']).parse(result.rows[0]?.value)
}
