CREATE OR REPLACE FUNCTION jobs.schedule_module_enabled(team uuid, kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i
   WHERE o.id=team AND NOT (CASE kind WHEN 'tracking' THEN 'keywords' WHEN 'metrics' THEN 'keywords'
     WHEN 'links' THEN 'backlinks' ELSE kind END)=ANY(i.disabled_modules||o.disabled_modules))
$$;
REVOKE ALL ON FUNCTION jobs.schedule_module_enabled(uuid,text) FROM PUBLIC,cf_app,cf_worker,cf_auth;

CREATE OR REPLACE FUNCTION jobs.campaign_valid_for_order(c jobs.rank_campaign, sent boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT c.epoch=app.config('epoch')::uuid AND EXISTS(
   SELECT FROM app.authority(c.actor,c.workspace_id) p JOIN app.organization o ON o.id=p.org
   JOIN app.membership m ON m.user_id=c.actor AND m.organization_id=p.org CROSS JOIN app.installation i
   WHERE p.site=c.workspace_id AND p.org=c.organization_id AND m.active AND p.writable
     AND (m.role IN ('owner','admin') OR m.level='manage') AND p.customer=c.customer_id
     AND i.enabled AND (sent OR (p.stamp=c.access_stamp AND c.modules_stamp=app.module_stamp(p.org)
     AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))))
$function$;
REVOKE ALL ON FUNCTION jobs.campaign_valid_for_order(jobs.rank_campaign,boolean) FROM PUBLIC,cf_worker,cf_app,cf_auth;

CREATE OR REPLACE FUNCTION jobs.campaign_valid(c jobs.rank_campaign)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT jobs.campaign_valid_for_order(c,false)
$function$;

CREATE OR REPLACE FUNCTION jobs.series_authorized(c jobs.market_series)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT c.epoch=app.config('epoch')::uuid AND EXISTS(
   SELECT FROM app.authority(c.actor,c.workspace_id) p JOIN app.organization o ON o.id=p.org
   JOIN app.membership m ON m.organization_id=p.org AND m.user_id=c.actor CROSS JOIN app.installation i
   WHERE p.site=c.workspace_id AND p.org=c.organization_id AND p.customer=c.customer_id
     AND p.writable AND p.stamp=c.access_stamp AND i.enabled AND m.active
     AND (m.role IN ('owner','admin') OR m.level='manage')
     AND (c.state<>'quoted' OR c.modules_stamp=app.module_stamp(p.org))
     AND NOT data.document_module('domainSnapshot')=ANY(i.disabled_modules||o.disabled_modules))
$function$;

CREATE OR REPLACE FUNCTION jobs.keyword_access_valid(j jobs.keyword_order)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE c jobs.rank_campaign; a jobs.automation_schedule; tz text; local_month timestamp;
BEGIN
 IF session_user<>'cf_worker' OR j.id IS NULL OR j.epoch IS DISTINCT FROM app.config('epoch')::uuid
   THEN RETURN false; END IF;
 IF j.sent_at IS NULL AND jobs.agent_may_send('keyword',j.id) IS NOT TRUE THEN RETURN false; END IF;
 IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend(j.workspace_id,j.organization_id,j.customer_id,j.actor,
     greatest(j.price,(j.plan#>'{rates,direct}' IS NOT NULL)::integer)) THEN RETURN false; END IF;
 IF j.campaign_id IS NOT NULL THEN
   SELECT * INTO c FROM jobs.rank_campaign WHERE id=j.campaign_id
     AND ((consent=j.campaign_consent AND state IN ('active','complete'))
       OR (j.sent_at IS NOT NULL AND reason IS DISTINCT FROM 'selection'))
     AND workspace_id=j.workspace_id AND actor=j.actor
     AND organization_id=j.organization_id AND customer_id=j.customer_id AND epoch=j.epoch
     AND access_stamp=j.access_stamp AND modules_stamp=j.modules_stamp
     AND plan->'rates'=j.plan->'rates' AND plan->>'scope'=j.scope_key AND plan->'purchases'=j.plan->'purchases'
     FOR SHARE;
   RETURN FOUND AND jobs.campaign_valid_for_order(c,j.sent_at IS NOT NULL) AND jobs.trackable(c.workspace_id,c.plan)
     AND jobs.keyword_selection_valid(j);
 END IF;
 -- A schedule decides what is sent. What it already bought only needs the rights below.
 IF j.automation_schedule_id IS NOT NULL AND j.sent_at IS NULL THEN
   SELECT * INTO a FROM jobs.automation_schedule WHERE id=j.automation_schedule_id
     AND tool_kind=j.plan#>>'{quote,kind}' AND created_by=j.actor
     AND workspace_id=j.workspace_id AND organization_id=j.organization_id
     AND customer_id=j.customer_id AND epoch=j.epoch
     AND access_stamp=j.access_stamp AND modules_stamp=j.modules_stamp
     AND deleted_at IS NULL
     FOR SHARE;
   IF NOT FOUND THEN RETURN false; END IF;
   -- Check direct orders again, including jobs queued before this upgrade.
   IF j.plan#>>'{quote,channel}'='selfhost' THEN
     tz:=coalesce(nullif(a.rhythm->>'timezone',''),'Europe/Berlin');
     local_month:=date_trunc('month',to_timestamp(j.scheduled_at/1000.0) AT TIME ZONE tz);
     IF NOT EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=a.id AND r.slot_at=j.scheduled_at
       AND r.workspace_id=j.workspace_id AND r.organization_id=j.organization_id AND r.status='started'
       AND r.cost_cents BETWEEN j.exposure AND a.cap_per_run_cents
       AND jobs.automation_month_spent(a,floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000)::bigint,
         floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000)::bigint)<=a.cap_per_month_cents AND coalesce(jobs.automation_total_room(a),0)>=0)
     THEN RETURN false; END IF;
   END IF;
   RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
     JOIN app.membership m ON m.user_id=j.actor AND m.organization_id=p.org CROSS JOIN app.installation i
     WHERE p.site=j.workspace_id AND p.org=j.organization_id AND p.customer=j.customer_id
       AND m.active AND (m.role IN ('owner','admin') OR m.level='manage')
       AND p.writable AND p.stamp=j.access_stamp AND i.enabled
       AND (j.verifies IS NULL OR j.modules_stamp=app.module_stamp(p.org))
       AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
     AND jobs.keyword_selection_valid(j);
 END IF;
 IF j.sent_at IS NULL AND jobs.buyer_signed_off(j.actor,j.session_hash,j.accepted_at) THEN RETURN false; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=j.actor AND m.organization_id=j.organization_id
    AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   FOR SHARE OF m;
 IF NOT FOUND THEN RETURN false; END IF;
 -- The stamps cover every change of rights and modules, so they only decide about sending.
 -- A result already bought needs the same website and customer and a buyer who still has access.
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
    AND p.customer=j.customer_id AND p.writable AND i.enabled
    AND (j.sent_at IS NOT NULL OR (p.stamp=j.access_stamp AND j.modules_stamp=app.module_stamp(p.org)
      AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))))
   AND jobs.keyword_selection_valid(j);
