import { searchPosition } from './search-position.ts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  ListingFacts,
  type ReviewFilter,
  type ReviewsInput,
} from '@crawlfoundry/contracts/agent/local-profiles'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Listings of saved businesses on Google Maps and their reviews (business_details.sql).
const at = z.coerce.number()
const rate = z.coerce.number().nullable()
export type MeasureKind = 'profile' | 'reviews'
export type StoredReview = {
  // Hexadecimal, of the identifier the supplier uses.
  digest: string
  writtenAt: number
  rating: number | null
  text: string | null
  language: string | null
  photos: number
  answer: string | null
  answeredAt: number | null
}
// Worker side, inside the lease of the purchase.
export async function insert(
  tx: Tx,
  site: string,
  order: string,
  row: {
    kind: MeasureKind
    business: string
    market: string
    language: string
    asked: number
    rating: number | null
    votes: number | null
    stars: number[] | null
    facts: ListingFacts | null
    received?: number
    reviews: StoredReview[]
  },
  now: number,
) {
  const held = await tx.execute(sql`SELECT data.holds_business(${row.business}) AS held`)
  if (held.rows[0]?.held !== true) return 0
  const { rows } =
    await tx.execute(sql`INSERT INTO data.business_measure(workspace_id,business_id,order_id,kind,market,language,measured_at,
      asked,received,rating,votes,stars,facts)
    VALUES(${site},${row.business},${order},${row.kind},${row.market},${row.language},${now},${row.asked},${row.received ?? row.reviews.length},
      ${row.rating},${row.votes},${row.stars && sql`${sql.param(row.stars)}::integer[]`},${row.facts && JSON.stringify(row.facts)}::jsonb)
    RETURNING id`)
  const { id } = z.object({ id: z.uuid() }).parse(rows[0])
  if (!row.reviews.length) return 1
  // A review can be changed or answered later. The newest delivery counts.
  const stored =
    await tx.execute(sql`INSERT INTO data.business_review(workspace_id,business_id,measure_id,digest,written_at,rating,body,
      language,photos,answer,answered_at)
    SELECT ${site},${row.business},${id},decode(r.digest,'hex'),r."writtenAt",r.rating,r.text,r.language,r.photos,r.answer,r."answeredAt"
    FROM jsonb_to_recordset(${JSON.stringify(row.reviews)}::jsonb) r(digest text,"writtenAt" bigint,rating numeric,text text,
      language text,photos integer,answer text,"answeredAt" bigint)
    ON CONFLICT ON CONSTRAINT business_review_once DO UPDATE SET measure_id=excluded.measure_id,written_at=excluded.written_at,
      rating=excluded.rating,body=excluded.body,language=excluded.language,photos=excluded.photos,answer=excluded.answer,
      answered_at=excluded.answered_at`)
  return stored.rowCount ?? 0
}
// Businesses whose last measurement is current, with its time.
export async function current(
  tx: Tx,
  s: Scope,
  q: {
    kind: MeasureKind
    businesses: string[]
    market: string
    language: string
    since: number
    asked: number
  },
) {
  const { rows } =
    await tx.execute(sql`SELECT m.business_id AS key,max(m.measured_at) AS at FROM data.business_measure m
    WHERE m.workspace_id=${s.site} AND m.kind=${q.kind} AND m.business_id=ANY(${sql.param(q.businesses)}::uuid[])
      AND m.market=${q.market} AND m.language=${q.language} AND m.measured_at>=${q.since}
      -- Fewer than asked for: there are no more.
      AND (m.asked>=${q.asked} OR m.received<m.asked) GROUP BY 1`)
  const found = z.array(z.object({ key: z.string(), at })).parse(rows)
  return new Map(found.map((row) => [row.key, row.at]))
}

const Measure = z.object({
  id: z.uuid(),
  kind: z.enum(['profile', 'reviews']),
  at,
  rating: rate,
  votes: z.int().nullable(),
})
// Newest first, of both kinds. A measurement without votes and rating says nothing here.
export async function course(tx: Tx, s: Scope, business: string, limit: number) {
  const { rows } =
    await tx.execute(sql`SELECT m.id,m.kind,m.measured_at AS at,m.rating,m.votes FROM data.business_measure m
    WHERE m.workspace_id=${s.site} AND m.business_id=${business} ORDER BY m.measured_at DESC,m.id LIMIT ${limit}`)
  return z.array(Measure).parse(rows)
}
const Listing = Measure.extend({
  business: z.uuid(),
  market: z.string(),
  language: z.string(),
  stars: z.array(z.int()).nullable(),
  facts: ListingFacts.nullable(),
})
export type StoredListing = z.infer<typeof Listing>
// The newest listing of every business, or of one.
export async function listings(tx: Tx, s: Scope, business: string | null) {
  const { rows } =
    await tx.execute(sql`SELECT DISTINCT ON (m.business_id) m.id,m.kind,m.measured_at AS at,m.rating,m.votes,
      m.business_id AS business,m.market,m.language,m.stars,m.facts FROM data.business_measure m
    WHERE m.workspace_id=${s.site} AND m.kind='profile' AND m.business_id=coalesce(${business}::uuid,m.business_id)
    ORDER BY m.business_id,m.measured_at DESC`)
  return z.array(Listing).parse(rows)
}
const measuredReviews = (s: Scope, business?: string) => sql`EXISTS (SELECT FROM data.business_measure m
  WHERE m.workspace_id=${s.site} AND m.kind='reviews'
    AND m.business_id=coalesce(${business ?? null}::uuid,m.business_id))`
