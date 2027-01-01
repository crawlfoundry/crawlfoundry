-- Shared by admission, dispatch and recovery. No new public entry point.
CREATE FUNCTION billing.lock_text_order(ref uuid,lock_order boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; site uuid; buyer text;
BEGIN
 SELECT b.organization_id,b.workspace_id,b.actor INTO team,site,buyer
 FROM jobs.company_brief b WHERE b.id=ref AND b.settled_at IS NULL;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 PERFORM FROM app.membership WHERE organization_id=team AND user_id=buyer FOR SHARE;
 PERFORM FROM app.workspace WHERE id=site AND organization_id=team FOR NO KEY UPDATE;
 PERFORM FROM billing.connect_grant g JOIN billing.connect_order o ON o.grant_id=g.id
   WHERE o.id=ref AND o.organization_id=team AND o.source='text' FOR SHARE OF g;
 IF lock_order THEN
   PERFORM FROM billing.connect_order WHERE id=ref AND organization_id=team AND source='text' FOR UPDATE;
 END IF;
END $$;
REVOKE ALL ON FUNCTION billing.lock_text_order(uuid,boolean) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $locks$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- Cancellation calls lock_parents, which takes installation limits before the wallet.
  ('app.closure_change(uuid,text,integer,jsonb,text)',
   $a$PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;$a$,
   $b$PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;$b$),
  ('app.site_handover_change(uuid,text,integer,jsonb,text)',
   $a$PERFORM FROM billing.wallet WHERE organization_id IN (team,h.source,target_team)$a$,
   $b$PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM FROM billing.wallet WHERE organization_id IN (team,h.source,target_team)$b$),
  -- The wallet precedes organization, membership and grant changes.
  ('app.operator_credit(uuid,uuid,integer,text)',
   $a$SELECT name INTO label FROM app.organization WHERE id=team FOR UPDATE;$a$,
   $b$PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 SELECT name INTO label FROM app.organization WHERE id=team FOR UPDATE;$b$),
  ('billing.approve_cloud(billing.cloud_approval)',
   $a$PERFORM FROM billing.wallet WHERE organization_id=a.organization_id FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;$a$,
   $b$$b$),
  ('billing.approve_cloud(billing.cloud_approval)',
   $a$SELECT m.incarnation INTO STRICT a.incarnation$a$,
   $b$PERFORM FROM billing.wallet WHERE organization_id=a.organization_id FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT m.incarnation INTO STRICT a.incarnation$b$),
  ('billing.connect_credit(uuid,uuid,uuid,uuid,uuid,text,text,text,integer,integer,integer,integer,text,bigint)',
   $a$PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;$a$,
   $b$$b$),
  ('billing.connect_credit(uuid,uuid,uuid,uuid,uuid,text,text,text,integer,integer,integer,integer,text,bigint)',
   $a$SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND organization_id=team AND epoch=installation_epoch$a$,
   $b$PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 PERFORM FROM app.membership m JOIN billing.connect_grant x ON x.organization_id=m.organization_id AND x.approver=m.user_id
   WHERE x.id=gid AND x.organization_id=team FOR SHARE OF m;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND organization_id=team AND epoch=installation_epoch$b$),
  -- Read the payer without locking the grant. Validate the credential again after waiting.
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$SELECT * INTO g FROM billing.connect_grant WHERE id=gid FOR UPDATE;$a$,
   $b$PERFORM FROM billing.wallet x JOIN billing.connect_grant y ON y.organization_id=x.organization_id
   WHERE y.id=gid AND y.installation=installation_id AND y.side='cloud' FOR UPDATE OF x;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid FOR UPDATE;
 IF billing.connect_signer(gid,installation_id,key) IS NULL THEN RAISE insufficient_privilege; END IF;$b$),
  ('billing.connect_sale_open(uuid,uuid,text,uuid,text,text,text,text,jsonb,integer,integer)',
   $a$PERFORM FROM billing.wallet WHERE organization_id=g.organization_id FOR UPDATE;$a$,
   $b$PERFORM FROM billing.budget WHERE kind='organization' AND subject=g.organization_id::text
   AND unit='cents' AND period IN ('daily','monthly') ORDER BY id FOR UPDATE;$b$),
  ('billing.connect_key(uuid,uuid,text)',
   $a$SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND installation=installation_id AND side='cloud'$a$,
   $b$PERFORM FROM billing.wallet x JOIN billing.connect_grant y ON y.organization_id=x.organization_id
   WHERE y.id=gid AND y.installation=installation_id AND y.side='cloud'
     AND y.key_hash=fingerprint AND y.epoch=app.config('epoch')::uuid FOR UPDATE OF x;
 PERFORM FROM app.membership m JOIN billing.connect_grant y ON y.organization_id=m.organization_id AND y.approver=m.user_id
   WHERE y.id=gid AND y.installation=installation_id AND y.side='cloud'
     AND y.key_hash=fingerprint AND y.epoch=app.config('epoch')::uuid FOR SHARE OF m;
 SELECT * INTO g FROM billing.connect_grant WHERE id=gid AND installation=installation_id AND side='cloud'$b$),
  ('billing.connect_finish(uuid,jsonb)',
   $a$SELECT * INTO STRICT g FROM billing.connect_grant$a$,
   $b$PERFORM FROM billing.wallet w JOIN billing.connect_grant a ON a.organization_id=w.organization_id
   JOIN billing.connect_sale x ON x.grant_id=a.id WHERE x.id=sale FOR UPDATE OF w;
 PERFORM FROM app.membership m JOIN billing.connect_grant a ON a.organization_id=m.organization_id AND a.approver=m.user_id
   JOIN billing.connect_sale x ON x.grant_id=a.id WHERE x.id=sale FOR SHARE OF m;
 SELECT * INTO STRICT g FROM billing.connect_grant$b$),
  -- Do not take a sale first and then wait for its payer in the legacy sweeper.
  ('billing.connect_cleanup()',
   $a$WHERE billing.test_profile()=(g.price_version=1) AND g.epoch=app.config('epoch')::uuid AND x.state='sent' AND a.closes_at<=at_ms$a$,
   $b$CROSS JOIN LATERAL (SELECT FROM billing.wallet w WHERE w.organization_id=g.organization_id
       FOR UPDATE SKIP LOCKED) payer
 WHERE billing.test_profile()=(g.price_version=1) AND g.epoch=app.config('epoch')::uuid AND x.state='sent' AND a.closes_at<=at_ms$b$),
  ('billing.connect_cleanup()',
   $a$WHERE billing.test_profile()=(g.price_version=1) AND g.epoch=app.config('epoch')::uuid AND x.sent_at<=at_ms-86400000$a$,
   $b$CROSS JOIN LATERAL (SELECT FROM billing.wallet w WHERE w.organization_id=g.organization_id
       FOR UPDATE SKIP LOCKED) payer
 WHERE billing.test_profile()=(g.price_version=1) AND g.epoch=app.config('epoch')::uuid AND x.sent_at<=at_ms-86400000$b$),
  -- Grant before sale. A committed pause or disconnection wins over a waiting dispatch.
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$s:=billing.connect_own_sale(gid,installation_id,key,op);$a$,
   $b$IF session_user<>'cf_app' OR billing.connect_signer(gid,installation_id,key) IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.connect_grant WHERE id=gid AND installation=installation_id FOR SHARE;
 s:=billing.connect_own_sale(gid,installation_id,key,op);$b$),
  ('billing.connect_sale_ready(uuid)',
   $a$SELECT * INTO s FROM billing.connect_sale WHERE id=sale AND state='sent' AND product IS NOT NULL;
 SELECT * INTO g FROM billing.connect_grant WHERE id=s.grant_id;$a$,
   $b$SELECT a.* INTO g FROM billing.connect_grant a JOIN billing.connect_sale x ON x.grant_id=a.id
   WHERE x.id=sale AND x.state='sent' AND x.product IS NOT NULL FOR SHARE OF a;
 SELECT * INTO s FROM billing.connect_sale WHERE id=sale AND grant_id=g.id AND state='sent' AND product IS NOT NULL FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;$b$),
  -- The SQL entry point observes the same module order as purchaseCommand.
  ('jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)',
   $a$PERFORM billing.lock_parents(w,team,client,who);$a$,
   $b$PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,client,who);$b$),
  ('jobs.accept_keywords(uuid,uuid,uuid,jsonb,boolean)',
   $a$PERFORM billing.lock_parents(w,team,j.customer_id,who);$a$,
   $b$PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,who);$b$),
  ('jobs.accept_market(uuid,jsonb)',
   $a$PERFORM billing.lock_parents(w,team,j.customer_id,who);$a$,
   $b$PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,who);$b$),
  ('jobs.accept_local_volume(uuid,jsonb)',
   $a$PERFORM billing.lock_parents(w,team,j.customer_id,who);$a$,
   $b$PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,who);$b$),
  ('jobs.start_visibility_batch(uuid,uuid,jsonb,jsonb,integer,text)',
   $a$PERFORM billing.lock_parents(w,team,client,who);$a$,
   $b$PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,client,who);$b$),
  -- Validate the job before locking parents and repeat the original checks under lock.
  ('jobs.check_knowledge(uuid,uuid,uuid,uuid,boolean)',
   $a$SELECT * INTO a FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen AND workspace_id=w AND organization_id=team$a$,
   $b$IF dispatch AND EXISTS(SELECT FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen
    AND workspace_id=w AND organization_id=team AND epoch=app.config('epoch')::uuid) THEN
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
   PERFORM billing.lock_text_order(ref);
 END IF;
 SELECT * INTO a FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen AND workspace_id=w AND organization_id=team$b$),
  ('jobs.finish_knowledge(uuid,uuid,uuid,uuid,jsonb)',
   $a$SELECT * INTO a FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen AND workspace_id=w AND organization_id=team$a$,
   $b$IF EXISTS(SELECT FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen
    AND workspace_id=w AND organization_id=team AND state IN ('running','cancelling')) THEN
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
   PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
   PERFORM billing.lock_text_order(ref);
 END IF;
 SELECT * INTO a FROM jobs.knowledge_analysis WHERE id=ref AND generation=gen AND workspace_id=w AND organization_id=team$b$),
  -- Protect the website before writing the result and the wallet before adding or closing a hold.
  ('jobs.save_connect_text(uuid,jsonb)',
   $a$SELECT x.* INTO b FROM jobs.company_brief x JOIN billing.connect_order o$a$,
   $b$IF NOT EXISTS(SELECT FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id
   WHERE o.id=ref AND o.source='text' AND o.state='open' AND g.epoch=app.config('epoch')::uuid)
 THEN RETURN NULL; END IF;
 PERFORM billing.lock_text_order(ref);
 SELECT x.* INTO b FROM jobs.company_brief x JOIN billing.connect_order o$b$),
  ('billing.connect_order_close(uuid,uuid,integer,text,bigint)',
   $a$SELECT * INTO STRICT o FROM billing.connect_order WHERE id=oid FOR UPDATE;$a$,
   $b$IF EXISTS(SELECT FROM billing.connect_order WHERE id=oid AND source='text' AND state='open') THEN
   PERFORM billing.lock_text_order(oid);
 END IF;
 SELECT * INTO STRICT o FROM billing.connect_order WHERE id=oid FOR UPDATE;$b$),
  ('jobs.close_company_briefs()',
   $a$PERFORM billing.release_restored_orders();$a$,
   $b$PERFORM FROM billing.budget WHERE kind='installation' AND subject='local' ORDER BY id FOR UPDATE;
 PERFORM billing.release_restored_orders();$b$),
  ('jobs.close_company_briefs()',
   $a$ORDER BY o.accepted_at,o.id LIMIT 20 FOR UPDATE OF o SKIP LOCKED LOOP$a$,
   $b$ORDER BY o.accepted_at,o.id LIMIT 20 LOOP
     PERFORM billing.lock_text_order(ref,false);
     PERFORM FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id
       WHERE o.id=ref AND o.source='text' AND billing.connect_abandoned(o,g) FOR UPDATE OF o SKIP LOCKED;
     IF NOT FOUND THEN CONTINUE; END IF;$b$),
  ('jobs.close_company_briefs()',
   $a$SELECT * INTO a FROM jobs.knowledge_analysis x WHERE x.id=ref$a$,
   $b$PERFORM billing.lock_text_order(ref);
 SELECT * INTO a FROM jobs.knowledge_analysis x WHERE x.id=ref$b$),
  -- Freeze both inline hold lists before counting. Use the existing conflict path for a busy order.
  ('billing.daily_limit_direct(uuid,text,integer,integer)',
   $a$PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;$a$,
   $b$PERFORM FROM jobs.check_order WHERE id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM jobs.area_run WHERE organization_id=team AND id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;
     PERFORM FROM jobs.company_brief WHERE organization_id=team AND id=ANY(ending) ORDER BY id FOR NO KEY UPDATE NOWAIT;$b$),
  ('billing.seed_client(uuid,text,uuid,uuid,bigint)',
   $a$UPDATE billing.period_state SET zone=area,started_at=start_ms WHERE budget=fresh;$a$,
   $b$PERFORM FROM jobs.area_run WHERE organization_id=team AND settled_at IS NULL
   AND (CASE WHEN k='workspace' THEN workspace_id ELSE customer_id END)=dest
   AND holds @> jsonb_build_array(jsonb_build_object('id',cap)) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 PERFORM FROM jobs.company_brief WHERE organization_id=team AND settled_at IS NULL
   AND (CASE WHEN k='workspace' THEN workspace_id ELSE customer_id END)=dest
   AND holds @> jsonb_build_array(jsonb_build_object('budget',cap)) ORDER BY id FOR NO KEY UPDATE NOWAIT;
 UPDATE billing.period_state SET zone=area,started_at=start_ms WHERE budget=fresh;$b$)
 ) AS v(fn,marker,replacement) LOOP
   source:=replace(pg_get_functiondef(edit.fn::regprocedure),E'\r\n',E'\n');
   edit.marker:=replace(edit.marker,E'\r\n',E'\n');
   IF cardinality(string_to_array(source,edit.marker)) IS DISTINCT FROM 2 THEN
     RAISE EXCEPTION 'Unexpected definition of %',edit.fn;
   END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $locks$;
