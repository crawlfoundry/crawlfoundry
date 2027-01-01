-- Pages with an unknown owner are rare. Their own index answers without unpacking every stored page.
CREATE INDEX keyword_reading_unknown ON data.keyword_reading(workspace_id,keyword_id,observed_at,profile)
 WHERE kind='serp' AND value ? 'unknown';

-- Leave room for a 260 second organic search, including relay and storage.
DO $$
-- PL/pgSQL ends a condition at the first THEN, so every CASE stands in parentheses.
DECLARE edit record; source text;
 live text:=$a$(CASE WHEN kind='serps' THEN 420000 ELSE 120000 END)$a$;
 overview text:=$a$(CASE WHEN r.provider='google_ai_overview' THEN 420000 ELSE 120000 END)$a$;
 exploration text:=$a$(CASE WHEN e.providers @> '[{"provider":"google_ai_overview"}]' THEN 420000 ELSE 120000 END)$a$;
 shown text:=$a$(CASE WHEN r.provider='google_ai_overview' THEN 420000 ELSE 60000 END)$a$;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
   ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)','at_ms+240000',
     $a$at_ms+(CASE WHEN p_path='serp/google/organic/live/advanced' THEN 420000 ELSE 240000 END)$a$),
   -- Concurrent receipts must not shorten another search's lease.
   ('data.claim_discovery_task(uuid,uuid)','lease_until=now_ms+120000','lease_until=now_ms+'||live),
   ('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)','lease_until=now_ms+120000','lease_until=now_ms+'||live),
   ('data.discovery_record_intent(uuid,uuid,integer,integer,numeric)','t.started_at<=now_ms-1800000',
     $a$t.started_at<=now_ms-(CASE WHEN t.kind='serps' THEN 1440000 ELSE 1800000 END)$a$),
   ('data.discovery_beat(uuid,uuid,jsonb,integer)','lease_until=now_ms+120000','lease_until=now_ms+'||live),
   ('data.continue_visibility(uuid,text)','*1000-120000','*1000-'||overview),
   ('data.visibility_status(uuid,uuid,jsonb)','r.started_at<=c.at_ms-120000','r.started_at<=c.at_ms-'||overview),
   ('data.continue_exploration(uuid,uuid)','*1000-120000','*1000-'||exploration),
   ('data.mark_exploration_sent(uuid,uuid)','e.created_at>at_ms-120000','e.created_at>at_ms-'||exploration),
   -- Lock the same payers as the two recovery loops.
   ('data.recover_visibility()','r.started_at<=at_ms-120000 AND r.maximum_cents',
     'r.started_at<=at_ms-'||overview||' AND r.maximum_cents'),
   ('data.recover_visibility()','r.started_at<=at_ms-120000 AND NOT jobs.visibility_app',
     'r.started_at<=at_ms-'||overview||' AND NOT jobs.visibility_app'),
   ('data.recover_visibility()','e.created_at<=at_ms-120000 AND e.maximum_cents',
     'e.created_at<=at_ms-'||exploration||' AND e.maximum_cents'),
   ('data.recover_visibility()',$a$e.created_at<=at_ms-120000
   ORDER BY$a$,'e.created_at<=at_ms-'||exploration||' ORDER BY'),
   ('jobs.run_entries(uuid)','r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000',
     'r.started_at<=extract(epoch FROM statement_timestamp())*1000-'||shown),
   ('app.activity_entries(uuid,uuid,bigint)','r.started_at<=extract(epoch FROM statement_timestamp())*1000-60000',
     'r.started_at<=extract(epoch FROM statement_timestamp())*1000-'||shown),
   ('billing.spending_usage(uuid,bigint,bigint)','r.started_at<=as_of-60000 THEN r.started_at+60000',
     'r.started_at<=as_of-'||shown||' THEN r.started_at+'||shown),
   -- Keep the page. A missing owner cannot establish a negative position.
   ('data.rank_order_keywords(uuid,uuid)','x.depth FROM data.keyword_reading x',
     $a$x.depth,x.value ? 'unknown' AS unclear FROM data.keyword_reading x$a$),
   ('data.rank_order_keywords(uuid,uuid)','y.depth,y.state FROM data.rank_doubt y',
     $a$y.depth,y.state,y.value ? 'unknown' AS unclear FROM data.rank_doubt y$a$),
   ('data.rank_order_keywords(uuid,uuid)',$a$||CASE WHEN r.observed_at IS NULL AND d.state<>'shallow'$a$,
     $b$||CASE WHEN r.position IS NULL AND coalesce(r.unclear,d.unclear) THEN '{"unknown":true}'::jsonb
       WHEN r.observed_at IS NULL AND d.state<>'shallow'$b$),
   -- An inconclusive page has no daily point. Check its actual order before using any address.
   ('data.start_serp_benchmark(uuid,uuid,uuid,bigint,text,integer,jsonb,boolean)',
     $a$WHERE k.workspace_id=w AND k.id=keyword ORDER BY p.profile DESC LIMIT 1;$a$,
     $b$WHERE k.workspace_id=w AND k.id=keyword ORDER BY p.profile DESC LIMIT 1;
   IF NOT FOUND THEN
     SELECT k.phrase,k.market,k.language,k.device,k.location,seen AS measured_at,
       ARRAY(SELECT h->>'url' FROM jsonb_array_elements(p.value->'results') h
         WHERE (h->>'organic')::int BETWEEN 1 AND 10 AND NOT h ? 'cut' AND h->>'url' IS NOT NULL) AS urls INTO source
     FROM data.keyword k CROSS JOIN (
       SELECT r.profile,r.value FROM data.keyword_reading r
       WHERE r.workspace_id=w AND r.keyword_id=keyword AND r.kind='serp' AND r.observed_at=seen
         AND (r.source<>'provider' OR (r.profile=data.rank_profile() AND jobs.keyword_readable(w,r.order_id)))
       UNION ALL
       SELECT d.profile,d.value FROM data.rank_doubt d
       WHERE d.workspace_id=w AND d.keyword_id=keyword AND d.observed_at=seen
         AND d.profile=data.rank_profile() AND jobs.keyword_readable(w,d.order_id)
     ) p WHERE k.workspace_id=w AND k.id=keyword AND p.value ? 'unknown'
     ORDER BY p.profile DESC LIMIT 1;
   END IF;$b$),
   ('data.rank_verdict(jsonb,integer,integer)',$a$WHEN reading ? 'searched' THEN 'shallow'$a$,
     $a$WHEN reading ?| ARRAY['searched','unknown'] THEN 'shallow'$a$),
   ('data.rank_incoming(data.keyword_reading[])','r.depth IS NOT NULL',
     $a$r.depth IS NOT NULL AND (r.position IS NOT NULL OR NOT r.value ? 'unknown')$a$),
   ('data.prune_readings()','RETURNING workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,landing',
     'RETURNING workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,landing,value'),
   ('data.prune_readings()','FROM gone ON CONFLICT',
     $a$FROM gone WHERE position IS NOT NULL OR NOT value ? 'unknown' ON CONFLICT$a$),
   ('jobs.automation_alert_facts(uuid)',$a$AND m.kind='serp'$a$,
     $a$AND m.kind='serp' AND (m.position IS NOT NULL OR NOT m.value ? 'unknown')$a$),
   ('data.report_rankings(uuid,uuid,bigint,bigint,text)',$a$AND x.kind='serp'$a$,
     $b$AND x.kind='serp' AND (x.position IS NOT NULL OR NOT EXISTS(SELECT FROM data.keyword_reading u
       WHERE u.workspace_id=x.workspace_id AND u.keyword_id=x.keyword_id AND u.observed_at=x.observed_at
         AND u.profile=x.profile AND u.kind='serp' AND u.value ? 'unknown'))$b$),
   ('jobs.withhold_ranking(jobs.keyword_order,uuid,bigint,jsonb,integer,boolean,bigint)',
     $a$UPDATE data.rank_doubt SET state='open' WHERE id=d.id;
   RETURN true;$a$,
     $b$UPDATE data.rank_doubt SET state='open' WHERE id=d.id;
   RETURN NOT reading ? 'unknown';$b$),
   ('jobs.withhold_ranking(jobs.keyword_order,uuid,bigint,jsonb,integer,boolean,bigint)',
     'proven:=d.id IS NOT NULL',$a$proven:=d.id IS NOT NULL AND NOT reading ? 'unknown'$a$),
   ('jobs.withhold_ranking(jobs.keyword_order,uuid,bigint,jsonb,integer,boolean,bigint)',
     $a$reading ?| ARRAY['ended','whole']$a$,$a$NOT reading ? 'unknown' AND reading ?| ARRAY['ended','whole']$a$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- The original sources and the exact reading visible under its own RLS policies.
ALTER POLICY shared_benchmark ON data.serp_benchmark
 USING ((SELECT app.channel())='app'
   OR EXISTS(SELECT FROM data.serp_lookup l WHERE l.workspace_id=serp_benchmark.workspace_id AND l.id=serp_benchmark.lookup_id)
   OR EXISTS(SELECT FROM data.rank_point p WHERE p.workspace_id=serp_benchmark.workspace_id AND p.keyword_id=serp_benchmark.keyword_id
     AND p.day=(serp_benchmark.measured_at/86400000)::integer)
   OR EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=serp_benchmark.workspace_id AND r.keyword_id=serp_benchmark.keyword_id
     AND r.kind='serp' AND r.observed_at=serp_benchmark.measured_at AND r.value ? 'unknown')
   OR EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=serp_benchmark.workspace_id AND d.keyword_id=serp_benchmark.keyword_id
     AND d.observed_at=serp_benchmark.measured_at AND d.value ? 'unknown'));
