import { sql, type SQL } from 'drizzle-orm'
import type { Scope } from './access.ts'
import { ownHost, ownSql } from './ranking-selection.ts'

export const fixedHosts = (s: Scope) => sql`SELECT host FROM data.competitor
  WHERE workspace_id=${s.site} AND state='confirmed' ORDER BY host LIMIT 10`

// Resolve each distinct name once. Nested confirmed hosts each get their own best position.
// With others, keep unclaimed names and group the website under its own name.
export function hostMap(s: Scope, observed: SQL, targets: SQL, others = false) {
  return sql`names AS MATERIALIZED (
      SELECT host AS actual,${ownSql(s, sql`host`)} AS mine FROM (${observed}) distinct_hosts
    ), matched_hosts AS (
      -- Drop one complete label per step. Equality lets PostgreSQL hash the targets.
      WITH RECURSIVE suffixes(actual,host) AS (
        SELECT actual,actual FROM names WHERE NOT mine
        UNION ALL
        SELECT actual,substr(host,strpos(host,'.')+1) FROM suffixes WHERE strpos(host,'.')>0
      )
      SELECT s.actual,t.host FROM suffixes s JOIN (${targets}) t ON t.host=s.host
    ), mapped AS MATERIALIZED (${
      others
        ? sql`SELECT n.actual,n.mine,CASE WHEN n.mine THEN ${ownHost(s.domain)}::text
            ELSE coalesce(t.host,n.actual) END AS host
          FROM names n LEFT JOIN matched_hosts t ON t.actual=n.actual`
        : sql`SELECT actual,false AS mine,host FROM matched_hosts`
    })`
}

export const hitNames = (s: Scope, points: SQL) => sql`SELECT DISTINCT h.host
  FROM ${points} p JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=p.id
    AND h.day=p.day AND h.profile=p.profile WHERE h.organic IS NOT NULL`

export const featureNames = (s: Scope, points: SQL) => sql`SELECT DISTINCT f.host
  FROM ${points} p JOIN data.rank_feature_hit f ON f.workspace_id=${s.site} AND f.keyword_id=p.id
    AND f.day=p.day AND f.profile=p.profile`
