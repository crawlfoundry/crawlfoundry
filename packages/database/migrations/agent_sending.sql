-- The last look before sending, now for everything a program can buy: also questions to
-- AI systems and checks of a domain (docs/adr/0020-agent-access.md).

-- Without a request there is no caller, as in the timers of the server. Whoever is signed
-- in to the app may start a run that somebody else approved. Another connection may not.
CREATE OR REPLACE FUNCTION jobs.agent_purchase() RETURNS jobs.agent_offer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT o FROM jobs.agent_offer o WHERE o.id=app.config('agent_purchase')::uuid AND o.state='accepted'
   AND (session_user<>'cf_app' OR app.config('credential') IS NULL
     OR EXISTS(SELECT FROM app.identity() i WHERE i.granted_site IS NULL OR i.binding='grant:'||o.grant_id::text)) $$;

-- Why nothing of this order may leave any more. NULL: it may, or no program bought it.
-- connection: over for good, the program or its person may no longer buy this here.
-- budget: resting, the owner paused it, the payer changed or a run costs more than allowed.
CREATE FUNCTION jobs.agent_order_stop(origin text,order_key uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o jobs.agent_offer; g app.access_grant; m app.grant_mandate; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT x.* INTO o FROM jobs.agent_order l JOIN jobs.agent_offer x ON x.id=l.offer_id WHERE l.source=origin AND l.order_id=order_key;
 IF NOT FOUND THEN RETURN NULL; END IF;
 g:=jobs.connection_buys(o);
 IF g.id IS NULL THEN RETURN 'connection'; END IF;
 IF o.mandate_id IS NOT NULL THEN
   m:=app.newest_mandate(g.id);
   IF m.id IS NULL OR m.ended_at IS NOT NULL OR m.ends_at<=at_ms OR NOT o.workspace_id=ANY(m.sites) OR NOT o.area=ANY(m.groups) THEN RETURN 'connection'; END IF;
   IF m.paused_at IS NOT NULL OR m.payer<>o.payer OR m.supply IS DISTINCT FROM app.supply_source('data')
     OR (o.plan->>'perRunCents')::bigint>m.per_purchase_cents THEN RETURN 'budget'; END IF;
 END IF;
 -- A schedule has no order yet. Its preview named whose data the runs bring.
 IF jobs.agent_shares(g,o.workspace_id,CASE WHEN origin='schedule' THEN '[]'
     ELSE jsonb_build_array(jsonb_build_object('source',origin,'id',order_key)) END,
     CASE WHEN origin='schedule' THEN o.terms->'needs' ELSE '[]' END) IS NOT TRUE THEN RETURN 'connection'; END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION jobs.agent_may_send(origin text,order_key uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE key_id uuid;
BEGIN
 SELECT x.grant_id INTO key_id FROM jobs.agent_order l JOIN jobs.agent_offer x ON x.id=l.offer_id WHERE l.source=origin AND l.order_id=order_key;
 IF NOT FOUND THEN RETURN true; END IF;
 PERFORM FROM app.access_grant x WHERE x.id=key_id FOR SHARE;
 PERFORM FROM app.grant_mandate x WHERE x.id=(app.newest_mandate(key_id)).id FOR SHARE;
 -- A withdrawal of the administrator waits for this and stops the next one (program_consent.sql).
 PERFORM FROM billing.supplier_agreement x WHERE x.confirmed_by IS NOT NULL AND x.revoked_at IS NULL ORDER BY x.id FOR SHARE;
 RETURN jobs.agent_order_stop(origin,order_key) IS NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.agent_order_stop(text,uuid) FROM PUBLIC,cf_app,cf_worker;

-- A plan of an earlier version asks again and again without a preview that shows the sum.
CREATE FUNCTION jobs.refuse_program() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- Without a sign-in only the timers of the server get here, for plans of people.
 IF app.config('credential') IS NOT NULL AND app.channel()<>'app' THEN RAISE insufficient_privilege; END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.refuse_program() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER refuse_program AFTER INSERT OR UPDATE ON data.visibility_plan FOR EACH ROW EXECUTE FUNCTION jobs.refuse_program();
CREATE TRIGGER refuse_program AFTER INSERT OR UPDATE ON jobs.market_series FOR EACH ROW
 WHEN (NEW.state='active') EXECUTE FUNCTION jobs.refuse_program();

DO $$
DECLARE source text; r record;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('jobs.visibility_batch_stop(jobs.visibility_batch)','   WHEN b.source=''schedule'' AND NOT EXISTS(',
   '   WHEN jobs.agent_order_stop(''visibility'',b.id) IS NOT NULL THEN ''permission''
   WHEN b.source=''schedule'' AND NOT EXISTS('),
  -- An answer that is already paid stays.
  ('data.continue_visibility(uuid,text)','THEN r.actor=app.config(''actor'') AND r.workspace_id=app.module_site(''visibility'',true)',
   'THEN r.actor=app.config(''actor'') AND r.workspace_id=app.module_site(''visibility'',true)
       AND (r.sent_at IS NOT NULL OR jobs.agent_order_stop(''visibility'',r.id) IS NULL)'),
  ('data.mark_exploration_sent(uuid,uuid)',' PERFORM data.lock_visibility(w,app.config(''actor''),false);',
   ' PERFORM data.lock_visibility(w,app.config(''actor''),false);
 IF jobs.agent_may_send(''visibility'',eid) IS NOT TRUE THEN RETURN false; END IF;'),
  -- What is held for late receipts counts against the same purchase.
  ('jobs.settle_visibility_batch()','     IF rest>0 AND billing.hold_visibility_batch(',
   '     PERFORM jobs.follow_agent_order(''visibility'',b.id);
     IF rest>0 AND billing.hold_visibility_batch('),
  ('jobs.send_check(uuid,text,integer,numeric,uuid)',' -- Never twice, not even when the answer got lost.',
   ' IF jobs.agent_may_send(billing.check_source(o.kind),o.id) IS NOT TRUE THEN RETURN jsonb_build_object(''state'',''access''); END IF;
 -- Never twice, not even when the answer got lost.')
  ) v(routine,old_text,new_text) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old_text))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',r.routine; END IF;
   EXECUTE replace(source,r.old_text,r.new_text);
 END LOOP;
END $$;
