-- A second ordinary order holds the conditional part of the confirmed price.
ALTER TABLE jobs.automation_run ADD COLUMN lost_order_id uuid REFERENCES jobs.market_order(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX automation_run_lost ON jobs.automation_run(lost_order_id) WHERE lost_order_id IS NOT NULL;

CREATE FUNCTION jobs.link_copy(r jobs.automation_run, part text, doc uuid) RETURNS data.domain_observation
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT o FROM jobs.automation_schedule s
 JOIN data.domain_profile p ON p.organization_id=s.organization_id AND p.customer_id=s.customer_id
 JOIN data.domain_observation o ON o.profile_id=p.id AND o.module=part
   AND o.document_id=doc AND o.erased_at IS NULL AND o.compacted_at IS NULL
 JOIN app.workspace w ON w.id=o.workspace_id AND w.organization_id=s.organization_id AND w.customer_id=s.customer_id
 WHERE s.id=r.schedule_id AND (r.workspace_id,r.organization_id)=(s.workspace_id,s.organization_id)
   AND (o.workspace_id=r.workspace_id OR data.market_source(r.workspace_id,o))
 ORDER BY o.workspace_id=r.workspace_id DESC,o.workspace_id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION jobs.automation_link_list(r jobs.automation_run) RETURNS data.domain_observation
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jobs.link_copy(r,'referrers',(r.summary->>'documentId')::uuid)
$$;

-- Wait for the first receipt. A missing, erased or complete list cannot authorize dispatch.
CREATE FUNCTION jobs.link_cut(r jobs.automation_run) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (jobs.link_copy(r,'referrers',CASE WHEN r.market_order_id IS NULL THEN (r.summary->>'documentId')::uuid
   ELSE (SELECT m.document_id FROM jobs.market_order m WHERE m.id=r.market_order_id AND m.state='complete'
     AND (m.workspace_id,m.organization_id)=(r.workspace_id,r.organization_id)) END)).partial
$$;

CREATE FUNCTION jobs.link_waiting(j jobs.market_order) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.automation_run ar JOIN jobs.market_order main ON main.id=ar.market_order_id
   WHERE ar.lost_order_id=j.id AND ar.status='started' AND main.settled_at IS NULL
     AND (ar.workspace_id,ar.organization_id)=(j.workspace_id,j.organization_id))
$$;