END $function$;

CREATE OR REPLACE FUNCTION jobs.link_schedule_allows(j jobs.market_order)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF j.sent_at IS NULL THEN
   PERFORM FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
   WHERE r.market_order_id=j.id AND r.status='started'
     AND (r.workspace_id,r.organization_id)=(j.workspace_id,j.organization_id)
     AND (s.workspace_id,s.organization_id,s.customer_id,s.epoch)=(j.workspace_id,j.organization_id,j.customer_id,j.epoch)
     AND (s.created_by,s.access_stamp,s.modules_stamp)=(j.actor,j.access_stamp,j.modules_stamp)
     AND s.tool_kind='links' AND s.deleted_at IS NULL AND j.price<=s.cap_per_run_cents
   FOR SHARE OF s;
   IF NOT FOUND OR jobs.automation_buyer(j.actor,j.workspace_id) IS NOT TRUE
     OR EXISTS(SELECT FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) b
       WHERE b.unit='cents' AND b.maximum<j.price)
   THEN RETURN false; END IF;
 END IF;
 RETURN EXISTS(
   SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND i.enabled
     AND (j.sent_at IS NOT NULL OR (p.stamp=j.access_stamp
       AND NOT 'backlinks'=ANY(i.disabled_modules||o.disabled_modules))));
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_allowed(j jobs.market_order)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 -- Closing the channel stops everything not sent yet. A sent order is delivered.
 IF j.sent_at IS NULL AND j.plan ? 'wallet' AND billing.market_lock(j) IS NOT NULL THEN RETURN false; END IF;
 IF j.sent_at IS NULL AND jobs.agent_may_send('market',j.id) IS NOT TRUE THEN RETURN false; END IF;
 IF j.sent_at IS NULL AND app.closed_to(j.workspace_id,j.actor) THEN RETURN false; END IF;
 IF j.session_hash='schedule' THEN RETURN jobs.link_schedule_allows(j); END IF;
 IF j.sent_at IS NULL AND NOT jobs.buyer_may_spend(j.workspace_id,j.organization_id,j.customer_id,j.actor,j.price)
   THEN RETURN false; END IF;
 IF j.series_id IS NOT NULL AND j.sent_at IS NULL THEN
   RETURN EXISTS(SELECT FROM jobs.market_series c WHERE c.id=j.series_id
     AND c.workspace_id=j.workspace_id AND c.organization_id=j.organization_id AND c.customer_id=j.customer_id
     AND c.actor=j.actor AND c.epoch=j.epoch AND c.state IN ('active','complete')
     AND c.consent::text=j.session_hash AND j.scheduled_at=ANY(c.slots)
     AND j.plan=jobs.series_plan(c,j.scheduled_at) AND j.kind='domainSnapshot'
     AND j.price=(c.plan->>'maximumCents')::int AND j.price_version=(c.plan->>'priceVersion')::int
     AND j.purchase_key=c.plan->>'key' AND j.scope_key=c.plan->>'scope' AND jobs.series_authorized(c));
 END IF;
 IF j.sent_at IS NULL AND jobs.buyer_signed_off(j.actor,j.session_hash,j.accepted_at) THEN RETURN false; END IF;
 PERFORM FROM app.membership m WHERE m.user_id=j.actor AND m.organization_id=j.organization_id
     AND m.active AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
   FOR SHARE OF m;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN EXISTS(SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND i.enabled
     AND (j.sent_at IS NOT NULL OR (p.stamp=j.access_stamp AND j.modules_stamp=app.module_stamp(p.org)
       AND NOT data.document_module(j.kind)=ANY(i.disabled_modules||o.disabled_modules))));
END $function$;

