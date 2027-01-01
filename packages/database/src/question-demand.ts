import { sql, type SQL } from 'drizzle-orm'

export const demandFor = (site: SQL, market: SQL | string, language: SQL | string, key: SQL) => sql`
  SELECT max(estimate) FILTER (WHERE engine='google') AS searches,
    max(observed_at) FILTER (WHERE engine='google' AND estimate IS NOT NULL) AS searched_at,
    (jsonb_agg(jsonb_build_object('engine',engine,'estimate',estimate,'observedAt',observed_at))
      FILTER (WHERE engine='chatgpt' AND estimate IS NOT NULL))->0 AS "aiRequests",
    CASE WHEN count(*) FILTER (WHERE engine='chatgpt')=0 THEN 'unknown'
      WHEN count(estimate) FILTER (WHERE engine='chatgpt')=0 THEN 'not_reported' END AS "aiRequestsReason",
    coalesce(jsonb_agg(jsonb_build_object('engine',engine,'place',place,'observedAt',observed_at)
      ORDER BY engine) FILTER (WHERE place IS NOT NULL),'[]'::jsonb) AS citations
  FROM data.question_demand WHERE workspace_id=${site} AND market=${market}
    AND language=${language} AND key=${key}`

export const demandColumns = sql`qdm."aiRequests",qdm."aiRequestsReason",qdm.citations`
export const keywordDemand = sql` CROSS JOIN LATERAL (${demandFor(
  sql`k.workspace_id`,
  sql`k.market`,
  sql`k.language`,
  sql`data.rank_fold(k.normalized)`,
)}) qdm`
