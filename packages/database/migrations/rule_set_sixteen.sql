-- Use the same rule as the suggestion reader, without joining audit series.
CREATE OR REPLACE FUNCTION data.baseline_supported(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((value->>'normalization')::int=1 AND
   NOT data.action_unverified(value->>'rule',(value->>'ruleVersion')::int),false)
$$;