CREATE OR REPLACE FUNCTION jobs.market_permitted(oid uuid, fence integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE j jobs.market_order; at_ms bigint;
BEGIN
 IF fence IS NULL THEN RETURN false; END IF;
 j:=jobs.lock_market_order(oid,fence);
 IF j.id IS NULL THEN RETURN false; END IF;
 -- Without a supplier price the claim already counts as sent. Nothing has left yet.
 IF NOT (j.plan ? 'pricing') THEN j.sent_at:=NULL; END IF;
 IF NOT jobs.market_allowed(j) THEN RETURN false; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF least(j.expires_at,j.lease_until)<=at_ms THEN RETURN false; END IF;
 IF NOT (j.plan ? 'pricing') THEN RETURN fence=1; END IF;
 IF j.sent_at IS NOT NULL OR j.plan#>>'{selection,to}'<to_char(to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD') THEN RETURN false; END IF;
 UPDATE jobs.market_order SET sent_at=at_ms WHERE id=oid AND sent_at IS NULL;
 RETURN FOUND;
END $function$;

CREATE OR REPLACE FUNCTION jobs.next_market_series(w uuid, team uuid, client uuid, profile_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE c jobs.market_series; j jobs.market_order; at_ms bigint; slot bigint; next_ms bigint;
 failure text; price_limit integer; result jsonb:='false'::jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential') IS NOT NULL OR app.ready() IS NOT TRUE
   THEN RAISE insufficient_privilege; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtext('cf.market.timer'),hashtext(w::text)) THEN RETURN NULL; END IF;
 SELECT * INTO c FROM jobs.market_series WHERE workspace_id=w AND organization_id=team AND customer_id=client
   AND state='active' AND next_at<=extract(epoch FROM clock_timestamp())*1000 AND epoch=app.config('epoch')::uuid
   ORDER BY next_at,id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,client,c.actor);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 SELECT x.* INTO c FROM jobs.market_series x WHERE x.id=c.id AND x.state='active'
   AND x.workspace_id=w AND x.organization_id=team AND x.customer_id=client AND x.epoch=app.config('epoch')::uuid
   AND x.next_at<=at_ms FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT jobs.schedule_module_enabled(team,data.document_module('domainSnapshot')) THEN RETURN NULL; END IF;
 SELECT max(d) FILTER(WHERE d<=at_ms),min(d) FILTER(WHERE d>at_ms)
   INTO slot,next_ms FROM unnest(c.slots) d WHERE d>=c.next_at;
 price_limit:=(c.plan->>'maximumCents')::integer;
 IF jobs.series_authorized(c) IS NOT TRUE THEN failure:='permission';
 ELSIF c.profile IS DISTINCT FROM profile_key OR (c.plan->>'validUntil')::bigint<=at_ms THEN failure:='rates';
 ELSIF at_ms-slot<300000 AND at_ms/86400000=slot/86400000 THEN
   IF EXISTS(SELECT FROM jobs.market_order o WHERE o.workspace_id=w AND o.customer_id=client AND o.organization_id=team
       AND o.purchase_key=c.plan->>'key' AND (o.state IN ('queued','checking','unresolved')
         OR o.accepted_at>=slot-300000 OR o.settled_at>=slot-300000))
     THEN failure:='overlap';
   -- Another website of the customer already buys or bought this module today:
   -- its copy serves this date through the profile, nothing is charged twice.
   ELSIF EXISTS(SELECT FROM jobs.market_order o WHERE o.organization_id=team AND o.customer_id=client
       AND o.workspace_id<>w AND o.purchase_key=c.plan->>'key' AND o.state IN ('queued','checking','unresolved'))
     OR jobs.reusable_market(w,jobs.series_plan(c,slot)||'{"sameDay":true}'::jsonb) IS NOT NULL THEN
     NULL;
   ELSIF jobs.market_available(w,team,client,c.actor,c.plan,at_ms)<price_limit THEN failure:='budget';
   ELSE
     INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
       session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
       created_at,expires_at,series_id,scheduled_at)
     VALUES(gen_random_uuid(),w,team,client,c.epoch,c.actor,c.consent::text,c.access_stamp,c.modules_stamp,
       c.plan->>'scope',c.plan->>'key',jobs.series_plan(c,slot),'domainSnapshot','quoted',price_limit,
       (c.plan->>'priceVersion')::integer,at_ms,
       least(slot+300000,(c.plan->>'validUntil')::bigint,(at_ms/86400000+1)*86400000),c.id,slot)
     RETURNING * INTO j;
     IF billing.market_reserve(j,at_ms) IS NOT TRUE THEN
       DELETE FROM jobs.market_order WHERE id=j.id;
       failure:='budget';
     ELSE
       UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=j.id;
       result:=jsonb_build_object('id',j.id,'workspaceId',w,'organizationId',team,'v',1);
     END IF;
   END IF;
 END IF;
 UPDATE jobs.market_series SET state=CASE WHEN failure IS NOT NULL THEN 'blocked'
    WHEN next_ms IS NULL THEN 'complete' ELSE 'active' END,reason=failure,
    next_at=CASE WHEN failure IS NULL THEN next_ms END,version=version+1 WHERE id=c.id;
 UPDATE app.workspace SET revision=revision+1 WHERE id=w AND organization_id=team AND customer_id=client;
 PERFORM pg_notify('cf_changes','');
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION jobs.area_schedule_authorized(subject text, w uuid, access text, mod text, cust uuid, org uuid, ep uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT ep=app.config('epoch')::uuid AND EXISTS(
   SELECT FROM app.authority(subject,w) p JOIN app.organization o ON o.id=p.org
   JOIN app.membership m ON m.user_id=subject AND m.organization_id=p.org CROSS JOIN app.installation i
   WHERE p.site=w AND p.org=org AND p.customer=cust AND m.active AND p.writable
     AND (m.role IN ('owner','admin') OR m.level='manage')
     AND p.stamp=access AND i.enabled AND i.epoch=ep
     AND 'keywords'=ANY(app.features()) AND NOT 'keywords'=ANY(i.disabled_modules||o.disabled_modules))
$function$;

CREATE OR REPLACE FUNCTION jobs.area_due(w uuid, team uuid)
 RETURNS TABLE(id uuid, workspace_id uuid, organization_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
 SELECT c.id,c.workspace_id,c.organization_id FROM jobs.area_schedule c
 LEFT JOIN jobs.area_run r ON r.schedule_id=c.id AND r.state='running'
 WHERE session_user='cf_worker' AND app.ready() AND c.epoch=app.config('epoch')::uuid
   AND (w IS NULL AND team IS NULL OR c.workspace_id=w AND c.organization_id=team)
   AND (jobs.schedule_module_enabled(c.organization_id,'keywords') OR r.sent_index>r.position_index
     OR r.stopped IS NOT NULL OR r.accepted_at/86400000<>floor(extract(epoch FROM statement_timestamp())*1000)::bigint/86400000)
   AND c.simulated IS FALSE AND (r.id IS NOT NULL OR c.state='active'
     AND jobs.area_fits_day(c,floor(extract(epoch FROM statement_timestamp())*1000)::bigint,(SELECT jobs.area_waiting())))
   AND coalesce(r.lease_until,0)<=extract(epoch FROM statement_timestamp())*1000
   AND coalesce(r.next_check,c.next_at)<=extract(epoch FROM statement_timestamp())*1000
 ORDER BY coalesce(r.next_check,c.next_at),c.id LIMIT 20
$function$;

CREATE OR REPLACE FUNCTION jobs.area_claim(sid uuid, w uuid, team uuid, token uuid, card jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE c jobs.area_schedule:=jobs.area_lock(sid,w,team); r jobs.area_run; b jobs.area_batch;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000); denial text; enabled boolean:=jobs.schedule_module_enabled(team,'keywords'); open_count int; last_sent bigint; overdue boolean; lost boolean; replaced boolean; sending boolean;
BEGIN
 IF c.id IS NULL OR token IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO r FROM jobs.area_run WHERE schedule_id=sid AND state='running' FOR UPDATE;
 IF r.id IS NULL THEN
   IF NOT enabled OR c.state<>'active' OR c.next_at>at_ms OR c.admitted>=c.maximum_runs
     OR NOT jobs.area_fits_day(c,at_ms,jobs.area_waiting()) THEN RETURN NULL; END IF;
 ELSIF r.lease_until>at_ms OR r.next_check>at_ms THEN RETURN NULL; END IF;
 denial:=jobs.area_denial(c,card,at_ms);
 IF denial IS NULL AND r.id IS NULL AND jobs.area_closed(c) THEN denial:='rates'; END IF;
 IF denial IS NULL AND r.id IS NULL THEN
   PERFORM jobs.follow_agent_schedule(c.id);
   r:=jobs.area_admit(c,at_ms);
   IF r.id IS NULL THEN denial:='budget'; END IF;
 END IF;
 IF r.id IS NULL THEN
   UPDATE jobs.area_schedule SET state='blocked',reason=denial,next_at=NULL,version=version+1,updated_at=at_ms
     WHERE id=sid AND state='active';
   RETURN NULL;
 END IF;
 SELECT count(*),max(sent_at) INTO open_count,last_sent FROM jobs.area_batch
   WHERE run_id=r.id AND first_unit>=r.position_index;
 SELECT * INTO b FROM jobs.area_batch WHERE run_id=r.id AND first_unit=r.position_index;
 -- Sent batches are collected without the approval, but only through the account
 -- that bought them and only for the points they were bought for.
 replaced:=(r.approval_hash<>c.approval_hash) IS TRUE;
 lost:=open_count>0 AND ((card->>'accountId'=c.approved_rates->>'accountId') IS NOT TRUE OR replaced);
 IF lost THEN r.missing_at:=coalesce(r.missing_at,at_ms);
 ELSIF r.missing_at IS NOT NULL THEN r.missing_at:=NULL; r.late_at:=NULL; END IF;
 -- Age alone gives nothing up. The hour of tries starts once a batch is a day old,
 -- so a pause of the worker costs no answer that is already paid.
 IF b.sent_at<at_ms-86400000 THEN r.late_at:=coalesce(r.late_at,at_ms); END IF;
 overdue:=coalesce(r.late_at<=at_ms-3600000,false);
 IF lost AND replaced THEN r.stopped:=coalesce(r.stopped,'permission'); END IF;
 denial:=coalesce(denial,CASE WHEN replaced THEN 'permission' END,CASE WHEN jobs.area_closed(c) THEN 'rates' END);
 IF NOT enabled AND open_count=0 AND r.stopped IS NULL THEN
   -- A pause of the module keeps the plan. Its reserved money goes back with the end of the day.
   IF at_ms/86400000=r.accepted_at/86400000 THEN RETURN NULL; END IF;
   r.stopped:='day';
 END IF;
 IF enabled AND NOT lost AND r.stopped IS NULL THEN
   -- The daily allowance was reserved for one UTC day. A new day ends the sending,
   -- the schedule keeps its next date.
   r.stopped:=coalesce(denial,CASE WHEN at_ms/86400000<>r.accepted_at/86400000 THEN 'day' END);
   IF denial IS NOT NULL THEN
     UPDATE jobs.area_schedule SET state='blocked',reason=denial,next_at=NULL,version=version+1,updated_at=at_ms
       WHERE id=sid AND state='active';
   END IF;
 END IF;
 UPDATE jobs.area_run SET stopped=r.stopped,missing_at=r.missing_at,late_at=r.late_at,
   next_check=CASE WHEN lost THEN at_ms+60000 ELSE next_check END WHERE id=r.id;
 IF overdue AND last_sent<at_ms-86400000
   AND (CASE WHEN lost THEN r.missing_at ELSE r.unfit_at END)<=at_ms-3600000 THEN
   PERFORM jobs.area_clear(c,r,at_ms);
   RETURN NULL;
 END IF;
 IF lost THEN RETURN NULL; END IF;
 IF r.stopped IS NOT NULL AND open_count=0 THEN
   PERFORM jobs.area_close(c,r,jobs.area_outcome(c,r));
   RETURN NULL;
 END IF;
 sending:=enabled AND r.stopped IS NULL AND r.unfit_at IS NULL AND r.sent_index<c.units_per_run
   AND open_count<jobs.area_window() AND coalesce(r.send_after,0)<=at_ms;
 IF NOT sending AND open_count=0 THEN
   UPDATE jobs.area_run SET next_check=greatest(send_after,at_ms+1000) WHERE id=r.id;
   RETURN NULL;
 END IF;
 UPDATE jobs.area_run SET lease=token,lease_until=at_ms+120000 WHERE id=r.id;
 RETURN jsonb_build_object('run',r.id,'config',c.config,'domain',(SELECT domain FROM app.workspace WHERE id=w),
   'acceptedAt',r.accepted_at,'units',c.units_per_run,
   'maximumUsd',coalesce(c.quoted_external_usd,trim_scale(jobs.area_usd(c))::text),
   'unitUsd',jobs.area_unit_usd(c.config,c.approved_rates)::text,'zoom',c.approved_zoom)
   ||CASE WHEN sending THEN jsonb_build_object('phase','send','index',r.sent_index)
     ELSE jsonb_build_object('phase','collect','index',r.position_index,'sentAt',b.sent_at,'tickets',b.tickets,
       'tags',b.tags,'answers',r.answers,'polled',r.polled,'pollStart',r.poll_start,
       'overdue',overdue,'aged',b.sent_at<=at_ms-3600000,'closable',jobs.area_closable(c,r)) END;
END $function$;

CREATE OR REPLACE FUNCTION jobs.due_automation_schedules(at_ms bigint, max_count integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF session_user <> 'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', s.id,
      'workspaceId', s.workspace_id,
      'organizationId', s.organization_id,
      'toolKind', s.tool_kind,
      'name', s.name,
      'scope', s.scope,
      'rhythm', s.rhythm,
      'nextRunAt', s.next_run_at,
      'capPerRunCents', s.cap_per_run_cents,
      'capPerMonthCents', s.cap_per_month_cents,
      'estimatedRunCents', s.estimated_run_cents
    ) ORDER BY s.next_run_at ASC, s.id ASC)
    FROM (
      SELECT * FROM jobs.automation_schedule
      WHERE state = 'active' AND next_run_at IS NOT NULL AND next_run_at + jobs.automation_start_delay(tool_kind,id) <= at_ms
        AND epoch = app.config('epoch')::uuid
        AND (NOT jobs.automation_paid(tool_kind) OR jobs.schedule_module_enabled(organization_id,tool_kind))
      ORDER BY next_run_at ASC, id ASC
      LIMIT greatest(1, least(50, max_count))
    ) s
  ), '[]'::jsonb);
