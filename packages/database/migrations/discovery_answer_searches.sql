-- Visibility may have a different supplier or a narrower grant than research.
-- Keep the answer ID private. Recheck the original right whenever a program reads the run.
CREATE FUNCTION billing.discovery_text_right(t data.discovery_task,wanted text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)=jsonb_array_length(t.plan->'prompts')
   AND coalesce(bool_and(billing.connect_kept(o.id,wanted) IS TRUE),false)
 FROM generate_series(0,jsonb_array_length(t.plan->'prompts')-1) i
 JOIN billing.connect_order o ON o.id=data.discovery_meter(t.id,i)
 WHERE o.organization_id=t.organization_id AND o.product='text' AND o.source='discovery'
$$;
REVOKE ALL ON FUNCTION billing.discovery_text_right(data.discovery_task,text) FROM PUBLIC,cf_worker,cf_app;

CREATE FUNCTION data.discovery_question_rights() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH scope AS MATERIALIZED (SELECT app.module_site('keywords',false) AS w,app.sharing_channel() AS way)
 SELECT CASE WHEN session_user<>'cf_app' OR app.channel()='none' THEN NULL ELSE (
   SELECT coalesce(jsonb_object_agg(id,true),'{}'::jsonb) FROM (
   SELECT 'a:'||a.answer AS id FROM data.visibility_answer a,scope s WHERE app.channel()='app'
     AND a.workspace_id=s.w AND s.w=app.module_site('visibility',false)
   UNION ALL
   SELECT 'a:'||a FROM data.visibility_open() a,scope s WHERE s.w=app.module_site('visibility',false)
     AND app.grant_allows(s.w,'ai_visibility','read')
   UNION ALL SELECT 't:'||t.id FROM data.discovery_task t,scope s
   WHERE t.workspace_id=s.w AND t.organization_id=app.config('org')::uuid AND t.kind='fanout'
     AND CASE t.plan->>'channel'
       WHEN 'selfhost' THEN true
       WHEN 'connect' THEN app.channel()='app' AND billing.discovery_text_right(t,'show')
       WHEN 'cloud' THEN app.channel()='app' OR billing.agreement_covers('cloud','openrouter',t.plan#>>'{binding,accountHash}','agent',s.way)
       ELSE false END) allowed) END
$$;

CREATE FUNCTION data.discovery_readable_origin(e jsonb,rights jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT rights IS NULL OR CASE
   WHEN e ? 'answer' THEN rights ? ('a:'||(e->>'answer'))
   WHEN e->>'source' IN ('fanout','fanout_stated') THEN rights ? ('t:'||(e->>'order'))
   ELSE true END
$$;

-- An independent source still allows the same phrase. Never expose a hidden question.
CREATE FUNCTION data.discovery_held_sources(origins jsonb,held text[],rights jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN rights IS NULL THEN held ELSE held||ARRAY(
   SELECT s FROM unnest(ARRAY['fanout','fanout_stated','serp_related']) s
   WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(origins) e
     WHERE e->>'source'=s AND data.discovery_readable_origin(e,rights))) END
$$;
REVOKE ALL ON FUNCTION data.discovery_question_rights(),data.discovery_readable_origin(jsonb,jsonb),
 data.discovery_held_sources(jsonb,text[],jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_question_rights(),data.discovery_readable_origin(jsonb,jsonb),
 data.discovery_held_sources(jsonb,text[],jsonb) TO cf_app,cf_worker;

ALTER POLICY shared_candidate ON data.discovery_candidate USING (
 (SELECT data.discovery_ai_process()) OR NOT sources <@
 data.discovery_held_sources(provenance,(SELECT data.discovery_withheld()),(SELECT data.discovery_question_rights())));
ALTER POLICY shared_fanout ON data.discovery_fanout USING (
 ((SELECT app.channel())='app' OR provider NOT IN ('google_ai_overview','google_ai_mode'))
 AND (SELECT data.discovery_question_rights()) ? ('t:'||order_id::text));

CREATE OR REPLACE VIEW data.discovery_item WITH (security_invoker=true) AS
 SELECT c.run_id,c.workspace_id,c.key,c.phrase,c.words,c.question,
  ARRAY(SELECT CASE s WHEN 'supplier_related' THEN 'related' ELSE s END AS name
    FROM unnest(c.sources) WITH ORDINALITY x(s,n)
    WHERE s<>ALL(data.discovery_held_sources(c.provenance,(SELECT data.discovery_withheld()),
      (SELECT data.discovery_question_rights()))) GROUP BY name ORDER BY min(n)) AS sources,
  (SELECT coalesce(jsonb_agg(CASE e->>'source' WHEN 'supplier_related' THEN e||'{"source":"related"}'
      ELSE e-'answer' END ORDER BY n),'[]'::jsonb)
   FROM jsonb_array_elements(c.provenance) WITH ORDINALITY x(e,n)
   WHERE e->>'source'<>ALL((SELECT data.discovery_withheld())::text[])
    AND data.discovery_readable_origin(e,(SELECT data.discovery_question_rights()))) AS provenance,
  c.created_at,c.saved,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c."position" END AS "position",
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_url END AS position_url,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_source END AS position_source,
  CASE WHEN c.own_topic IS NULL THEN c.topic ELSE coalesce((SELECT t.id FROM data.discovery_own_topic t
    WHERE t.run_id=c.run_id AND t.id=c.own_topic AND NOT t.removed),c.topic) END AS topic,c.terms,c.hidden
 FROM data.discovery_candidate c;

DO $$
DECLARE source text:=pg_get_functiondef('data.discovery_gaps(uuid)'::regprocedure);
 marker constant text:='c.sources <@ g.held';
BEGIN
 IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of data.discovery_gaps'; END IF;
 EXECUTE replace(source,marker,'c.sources <@ data.discovery_held_sources(c.provenance,g.held,(SELECT data.discovery_question_rights()))');
END $$;

-- The authenticated file path also runs as the owner. Enforce each original export right.
CREATE FUNCTION billing.discovery_question_export(c data.discovery_candidate,include_market boolean DEFAULT true) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.sources && ARRAY['seed','saved','audit','autocomplete','questions']
 OR ('search_console'=ANY(c.sources) AND (app.channel()='app' OR app.grant_allows(c.workspace_id,'search_console','read')))
 OR (include_market AND EXISTS(SELECT FROM unnest(c.sources) s WHERE s IN ('related','supplier_related','competitor')
   AND s<>ALL(data.discovery_withheld())))
 OR EXISTS(SELECT FROM jsonb_array_elements(c.provenance) e WHERE CASE
   WHEN e ? 'answer' THEN c.workspace_id=app.module_site('visibility',false)
     AND (app.channel()='app' OR app.grant_allows(c.workspace_id,'ai_visibility','read'))
     AND billing.visibility_permitted(c.workspace_id,(e->>'answer')::uuid,'export') IS TRUE
   WHEN e->>'source' IN ('fanout','fanout_stated') THEN EXISTS(
     SELECT FROM data.discovery_task t WHERE t.workspace_id=c.workspace_id AND t.run_id=c.run_id
       AND t.id=(e->>'order')::uuid AND t.kind='fanout' AND CASE t.plan->>'channel'
         WHEN 'selfhost' THEN true
         WHEN 'connect' THEN billing.discovery_text_right(t,'export')
         WHEN 'cloud' THEN billing.agreement_covers('cloud','openrouter',t.plan#>>'{binding,accountHash}','agent','export')
         ELSE false END)
   ELSE include_market AND e->>'source'='serp_related' END)
$$;
REVOKE ALL ON FUNCTION billing.discovery_question_export(data.discovery_candidate,boolean) FROM PUBLIC,cf_worker,cf_app;
DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('billing.discovery_keys(uuid,uuid,text[])','AND d.id=$2 AND c.key=ANY(keys)'),
   -- A scoped program also needs permission for the original answer.
   ('data.discovery_csv(uuid,uuid,text[])','AND w=app.module_site(''keywords'',false) AND c.workspace_id=w AND c.run_id=$2'),
   ('data.discovery_csv(uuid,uuid,text[])','AND NOT EXISTS(SELECT FROM data.discovery_run d JOIN data.discovery_metric m')
 ) v(name,marker) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   IF edit.name='billing.discovery_keys(uuid,uuid,text[])' THEN
     IF cardinality(string_to_array(source,$a$NOT 'serp_related'=ANY(c.sources)$a$))<>2
       THEN RAISE EXCEPTION 'Unexpected discovery source check'; END IF;
     source:=replace(source,$a$NOT 'serp_related'=ANY(c.sources)$a$,
       $b$NOT 'serp_related'=ANY(c.sources) OR billing.discovery_question_export(c,false)$b$);
     IF cardinality(string_to_array(source,$a$NOT (c.sources && ARRAY['related','supplier_related','competitor'])$a$))<>2
       THEN RAISE EXCEPTION 'Unexpected discovery supplier check'; END IF;
     source:=replace(source,$a$NOT (c.sources && ARRAY['related','supplier_related','competitor'])$a$,
       $b$(NOT (c.sources && ARRAY['related','supplier_related','competitor']) OR billing.discovery_question_export(c,false))$b$);
   END IF;
   EXECUTE replace(source,edit.marker,'AND billing.discovery_question_export(c) '||edit.marker);
 END LOOP;
END $$;

-- Keep one proof per purchase ahead of repeated prompts. The public detail still shows twelve.
CREATE FUNCTION data.discovery_origins(items jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH unique_items AS (
   SELECT e,min(n) AS first_seen FROM jsonb_array_elements(items) WITH ORDINALITY p(e,n) GROUP BY e
 ), ranked AS (
   SELECT e,first_seen,row_number() OVER (PARTITION BY e->>'order',e->>'source' ORDER BY first_seen) AS rank
   FROM unique_items
 ), chosen AS (
   SELECT e,rank,row_number() OVER (ORDER BY (rank=1) DESC,(e ? 'order') DESC,first_seen) AS n
   FROM ranked
 ), sized AS (
   SELECT n,e,CASE WHEN e ? 'order' THEN jsonb_build_object('source',e->'source','order',e->'order')
     WHEN e ? 'answer' THEN jsonb_build_object('source',e->'source','answer',e->'answer')
     ELSE e-'page'-'position' END AS base
   FROM chosen WHERE n<=12 OR (rank=1 AND e ? 'order')
 ), bounded AS (
   SELECT n,CASE WHEN sum(octet_length(base::text)+2) OVER ()
      +sum(octet_length(e::text)-octet_length(base::text)) OVER (ORDER BY n)<=8192 THEN e ELSE base END AS value,
     sum(octet_length(base::text)+2) OVER (ORDER BY n) AS bytes
   FROM sized
 )
 SELECT coalesce(jsonb_agg(value ORDER BY n),'[]'::jsonb) FROM bounded WHERE bytes<=8192
$$;

-- RLS hides a previous answer even from the writer adding an independent source.
CREATE FUNCTION data.merge_discovery_candidates(w uuid,rid uuid,items jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM data.discovery_run r WHERE r.workspace_id=w AND r.id=rid AND NOT r.removed
   AND ((session_user='cf_app' AND app.module_site('keywords',true)=w AND app.config('org')::uuid=r.organization_id)
     OR (data.hold_discovery_lease()=w AND EXISTS(SELECT FROM data.discovery_task t
       WHERE t.id=app.config('discovery_task')::uuid AND t.organization_id=r.organization_id AND t.workspace_id=w
         AND (t.run_id=rid OR (t.kind='supplier_ideas' AND t.plan->>'run'=rid::text))))))
 THEN RAISE insufficient_privilege; END IF;
 WITH updates AS MATERIALIZED (
   SELECT c.key,ARRAY(SELECT DISTINCT v FROM unnest(c.sources||i.sources) v ORDER BY v) AS sources,
     data.discovery_origins(c.provenance||i.provenance) AS provenance
   FROM jsonb_to_recordset(items) AS i(key text,sources text[],provenance jsonb)
   JOIN data.discovery_candidate c ON c.key=i.key AND c.workspace_id=w AND c.run_id=rid
   FOR UPDATE OF c
 )
 UPDATE data.discovery_candidate c SET sources=i.sources,provenance=i.provenance FROM updates i
 WHERE c.workspace_id=w AND c.run_id=rid AND c.key=i.key
   AND (c.sources,c.provenance) IS DISTINCT FROM (i.sources,i.provenance);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION data.discovery_origins(jsonb),data.merge_discovery_candidates(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.discovery_origins(jsonb),data.merge_discovery_candidates(uuid,uuid,jsonb) TO cf_app,cf_worker;
