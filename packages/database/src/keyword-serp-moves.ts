import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Page-1 movement per URL against the measurement before, and how often each
// host ranks across the workspace in the 30 UTC days up to that measurement.
export async function serpMoves(tx: Tx, s: Scope, id: KeywordId) {
  const pointOrder = sql`day DESC,observed_at DESC,profile DESC`
  const points = await tx.execute(sql`SELECT day,profile,observed_at FROM data.rank_point
    WHERE workspace_id=${s.site} AND keyword_id=${id} ORDER BY ${pointOrder} LIMIT 1`)
  const latest = z
    .object({ day: z.int(), profile: z.string(), observed_at: z.coerce.number() })
    .optional()
    .parse(points.rows[0])
  if (!latest) return { measuredAt: null, previousAt: null, urls: [], hosts: [] }
  const before = await tx.execute(sql`SELECT p.day,p.observed_at FROM (
    SELECT day,observed_at FROM data.rank_point
    WHERE workspace_id=${s.site} AND keyword_id=${id} AND profile=${latest.profile} AND day<${latest.day}
    ORDER BY day DESC LIMIT 1) p
    WHERE NOT EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=${s.site}
      AND r.keyword_id=${id} AND r.profile=${latest.profile} AND r.observed_at=p.observed_at
      AND r.kind='serp' AND r.value ? 'unknown')`)
  const prior = z
    .object({ day: z.int(), observed_at: z.coerce.number() })
    .optional()
    .parse(before.rows[0])
  const urls = prior
    ? await tx.execute(sql`SELECT url,min(organic)::int AS previous FROM data.rank_hit
        WHERE workspace_id=${s.site} AND keyword_id=${id} AND profile=${latest.profile} AND day=${prior.day}
          AND organic IS NOT NULL AND NOT cut GROUP BY url LIMIT 100`)
    : { rows: [] }
  const hosts = await tx.execute(sql`WITH page AS (
      SELECT DISTINCT host FROM data.rank_hit
      WHERE workspace_id=${s.site} AND keyword_id=${id} AND profile=${latest.profile} AND day=${latest.day}
        AND organic IS NOT NULL AND organic<=10
    ), newest AS (
      SELECT DISTINCT ON (keyword_id) keyword_id,day,profile FROM data.rank_point
      WHERE workspace_id=${s.site} AND day BETWEEN ${latest.day - 29} AND ${latest.day}
        AND observed_at<=${latest.observed_at}
      ORDER BY keyword_id,${pointOrder}
    )
    SELECT h.host,count(DISTINCT h.keyword_id)::int AS keywords,
      count(DISTINCT h.keyword_id) FILTER (WHERE h.organic<=10)::int AS "topTen",
      round(avg(h.organic),1)::float8 AS average
    FROM page JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.host=page.host AND h.organic IS NOT NULL
    JOIN newest n ON n.keyword_id=h.keyword_id AND n.day=h.day AND n.profile=h.profile
    GROUP BY h.host LIMIT 100`)
  return {
    measuredAt: latest.observed_at,
    previousAt: prior?.observed_at ?? null,
    urls: z.array(z.object({ url: z.string(), previous: z.int().nullable() })).parse(urls.rows),
    hosts: z
      .array(
        z.object({
          host: z.string(),
          keywords: z.int(),
          topTen: z.int(),
          average: z.number().nullable(),
        }),
      )
      .parse(hosts.rows),
  }
}