END $function$;

CREATE OR REPLACE FUNCTION jobs.claim_automation_slot(sid uuid, slot_ms bigint, tracking_plans jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  s jobs.automation_schedule; w app.workspace; auth_rec record; q record; lim record;
  rid uuid; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  m_start bigint; m_end bigint; tz text; local_month timestamp;
  interactive boolean:=session_user='cf_app';
BEGIN
  PERFORM set_config('cf.automation_run','',true);
  IF session_user='cf_worker' THEN
    IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
    PERFORM FROM jobs.automation_schedule WHERE id=sid;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF interactive THEN
    IF coalesce(app.config('credential')::jsonb->>'kind','') NOT IN ('session','api','mcp') OR app.config('action') IS DISTINCT FROM 'start' THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid AND organization_id=app.config('org')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF app.permits(s.workspace_id,true) IS NOT TRUE OR app.person_or_grant(s.workspace_id) IS NOT TRUE
      OR (app.channel()<>'app' AND app.config('credential')::jsonb->>'right' IS DISTINCT FROM 'run') THEN RAISE insufficient_privilege; END IF;
    IF app.channel()<>'app' AND (CASE WHEN jobs.automation_paid(s.tool_kind) THEN jobs.own_agent_schedule(s.id) ELSE jobs.may_start_free(s.workspace_id,s.tool_kind) END) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    IF s.tool_kind NOT IN ('audit','index') AND jobs.automation_buyer(app.config('actor'),s.workspace_id) IS NOT TRUE AND s.tool_kind<>'watch'
    THEN RAISE insufficient_privilege; END IF;
  ELSE
    RAISE insufficient_privilege;
  END IF;

  SELECT a.* INTO w FROM app.workspace a JOIN jobs.automation_schedule x ON x.workspace_id=a.id WHERE x.id=sid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM billing.lock_parents(w.id,w.organization_id,w.customer_id,
    (SELECT created_by FROM jobs.automation_schedule WHERE id=sid));
  SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF s.organization_id<>w.organization_id OR s.customer_id<>w.customer_id
     OR s.epoch IS DISTINCT FROM app.config('epoch')::uuid THEN
    UPDATE jobs.automation_schedule SET state='paused',updated_at=at_ms WHERE id=s.id AND state='active';
    RETURN jsonb_build_object('decision','paused');
  END IF;
  IF jobs.automation_paid(s.tool_kind) AND NOT jobs.schedule_module_enabled(s.organization_id,s.tool_kind)
    THEN RETURN jsonb_build_object('decision','paused'); END IF;
  IF s.state<>'active' THEN RETURN jsonb_build_object('decision','paused'); END IF;
  -- automation_end.sql: no run on or after the end date, planned or "Run now". The schedule
  -- keeps its state and history and has no next date until its end date moves.
  IF jobs.automation_ends_at(s.rhythm)<=slot_ms THEN
    UPDATE jobs.automation_schedule SET next_run_at=NULL,updated_at=at_ms WHERE id=s.id AND next_run_at IS NOT NULL;
    RETURN jsonb_build_object('decision','paused');
  END IF;
  IF NOT interactive AND s.next_run_at IS DISTINCT FROM slot_ms THEN
    RETURN jsonb_build_object('decision','duplicate');
  END IF;
  IF interactive AND EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=s.id AND r.status IN ('claimed','started'))
  THEN RETURN jsonb_build_object('decision','duplicate'); END IF;

  tz:=coalesce(nullif(s.rhythm->>'timezone',''),'Europe/Berlin');
  local_month:=date_trunc('month',to_timestamp(slot_ms/1000.0) AT TIME ZONE tz);
  m_start:=floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000);
  m_end:=floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000);

  INSERT INTO jobs.automation_run(schedule_id,slot_at,workspace_id,organization_id,status,cost_cents,created_at)
  VALUES (s.id,slot_ms,s.workspace_id,s.organization_id,'claimed',0,at_ms)
  ON CONFLICT (schedule_id,slot_at) DO NOTHING
  RETURNING id INTO rid;
  -- A planned date that already has a run is stale: the caller moves the schedule on
  -- under this lock, so the planner never claims the same date forever.
  IF NOT FOUND THEN RETURN jsonb_build_object('decision','duplicate','stale',NOT interactive); END IF;

  IF EXISTS(SELECT FROM jobs.automation_run r WHERE r.schedule_id=s.id AND r.id<>rid AND r.status IN ('claimed','started')) THEN
    RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','previous_running');
  END IF;

  -- The schedule acts for its creator. Without write access it pauses.
  SELECT * INTO auth_rec FROM app.authority(s.created_by,s.workspace_id);
  IF NOT FOUND OR app.closed_to(s.workspace_id,s.created_by) OR NOT auth_rec.writable OR auth_rec.org<>s.organization_id OR auth_rec.customer<>s.customer_id
     OR (jobs.automation_paid(s.tool_kind) AND (auth_rec.stamp<>s.access_stamp
       OR jobs.automation_buyer(s.created_by,s.workspace_id) IS NOT TRUE))
  THEN
    RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','creator_permission');
  END IF;

  SELECT jobs.follow_agent_schedule(s.id) AS why INTO q;
  IF q.why IS NOT NULL THEN
    RETURN jobs.reject_automation_run(s,rid,at_ms,CASE q.why WHEN 'agent_budget' THEN 'blocked_budget' ELSE 'failed' END,q.why);
  END IF;

  IF s.tool_kind='audit' THEN
    SELECT * INTO lim FROM jobs.automation_limits();
    SELECT * INTO q FROM jobs._audit_quota_counts(s.workspace_id,s.organization_id,m_start,m_end,rid);
    IF q.site_used>=lim.site_limit OR q.account_used>=lim.account_limit THEN
      RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_quota',
        CASE WHEN q.site_used>=lim.site_limit THEN 'site_quota_exceeded' ELSE 'account_quota_exceeded' END);
    END IF;
    IF w.offline AND w.origin IS NULL THEN
      RETURN jobs.admit_automation_crawl(s,rid,slot_ms,at_ms,auth_rec.stamp);
    ELSIF w.offline THEN
      -- A static export needs an uploaded file.
      RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','site_crawl_unscheduled');
    END IF;
    RETURN jobs.admit_automation_audit(s,rid,slot_ms,at_ms,auth_rec.stamp,w.origin IS NOT NULL);
  ELSIF s.tool_kind='reports' THEN
    RETURN jobs.admit_automation_report(s,rid,slot_ms,at_ms);
  ELSIF s.tool_kind IN ('tracking','metrics') THEN
    RETURN jobs.admit_automation_tracking(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);
  ELSIF s.tool_kind='links' THEN
    RETURN jobs.admit_automation_links(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);
  ELSIF s.tool_kind='visibility' THEN
    RETURN jobs.admit_automation_visibility(s,rid,slot_ms,at_ms,m_start,m_end);
  END IF;
  IF s.tool_kind='index' THEN RETURN jobs.admit_automation_index(s,rid,at_ms); END IF;
  IF s.tool_kind='watch' THEN RETURN jobs.admit_automation_watch(s,rid); END IF;
  RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','not_supported');
