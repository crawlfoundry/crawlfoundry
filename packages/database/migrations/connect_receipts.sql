-- A local result can finish before its signed receipt arrives.
DO $change$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- App answers join the shared count. connect_text_dispatch.sql already leaves overruns to their own link.
  ('billing.connect_losses_ok(uuid,bigint,text)',
   $a$s.product IN ('text','agent','visibility') AND p.state='failed'$a$,
   $b$s.product IN ('text','agent','visibility','visibility_app') AND p.state='failed'$b$),
  -- The first daily budget must inherit the hold, even after local delivery.
  ('billing.day_purchases(uuid,bigint)',
   $a$coalesce(billing.local_volume_cost(j),0),j.settled_at IS NULL$a$,
   $b$coalesce(billing.local_volume_cost(j),0),j.settled_at IS NULL OR EXISTS(
     SELECT FROM billing.connect_order c WHERE c.id=j.id AND c.organization_id=team AND c.source='local_volume' AND c.state='open')$b$),
  ('billing.day_purchases(uuid,bigint)',
   $a$coalesce(billing.check_cost(o),billing.check_limit(o)),o.state='accepted'$a$,
   $b$coalesce(billing.check_cost(o),billing.check_limit(o)),o.state='accepted' OR EXISTS(
     SELECT FROM billing.connect_order c WHERE c.id=o.id AND c.organization_id=team AND c.source='check' AND c.state='open')$b$),
  -- Serialize the snapshot with connect_order_close, which locks the receipt first.
  ('billing.daily_limit_direct(uuid,text,integer,integer)',
   $a$PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;$a$,
   $b$PERFORM FROM billing.connect_order WHERE organization_id=team AND id=ANY(ending) AND source IN ('check','local_volume')
       ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;$b$),
  ('billing.seed_client(uuid,text,uuid,uuid,bigint)',
   $a$UNION ALL SELECT order_id FROM billing.check_hold WHERE budget=cap AND NOT settled$a$,
   $b$UNION ALL SELECT order_id FROM billing.check_hold WHERE budget=cap AND NOT settled
   UNION ALL SELECT order_id FROM billing.local_volume_hold WHERE budget=cap AND NOT settled$b$),
  ('billing.seed_client(uuid,text,uuid,uuid,bigint)',
   $a$PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;$a$,
   $b$PERFORM FROM billing.connect_order WHERE organization_id=team AND id=ANY(ending) AND source IN ('check','local_volume')
   ORDER BY id FOR NO KEY UPDATE NOWAIT;
 PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;$b$),
  -- App answers share the batch and the spending row with the other assistants.
  ('billing.connect_ai_work(uuid,bigint,bigint)',
   $a$SELECT c.source,c.accepted_at$a$,
   $b$SELECT CASE WHEN c.source='visibility_app' THEN 'visibility' ELSE c.source END AS source,c.accepted_at$b$),
  ('billing.connect_ai_work(uuid,bigint,bigint)',
   $a$c.source IN ('visibility','agent')$a$,
   $b$c.source IN ('visibility','visibility_app','agent')$b$)
 ) v(name,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.name::regprocedure),E'\r\n',E'\n');
   edit.marker:=replace(edit.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $change$;
