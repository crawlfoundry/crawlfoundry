import { z } from 'zod'
import type { Client } from 'pg'

const n = z.coerce.number().int().nonnegative()
const Counts = z.strictObject({
  day: z.enum(['2026-12-16', '2026-12-17']).nullable(),
  readings: n,
  exactly30: n,
  from21To29: n,
  withoutPosition: n,
  shownAsLost: n,
  neverChecked: n,
  websites: n,
  keywords: n,
  scheduledRuns: n,
})

// Result lists the supplier delivered short on 16 and 17 December 2026 were stored
// as complete. Counts them and changes nothing. The answer holds numbers only.
export async function shortLists(db: Client) {
  const result = await db.query(`
 WITH short AS MATERIALIZED (
  SELECT r.workspace_id,r.keyword_id,r.profile,r.order_id,r.observed_at,r."position" AS pos,
    jsonb_array_length(r.value->'results') AS hits,(r.observed_at-1797379200000)/86400000 AS day
  FROM data.keyword_reading r
  WHERE r.kind='serp' AND r.source='provider'
    AND r.observed_at>=1797379200000 AND r.observed_at<1797548400000
    AND r.value->'ended'='true'::jsonb AND jsonb_array_length(r.value->'results') BETWEEN 21 AND 30
 ), judged AS (
  SELECT s.*,b."position" AS before_pos,o.automation_schedule_id AS schedule,o.scheduled_at AS slot
  FROM short s
  LEFT JOIN jobs.keyword_order o ON o.id=s.order_id AND o.workspace_id=s.workspace_id
  LEFT JOIN LATERAL (
    SELECT p."position" FROM data.keyword_reading p
    WHERE p.workspace_id=s.workspace_id AND p.keyword_id=s.keyword_id AND p.kind='serp'
      AND p.profile=s.profile AND p.observed_at<s.observed_at
    ORDER BY p.observed_at DESC LIMIT 1) b ON true
 )
 SELECT CASE WHEN grouping(day)=0 THEN CASE day WHEN 0 THEN '2026-12-16' ELSE '2026-12-17' END END AS day,
  count(*) AS readings,
  count(*) FILTER (WHERE hits=30) AS "exactly30",
  count(*) FILTER (WHERE hits<30) AS "from21To29",
  count(*) FILTER (WHERE pos IS NULL) AS "withoutPosition",
  count(*) FILTER (WHERE pos IS NULL AND before_pos IS NOT NULL) AS "shownAsLost",
  -- The earlier position was further down than the list reached.
  count(*) FILTER (WHERE pos IS NULL AND before_pos>hits) AS "neverChecked",
  count(DISTINCT workspace_id) AS websites,
  count(DISTINCT (workspace_id,keyword_id)) AS keywords,
  count(DISTINCT (schedule,slot)) FILTER (WHERE schedule IS NOT NULL AND pos IS NULL AND before_pos IS NOT NULL)
    AS "scheduledRuns"
 FROM judged GROUP BY ROLLUP(day) ORDER BY grouping(day),day`)
  const rows = z.array(Counts).parse(result.rows)
  return { total: rows.at(-1), days: rows.slice(0, -1) }
}
