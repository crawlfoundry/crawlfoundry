-- SQL-managed tables. The figures follow the existing row policies and grants.
ALTER TABLE data.discovery_metric ADD COLUMN serp_links jsonb
 CHECK (jsonb_typeof(serp_links)='object' AND octet_length(serp_links::text)<=256);
ALTER TABLE data.supplier_idea ADD COLUMN additional_intents text[]
 CHECK (cardinality(additional_intents) BETWEEN 1 AND 4 AND
   additional_intents <@ ARRAY['informational','navigational','commercial','transactional','local']);
-- Keep only indices into the immutable selection and their reasons.
ALTER TABLE jobs.knowledge_analysis ADD COLUMN unreadable jsonb
 CHECK (jsonb_typeof(unreadable)='object' AND octet_length(unreadable::text)<=1024);

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT name,array_agg(marker) AS markers,array_agg(replacement) AS replacements FROM (VALUES
   ('data.save_supplier_ideas(uuid,uuid,jsonb)',$a$intent,trend,measured_at$a$,
    $b$intent,trend,additional_intents,measured_at$b$),
   ('data.save_supplier_ideas(uuid,uuid,jsonb)',$a$coalesce(x.trend,'[]'),stamp$a$,
    $b$coalesce(x.trend,'[]'),x."additionalIntents",stamp$b$),
   ('data.save_supplier_ideas(uuid,uuid,jsonb)',$a$intent text,trend jsonb)$a$,
    $b$intent text,trend jsonb,"additionalIntents" text[])$b$),
   ('data.save_supplier_ideas(uuid,uuid,jsonb)',$a$trend=excluded.trend,$a$,
    $b$trend=excluded.trend,additional_intents=excluded.additional_intents,$b$),
   ('data.save_supplier_ideas(uuid,uuid,jsonb)',$a$i.trend,i.account_hash$a$,
    $b$i.trend,i.additional_intents,i.account_hash$b$),
   ('data.save_supplier_ideas(uuid,uuid,jsonb)',$a$excluded.trend,excluded.account_hash$a$,
    $b$excluded.trend,excluded.additional_intents,excluded.account_hash$b$),
   ('data.domain_keyword_stats(uuid,uuid[])',$a$(e.value->'stats')||CASE$a$,
    $b$(e.value->'stats') || CASE WHEN jsonb_typeof(e.value->'serpLinks')='object'
       THEN jsonb_build_object('serpLinks',e.value->'serpLinks') ELSE '{}'::jsonb END || CASE$b$),
   -- An independent import must match the entire reading before it can be shared.
   ('billing.discovery_import(data.discovery_metric,uuid)',$a$AND r.value=jsonb_build_object$a$,
    $b$AND r.value->'serpLinks' IS NOT DISTINCT FROM m.serp_links
     AND r.value-'serpLinks'=jsonb_build_object$b$),
   -- The self-hosted CSV shortcut predates supplier link figures.
   ('data.discovery_csv(uuid,uuid,text[])',
    $a$AND c.workspace_id=w AND c.run_id=$2 AND c.key=ANY(keys)
   UNION ALL$a$,
    $b$AND c.workspace_id=w AND c.run_id=$2 AND c.key=ANY(keys)
      AND NOT EXISTS(SELECT FROM data.discovery_run d JOIN data.discovery_metric m
        ON (m.workspace_id,m.market,m.language,m.key)=(d.workspace_id,d.market,d.language,c.key)
        WHERE d.workspace_id=w AND d.id=c.run_id AND m.serp_links IS NOT NULL
          AND NOT billing.discovery_import(m))
   UNION ALL$b$),
   ('data.market_export(uuid,jsonb)',
    $a$SELECT count(*) FROM data.discovery_candidate c
       WHERE c.workspace_id=w AND c.run_id=(q->>'run')::uuid AND c.key=ANY(keys)$a$,
    $b$SELECT count(*) FROM data.discovery_csv(w,(q->>'run')::uuid,keys)$b$),
   ('data.measured_series(data.measurement_source)',$a$'previous',r.report->'previous')||CASE$a$,
    $b$'previous',r.report->'previous')
     || CASE WHEN r.report->>'kind'='traffic' AND jsonb_typeof(r.report->'subjectToThresholding')='boolean'
       THEN jsonb_build_object('subjectToThresholding',r.report->'subjectToThresholding') ELSE '{}'::jsonb END
     || CASE$b$),
   ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',$a$skipped=skipped+missed,$a$,
    $b$skipped=skipped+missed,
   unreadable=CASE WHEN missed>0 AND may THEN nullif(coalesce(a.unreadable,'{}') || coalesce((
     SELECT jsonb_object_agg(i,reason) FROM (
       SELECT (p.ord-1)::text AS i,e->'reason' AS reason
       FROM jsonb_array_elements_text(a.plan->'paths') WITH ORDINALITY p(path,ord)
       JOIN jsonb_array_elements(batch->'unreadable') e ON e->>'path'=p.path
       WHERE p.ord BETWEEN a.processed+1 AND a.processed+n AND length(coalesce(e->>'reason',''))<=24
       ORDER BY p.ord LIMIT greatest(0,20-(SELECT count(*) FROM jsonb_object_keys(a.unreadable)))
     ) failures),'{}'),'{}') ELSE a.unreadable END,$b$),
   ('jobs.knowledge_status(uuid,uuid,boolean)',$a$'finishedAt',b.settled_at)$a$,
    $b$'finishedAt',b.settled_at)
    || CASE WHEN a.unreadable IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('unreadable',(
      SELECT jsonb_agg(jsonb_build_object('path',a.plan->'paths'->(e.key::int),'reason',e.value)
        ORDER BY e.key::int) FROM jsonb_each(a.unreadable) e)) END$b$)
 ) v(name,marker,replacement) GROUP BY name LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   FOR i IN 1..cardinality(edit.markers) LOOP
     IF cardinality(string_to_array(source,edit.markers[i]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
     source:=replace(source,edit.markers[i],edit.replacements[i]);
   END LOOP;
   EXECUTE source;
 END LOOP;
END $$;
