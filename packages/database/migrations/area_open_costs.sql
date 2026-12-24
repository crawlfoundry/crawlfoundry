-- A batch of a map run whose receipt never came may still be on the supplier's invoice.
-- The spending report shows it next to the proven amount, in no sum and never as paid.
-- Once Crawl Foundry has settled the order of a linked installation, nothing is open anymore.
DO $change$
DECLARE
 -- In this order: a function only names those before it.
 widened constant text[]:=ARRAY['billing.spending_orders(uuid,bigint,bigint)','billing.spending_visibility(uuid,bigint,bigint)','billing.spending_checks(uuid,bigint,bigint)',
   'billing.spending_usage(uuid,bigint,bigint)','billing.spending_rows(uuid,text,bigint)'];
 sources jsonb:='{}'; step record; target text; source text;
BEGIN
 FOREACH target IN ARRAY widened LOOP
   source:=replace(pg_get_functiondef(target::regprocedure),E'\r\n',E'\n');
   IF cardinality(string_to_array(source,'usd numeric, lost numeric)'))<>2 THEN RAISE EXCEPTION 'Unexpected result of %',target; END IF;
   sources:=sources||jsonb_build_object(target,replace(source,'usd numeric, lost numeric)','usd numeric, lost numeric, open_usd numeric)'));
 END LOOP;
 sources:=sources||jsonb_build_object('billing.spending_jobs(uuid,jsonb)',replace(pg_get_functiondef('billing.spending_jobs(uuid,jsonb)'::regprocedure),E'\r\n',E'\n'));
 FOR step IN SELECT * FROM (VALUES
  ('billing.spending_orders(uuid,bigint,bigint)',$old$false,NULL::numeric,NULL::numeric
 FROM jobs.operation j$old$,
   $new$false,NULL::numeric,NULL::numeric,NULL::numeric
 FROM jobs.operation j$new$),
  ('billing.spending_orders(uuid,bigint,bigint)',$old$d.direct,i.usd,i.lost
 FROM jobs.keyword_order j$old$,
   $new$d.direct,i.usd,i.lost,NULL::numeric
 FROM jobs.keyword_order j$new$),
  ('billing.spending_orders(uuid,bigint,bigint)',$old$CASE WHEN j.state='complete' THEN 0 ELSE i.usd END
 FROM jobs.market_order j$old$,
   $new$CASE WHEN j.state='complete' THEN 0 ELSE i.usd END,NULL::numeric
 FROM jobs.market_order j$new$),
  ('billing.spending_visibility(uuid,bigint,bigint)',$old$THEN coalesce(g.lost,0) END
 FROM own JOIN jobs.visibility_batch b$old$,
   $new$THEN coalesce(g.lost,0) END,NULL::numeric
 FROM own JOIN jobs.visibility_batch b$new$),
  ('billing.spending_checks(uuid,bigint,bigint)',$old$CASE WHEN d.direct THEN k.lost END
 FROM jobs.check_order o$old$,
   $new$CASE WHEN d.direct THEN k.lost END,NULL::numeric
 FROM jobs.check_order o$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$THEN u.usd ELSE 0 END
 FROM asked r$old$,
   $new$THEN u.usd ELSE 0 END,NULL::numeric
 FROM asked r$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$THEN e.usd ELSE 0 END
 FROM explored e$old$,
   $new$THEN e.usd ELSE 0 END,NULL::numeric
 FROM explored e$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$NULL,NULL,false,NULL,NULL
 FROM booked b JOIN jobs.agent_run r$old$,
   $new$NULL,NULL,false,NULL,NULL,NULL::numeric
 FROM booked b JOIN jobs.agent_run r$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$NULL,NULL,false,NULL,NULL
 FROM booked b JOIN billing.connect_sale s$old$,
   $new$NULL,NULL,false,NULL,NULL,NULL::numeric
 FROM booked b JOIN billing.connect_sale s$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$THEN u.usd ELSE 0 END
 FROM searched d$old$,
   $new$THEN u.usd ELSE 0 END,NULL::numeric
 FROM searched d$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$WHEN f.direct THEN b.usd END
 FROM jobs.company_brief b$old$,
   $new$WHEN f.direct THEN b.usd END,NULL::numeric
 FROM jobs.company_brief b$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$SELECT r.*,s.actor,i.usd AS paid FROM own JOIN jobs.area_run r$old$,
   $new$SELECT r.*,s.actor,i.usd AS paid,i.given_up,CASE WHEN NOT EXISTS(SELECT FROM billing.connect_order o
     WHERE o.id=r.id AND o.state<>'open') THEN i.open_usd END AS open_usd FROM own JOIN jobs.area_run r$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$THEN coalesce(sum(p.usd),0) END AS usd FROM (
       SELECT (SELECT sum($old$,
   $new$THEN coalesce(sum(p.usd),0) END AS usd,
       nullif(sum(p.open_usd),0) AS open_usd,coalesce(sum(p.open_usd),0)>0 AS given_up FROM (
       SELECT b.cost_usd*(b.skipped_at IS NOT NULL)::int AS open_usd,CASE WHEN b.skipped_at IS NOT NULL THEN 0 ELSE (SELECT sum($new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$AND a.task_id=(t.item->>'taskId')::uuid) AS usd$old$,
   $new$AND a.task_id=(t.item->>'taskId')::uuid) END AS usd$new$),
  ('billing.spending_usage(uuid,bigint,bigint)',$old$CASE WHEN r.state='failed' THEN r.paid ELSE 0 END
 FROM measured r WHERE r.state='running' OR r.paid IS DISTINCT FROM 0$old$,
   $new$CASE WHEN r.state='failed' THEN r.paid ELSE 0 END,r.open_usd
 FROM measured r WHERE r.state='running' OR r.paid IS DISTINCT FROM 0 OR r.given_up$new$),
  ('billing.spending_rows(uuid,text,bigint)',$old$'delivered',NULL,NULL,false,NULL,NULL,true,m.cents$old$,
   $new$'delivered',NULL,NULL,false,NULL,NULL,NULL,true,m.cents$new$),
  ('billing.spending_rows(uuid,text,bigint)',$old$d.usd IS NOT NULL THEN d.lost END
 FROM dated d$old$,
   $new$d.usd IS NOT NULL THEN d.lost END,
   CASE WHEN d.ended IS NOT NULL AND d.result<>'unclear' THEN d.open_usd END
 FROM dated d$new$),
  ('billing.spending_jobs(uuid,jsonb)',$old$'undeliveredUsd',trim_scale(l.lost)::text)$old$,
   $new$'undeliveredUsd',trim_scale(l.lost)::text,'openUsd',trim_scale(l.open_usd)::text)$new$)
 ) steps(target,prior,replacement) LOOP
   source:=sources->>step.target;
   IF cardinality(string_to_array(source,step.prior)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %: %',step.target,step.prior;
   END IF;
   sources:=sources||jsonb_build_object(step.target,replace(source,step.prior,step.replacement));
 END LOOP;
 FOREACH target IN ARRAY widened LOOP EXECUTE format('DROP FUNCTION %s',target::regprocedure); END LOOP;
 FOREACH target IN ARRAY widened LOOP
   EXECUTE sources->>target;
   -- A new function is open to everyone until this is taken back.
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',target::regprocedure);
 END LOOP;
 EXECUTE sources->>'billing.spending_jobs(uuid,jsonb)';
END $change$;