export async function summary(tx: Tx, s: Scope, business: string) {
  const { rows } = await tx.execute(sql`SELECT count(*)::int AS stored,
      count(*) FILTER (WHERE r.answer IS NULL)::int AS unanswered,
      count(*) FILTER (WHERE r.answer IS NULL AND r.rating<=2)::int AS critical,
      count(*) FILTER (WHERE r.rating<=2)::int AS low,max(r.written_at) AS newest
    FROM data.business_review r WHERE r.workspace_id=${s.site} AND r.business_id=${business}
    HAVING count(*)>0 OR ${measuredReviews(s, business)}`)
  const Found = z.object({
    ...{ stored: z.int(), unanswered: z.int(), critical: z.int(), low: z.int() },
    newest: at.nullable(),
  })
  return Found.nullable().parse(rows[0] ?? null)
}

const Review = z.object({
  id: z.uuid(),
  business: z.uuid(),
  at,
  rating: rate,
  text: z.string().nullable(),
  language: z.string().nullable(),
  photos: z.int(),
  answer: z.string().nullable(),
  answeredAt: at.nullable(),
})
export type ReviewRow = z.infer<typeof Review>
// One review with its suggested answer (review_answers.sql). Undefined for one nobody may see here.
export async function review(tx: Tx, s: Scope, id: string) {
  const { rows } =
    await tx.execute(sql`SELECT r.id,r.business_id AS business,r.rating,r.body AS text,r.answer,r.suggestion
    FROM data.business_review r WHERE r.workspace_id=${s.site} AND r.id=${id}::uuid`)
  const One = Review.pick({ id: true, business: true, rating: true, text: true, answer: true })
  return z.array(One.extend({ suggestion: z.string().nullable() })).parse(rows)[0]
}
const day = 86_400_000
export async function reviews(
  tx: Tx,
  s: Scope,
  { businessId, q, minRating, maxRating, answered, from, to }: ReviewFilter,
  { sort = '-writtenAt', limit, offset }: { sort?: ReviewsInput['sort']; limit: number; offset: number },
) {
  const where = sql`FROM data.business_review r WHERE r.workspace_id=${s.site}
    AND r.business_id=coalesce(${businessId ?? null}::uuid,r.business_id)
    AND (${q ?? null}::text IS NULL OR ${searchPosition(sql`concat_ws(' ',r.body,r.answer)`, q)}>0)
    AND (${minRating ?? null}::int IS NULL OR r.rating>=${minRating ?? null}::int)
    AND (${maxRating ?? null}::int IS NULL OR r.rating<=${maxRating ?? null}::int)
    AND (${answered ?? null}::boolean IS NULL OR (r.answer IS NOT NULL)=${answered ?? null}::boolean)
    AND r.written_at>=${from ? Date.parse(from) : 0} AND r.written_at<${to ? Date.parse(to) + day : Number.MAX_SAFE_INTEGER}`
  const desc = sort.startsWith('-')
  const by = sort.endsWith('rating') ? sql`r.rating` : sql`r.written_at`
  const { rows } =
    await tx.execute(sql`SELECT r.id,r.business_id AS business,r.written_at AS at,r.rating,r.body AS text,r.language,r.photos,
      r.answer,r.answered_at AS "answeredAt" ${where}
    ORDER BY ${by} ${desc ? sql`DESC` : sql`ASC`} NULLS LAST,r.written_at DESC,r.id LIMIT ${limit} OFFSET ${offset}`)
  const all = await tx.execute(sql`SELECT count(*)::int AS total,
    count(*)>0 OR ${measuredReviews(s, businessId)} AS measured ${where}`)
  return {
    rows: z.array(Review).parse(rows),
    ...z.object({ total: z.int(), measured: z.boolean() }).parse(all.rows[0]),
  }
}
