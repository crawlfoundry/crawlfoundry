-- Scheduled backlink checks. A run of a shared schedule buys the list of referring domains
-- of its own website through the ordinary market order: same price, budgets, hold, worker and
-- receipt. The run names its order, so no second schedule or purchase system exists.
ALTER TABLE jobs.automation_run ADD COLUMN market_order_id uuid REFERENCES jobs.market_order(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX automation_run_market ON jobs.automation_run(market_order_id) WHERE market_order_id IS NOT NULL;

-- What a backlink schedule checks: the website it belongs to. The planner reads it for a due
-- date, a member for "Run now".
CREATE FUNCTION jobs.automation_link_target(sid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s jobs.automation_schedule;
BEGIN
 IF NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid AND tool_kind='links';
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF session_user<>'cf_worker' AND (session_user<>'cf_app' OR s.organization_id<>app.config('org')::uuid
   OR app.permits(s.workspace_id,true) IS NOT TRUE) THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('domain',w.domain,'market',w.market,'language',w.language,
   'customerId',w.customer_id) FROM app.workspace w WHERE w.id=s.workspace_id AND w.organization_id=s.organization_id);
END $$;
REVOKE ALL ON FUNCTION jobs.automation_link_target(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.automation_link_target(uuid) TO cf_app,cf_worker;

-- A scheduled order has no browser session. Until it is sent it needs the active schedule
-- of the same person with unchanged access, modules, price limit and spending allowance.
-- Pausing, deleting or lowering a limit below the price withdraws the consent.
CREATE FUNCTION jobs.link_schedule_allows(j jobs.market_order) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
 WHERE r.market_order_id=j.id AND r.status='started'
   AND (r.workspace_id,r.organization_id)=(j.workspace_id,j.organization_id)
   AND (s.workspace_id,s.organization_id,s.customer_id,s.epoch)=(j.workspace_id,j.organization_id,j.customer_id,j.epoch)
   AND (s.created_by,s.access_stamp,s.modules_stamp)=(j.actor,j.access_stamp,j.modules_stamp)
   AND s.tool_kind='links' AND s.state='active' AND j.price<=s.cap_per_run_cents
 FOR SHARE OF s;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN jobs.automation_buyer(j.actor,j.workspace_id) AND EXISTS(
   SELECT FROM app.authority(j.actor,j.workspace_id) p JOIN app.organization o ON o.id=p.org
   CROSS JOIN app.installation i WHERE p.site=j.workspace_id AND p.org=j.organization_id
     AND p.customer=j.customer_id AND p.writable AND p.stamp=j.access_stamp AND i.enabled
     AND j.modules_stamp=app.module_stamp(p.org) AND NOT 'backlinks'=ANY(i.disabled_modules||o.disabled_modules))
   AND NOT EXISTS(SELECT FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) b
     WHERE b.unit='cents' AND b.maximum<j.price);
END $$;

-- Acts on the run claim_automation_slot just claimed, in its transaction and under its locks.
CREATE FUNCTION jobs.admit_automation_links(s jobs.automation_schedule, rid uuid, slot_ms bigint,
 at_ms bigint, m_start bigint, m_end bigint, plans jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE terms jsonb:=plans->0; day text:=to_char(to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD');
 cents integer; doc uuid; blocker text; j jobs.market_order;
BEGIN
 IF (jsonb_typeof(plans)='array' AND jsonb_array_length(plans)=1
   AND terms#>>'{selection,kind}'='marketLinks' AND terms->'report'='{"type":"referrers"}'::jsonb
   AND terms->'refresh'='true'::jsonb AND terms#>>'{selection,from}'=day AND terms#>>'{selection,to}'=day
   AND terms#>>'{selection,domain}'=(SELECT w.domain FROM app.workspace w WHERE w.id=s.workspace_id)
   AND (terms->>'maximumCents')::integer BETWEEN 1 AND 1000000 AND (terms->>'validUntil')::bigint>at_ms
   AND (terms->'simulated'='false'::jsonb OR (terms->'simulated'='true'::jsonb AND billing.test_profile())))
   IS NOT TRUE THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','no_price');
 END IF;
 IF EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=s.organization_id
   AND 'backlinks'=ANY(i.disabled_modules||o.disabled_modules)) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','permission');
 END IF;
 cents:=(terms->>'maximumCents')::integer;
 IF s.estimated_run_cents<>cents THEN
   UPDATE jobs.automation_schedule SET estimated_run_cents=cents WHERE id=s.id;
 END IF;
 -- A list of the same day, also from another website of the customer, is never bought twice.
 doc:=jobs.reusable_market(s.workspace_id,terms||'{"sameDay":true}'::jsonb);
 IF doc IS NOT NULL THEN
   UPDATE jobs.automation_run SET status='started',cost_cents=0,
     summary=jsonb_build_object('documentId',doc,'reused',true) WHERE id=rid;
   RETURN jobs.automation_decision(s,rid,'admit_links')||'{"delivery":null}'::jsonb;
 END IF;
 IF s.cap_per_run_cents IS NULL OR cents>s.cap_per_run_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','run_cap_exceeded');
 END IF;
 IF s.cap_per_month_cents IS NULL OR jobs.automation_month_spent(s,m_start,m_end)+cents>s.cap_per_month_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','month_cap_exceeded');
 END IF;
 -- An open purchase of the same list delivers it anyway. One with an unclear outcome needs a person.
 SELECT o.state INTO blocker FROM jobs.market_order o WHERE o.organization_id=s.organization_id
   AND o.customer_id=s.customer_id AND o.purchase_key=terms->>'key' AND o.state IN ('queued','checking','unresolved')
   ORDER BY o.state='unresolved' DESC LIMIT 1;
 IF blocker='unresolved' THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','order_unresolved');
 ELSIF blocker IS NOT NULL THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','order_open');
 END IF;

 PERFORM set_config('cf.actor',s.created_by,true),set_config('cf.org',s.organization_id::text,true),
   set_config('cf.site',s.workspace_id::text,true);
 INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
   modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
 VALUES(gen_random_uuid(),s.workspace_id,s.organization_id,s.customer_id,s.epoch,s.created_by,'schedule',s.access_stamp,
   s.modules_stamp,terms->>'scope',terms->>'key',terms,'marketLinks','quoted',cents,(terms->>'priceVersion')::integer,at_ms,
   least(at_ms+3600000,(terms->>'validUntil')::bigint,(at_ms/86400000+1)*86400000))
 RETURNING * INTO j;
 IF jobs.market_available(s.workspace_id,s.organization_id,s.customer_id,s.created_by,terms,at_ms)<cents
   OR billing.market_reserve(j,at_ms) IS NOT TRUE THEN
   DELETE FROM jobs.market_order WHERE id=j.id;
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','denied');
 END IF;
 UPDATE jobs.automation_run SET status='started',market_order_id=j.id,cost_cents=cents WHERE id=rid;
 UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,next_check_at=at_ms WHERE id=j.id;
 RETURN jobs.automation_decision(s,rid,'admit_links')||jsonb_build_object('delivery',jsonb_build_object(
   'v',1,'id',j.id,'workspaceId',s.workspace_id,'organizationId',s.organization_id));
END $$;

-- The stored list of one run. The same content has one document ID in every website of the
-- customer, the own copy comes first. An erased list is gone for comparisons too.
CREATE FUNCTION jobs.automation_link_list(r jobs.automation_run) RETURNS data.domain_observation
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o FROM jobs.automation_schedule s
 JOIN data.domain_profile p ON p.organization_id=s.organization_id AND p.customer_id=s.customer_id
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.module='referrers'
   AND o.document_id=(r.summary->>'documentId')::uuid AND o.erased_at IS NULL AND o.compacted_at IS NULL
 JOIN app.workspace w ON w.id=o.workspace_id AND w.organization_id=s.organization_id AND w.customer_id=s.customer_id
 WHERE s.id=r.schedule_id AND (r.workspace_id,r.organization_id)=(s.workspace_id,s.organization_id)
 ORDER BY o.workspace_id=r.workspace_id DESC,o.workspace_id LIMIT 1
$$;

-- The outcome of a started run, or NULL while its order is open. An unclear order counts with
-- its full price until a person has settled it.
CREATE FUNCTION jobs.automation_link_result(r jobs.automation_run) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE m jobs.market_order; o data.domain_observation; cents integer:=0;
BEGIN
 IF r.market_order_id IS NOT NULL THEN
   SELECT * INTO m FROM jobs.market_order WHERE id=r.market_order_id
     AND workspace_id=r.workspace_id AND organization_id=r.organization_id;
   IF m.settled_at IS NULL THEN RETURN NULL; END IF;
   cents:=billing.market_cost(m);
   IF m.state<>'complete' THEN
     RETURN jsonb_build_object('status','failed','cost',cents,'at',m.settled_at,'reason','order_'||m.state,'summary',
       jsonb_build_object('priceCents',cents));
   END IF;
   r.summary:=jsonb_build_object('documentId',m.document_id);
 ELSIF r.summary->>'documentId' IS NULL THEN
   RETURN jsonb_build_object('status','failed','cost',0,'reason','order_removed','summary','{}'::jsonb);
 END IF;
 o:=jobs.automation_link_list(r);
 RETURN jsonb_build_object('status','completed','cost',cents,'at',m.settled_at,'summary',r.summary||jsonb_strip_nulls(
   jsonb_build_object('priceCents',cents,'rows',o.rows,'total',o.total,'complete',NOT o.partial)));
END $$;

-- The domains missing from this list and present in the one of the last comparable run. Only
-- two complete lists of the same domain and link index compare. A cut or empty list proves no loss.
CREATE FUNCTION jobs.automation_link_losses(r jobs.automation_run) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE n data.domain_observation:=jobs.automation_link_list(r); b data.domain_observation; e jobs.automation_run;
BEGIN
 IF n.id IS NULL OR n.partial OR n.rows=0 THEN RETURN NULL; END IF;
 FOR e IN SELECT * FROM jobs.automation_run x WHERE x.schedule_id=r.schedule_id AND x.status='completed'
   AND (x.workspace_id,x.organization_id)=(r.workspace_id,r.organization_id) AND x.slot_at<r.slot_at
   ORDER BY x.slot_at DESC LIMIT 31 LOOP
   b:=jobs.automation_link_list(e);
   EXIT WHEN b.id IS NOT NULL AND NOT b.partial AND b.rows>0 AND b.profile_id=n.profile_id
     AND b.market_key=n.market_key AND b.simulated IS NOT DISTINCT FROM n.simulated AND b.observed_day<=n.observed_day;
   b:=NULL;
 END LOOP;
 IF b.id IS NULL THEN RETURN NULL; END IF;
 RETURN (SELECT jsonb_build_object('at',e.slot_at,'lost',coalesce(jsonb_agg(jsonb_build_object(
     'domain',x.v->>'domain','rank',x.v->'rank','links',x.v->'links','nofollow',x.v->'nofollow','spam',x.v->'spam')
     ORDER BY x.v->>'domain') FILTER (WHERE x.v IS NOT NULL),'[]'))
   FROM (SELECT p.v FROM data.document d CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') p(v)
     WHERE d.workspace_id=b.workspace_id AND d.id=b.document_id AND NOT EXISTS(
       SELECT FROM data.document c CROSS JOIN LATERAL jsonb_array_elements(c.body#>'{report,rows}') q(v)
       WHERE c.workspace_id=n.workspace_id AND c.id=n.document_id AND lower(q.v->>'domain')=lower(p.v->>'domain'))) x);
END $$;
REVOKE ALL ON FUNCTION jobs.link_schedule_allows(jobs.market_order),
 jobs.admit_automation_links(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb),
 jobs.automation_link_list(jobs.automation_run),jobs.automation_link_result(jobs.automation_run),
 jobs.automation_link_losses(jobs.automation_run) FROM PUBLIC,cf_app,cf_worker;

-- A failed run with an unclear order still counts in the month, as for rankings.
CREATE OR REPLACE FUNCTION jobs.automation_month_spent(s jobs.automation_schedule, from_ms bigint, until_ms bigint)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(r.cost_cents),0) FROM jobs.automation_run r
 WHERE r.schedule_id=s.id AND r.workspace_id=s.workspace_id AND r.organization_id=s.organization_id
   AND r.slot_at>=from_ms AND r.slot_at<until_ms
   AND (r.status IN ('started','completed') OR (s.tool_kind IN ('tracking','links') AND r.status='failed'))
$$;

-- All markers must match the installed predecessor exactly once or the migration rolls back.
DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.market_allowed(jobs.market_order)','IF j.series_id IS NOT NULL THEN',
    $new$IF j.session_hash='schedule' THEN RETURN jobs.link_schedule_allows(j); END IF;
 IF j.series_id IS NOT NULL THEN$new$),
   ('jobs.claim_automation_slot(uuid,bigint,jsonb)',
    'RETURN jobs.admit_automation_tracking(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);',
    $new$RETURN jobs.admit_automation_tracking(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);
  ELSIF s.tool_kind='links' THEN
    RETURN jobs.admit_automation_links(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);$new$),
   ('jobs.complete_automation_runs(bigint)','orders record;','orders record; link jsonb;'),
   ('jobs.complete_automation_runs(bigint)','ELSIF r.keyword_order_id IS NOT NULL THEN',
    $new$ELSIF s.tool_kind='links' THEN
      link:=jobs.automation_link_result(r);
      IF link IS NOT NULL THEN
        next_status:=link->>'status'; fin_at:=coalesce((link->>'at')::bigint,at_ms);
        final_cost:=(link->>'cost')::integer; fail_reason:=link->>'reason'; res_summary:=link->'summary';
      END IF;
    ELSIF r.keyword_order_id IS NOT NULL THEN$new$),
   ('jobs.automation_alert_facts(uuid)','rankings jsonb; budget jsonb;','rankings jsonb; links jsonb; budget jsonb;'),
   ('jobs.automation_alert_facts(uuid)','-- The month is the calendar month of the run in the schedule''s own time zone.',
    $new$IF r.status='completed' AND s.tool_kind='links' AND NOT stale THEN links:=jobs.automation_link_losses(r); END IF;
 -- The month is the calendar month of the run in the schedule's own time zone.$new$),
   ('jobs.automation_alert_facts(uuid)','prepaid:=EXISTS(',
    $new$prepaid:=EXISTS(SELECT FROM jobs.market_order m WHERE m.id=r.market_order_id
     AND m.plan->'simulated'='true'::jsonb) OR EXISTS($new$),
   ('jobs.automation_alert_facts(uuid)','ELSIF s.tool_kind=''tracking'' THEN','ELSIF s.tool_kind IN (''tracking'',''links'') THEN'),
   ('jobs.automation_alert_facts(uuid)','''rankings'',rankings,','''rankings'',rankings,''links'',links,'),
   -- A message the member switched off must be known, or its creator gets the default one.
   ('app.schedule_notification_context(uuid)',' WHERE rl.schedule_id=s.id AND rl.enabled',' WHERE rl.schedule_id=s.id'),
   -- The order list and an order name their schedule.
   ('jobs.automation_job_links(uuid,uuid[])','AND k.id = ANY(jids) AND k.automation_schedule_id IS NOT NULL',
    $new$AND k.id = ANY(jids) AND k.automation_schedule_id IS NOT NULL
      UNION ALL
      SELECT jsonb_build_object('jobId',r.market_order_id,'scheduleId',s.id,'scheduleName',s.name,'toolKind',s.tool_kind)
      FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
      WHERE r.workspace_id=w AND r.organization_id=app.config('org')::uuid AND r.market_order_id=ANY(jids)$new$),
   ('jobs.automation_job_backref(uuid,uuid)','SELECT r.schedule_id, ''report'', r.slot_at',
    'SELECT r.schedule_id, CASE WHEN r.market_order_id IS NULL THEN ''report'' ELSE ''market'' END, r.slot_at'),
   ('jobs.automation_job_backref(uuid,uuid)','WHERE r.report_delivery = jid AND',
    'WHERE jid IN (r.report_delivery,r.market_order_id) AND'),
   ('jobs.automation_job_backref(uuid,uuid)','OR r.report_delivery = jid)','OR jid IN (r.report_delivery,r.market_order_id))')
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected backlink schedule marker in %: %',r.signature,left(r.prior,60);
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