CREATE FUNCTION jobs.release_link_order() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.automation_run; j jobs.market_order;
BEGIN
 SELECT * INTO r FROM jobs.automation_run WHERE market_order_id=NEW.id AND lost_order_id IS NOT NULL
   AND workspace_id=NEW.workspace_id AND organization_id=NEW.organization_id AND status='started';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=r.lost_order_id AND state='queued' AND sent_at IS NULL
   AND (workspace_id,organization_id,customer_id,epoch,actor)=(NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.epoch,NEW.actor)
   AND session_hash='schedule' AND plan->'lost'='true' FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NEW.state='complete' AND jobs.link_cut(r) THEN
   UPDATE jobs.market_order SET next_check_at=NEW.settled_at WHERE id=j.id;
 ELSE
   j.state:='cancelled';
   PERFORM billing.market_settle(j,0,NEW.settled_at);
   UPDATE jobs.market_order SET state='cancelled',charged=0,settled_at=NEW.settled_at,
     next_check_at=NULL,cancelled_at=NEW.settled_at,cancelled_by='schedule:unused' WHERE id=j.id;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER release_link_order AFTER UPDATE OF settled_at ON jobs.market_order
 FOR EACH ROW WHEN (NEW.session_hash='schedule' AND OLD.settled_at IS NULL AND NEW.settled_at IS NOT NULL
   AND NEW.plan#>>'{report,type}'='referrers') EXECUTE FUNCTION jobs.release_link_order();

CREATE OR REPLACE FUNCTION jobs.admit_automation_links(s jobs.automation_schedule, rid uuid, slot_ms bigint,
 at_ms bigint, m_start bigint, m_end bigint, plans jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE terms jsonb:=plans->0; extra jsonb:=plans->1; day text:=to_char(to_timestamp(at_ms/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD');
 names text[]:=(SELECT data.market_names(w.domain) FROM app.workspace w WHERE w.id=s.workspace_id
   AND w.organization_id=s.organization_id AND w.customer_id=s.customer_id);
 consent boolean:=coalesce(s.scope->'lostLinks'='true',false);
 cents integer; doc uuid; blocker text; j jobs.market_order; r jobs.automation_run;
 saved data.domain_observation; short_list boolean:=false; open_order boolean:=false;
 pending jsonb:='[]'; deliveries jsonb:='[]'; part jsonb;
BEGIN
 SELECT * INTO STRICT r FROM jobs.automation_run WHERE id=rid AND status='claimed' AND schedule_id=s.id
   AND slot_at=slot_ms AND workspace_id=s.workspace_id AND organization_id=s.organization_id;
 IF (jsonb_typeof(plans)='array' AND jsonb_array_length(plans)=(CASE WHEN consent THEN 2 ELSE 1 END)
   AND terms#>>'{selection,kind}'='marketLinks' AND terms->'report'='{"type":"referrers"}'::jsonb
   AND NOT terms ?| ARRAY['lost','position','linkScope','filters','mode','order']
   AND terms->'refresh'='true'::jsonb AND terms#>>'{selection,from}'=day AND terms#>>'{selection,to}'=day
   AND terms#>>'{selection,domain}'=names[1] AND terms#>>'{selection,page}'='1'
   AND (terms->>'maximumCents')::integer BETWEEN 1 AND 1000000 AND (terms->>'validUntil')::bigint>at_ms
   AND (terms->'simulated'='false'::jsonb OR (terms->'simulated'='true'::jsonb AND billing.test_profile()))
   AND (NOT consent OR (extra->'lost'='true' AND extra->>'key'<>terms->>'key'
     AND (extra->>'maximumCents')::integer BETWEEN 1 AND 1000000
     AND (extra ? 'pricing')=(terms ? 'pricing') AND coalesce(extra->>'order','strength')='strength'
     AND extra-ARRAY['lost','key','pricing','maximumCents','order']=terms-ARRAY['report','key','pricing','maximumCents'])))
   IS NOT TRUE THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','no_price');
 END IF;
 IF EXISTS(SELECT FROM app.organization o CROSS JOIN app.installation i WHERE o.id=s.organization_id
   AND 'backlinks'=ANY(i.disabled_modules||o.disabled_modules||app.setup_hidden(s.workspace_id))) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','permission');
 END IF;
 cents:=(terms->>'maximumCents')::integer+coalesce((extra->>'maximumCents')::integer,0);
 IF s.estimated_run_cents<>cents THEN
   UPDATE jobs.automation_schedule SET estimated_run_cents=cents WHERE id=s.id;
 END IF;
 r.summary:=CASE WHEN consent THEN '{"lostMissing":true}'::jsonb ELSE '{}'::jsonb END;
 cents:=0;
 FOR part IN SELECT value FROM jsonb_array_elements(plans) LOOP
   EXIT WHEN part ? 'lost' AND r.summary ? 'documentId' AND jobs.link_cut(r) IS NOT TRUE;
   doc:=jobs.reusable_market(s.workspace_id,part||'{"sameDay":true,"scheduledLinks":true}'::jsonb);
   IF doc IS NULL AND names[2] IS NOT NULL THEN
     doc:=jobs.reusable_market(s.workspace_id,jsonb_set(part,'{selection,domain}',to_jsonb(names[2]))||'{"sameDay":true,"scheduledLinks":true}'::jsonb);
   END IF;
   IF doc IS NOT NULL THEN
     IF part ? 'lost' THEN
       saved:=jobs.link_copy(r,'lostLinks',doc);
       EXIT WHEN (saved.row_limit>=(part->>'rows')::int) IS NOT TRUE;
       r.summary:=r.summary||jsonb_build_object('lostDocumentId',doc);
     ELSE
       r.summary:=r.summary||jsonb_build_object('documentId',doc,'reused',true);
       -- A shorter purchase does not show whether the approved list would be cut.
       saved:=jobs.automation_link_list(r);
       short_list:=saved.partial AND greatest(saved.rows,saved.row_limit)<(part->>'rows')::int;
     END IF;
   ELSE
     EXIT WHEN short_list;
     SELECT m.state INTO blocker FROM jobs.market_order m
     WHERE m.organization_id=s.organization_id AND m.customer_id=s.customer_id AND m.state IN ('queued','checking','unresolved')
       AND (m.purchase_key=part->>'key' OR (m.kind='marketLinks' AND m.plan#>>'{selection,domain}'=names[2]
         AND m.plan->'report' IS NOT DISTINCT FROM part->'report' AND m.plan->'lost' IS NOT DISTINCT FROM part->'lost'
         AND (m.plan ? 'pricing')=(part ? 'pricing') AND (part ? 'pricing' OR m.plan#>'{selection,market}'=part#>'{selection,market}')))
     ORDER BY m.state='unresolved' DESC LIMIT 1;
     IF blocker='unresolved' THEN
       EXIT WHEN part ? 'lost';
       RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','order_unresolved');
     ELSIF blocker IS NOT NULL THEN
       open_order:=true;
     END IF;
     pending:=pending||jsonb_build_array(part);
     cents:=cents+(part->>'maximumCents')::integer;
   END IF;
 END LOOP;
 IF cents>0 THEN
   -- A temporary overlap must not hide an exhausted total.
   IF cents>jobs.automation_total_room(s) THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','total_cap_exceeded');
   END IF;
   IF s.cap_per_run_cents IS NULL OR cents>s.cap_per_run_cents THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','run_cap_exceeded');
   END IF;
   IF s.cap_per_month_cents IS NULL OR jobs.automation_month_spent(s,m_start,m_end)+cents>s.cap_per_month_cents THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','month_cap_exceeded');
   END IF;
   IF open_order THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','order_open');
   END IF;
 END IF;
 PERFORM set_config('cf.actor',s.created_by,true),set_config('cf.org',s.organization_id::text,true),
   set_config('cf.site',s.workspace_id::text,true);
 -- Roll back both orders, holds and agent entries if either reservation fails.
 BEGIN
   FOR part IN SELECT value FROM jsonb_array_elements(pending) LOOP
     INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
       modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
     VALUES(gen_random_uuid(),s.workspace_id,s.organization_id,s.customer_id,s.epoch,s.created_by,'schedule',s.access_stamp,
       s.modules_stamp,part->>'scope',part->>'key',part,'marketLinks','quoted',(part->>'maximumCents')::int,
       (part->>'priceVersion')::int,at_ms,least(at_ms+3600000,(part->>'validUntil')::bigint,(at_ms/86400000+1)*86400000))
     RETURNING * INTO j;
     IF jobs.market_available(s.workspace_id,s.organization_id,s.customer_id,s.created_by,part,at_ms)<j.price
       OR billing.market_reserve(j,at_ms) IS NOT TRUE THEN RAISE SQLSTATE 'CF001'; END IF;
     IF part ? 'lost' THEN r.lost_order_id:=j.id; ELSE r.market_order_id:=j.id; END IF;
     UPDATE jobs.market_order SET state='queued',accepted_at=at_ms,
       next_check_at=CASE WHEN part ? 'lost' AND r.market_order_id IS NOT NULL THEN at_ms+86400000 ELSE at_ms END
       WHERE id=j.id;
     deliveries:=deliveries||jsonb_build_array(jsonb_build_object(
       'v',1,'id',j.id,'workspaceId',s.workspace_id,'organizationId',s.organization_id));
   END LOOP;
 EXCEPTION WHEN SQLSTATE 'CF001' THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget',
     jobs.denied_reason(s,cents,CASE WHEN terms ? 'pricing' THEN 0 ELSE cents END,at_ms));
 END;
 UPDATE jobs.automation_run SET status='started',market_order_id=r.market_order_id,lost_order_id=r.lost_order_id,
   cost_cents=cents,summary=r.summary WHERE id=rid;
 RETURN jobs.automation_decision(s,rid,'admit_links')||jsonb_build_object('deliveries',deliveries);
END $$;

CREATE OR REPLACE FUNCTION jobs.automation_link_result(r jobs.automation_run) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE m jobs.market_order; o data.domain_observation; l data.domain_observation; cents integer:=0; finished bigint; why text;
BEGIN
 r.summary:=coalesce(r.summary,'{}');
 FOR m IN SELECT * FROM jobs.market_order WHERE id IN (r.market_order_id,r.lost_order_id)
   AND workspace_id=r.workspace_id AND organization_id=r.organization_id ORDER BY id=r.lost_order_id NULLS FIRST LOOP
   IF m.settled_at IS NULL THEN RETURN NULL; END IF;
   cents:=cents+billing.market_cost(m);
   finished:=greatest(finished,m.settled_at);
   IF m.id=r.lost_order_id AND (m.state<>'complete' OR jobs.link_cut(r) IS NOT TRUE) THEN CONTINUE; END IF;
   IF m.state<>'complete' THEN
     why:=coalesce(why,'order_'||m.state);
   ELSIF m.id=r.market_order_id THEN
     r.summary:=r.summary||jsonb_build_object('documentId',m.document_id);
   ELSE
     r.summary:=r.summary||jsonb_build_object('lostDocumentId',m.document_id);
   END IF;
 END LOOP;
 IF why IS NOT NULL OR r.summary->>'documentId' IS NULL THEN
   RETURN jsonb_build_object('status','failed','cost',cents,'at',finished,'reason',coalesce(why,'order_removed'),
     'summary',jsonb_build_object('priceCents',cents));
 END IF;
 o:=jobs.automation_link_list(r);
 IF o.partial IS NOT TRUE THEN
   r.summary:=r.summary-'lostDocumentId'-'lostMissing';
 ELSIF r.summary ? 'lostDocumentId' THEN
   l:=jobs.link_copy(r,'lostLinks',(r.summary->>'lostDocumentId')::uuid);
   IF l.id IS NULL THEN
     r.summary:=(r.summary-'lostDocumentId')||'{"lostMissing":true}'::jsonb;
   ELSE
     r.summary:=(r.summary-'lostMissing')||jsonb_build_object('lostPartial',l.partial);
   END IF;
 END IF;
 RETURN jsonb_build_object('status','completed','cost',cents,'at',finished,'summary',r.summary||jsonb_strip_nulls(
   jsonb_build_object('priceCents',cents,'rows',o.rows,'total',o.total,'complete',NOT o.partial)));
END $$;

CREATE OR REPLACE FUNCTION jobs.review_link_cost() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r jobs.automation_run; cents integer;
BEGIN
 SELECT * INTO r FROM jobs.automation_run WHERE NEW.id IN (market_order_id,lost_order_id)
   AND workspace_id=NEW.workspace_id AND organization_id=NEW.organization_id AND status IN ('failed','completed') FOR UPDATE;
 IF FOUND THEN
   SELECT sum(billing.market_cost(m)) INTO cents FROM jobs.market_order m
   WHERE m.id IN (r.market_order_id,r.lost_order_id) AND m.workspace_id=r.workspace_id AND m.organization_id=r.organization_id;
   UPDATE jobs.automation_run SET cost_cents=cents,summary=jsonb_set(summary,'{priceCents}',to_jsonb(cents))
   WHERE id=r.id AND cost_cents<>cents;
 END IF;
 RETURN NEW;
END $$;

-- A loss is discovered after the last sighting. Prefer the previous receipt.
CREATE FUNCTION jobs.reported_losses(r jobs.automation_run, n data.domain_observation,
 b data.domain_observation, prior jobs.automation_run) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE l data.domain_observation:=jobs.link_copy(r,'lostLinks',(r.summary->>'lostDocumentId')::uuid);
 p data.domain_observation; prev jobs.automation_run; baseline data.domain_observation;
BEGIN
 IF l.id IS NULL OR l.profile_id<>n.profile_id OR l.simulated IS DISTINCT FROM n.simulated
   OR abs(l.observed_day::date-n.observed_day::date)>1 THEN RETURN NULL; END IF;
 FOR prev IN SELECT x.* FROM jobs.automation_run x WHERE x.schedule_id=r.schedule_id AND x.status='completed'
   AND (x.workspace_id,x.organization_id)=(r.workspace_id,r.organization_id) AND x.slot_at<=prior.slot_at
   AND (x.summary ? 'lostDocumentId' OR x.summary->>'complete'='true')
   ORDER BY x.slot_at DESC LIMIT 31 LOOP
   -- A complete domain comparison already covers earlier losses.
   IF NOT (prev.summary ? 'lostDocumentId') THEN
     baseline:=jobs.automation_link_list(prev);
     IF baseline.id IS NOT NULL AND NOT baseline.partial AND baseline.rows>0
       AND baseline.profile_id=n.profile_id AND baseline.market_key=n.market_key
       AND baseline.simulated IS NOT DISTINCT FROM n.simulated AND baseline.observed_day<=b.observed_day THEN
       b:=baseline;
       EXIT;
     END IF;
     CONTINUE;
   END IF;
   p:=jobs.link_copy(prev,'lostLinks',(prev.summary->>'lostDocumentId')::uuid);
   EXIT WHEN p.id IS NOT NULL AND p.profile_id=l.profile_id AND p.market_key=l.market_key
     AND p.simulated IS NOT DISTINCT FROM l.simulated AND p.observed_day<=l.observed_day;
   p:=NULL;
 END LOOP;
 IF p.id IS NULL THEN
   IF b.partial OR b.rows=0 OR (b.row_limit>=l.row_limit) IS NOT TRUE
     OR b.observed_day>=l.observed_day THEN RETURN NULL; END IF;
 ELSIF (p.row_limit>=l.row_limit) IS NOT TRUE THEN RETURN NULL;
 END IF;
 RETURN (WITH previous AS (
   SELECT x->>'from' AS src,x->>'to' AS dst,x->>'anchor' AS anchor FROM data.document d
   CROSS JOIN LATERAL jsonb_array_elements(d.body->'links') x
   WHERE (d.workspace_id,d.id)=(p.workspace_id,p.document_id) AND d.kind='marketLinks'
 ), current_hosts AS (
   SELECT lower(x->>'domain') AS host FROM data.document d
   CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') x
   WHERE (d.workspace_id,d.id)=(n.workspace_id,n.document_id) AND d.kind='linkReport'
 ), changed AS (
   SELECT x AS v,data.rank_host(x->>'from') AS host FROM data.document d
   CROSS JOIN LATERAL jsonb_array_elements(d.body->'links') x
   WHERE d.id=l.document_id AND d.workspace_id=l.workspace_id AND d.kind='marketLinks'
     AND ((p.id IS NOT NULL AND NOT p.partial AND NOT l.partial)
       OR (x->>'lost'>coalesce(p.observed_day,b.observed_day) AND x->>'lost'<=l.observed_day))
     AND NOT EXISTS(SELECT FROM previous z WHERE z.src=x->>'from' AND z.dst=x->>'to'
       AND z.anchor IS NOT DISTINCT FROM x->>'anchor')
 )
 SELECT jsonb_build_object('at',coalesce(prev.slot_at,prior.slot_at),'partial',l.partial OR coalesce(p.partial,false),
   'lost',coalesce(jsonb_agg(jsonb_build_object(
     'domain',host,'rank',coalesce(v->'domainRank',v#>'{authority,value}'),
     'links',1,'nofollow',CASE WHEN v->'follow'='true' THEN 0 ELSE 1 END,'spam',v->'spam')),'[]'))
 FROM changed WHERE host IS NOT NULL AND NOT EXISTS(SELECT FROM current_hosts h WHERE h.host=changed.host));
END $$;

CREATE OR REPLACE FUNCTION jobs.automation_link_losses(r jobs.automation_run) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE n data.domain_observation:=jobs.automation_link_list(r); b data.domain_observation; e jobs.automation_run;
 last_cut jobs.automation_run; reported jsonb:='[]';
BEGIN
 IF n.id IS NULL OR (NOT n.partial AND n.rows=0) THEN RETURN NULL; END IF;
 FOR e IN SELECT * FROM jobs.automation_run x WHERE x.schedule_id=r.schedule_id AND x.status='completed'
   AND (x.workspace_id,x.organization_id)=(r.workspace_id,r.organization_id) AND x.slot_at<r.slot_at
   ORDER BY x.slot_at DESC LIMIT 31 LOOP
   b:=jobs.automation_link_list(e);
   IF b.id IS NOT NULL AND b.profile_id=n.profile_id AND b.market_key=n.market_key
     AND b.simulated IS NOT DISTINCT FROM n.simulated AND b.observed_day<=n.observed_day THEN
     IF n.partial THEN RETURN jobs.reported_losses(r,n,b,e); END IF;
     -- A full list may use a baseline older than several alerts.
     IF last_cut.id IS NOT NULL THEN
       reported:=reported||coalesce(jobs.reported_losses(last_cut,jobs.automation_link_list(last_cut),b,e)->'lost','[]');
       last_cut:=NULL;
     END IF;
     IF b.partial AND e.summary ? 'lostDocumentId' AND EXISTS(
       SELECT FROM app.automation_notification a WHERE a.schedule_id=r.schedule_id AND a.workspace_id=r.workspace_id
         AND a.organization_id=r.organization_id AND a.event='threshold_reached' AND a.detail->>'metric'='links_lost'
         AND a.detail->>'runId'=e.id::text) THEN last_cut:=e; END IF;
     EXIT WHEN NOT b.partial AND b.rows>0;
   END IF;
   IF n.partial THEN RETURN NULL; END IF;
   b:=NULL;
 END LOOP;
 IF b.id IS NULL THEN RETURN NULL; END IF;
 RETURN (WITH changes AS (
   SELECT lower(v->>'domain') AS host,v,d.workspace_id=b.workspace_id AND d.id=b.document_id AS old
   FROM data.document d CROSS JOIN LATERAL jsonb_array_elements(d.body#>'{report,rows}') v
   WHERE (d.workspace_id,d.id) IN ((b.workspace_id,b.document_id),(n.workspace_id,n.document_id))
     AND (b.workspace_id,b.document_id)<>(n.workspace_id,n.document_id)
 ), changed AS (
   SELECT host,bool_or(old) AS old,jsonb_agg(v)->0 AS v
   FROM changes GROUP BY host HAVING bool_and(old)=bool_or(old)
 ), facts AS (
   SELECT old,host,jsonb_build_object('domain',v->>'domain','rank',v->'rank','links',v->'links',
     'nofollow',v->'nofollow','spam',v->'spam') AS item FROM changed
 )
 SELECT jsonb_build_object('at',e.slot_at,'reported',reported,
   'lost',coalesce(jsonb_agg(item ORDER BY host) FILTER (WHERE old),'[]'),
   'gained',coalesce(jsonb_agg(item ORDER BY host) FILTER (WHERE NOT old),'[]')) FROM facts);
END $$;

CREATE FUNCTION jobs.link_room(s jobs.automation_schedule,r jobs.automation_run,j jobs.market_order) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE tz text:=coalesce(nullif(s.rhythm->>'timezone',''),'Europe/Berlin');
 local_month timestamp:=date_trunc('month',to_timestamp(r.slot_at/1000.0) AT TIME ZONE tz);
BEGIN
 RETURN s.state='active' AND r.cost_cents BETWEEN j.price AND s.cap_per_run_cents
   AND (r.market_order_id=j.id OR (r.lost_order_id=j.id AND s.scope->'lostLinks'='true'
     AND j.plan->'lost'='true' AND jobs.link_cut(r)))
   AND jobs.automation_month_spent(s,floor(extract(epoch FROM (local_month AT TIME ZONE tz))*1000)::bigint,
     floor(extract(epoch FROM ((local_month+interval '1 month') AT TIME ZONE tz))*1000)::bigint)<=s.cap_per_month_cents
   AND coalesce(jobs.automation_total_room(s),0)>=0
   AND NOT EXISTS(SELECT FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) b
     WHERE b.unit='cents' AND b.maximum<r.cost_cents);
END $$;

REVOKE ALL ON FUNCTION jobs.link_copy(jobs.automation_run,text,uuid),jobs.link_cut(jobs.automation_run),
 jobs.link_waiting(jobs.market_order),jobs.release_link_order(),jobs.reported_losses(jobs.automation_run,data.domain_observation,data.domain_observation,jobs.automation_run),
 jobs.link_room(jobs.automation_schedule,jobs.automation_run,jobs.market_order) FROM PUBLIC,cf_app,cf_worker,cf_auth;

DO $change$
DECLARE r record; definition text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
   ('jobs.reject_automation_run(jobs.automation_schedule,uuid,bigint,text,text)',
     $a$IF why IN ('creator_permission','agent_access') OR$a$,
     $b$IF why IN ('creator_permission','agent_access') OR (s.tool_kind='links' AND why='total_cap_exceeded') OR$b$),
   ('jobs.supplier_wake(bigint)',
     $a$SELECT id FROM jobs.market_order
   WHERE settled_at IS NULL$a$,
     $b$SELECT id FROM jobs.market_order pending
   WHERE settled_at IS NULL AND NOT jobs.link_waiting(pending)$b$),
   ('jobs.market_claim(uuid,text)','lookup:=j.sent_at IS NOT NULL;',
     $b$IF j.sent_at IS NULL AND j.session_hash='schedule' AND j.plan->'lost'='true' AND jobs.link_waiting(j)
     THEN RETURN NULL; END IF;
 lookup:=j.sent_at IS NOT NULL;$b$),
   ('jobs.purchase_entries(uuid,uuid,boolean)','JOIN jobs.market_order j ON j.workspace_id=s.id',
     $b$JOIN jobs.market_order j ON j.workspace_id=s.id
   AND NOT (j.session_hash='schedule' AND j.state='cancelled' AND j.cancelled_by='schedule:unused'
     AND j.sent_at IS NULL AND j.plan->'lost'='true')$b$),
   ('jobs.reusable_market(uuid,jsonb)','ORDER BY o.observed_day DESC,(o.workspace_id=w) DESC',
     $b$ORDER BY o.observed_day DESC,
     (terms ? 'scheduledLinks' AND CASE WHEN k.module='lostLinks' THEN coalesce(o.row_limit>=k.wanted,false)
       ELSE NOT o.partial OR greatest(o.rows,o.row_limit)>=k.wanted END) DESC,
     (o.workspace_id=w) DESC$b$),
   ('jobs.automation_scope_fits(uuid,text,jsonb,jsonb)','SELECT coalesce(after=before OR CASE kind',
    $b$SELECT coalesce(after=before OR CASE kind
   WHEN 'links' THEN after->'lostLinks' IS DISTINCT FROM 'true'::jsonb AND after-'lostLinks'=before-'lostLinks'$b$),
   ('jobs.take_schedule_offer(uuid,uuid)',$a$RETURN jsonb_build_object('terms',o.terms,$a$,
    $b$PERFORM set_config('cf.link_offer',o.id::text,true);
 RETURN jsonb_build_object('terms',o.terms,$b$),
   ('jobs.guard_automation_schedule()',$a$IF jobs.automation_paid(NEW.tool_kind) AND NEW.state='active'$a$,
    $b$IF NEW.tool_kind='links' AND NEW.scope->'lostLinks'='true'
   AND (TG_OP='INSERT' OR OLD.scope->'lostLinks' IS DISTINCT FROM 'true'::jsonb)
   AND NOT EXISTS(SELECT FROM jobs.schedule_offer o WHERE o.id=app.config('link_offer')::uuid
     AND o.workspace_id=NEW.workspace_id AND o.organization_id=NEW.organization_id AND o.actor=app.config('actor')
     AND o.schedule_id IS NULL AND o.expires_at>floor(extract(epoch FROM clock_timestamp())*1000)
     AND o.terms#>'{input,rhythm}'=NEW.rhythm AND o.terms#>'{input,scope}'=NEW.scope AND (o.terms->>'estimate')::int=NEW.estimated_run_cents
     AND (o.terms#>>'{input,capPerRunCents}')::int=NEW.cap_per_run_cents
     AND (o.terms#>>'{input,capPerMonthCents}')::int=NEW.cap_per_month_cents
     AND (o.terms#>>'{input,capTotalCents}')::int=NEW.cap_total_cents
     AND (CASE WHEN TG_OP='INSERT' THEN o.terms->>'kind'='create'
       ELSE o.terms->>'kind'='update' AND (o.terms->>'id')::uuid=NEW.id END))
 THEN RAISE insufficient_privilege; END IF;
 IF jobs.automation_paid(NEW.tool_kind) AND NEW.state='active'$b$),
   ('jobs.link_schedule_allows(jobs.market_order)','r.market_order_id=j.id','j.id IN (r.market_order_id,r.lost_order_id)'),
   ('jobs.link_schedule_allows(jobs.market_order)','j.price<=s.cap_per_run_cents','jobs.link_room(s,r,j)'),
   ('jobs.automation_alert_facts(uuid)','m.id=r.market_order_id','m.id IN (r.market_order_id,r.lost_order_id)'),
   ('jobs.purchase_entries(uuid,uuid,boolean)','dated.market_order_id=j.id','j.id IN (dated.market_order_id,dated.lost_order_id)'),
   ('jobs.automation_job_backref(uuid,uuid)','CASE WHEN r.market_order_id IS NULL AND',
     'CASE WHEN r.lost_order_id IS NOT NULL THEN ''market'' WHEN r.market_order_id IS NULL AND'),
   ('jobs.automation_job_backref(uuid,uuid)','WHERE (jid IN (r.report_delivery,r.market_order_id)',
     'WHERE (jid IN (r.report_delivery,r.market_order_id,r.lost_order_id)'),
   ('jobs.automation_job_backref(uuid,uuid)','OR jid IN (r.report_delivery,r.market_order_id)',
     'OR jid IN (r.report_delivery,r.market_order_id,r.lost_order_id)'),
   ('jobs.automation_job_links(uuid,uuid[])','AND r.market_order_id=ANY(jids)',
     $b$AND r.market_order_id=ANY(jids)
      UNION ALL
      SELECT jsonb_build_object('jobId',r.lost_order_id,'scheduleId',s.id,'scheduleName',s.name,'toolKind',s.tool_kind)
      FROM jobs.automation_run r JOIN jobs.automation_schedule s ON s.id=r.schedule_id
      WHERE r.workspace_id=w AND r.organization_id=app.config('org')::uuid AND r.lost_order_id=ANY(jids)$b$)
 ) changes(signature,prior,replacement) LOOP
   definition:=pg_get_functiondef(r.signature::regprocedure);
   IF cardinality(string_to_array(definition,r.prior))<>2 THEN
     RAISE EXCEPTION 'Unexpected link alert marker in %: %',r.signature,left(r.prior,60);
   END IF;
   EXECUTE replace(definition,r.prior,r.replacement);
 END LOOP;
END $change$;
