-- What the edit level may do. It buys data within the member's allowance. What
-- costs money again and again, deleting for good and sending reports stay with
-- the manage level (CRAWL-FOUNDRY-RELAUNCH.md 8.5).

-- Same locks as app.lock_management, for one purchase.
CREATE FUNCTION app.lock_purchase(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=app.config('actor');
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId'
   AND s."userId"=subject AND app.config('credential')::jsonb->>'kind'='session' FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=subject AND m.organization_id=app.config('org')::uuid
   AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit')) FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM app.workspace s WHERE s.id=w AND s.organization_id=app.config('org')::uuid FOR UPDATE;
 IF NOT FOUND OR app.permits(w,true) IS NOT TRUE OR NOT EXISTS(
   SELECT FROM auth.session s WHERE s.id=app.config('credential')::jsonb->>'sessionId' AND s."expiresAt">clock_timestamp()
 ) THEN RAISE insufficient_privilege; END IF;
END $$;
REVOKE ALL ON FUNCTION app.lock_purchase(uuid) FROM PUBLIC,cf_app,cf_worker;

DO $$
DECLARE
 source text; target regprocedure; step jsonb; name text;
 asks constant text:=$t$app.preferences(w)->>'canManage'$t$;
 buys constant text:=$t$app.preferences(w)->>'canBuy'$t$;
 locks constant text:='app.lock_management(w,false)';
 manager constant text:=$t$m.level='manage'$t$;
 buyer constant text:=$t$m.level IN ('manage','edit')$t$;
 steps jsonb:=jsonb_build_array(
  jsonb_build_array('app.preferences(uuid)',
   $a$'canManage',m.role IN ('owner','admin') OR m.level='manage')$a$,
   $b$'canManage',m.role IN ('owner','admin') OR m.level='manage',
   'canBuy',m.role IN ('owner','admin') OR m.level IN ('manage','edit'))$b$),
  jsonb_build_array('jobs.offer_keywords(uuid,jsonb)',locks,'app.lock_purchase(w)'),
  jsonb_build_array('jobs.accept_keywords(uuid,uuid,uuid,jsonb,boolean)',locks,'app.lock_purchase(w)'),
  jsonb_build_array('jobs.offer_market(uuid,jsonb)',locks,'app.lock_purchase(w)'),
  jsonb_build_array('jobs.accept_market(uuid,jsonb)',locks,'app.lock_purchase(w)'),
  -- The worker asks again before it sends. Planned orders keep asking for manage.
  jsonb_build_array('jobs.keyword_access_valid(jobs.keyword_order)',
   $a$m.active AND (m.role IN ('owner','admin') OR m.level='manage')
   FOR SHARE OF m$a$,
   $b$m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   FOR SHARE OF m$b$),
  jsonb_build_array('jobs.market_allowed(jobs.market_order)',manager,buyer),
  -- A single AI answer is a purchase. Only manage plans repeated ones.
  jsonb_build_array('data.visibility_authority(uuid,uuid,text)',manager,buyer),
  jsonb_build_array('data.set_visibility_plan(uuid,uuid,integer,uuid,text,text,text,integer,integer,integer,integer)',
   $a$ PERFORM data.lock_visibility(w,subject,false);$a$,
   $b$ PERFORM data.lock_visibility(w,subject,false);
 IF app.preferences(w)->>'canManage' IS DISTINCT FROM 'true' THEN RAISE insufficient_privilege; END IF;$b$),
  jsonb_build_array('data.visibility_status(uuid,uuid,jsonb)',
   $a$   'canManage',c.can_manage,$a$,
   $b$   'canManage',c.can_manage,'canBuy',app.preferences(w)->'canBuy',$b$),
  jsonb_build_array('data.explorer_status(uuid,integer,text)',
   $a$   'canManage',c.can_manage,$a$,
   $b$   'canManage',c.can_manage,'canBuy',app.preferences(w)->'canBuy',$b$),
  -- The person named for a missing right decides about the edit level.
  jsonb_build_array('app.blocked_contact(uuid,text)',$a$'site',s.id,'manage')$a$,$b$'site',s.id,'edit')$b$),
  -- "Run now" sends a report to its recipients or buys data.
  jsonb_build_array('jobs.claim_automation_slot(uuid,bigint,jsonb)',
   $a$IF jobs.automation_paid(s.tool_kind) AND jobs.automation_buyer(app.config('actor'),s.workspace_id) IS NOT TRUE$a$,
   $b$IF s.tool_kind<>'audit' AND jobs.automation_buyer(app.config('actor'),s.workspace_id) IS NOT TRUE$b$));
BEGIN
 -- Whoever may buy also sees the offer, the order and its receipt.
 FOREACH name IN ARRAY ARRAY[
  'jobs.lock_keyword_request(uuid,uuid,uuid,text)','jobs.keyword_base_availability(uuid,uuid[])',
  'jobs.keyword_pending(uuid,text,boolean,text[])','jobs.keyword_history(uuid,uuid)',
  'jobs.lock_market_request(uuid,uuid,text)','jobs.latest_market(uuid,text,text,uuid)',
  'jobs.purchase_entries(uuid,uuid,boolean)','jobs.ranking_gaps(uuid,bigint)','data.rank_order_missing(uuid,uuid)',
  'data.domain_visible(uuid)','data.link_charges(uuid)','data.lock_visibility(uuid,text,boolean)',
  'data.continue_exploration(uuid,uuid)','data.exploration_receipt(uuid,uuid)','data.visibility_run_receipt(uuid,uuid)'
 ] LOOP steps:=steps||jsonb_build_array(jsonb_build_array(name,asks,buys)); END LOOP;
 FOR step IN SELECT value FROM jsonb_array_elements(steps) LOOP
  target:=(step->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  IF cardinality(string_to_array(source,step->>1))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,step->>1,step->>2);
 END LOOP;
END $$;

-- The edit level stops its own orders only, so the profile says which ones.
DO $$
DECLARE source text:=pg_get_functiondef('data.domain_orders(uuid,text)'::regprocedure); step text[];
BEGIN
 FOREACH step SLICE 1 IN ARRAY ARRAY[
  ['price integer)','price integer, cancellable boolean)'],
  ['o.charged,o.price','o.charged,o.price,
     jobs.purchase_cancellable(o.organization_id,o.actor,o.accepted_at,o.sent_at,o.settled_at) AS cancellable'],
  ['CASE WHEN x.workspace_id=w THEN x.price END','CASE WHEN x.workspace_id=w THEN x.price END,
   x.workspace_id=w AND x.cancellable']
 ] LOOP
  IF cardinality(string_to_array(source,step[1]))<>2 THEN RAISE EXCEPTION 'Unexpected definition of data.domain_orders'; END IF;
  source:=replace(source,step[1],step[2]);
 END LOOP;
 DROP FUNCTION data.domain_orders(uuid,text);
 EXECUTE source;
END $$;
REVOKE ALL ON FUNCTION data.domain_orders(uuid,text) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.domain_orders(uuid,text) TO cf_app;