END $function$;

ALTER TABLE jobs.keyword_order DROP CONSTRAINT keyword_failure;
ALTER TABLE jobs.keyword_order ADD CONSTRAINT keyword_failure CHECK (failure IS NULL OR
 (failure IN ('tariff','balance','rates','account','busy','expired','revoked','declined','undelivered')
   AND (state='blocked' OR state='failed' AND failure IN ('declined','undelivered')
     OR state='unresolved' AND failure='undelivered' AND delivered=0)));

UPDATE jobs.keyword_order SET failure='undelivered'
 WHERE state='blocked' AND sent_at IS NOT NULL AND failure IS NULL;

CREATE OR REPLACE FUNCTION jobs.keyword_order_failure(oid uuid, reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 UPDATE jobs.keyword_order SET failure=reason WHERE id=oid AND (state='blocked' AND (sent_at IS NULL OR reason IN ('revoked','undelivered'))
   OR reason='undelivered' AND sent_at IS NOT NULL AND state IN ('failed','unresolved') AND delivered=0
   OR reason='declined' AND state='failed' AND EXISTS(SELECT FROM billing.connect_receipt r
     WHERE r.order_id=oid AND r.charged=0 AND r.delivered=0 AND r.supplier_task IS NULL AND r.cost_usd='0'))
   AND failure IS NULL;
 RETURN FOUND;
END $function$;

CREATE OR REPLACE FUNCTION jobs.keyword_summary(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'workspaceId',j.workspace_id,'organizationId',j.organization_id,
   'kind',q->>'kind','depth',q->'depth','channel',q->>'channel','simulated',q->'simulated',
   'priceVersion',j.price_version,'state',j.state,'requested',jsonb_array_length(q->'items'),
   'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL),
   'delivered',j.delivered,'maximumCents',j.price,'chargedCents',j.charged,'createdAt',j.accepted_at,
   'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,'reducedUrls',j.reduced_urls,
   'canCancel',jobs.purchase_cancellable(j.organization_id,j.actor,j.accepted_at,j.sent_at,j.settled_at))
   || CASE WHEN j.failure IS NOT NULL THEN jsonb_build_object('failure',j.failure) ELSE '{}'::jsonb END
   || coalesce(jobs.keyword_external_charges(j),'{}'::jsonb)
   || CASE WHEN j.settled_at IS NULL THEN jsonb_build_object('measured',
     (SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL
       OR EXISTS(SELECT FROM jsonb_array_elements(coalesce(j.receipt->'statuses','[]')) s
         WHERE s->>'id'=x->>'unit' AND s->>'state' NOT IN ('pending','acceptance_unknown'))))
     ELSE '{}'::jsonb END
 FROM (SELECT j.plan->'quote' AS q) details
$$;

-- The last try to fetch what an order paid for before it was blocked.
ALTER TABLE jobs.keyword_order ADD COLUMN redelivery_at bigint;
CREATE INDEX keyword_order_redelivery ON jobs.keyword_order USING btree (scope_key,sent_at)
 WHERE state='blocked' OR redelivery_at IS NOT NULL;

CREATE OR REPLACE FUNCTION jobs.record_keyword_adjustments(j jobs.keyword_order, proof jsonb, at_ms bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE item jsonb; ticket jsonb; term uuid; usd numeric; added int:=0;
BEGIN
 IF proof='[]'::jsonb THEN RETURN 0; END IF;
 IF jsonb_typeof(proof) IS DISTINCT FROM 'array' THEN RAISE insufficient_privilege; END IF;
 IF (jsonb_array_length(proof)<=100
   AND jsonb_array_length(proof)=(SELECT count(DISTINCT value#>>'{ticket,id}') FROM jsonb_array_elements(proof))
   AND j.state IN ('completed','partial','failed','blocked') AND j.settled_at<=at_ms AND j.price=0 AND j.charged=0
   AND j.session_hash IS NOT NULL AND j.grant_id IS NULL AND j.accepted_at IS NOT NULL
   AND j.plan#>>'{quote,kind}' IN ('tracking','serp') AND j.plan#>>'{rates,channel}'='selfhost'
   AND j.plan#>'{rates,simulated}'='false'::jsonb
   AND jobs.keyword_direct_allowed(j.workspace_id,j.organization_id,j.customer_id,j.plan)
   AND (j.receipt->>'costCents')::int BETWEEN 1 AND j.exposure
   AND jobs.keyword_evidence(j,j.receipt,'[]')
   AND jsonb_array_length(j.receipt->'tickets')=(
     SELECT count(DISTINCT value->>'taskId') FROM jsonb_array_elements(j.receipt->'tickets'))
   AND EXISTS(SELECT FROM jobs.keyword_order original WHERE original.id=j.id AND original IS NOT DISTINCT FROM j)
 ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(proof) LOOP
   ticket:=item->'ticket';
   IF (item=jsonb_build_object('ticket',ticket,'finalUsd',item->>'finalUsd')
     AND item->>'finalUsd' ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,18})?$'
     AND EXISTS(SELECT FROM jsonb_array_elements(j.receipt->'tickets') t WHERE t=ticket)
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   term:=(ticket->>'id')::uuid;
   usd:=(item->>'finalUsd')::numeric;
   IF (usd>0 AND usd<(ticket->>'costUsd')::numeric
     AND EXISTS(SELECT FROM jsonb_array_elements(j.plan#>'{quote,items}') i
       WHERE i->>'id'=term::text AND i->>'unit'=term::text)
   ) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   INSERT INTO jobs.keyword_adjustment(order_id,keyword_id,cost_usd,checked_at)
     VALUES(j.id,term,usd,at_ms) ON CONFLICT DO NOTHING;
   IF FOUND THEN added:=added+1;
   ELSIF NOT EXISTS(SELECT FROM jobs.keyword_adjustment
     WHERE order_id=j.id AND keyword_id=term AND cost_usd=usd) THEN RAISE insufficient_privilege;
   END IF;
 END LOOP;
 RETURN added;
END $function$;

CREATE FUNCTION jobs.redelivery_missing(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_agg(t->>'id' ORDER BY t->>'id') FROM jsonb_array_elements(j.receipt->'tickets') t
 WHERE (j.state='blocked' OR j.redelivery_at IS NOT NULL
     OR jobs.keyword_unit_state(j.plan,j.receipt,(t->>'id')::uuid) IN ('failed','partial'))
   AND (t->>'costUsd')::numeric>0 AND NOT EXISTS(SELECT FROM data.keyword_reading r
     WHERE r.workspace_id=j.workspace_id AND r.keyword_id=(t->>'id')::uuid AND r.order_id=j.id AND r.kind='serp')
   AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.workspace_id=j.workspace_id AND d.keyword_id=(t->>'id')::uuid
     AND (d.order_id=j.id OR (d.recheck_order_id=j.id AND d.state IN ('refuted','confirmed'))))
$$;
REVOKE ALL ON FUNCTION jobs.redelivery_missing(jobs.keyword_order) FROM PUBLIC,cf_worker,cf_app,cf_auth;

CREATE OR REPLACE FUNCTION jobs.lock_redelivery(oid uuid, w uuid, team uuid, profile text, card jsonb, fence integer)
 RETURNS jobs.keyword_order
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE j jobs.keyword_order; at_ms bigint;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND state IN ('partial','failed','completed','blocked') AND settled_at IS NOT NULL AND epoch=app.config('epoch')::uuid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||w,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,j.actor);
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team
   AND epoch=app.config('epoch')::uuid FOR UPDATE;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF (j.state IN ('partial','failed','completed','blocked') AND NOT j.alerted AND j.settled_at IS NOT NULL
   AND (j.state<>'blocked' OR j.delivered=0)
   AND j.grant_id IS NULL AND j.session_hash IS NOT NULL AND j.accepted_at IS NOT NULL
   AND j.sent_at>at_ms-30::bigint*86400000 AND j.sent_at<=at_ms AND j.result IS NULL
   AND j.price=0 AND j.charged=0 AND j.scope_key=profile AND j.plan->>'scope'=profile
   AND j.plan#>>'{quote,id}'=oid::text AND j.plan#>>'{quote,workspaceId}'=w::text
   AND j.plan#>>'{quote,organizationId}'=team::text AND j.plan#>>'{quote,kind}' IN ('tracking','serp')
   AND card->'simulated'='false'::jsonb AND jobs.ranking_profile(card)
   AND j.plan#>'{rates,direct}'=card->'direct' AND j.plan#>>'{rates,accountId}'=card->>'accountId'
   AND (card->>'validUntil')::bigint>at_ms AND jobs.keyword_direct_allowed(w,team,j.customer_id,j.plan)
   AND (j.receipt->>'costCents')::int BETWEEN 1 AND j.exposure
   AND EXISTS(SELECT FROM billing.keyword_journal WHERE order_id=oid AND amount=0
     AND entry=CASE WHEN j.state IN ('failed','blocked') OR j.redelivery_at IS NOT NULL THEN 'release' ELSE 'capture' END)
   AND CASE WHEN fence IS NULL THEN coalesce(j.lease_until,0)<=at_ms
       ELSE j.generation=fence AND j.lease_until>at_ms END
   AND jobs.keyword_evidence(j,j.receipt,'[]') AND jobs.keyword_allowed(j)) IS NOT TRUE
   THEN RETURN NULL; END IF;
 RETURN j;
END $function$;

CREATE OR REPLACE FUNCTION jobs.claim_redelivery(oid uuid, w uuid, team uuid, profile text, card jsonb, review boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE j jobs.keyword_order; targets jsonb; missing jsonb; at_ms bigint;
BEGIN
 j:=jobs.lock_redelivery(oid,w,team,profile,card,NULL);
 IF j.id IS NULL THEN RETURN NULL; END IF;
 missing:=jobs.redelivery_missing(j);
 IF missing IS NULL AND review IS NOT TRUE THEN RETURN NULL; END IF;
 missing:=coalesce(missing,'[]'::jsonb);
 SELECT jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,'market',k.market,'language',k.language,
       'device',k.device,'location',nullif(k.location,''),'engine',k.engine,'source',k.source,
       'tracked',k.tracked,'createdAt',k.created_at,'updatedAt',k.updated_at,'version',k.version,
       'topic',NULL,'lists','[]'::jsonb) ORDER BY k.id) INTO targets
   FROM data.keyword k WHERE k.workspace_id=w AND k.id IN (
     SELECT (i->>'id')::uuid FROM jsonb_array_elements(j.plan#>'{quote,items}') i WHERE i->>'unit' IS NOT NULL);
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 UPDATE jobs.keyword_order SET generation=generation+1,lease_until=at_ms+300000,
   redelivery_at=CASE WHEN state='blocked' OR redelivery_at IS NOT NULL THEN at_ms END WHERE id=oid RETURNING * INTO j;
 RETURN jsonb_build_object('plan',j.plan,'generation',j.generation,'now',at_ms,'sentAt',j.sent_at,
    'domain',(SELECT domain FROM app.workspace WHERE id=w),'targets',targets,'missing',missing,
    'tags',j.tags,'receipt',j.receipt,
    'adjusted',coalesce((SELECT jsonb_object_agg(a.keyword_id,a.cost_usd::text)
       FROM jobs.keyword_adjustment a WHERE a.order_id=oid),'{}'));
END $function$;

CREATE OR REPLACE FUNCTION jobs.redelivery_proposals(j jobs.keyword_order,items jsonb,at_ms bigint)
RETURNS TABLE(id uuid,observed bigint,reading jsonb,"position" integer,absolute integer,landing text)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (x->>'id')::uuid,(x->>'observedAt')::bigint,x->'value',(hit.e->>'organic')::int,(hit.e->>'absolute')::int,
   CASE WHEN hit.e->'cut' IS DISTINCT FROM 'true'::jsonb THEN hit.e->>'url' END
 FROM jsonb_array_elements(items) x
 JOIN jsonb_array_elements(j.receipt->'tickets') t ON t=x->'ticket' AND x->>'id'=t->>'id'
 JOIN jsonb_array_elements(j.plan#>'{quote,items}') i ON i->>'id'=t->>'id' AND i->>'unit'=t->>'id'
 JOIN app.workspace a ON a.id=j.workspace_id
 LEFT JOIN LATERAL (
   SELECT e FROM jsonb_array_elements(x#>'{value,results}') e
   WHERE data.rank_is_own(lower(substring(e->>'url' FROM '^https?://([^/:?#]+)')),a.domain)
   ORDER BY (e->>'organic')::int LIMIT 1
 ) hit ON true
 WHERE j.state IN ('partial','failed','blocked')
  AND (j.redelivery_at IS NOT NULL OR jobs.keyword_unit_state(j.plan,j.receipt,(t->>'id')::uuid) IN ('failed','partial'))
  AND (t->>'costUsd')::numeric>0 AND x->>'kind'='serp'
  AND (x->>'observedAt')::bigint BETWEEN j.sent_at-60000 AND CASE WHEN j.redelivery_at IS NOT NULL THEN at_ms ELSE least(j.settled_at+60000,at_ms) END
  AND NOT (x->'value' ? 'ended')
  AND (x#>>'{value,depth}')::int BETWEEN 1 AND (j.plan#>>'{quote,depth}')::int
  AND data.rank_listing_sound(x->'value')
  AND NOT EXISTS(SELECT FROM data.keyword_reading r
    WHERE r.workspace_id=j.workspace_id AND r.keyword_id=(x->>'id')::uuid AND r.kind='serp' AND r.profile=jobs.keyword_profile(j)
      AND (r.order_id=j.id OR r.observed_at=(x->>'observedAt')::bigint
        OR r.observed_at<(x->>'observedAt')::bigint-34560000000))
  AND NOT EXISTS(SELECT FROM data.rank_doubt d WHERE d.order_id=j.id AND d.keyword_id=(x->>'id')::uuid)
  AND NOT EXISTS(SELECT FROM data.keyword_reading r
    WHERE r.workspace_id=j.workspace_id AND r.keyword_id=(x->>'id')::uuid AND r.kind='serp'
      AND r.profile=jobs.keyword_profile(j) OFFSET 364)
$$;

CREATE OR REPLACE FUNCTION jobs.save_redelivery(oid uuid,w uuid,team uuid,profile text,card jsonb,fence int,items jsonb,proof jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; at_ms bigint; saved int:=0; partials int:=0; adjusted int:=0; p record; running boolean:=true;
BEGIN
 IF fence IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)>100
    OR jsonb_typeof(proof) IS DISTINCT FROM 'array' OR jsonb_array_length(proof)>100
    OR jsonb_array_length(items)<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(items))
    THEN RAISE insufficient_privilege; END IF;
 j:=jobs.lock_redelivery(oid,w,team,profile,card,fence);
 IF j.id IS NULL THEN RETURN NULL; END IF;
 at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF jsonb_array_length(proof)>0 THEN
   adjusted:=jobs.record_keyword_adjustments(j,proof,at_ms);
 END IF;
 PERFORM FROM data.keyword WHERE workspace_id=w AND id IN (
    SELECT (value->>'id')::uuid FROM jsonb_array_elements(items)) ORDER BY id FOR UPDATE;
 FOR p IN SELECT * FROM jobs.redelivery_proposals(j,items,at_ms) q ORDER BY q.id LOOP
   IF NOT jobs.withhold_ranking(j,p.id,p.observed,p.reading,p."position",running,at_ms) THEN
     INSERT INTO data.keyword_reading (workspace_id,keyword_id,kind,observed_at,source,order_id,value,depth,position,absolute,landing)
     VALUES (w,p.id,'serp',p.observed,'provider',oid,p.reading,(p.reading->>'depth')::int,p."position",p.absolute,p.landing)
     ON CONFLICT DO NOTHING;
     CONTINUE WHEN NOT FOUND;
     UPDATE data.keyword SET updated_at=greatest(at_ms,updated_at),version=version+1 WHERE workspace_id=w AND id=p.id;
   END IF;
   saved:=saved+1;
   IF (p.reading->>'depth')::int<(j.plan#>>'{quote,depth}')::int THEN partials:=partials+1; END IF;
 END LOOP;
 UPDATE jobs.keyword_order SET lease_until=NULL WHERE id=oid;
 IF saved>0 THEN
   -- Only a blocked order changes its result. What was charged stays as it was settled.
   UPDATE jobs.keyword_order SET failure=NULL,
     delivered=CASE WHEN j.redelivery_at IS NULL THEN delivered ELSE delivered+saved END,
     state=CASE WHEN j.redelivery_at IS NULL THEN state
       WHEN partials=0 AND delivered+saved=jsonb_array_length(j.tags) AND NOT EXISTS(SELECT FROM data.keyword_reading r
         WHERE r.workspace_id=w AND r.order_id=oid AND r.depth<(j.plan#>>'{quote,depth}')::int) THEN 'completed'
       ELSE 'partial' END
   WHERE id=oid;
   INSERT INTO app.system_event(at,event,target) VALUES(at_ms,'keyword_redelivered',oid);
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN jsonb_build_object('saved',saved,'partial',partials,'adjusted',adjusted);
END $$;

CREATE OR REPLACE FUNCTION jobs.due_redelivery(profile text,card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM statement_timestamp())*1000); candidate record; j jobs.keyword_order;
BEGIN
 IF session_user<>'cf_worker' OR app.ready() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 -- An outage or a restart costs one try. The supplier keeps the results for 30 days.
 FOR candidate IN SELECT id,workspace_id,organization_id FROM jobs.keyword_order o
   WHERE o.scope_key=profile AND o.sent_at>at_ms-30::bigint*86400000
     AND (o.state='blocked' OR o.redelivery_at IS NOT NULL) AND o.state IN ('blocked','partial')
     AND coalesce(o.redelivery_at,0)<=at_ms-21600000 AND o.epoch=app.config('epoch')::uuid
     AND o.plan#>'{rates,direct}'=card->'direct' AND o.session_hash IS NOT NULL AND o.grant_id IS NULL
     AND o.workspace_id::text=card#>>'{direct,workspaceId}' AND o.organization_id::text=card#>>'{direct,organizationId}'
     AND EXISTS(SELECT FROM jsonb_array_elements(o.receipt->'tickets') t WHERE (t->>'costUsd')::numeric>0)
   ORDER BY o.redelivery_at NULLS FIRST,o.sent_at,o.id LIMIT 20 LOOP
   j:=jobs.lock_redelivery(candidate.id,candidate.workspace_id,candidate.organization_id,profile,card,NULL);
   IF j.id IS NOT NULL AND jobs.redelivery_missing(j) IS NOT NULL THEN
     RETURN jsonb_build_object('v',1,'id',j.id,'workspaceId',j.workspace_id,'organizationId',j.organization_id);
   END IF;
   -- Not deliverable now. The others get their turn first.
   UPDATE jobs.keyword_order SET redelivery_at=at_ms WHERE id=candidate.id;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION jobs.due_redelivery(text,jsonb) FROM PUBLIC,cf_app,cf_auth;
GRANT EXECUTE ON FUNCTION jobs.due_redelivery(text,jsonb) TO cf_worker;
