-- A briefing also keeps the stored search volume (docs/adr/0020-agent-access.md). Volume and
-- intent come from the saved keyword, from earlier research or from a keyword list of a domain.

-- Figures of one phrase in the lists the customer keeps about domains, the newest first.
-- domain_keyword_stats answers the same for saved keywords.
CREATE FUNCTION data.domain_phrase_stats(w uuid,m text,l text,phrase text)
RETURNS TABLE(observed_at bigint,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (extract(epoch FROM e.last_seen::date)*1000)::bigint,e.value->'stats'
 FROM data.domain_visible(w) v
 JOIN data.domain_profile p ON p.organization_id=v.organization_id AND p.customer_id=v.customer_id
 CROSS JOIN LATERAL data.market_entities(w,p.id) e
 WHERE v.words AND e.kind IN ('keyword','gapKeyword') AND e.market_key=lower(m)||'-'||l AND e.key=phrase
   AND jsonb_typeof(e.value->'stats')='object'
 ORDER BY e.last_seen DESC,(e.kind='keyword') DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION data.domain_phrase_stats(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.domain_phrase_stats(uuid,text,text,text) TO cf_app;

-- The volume leaves the app under the same proof as the intent: the own order of the keyword.
-- A figure from another list has none here. readBrief looks it up again for the caller.
DO $$ DECLARE source text; old text:='(''intent'',''keywords'',''metrics''),'; BEGIN
 source:=pg_get_functiondef('data.brief_withheld(data.content_brief)'::regprocedure);
 IF cardinality(string_to_array(source,old))<>2 THEN RAISE EXCEPTION 'Unexpected definition of data.brief_withheld'; END IF;
 EXECUTE replace(source,old,old||'(''volume'',''keywords'',''metrics''),');
END $$;
