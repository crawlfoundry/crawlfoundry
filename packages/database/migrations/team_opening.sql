-- What connections read about the organization (right team:read): spending, limits, activity and
-- people of their own websites. The balance, the limits and the invoices of the whole organization
-- only when the connection may buy. The person behind it never reaches further than in the app:
-- money needs the billing, activity needs an administrator.
INSERT INTO app.grant_opening(area,need,feature) VALUES('team','read','');

CREATE FUNCTION app.team_reader(team uuid) RETURNS TABLE(actor text,admin boolean,billing boolean,buys boolean)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.actor,m.role IN ('owner','admin'),m.role IN ('owner','admin') OR (m.role='member' AND m.billing),
   EXISTS(SELECT FROM app.grant_right r WHERE 'grant:'||r.grant_id=i.binding AND r.need='buy')
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'area'='team' AND app.grant_opens_team(team,'')
   AND m.organization_id=team AND m.active AND m.level<>'customer' AND EXISTS(SELECT FROM app.installation WHERE enabled)
$$;

CREATE OR REPLACE FUNCTION billing.spending_caller(team uuid) RETURNS TABLE(actor text,admin boolean,scope text)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.actor,m.role IN ('owner','admin'),m.scope
 FROM app.identity() i JOIN app.membership m ON m.user_id=i.actor
 WHERE session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND i.granted_site IS NULL AND i.granted_org IS NULL
   AND m.organization_id=team AND m.active AND m.level<>'customer'
   AND (m.role IN ('owner','admin') OR (m.role='member' AND m.billing))
   AND EXISTS(SELECT FROM app.installation WHERE enabled)
 UNION ALL SELECT r.actor,false,'connection' FROM app.team_reader(team) r WHERE r.billing
$$;
CREATE OR REPLACE FUNCTION app.activity_admin(team uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND (app.config('credential')::jsonb->>'kind'='session'
     AND coalesce(app.org_info(team)->>'role','') IN ('owner','admin')
   OR EXISTS(SELECT FROM app.team_reader(team) r WHERE r.admin))
$$;

-- Which connection writes right now. As the default of a column it says so for every writer.
CREATE FUNCTION app.caller_grant() RETURNS uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT substr(i.binding,7)::uuid FROM app.identity() i WHERE i.binding LIKE 'grant:%' $$;
ALTER TABLE app.organization_event ADD COLUMN grant_id uuid;
ALTER TABLE app.organization_event ALTER COLUMN grant_id SET DEFAULT app.caller_grant();
ALTER TABLE data.discovery_task ADD COLUMN grant_id uuid;
ALTER TABLE data.discovery_task ALTER COLUMN grant_id SET DEFAULT app.caller_grant();
-- A task made or decided through a connection names it, as jobs.task_holder does.
CREATE FUNCTION data.task_connection() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE holder text:='proposer:'||app.caller_grant();
BEGIN
 IF holder IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN NEW.creator:=CASE WHEN NEW.creator=app.config('actor') THEN holder ELSE NEW.creator END;
 ELSIF NEW.decided_by=app.config('actor') THEN NEW.decided_by:=holder; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER task_connection BEFORE INSERT OR UPDATE OF decided_by ON data.work_package
 FOR EACH ROW EXECUTE FUNCTION data.task_connection();

-- A connection is stored with its ID as the client. People know it by the name they gave it.
CREATE FUNCTION app.grant_name(used text) RETURNS text
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT g.label FROM app.access_grant g
   JOIN app.membership m ON m.organization_id=g.organization_id AND m.active AND m.user_id=(SELECT i.actor FROM app.identity() i)
   WHERE g.id=CASE WHEN used ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN used::uuid END),used) $$;

-- Whose purchase an order was. once: a single one, not the run of a schedule.
CREATE FUNCTION app.order_buyer(order_key uuid) RETURNS TABLE(buyer uuid,kind text,client text,once boolean)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT g.id,g.kind,g.client,o.plan IS NULL FROM jobs.agent_order x JOIN jobs.agent_offer o ON o.id=x.offer_id
 JOIN app.access_grant g ON g.id=o.grant_id WHERE x.order_id=order_key
   AND (x.source=ANY(ARRAY['keyword','market','local_volume','discovery','visibility','area','brief']) OR x.source='schedule' AND o.plan IS NULL) LIMIT 1 $$;

-- What Connect charged for an order. It knows a batch of questions by its parts. Null while one runs.
CREATE FUNCTION billing.connect_charge(order_key uuid) RETURNS TABLE(bought boolean,cents bigint)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)>0,CASE WHEN bool_and(c.state<>'open') THEN sum(c.charged) END::bigint
 FROM (SELECT order_key AS id UNION ALL SELECT v.order_id FROM billing.connect_visibility v WHERE v.batch_id=order_key
   UNION ALL SELECT data.exploration_reference(order_key,p) FROM unnest(ARRAY['google_ai_overview','google_ai_mode','openrouter','anthropic','perplexity']) p) k
 JOIN billing.connect_order c ON c.id=k.id $$;
-- Whether terms that a person confirmed were those of Connect, whatever supplies the data today.
-- The first names the grant of a schedule for local rankings, the second a series of domain data,
-- whose grant is derived for its website (workspaceSupplier).
CREATE FUNCTION billing.connect_grant_used(used uuid) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_grant g WHERE g.side='local' AND g.id=used) $$;
CREATE FUNCTION billing.connect_series(c jobs.market_series) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_grant g CROSS JOIN LATERAL (SELECT encode(sha256(convert_to('["crawl-foundry/provider-grant/v1","'||
     concat_ws('","',g.id,c.organization_id,c.workspace_id,c.customer_id)||'"]','UTF8')),'hex') AS hash) h
   WHERE g.side='local' AND c.plan->>'grantId'=concat_ws('-',substr(hash,1,8),substr(hash,9,4),'8'||substr(hash,14,3),'a'||substr(hash,18,3),substr(hash,21,12))) $$;
-- What the balance at Crawl Foundry paid for a client, once for each job. Several suppliers of one
-- run with questions are one job, like its charge from a balance here.
CREATE FUNCTION billing.connect_usage(team uuid,from_ms bigint,until_ms bigint)
 RETURNS TABLE(customer uuid,at bigint,service text,price_version integer,cents bigint)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH paid AS (SELECT c.id,c.source,c.settled_at,c.charged,v.price_version,l.price_version AS latest,coalesce(v.batch_id,x.id,c.id) AS job
   FROM billing.connect_order c LEFT JOIN billing.connect_visibility v ON v.order_id=c.id LEFT JOIN billing.connect_local l ON l.grant_id=c.grant_id
   LEFT JOIN LATERAL (SELECT e.id FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.providers) p
     WHERE c.source='visibility' AND v.batch_id IS NULL AND e.organization_id=team AND data.exploration_reference(e.id,p->>'provider')=c.id LIMIT 1) x ON true
   WHERE c.organization_id=team AND c.charged>0 AND c.settled_at>=from_ms AND c.settled_at<until_ms)
 SELECT j.customer_id,p.settled_at,j.plan#>>'{quote,kind}',j.price_version,p.charged::bigint
 FROM paid p JOIN jobs.keyword_order j ON p.source='keyword' AND j.id=p.id
 UNION ALL
 SELECT coalesce(j.customer,w.customer_id),min(p.settled_at),p.source,
   max(coalesce(p.price_version,m.price_version,s.price_version,(d.plan->>'priceVersion')::integer,nullif(p.latest,0),1)),sum(p.charged)::bigint
 FROM paid p CROSS JOIN LATERAL (SELECT * FROM billing.booking_job(team,p.source,p.job) LIMIT 1) j
 LEFT JOIN app.workspace w ON w.id=j.site AND w.organization_id=team
 LEFT JOIN jobs.market_order m ON p.source='market' AND m.id=p.job LEFT JOIN data.discovery_task d ON p.source='discovery' AND d.id=p.job
 LEFT JOIN jobs.area_run r ON p.source='area' AND r.id=p.job LEFT JOIN jobs.area_schedule s ON s.id=r.schedule_id
 GROUP BY p.job,1,p.source,p.settled_at/86400000 $$;
-- What a supplier charges concerns nobody but the operator who bought with their own account.
-- Every price from a balance, in Cloud and through Connect is ours alone. Of the programs only
-- one that may buy sees it.
CREATE FUNCTION billing.supplier_shown(order_key uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.service_mode()='selfhost' AND NOT (SELECT c.bought FROM billing.connect_charge(order_key) c)
   AND NOT EXISTS(SELECT FROM jobs.agent_order x JOIN jobs.agent_offer o ON o.id=x.offer_id
     WHERE x.order_id=order_key AND o.payer<>'supplier')
   AND (session_user<>'cf_app' OR EXISTS(SELECT FROM app.identity() i WHERE app.channel()='app'
     OR EXISTS(SELECT FROM app.grant_right r WHERE 'grant:'||r.grant_id=i.binding AND r.need='buy'))) $$;

-- Capabilities that leave no entry of their own in the activity: they change nothing, or what
-- they made is listed anyway as an event of the organization, a task or a job.
CREATE FUNCTION app.activity_listed() RETURNS text[]
 LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$ SELECT ARRAY[
 'items.trash','items.trash_summary','search_console.connect_link','sites.mark_read','visitors.connect_link',
 'reports.end_release','sites.create','sites.update_customer',
 'actions.create','backlinks.lost_link_tasks','competitors.link_gap_tasks','content.care_tasks','content.link_tasks',
 'audit.import','audit.recheck','audit.start'] $$;
-- What connections changed, from the record of their calls (90 days), and the schedules with
-- costs that were confirmed for them. The state names the capability.
CREATE FUNCTION app.activity_programs(team uuid,requested uuid,from_ms bigint)
 RETURNS TABLE(part text,tag text,id uuid,site uuid,domain text,at bigint,who text,planned boolean,link text,client text,state text,target text)
 LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH sites AS MATERIALIZED (SELECT * FROM app.activity_sites(team,requested)),
 made AS (
   SELECT c.id,c.grant_id,c.workspace_id,c.at,c.capability FROM app.access_grant g JOIN app.grant_call c ON c.grant_id=g.id
   WHERE g.organization_id=team AND c.at>=from_ms AND c.outcome='ok' AND c.need IN ('write','delete','run')
     AND c.capability<>ALL(app.activity_listed())
   UNION ALL
   SELECT o.id,o.grant_id,o.workspace_id,o.accepted_at,'automation.schedules.confirm' FROM sites s
   JOIN jobs.agent_offer o ON o.workspace_id=s.site AND o.state='accepted' AND o.plan IS NOT NULL AND o.accepted_at>=from_ms
 )
 SELECT 'changes','program',m.id,s.site,s.domain,m.at,g.user_id,false,g.kind,g.client,m.capability,g.label
 FROM made m JOIN app.access_grant g ON g.id=m.grant_id AND g.organization_id=team LEFT JOIN sites s ON s.site=m.workspace_id
 WHERE CASE WHEN m.workspace_id IS NULL THEN requested IS NULL ELSE m.at>=s.since END $$;

DO $$ DECLARE patch jsonb; part jsonb; source text; target regprocedure; BEGIN
 FOR patch IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
  -- Rows without one of its websites do not exist for a connection.
  jsonb_build_array('billing.spending_between(uuid,text,bigint,date)',jsonb_build_array('AND (c.admin OR c.scope<>''none'')
',$q$AND (c.admin OR c.scope<>'none')
     AND (c.scope<>'connection' OR p.site IN (SELECT s.site FROM app.sites(NULL) s))
$q$),jsonb_build_array(' WHERE d.day>=s.first_day',
$q$ LEFT JOIN LATERAL app.order_buyer(d.id) b ON d.link IS NULL
 LEFT JOIN LATERAL (SELECT billing.supplier_shown(d.id) AS supplier,(SELECT c.cents FROM billing.connect_charge(d.id) c) AS connect) q ON d.direct
 WHERE d.day>=s.first_day AND (v.site IS NOT NULL OR app.channel()='app')$q$),
   jsonb_build_array('THEN d.cents END,d.held,d.direct,','THEN d.cents ELSE q.connect END,d.held,d.direct AND q.supplier,'),
   jsonb_build_array($q$CASE WHEN d.ended IS NOT NULL AND d.result<>'unclear' THEN d.usd END$q$,
     $q$CASE WHEN q.supplier AND d.ended IS NOT NULL AND d.result<>'unclear' THEN d.usd END$q$),
   jsonb_build_array('AND d.usd IS NOT NULL THEN d.lost END','AND d.usd IS NOT NULL AND q.supplier THEN d.lost END'),
   jsonb_build_array($q$d.result<>'unclear' THEN d.open_usd END$q$,$q$d.result<>'unclear' AND q.supplier THEN d.open_usd END$q$),
   jsonb_build_array('d.planned,d.link,d.client,','d.planned AND b.once IS NOT TRUE,coalesce(d.link,b.kind),coalesce(d.client,b.client),')),
  jsonb_build_array('app.activity_rows(uuid,jsonb,date,date)',jsonb_build_array(' WHERE d.day BETWEEN first_day AND last_day AND (',
$q$ WHERE d.day BETWEEN first_day AND last_day AND (d.site IS NOT NULL OR app.channel()='app') AND ($q$)),
  -- A task that a connection opened belongs to the connection and the person behind it, as an order does.
  -- The same holds for whatever else it did or bought.
  jsonb_build_array('app.trigger_card(text,boolean,text,text)',jsonb_build_array($q$'client',client,$q$,$q$'client',app.grant_name(client),$q$)),
  jsonb_build_array('app.activity_first(uuid)',jsonb_build_array(
$q$   SELECT min(r.at) FROM app.activity_research(team,NULL,0) r$q$,
$q$   SELECT min(r.at) FROM app.activity_research(team,NULL,0) r
   UNION ALL
   SELECT min(p.at) FROM app.activity_programs(team,NULL,0) p$q$)),
  jsonb_build_array('app.activity_research(uuid,uuid,bigint)',jsonb_build_array(
$q$d.accepted_at,d.actor,false,NULL::text,NULL::text,d.state,NULL::text
 FROM sites s JOIN data.discovery_task d ON d.workspace_id=s.site AND d.customer_id=s.customer AND d.organization_id=team
   AND d.accepted_at>=from_ms$q$,
$q$d.accepted_at,d.actor,false,g.kind,g.client,d.state,NULL::text
 FROM sites s JOIN data.discovery_task d ON d.workspace_id=s.site AND d.customer_id=s.customer AND d.organization_id=team
   AND d.accepted_at>=from_ms LEFT JOIN app.access_grant g ON g.id=d.grant_id AND g.organization_id=team$q$)),
  jsonb_build_array('app.activity_days(uuid,jsonb)',jsonb_build_array($q$'target',e.target,$q$,
$q$'target',CASE WHEN s.tag='program' THEN s.state ELSE e.target END,$q$),jsonb_build_array(
$q$FROM shown s JOIN app.organization_event e ON e.id=s.id WHERE s.part='changes'$q$,
$q$FROM shown s LEFT JOIN app.organization_event e ON e.id=s.id WHERE s.part='changes'$q$)),
  jsonb_build_array('app.activity_entries(uuid,uuid,bigint)',jsonb_build_array(
$q$e.at,e.actor,false,NULL::text,NULL::text,NULL::text,e.target
 FROM app.organization_event e LEFT JOIN LATERAL$q$,
$q$e.at,e.actor,false,g.kind,g.client,NULL::text,e.target
 FROM app.organization_event e LEFT JOIN app.access_grant g ON g.id=e.grant_id AND g.organization_id=team LEFT JOIN LATERAL$q$),
   jsonb_build_array(
$q$b.created_at,b.actor,false,NULL,NULL,
   jobs.company_brief_state(b),NULL
 FROM sites s JOIN jobs.company_brief b ON b.workspace_id=s.site AND b.organization_id=team AND b.created_at>=from_ms$q$,
$q$b.created_at,b.actor,false,g.kind,g.client,
   jobs.company_brief_state(b),NULL
 FROM sites s JOIN jobs.company_brief b ON b.workspace_id=s.site AND b.organization_id=team AND b.created_at>=from_ms
 LEFT JOIN LATERAL app.order_buyer(b.id) g ON true$q$),
   jsonb_build_array(
$q$ SELECT k.* FROM app.activity_checks(team,requested,from_ms) k
 UNION ALL
 SELECT l.* FROM app.activity_local_volume(team,requested,from_ms) l
 UNION ALL
 SELECT r.* FROM app.activity_research(team,requested,from_ms) r$q$,
$q$ SELECT p.* FROM app.activity_programs(team,requested,from_ms) p
 UNION ALL
 SELECT j.part,j.tag,j.id,j.site,j.domain,j.at,j.who,j.planned AND b.once IS NOT TRUE,coalesce(j.link,b.kind),coalesce(j.client,b.client),j.state,j.target
 FROM (SELECT * FROM app.activity_checks(team,requested,from_ms) UNION ALL SELECT * FROM app.activity_local_volume(team,requested,from_ms)
   UNION ALL SELECT * FROM app.activity_research(team,requested,from_ms)) j
 -- Their orders name no connection, the purchase of a program does.
 LEFT JOIN LATERAL app.order_buyer(j.id) b ON true$q$),
   jsonb_build_array(
$q$SELECT 'tasks',t.event,t.id,t.site,t.domain,t.at,t.who,false,NULL,NULL,NULL,NULL FROM app.activity_tasks(team,requested,from_ms) t$q$,
$q$SELECT 'tasks',t.event,t.id,t.site,t.domain,t.at,CASE WHEN t.who LIKE 'proposer:%' THEN g.user_id ELSE t.who END,false,g.kind,g.client,NULL,NULL
 FROM app.activity_tasks(team,requested,from_ms) t LEFT JOIN app.access_grant g ON t.who='proposer:'||g.id AND g.organization_id=team$q$)),
  -- Files with the lists of the organization.
  jsonb_build_array('app.export_open(uuid,uuid,text,text,text)',jsonb_build_array('app.org_info(team) IS NOT NULL',
   '(app.org_info(team) IS NOT NULL OR EXISTS(SELECT FROM app.team_reader(team)))')),
  jsonb_build_array('app.export_find(uuid,uuid,uuid)',jsonb_build_array('app.org_info(team) IS NOT NULL',
   '(app.org_info(team) IS NOT NULL OR EXISTS(SELECT FROM app.team_reader(team)))')),
  -- Stored amounts follow billing.supplier_shown. An order through Connect names what the balance
  -- paid, like every other order from a balance.
  jsonb_build_array('jobs.keyword_external_charges(jobs.keyword_order)',jsonb_build_array(' SELECT jsonb_build_object(',
$q$ SELECT CASE WHEN c.bought THEN jsonb_build_object('channel','connect','externalUsd',NULL,'actualUsd',NULL,
   'maximumCents',j.exposure,'chargedCents',c.cents) ELSE jsonb_build_object($q$),
   jsonb_build_array($q$     ELSE '{}'::jsonb END$q$,
$q$     ELSE '{}'::jsonb END
   || CASE WHEN billing.supplier_shown(j.id) THEN '{}'::jsonb ELSE '{"externalUsd":null,"actualUsd":null}' END END$q$),
   jsonb_build_array(') dispatch',') dispatch,billing.connect_charge(j.id) c')),
  jsonb_build_array('jobs.market_charges(jobs.market_order)',jsonb_build_array($q$'chargedCents',amount)$q$,
$q$'chargedCents',CASE WHEN c.bought THEN c.cents ELSE amount END)$q$),
   jsonb_build_array($q$AND NOT j.plan ? 'wallet'
      THEN jsonb_build_object($q$,$q$AND NOT j.plan ? 'wallet' AND NOT c.bought
      THEN CASE WHEN billing.supplier_shown(j.id) THEN jsonb_build_object($q$),
   jsonb_build_array($q$ELSE j.receipt->>'externalUsd' END,
        'budget'$q$,$q$ELSE j.receipt->>'externalUsd' END) ELSE '{}'::jsonb END||jsonb_build_object(
        'budget'$q$),
   jsonb_build_array(') invoice',') invoice,billing.connect_charge(j.id) c')),
  jsonb_build_array('jobs.area_schedule_summary(jobs.area_schedule,bigint)',jsonb_build_array(
$q$'quotedExternalUsd',c.quoted_external_usd,'quotedTotalExternalUsd',c.quoted_total_external_usd,$q$,
$q$'quotedExternalUsd',CASE WHEN NOT billing.connect_grant_used(c.provider_grant) THEN c.quoted_external_usd END,
   'quotedTotalExternalUsd',CASE WHEN NOT billing.connect_grant_used(c.provider_grant) THEN c.quoted_total_external_usd END,$q$)),
  jsonb_build_array('jobs.series_summary(jobs.market_series,text)',jsonb_build_array($q$   || jobs.series_ceiling(c)
   || CASE WHEN c.plan ? 'pricing' AND NOT c.plan ? 'wallet' THEN$q$,
$q$   || jobs.series_ceiling(c)
   || CASE WHEN billing.connect_series(c) THEN '{"totalExternalUsd":null}'::jsonb
     WHEN c.plan ? 'pricing' AND NOT c.plan ? 'wallet' THEN$q$)),
  jsonb_build_array('jobs.change_market_series(uuid,jsonb,text)',jsonb_build_array($q$||jobs.series_ceiling(c)) THEN$q$,
$q$||jobs.series_ceiling(c)||CASE WHEN billing.connect_series(c) AND cmd->'totalExternalUsd'='null'::jsonb
           THEN '{"totalExternalUsd":null}'::jsonb ELSE '{}'::jsonb END) THEN$q$)),
  -- The bill of a supplier names what an own account bought. What Connect sold was paid in euros.
  jsonb_build_array('billing.invoices_before_checks(uuid,bigint,bigint)',jsonb_build_array($q$j.plan ? 'pricing' AND NOT billing.market_wallet(j.plan)$q$,
$q$j.plan ? 'pricing' AND NOT billing.market_wallet(j.plan)
   AND NOT EXISTS(SELECT FROM billing.connect_order c WHERE c.id=j.id)$q$),
   jsonb_build_array($q$   AND j.plan#>>'{quote,channel}'='selfhost'$q$,$q$   AND j.plan#>>'{quote,channel}'='selfhost'
   AND NOT EXISTS(SELECT FROM billing.connect_order c WHERE c.id=j.id)$q$)),
  jsonb_build_array('billing.monthly_usage(uuid,uuid,text)',jsonb_build_array($q$   SELECT i.at,i.price_version,i.service,$q$,
$q$   SELECT u.at,u.price_version,u.service,'platform',u.cents*0.01 FROM billing.connect_usage(team,from_ms,until_ms) u WHERE u.customer=client
   UNION ALL
   SELECT i.at,i.price_version,i.service,$q$)),
  jsonb_build_array('jobs.ranking_gaps(uuid,bigint)',jsonb_build_array($q$<>'selfhost' THEN (j).charged END,$q$,
$q$<>'selfhost' THEN (j).charged ELSE (SELECT c.cents::integer FROM billing.connect_charge((j).id) c) END,$q$),
   jsonb_build_array($q$CASE WHEN (j).plan#>>'{quote,channel}'='selfhost'
$q$,$q$CASE WHEN (j).plan#>>'{quote,channel}'='selfhost' AND billing.supplier_shown((j).id)
$q$)),
  jsonb_build_array('data.visibility_status(uuid,uuid,jsonb)',jsonb_build_array($q$'chargedCents',r.charged_cents,
         'actualUsd',r.actual_usd,$q$,$q$'chargedCents',CASE WHEN paid.bought THEN paid.cents ELSE r.charged_cents END,
         'actualUsd',CASE WHEN billing.supplier_shown(coalesce(r.plan,r.id)) THEN r.actual_usd END,$q$),
   jsonb_build_array($q$AND a.id=r.id AND a.kind='answer'$q$,$q$AND a.id=r.id AND a.kind='answer'
       LEFT JOIN LATERAL billing.connect_charge(r.id) paid ON true$q$)),
  jsonb_build_array('billing.invoice_page(uuid,integer)',jsonb_build_array(' PERFORM billing.invoice_reader(team);',
$q$ IF NOT EXISTS(SELECT FROM app.team_reader(team) r WHERE r.billing AND r.buys) THEN PERFORM billing.invoice_reader(team); END IF;$q$))
 )) LOOP
  target:=(patch->>0)::regprocedure;
  source:=pg_get_functiondef(target);
  FOR part IN SELECT value FROM jsonb_array_elements(patch-0) LOOP
   IF cardinality(string_to_array(source,part->>0))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',target,part->>0; END IF;
   source:=replace(source,part->>0,part->>1);
  END LOOP;
  EXECUTE source;
 END LOOP;
END $$;

-- The prepaid balance. Null: not for this connection. Empty: this organization has none.
CREATE FUNCTION billing.team_balance(team uuid) RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN w.price>0 OR w.balance>0 OR w.reserved>0 THEN jsonb_build_object('reservedCents',w.reserved,
   'availableCents',billing.reconciliation(team,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)->'availableCents')
   ELSE '{}'::jsonb END
 FROM app.team_reader(team) r JOIN billing.wallet w ON w.organization_id=team WHERE r.billing AND r.buys
$$;
-- used includes what is reserved for work in progress.
CREATE FUNCTION billing.team_limits(team uuid) RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('domain',v.domain,'unit',b.unit,'period',b.period,'maximum',b.maximum,
   'used',billing.used(b,floor(extract(epoch FROM statement_timestamp())*1000)::bigint)) ORDER BY v.domain NULLS FIRST,b.period,b.unit),'[]'::jsonb)
 FROM app.team_reader(team) r JOIN billing.budget b ON true
 LEFT JOIN app.sites(NULL) v ON b.kind='workspace' AND b.subject=v.site::text AND v.org=team
 WHERE r.billing AND b.maximum<2147483647 AND (v.site IS NOT NULL OR (r.buys AND b.kind='organization' AND b.subject=team::text))
$$;

-- Every entry of a period on its own, the newest first. A page continues after its last entry.
CREATE FUNCTION app.activity_list(team uuid,request jsonb) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE first_day date; today date; most integer:=(request->>'limit')::integer; before_ms bigint:=(request#>>'{after,at}')::bigint;
BEGIN
 IF app.activity_admin(team) IS NOT TRUE OR app.activity_accepted(request) IS NOT TRUE OR (most BETWEEN 1 AND 500) IS NOT TRUE
 THEN RETURN NULL; END IF;
 SELECT s.first_day,s.last_day INTO first_day,today FROM app.activity_span(request) s;
 RETURN (WITH chosen AS MATERIALIZED (
   -- A change by a connection is named after its capability.
   SELECT e.*,CASE WHEN e.tag='program' THEN e.state ELSE e.tag END AS event FROM app.activity_rows(team,request,first_day,today) e
   WHERE (request->>'by' IS NULL OR app.trigger_card(e.who,e.planned,e.link,e.client)->>'by'=request->>'by')
     AND (request->>'group' IS NULL OR e.part=request->>'group')
 ), listed AS (
   SELECT * FROM chosen c WHERE before_ms IS NULL OR (c.at,c.id::text||c.event)<(before_ms,request#>>'{after,key}')
   ORDER BY c.at DESC,c.id::text||c.event DESC LIMIT most+1
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM chosen),'rows',coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',l.id,'at',l.at,'group',l.part,'event',l.event,'workspaceId',l.site,'status',CASE WHEN l.part<>'changes' THEN l.state END,
   'number',(SELECT p.number FROM data.work_package p WHERE l.part='tasks' AND p.workspace_id=l.site AND p.id=l.id),
   'trigger',app.trigger_card(l.who,l.planned,l.link,l.client)) ORDER BY l.at DESC,l.id::text||l.event DESC) FROM listed l),'[]'::jsonb)));
END $$;

-- Who may work on the websites of a connection. The ID names the membership, as for the tasks.
CREATE FUNCTION app.team_people(team uuid) RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.incarnation,'name',p.name,'role',p.role,'level',p.level,'sites',p.sites)
   ORDER BY p.name,p.incarnation),'[]'::jsonb)
 FROM (SELECT m.incarnation,u.name,m.role,m.level,jsonb_agg(a.site ORDER BY a.domain,a.site) AS sites
   FROM app.membership m JOIN auth."user" u ON u.id=m.user_id CROSS JOIN LATERAL app.authority(m.user_id) a
   JOIN app.sites(NULL) s ON s.site=a.site
   WHERE m.organization_id=team AND m.active AND a.org=team AND EXISTS(SELECT FROM app.team_reader(team))
   GROUP BY m.incarnation,u.name,m.role,m.level) p
$$;

REVOKE ALL ON FUNCTION billing.connect_charge(uuid),billing.connect_grant_used(uuid),billing.connect_series(jobs.market_series),
 billing.connect_usage(uuid,bigint,bigint),billing.supplier_shown(uuid),app.caller_grant(),app.grant_name(text),app.order_buyer(uuid),app.activity_listed(),app.activity_programs(uuid,uuid,bigint),
 data.task_connection() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.supplier_shown(uuid),app.caller_grant(),app.grant_name(text) TO cf_app;
REVOKE ALL ON FUNCTION app.team_reader(uuid),billing.team_balance(uuid),billing.team_limits(uuid),app.activity_list(uuid,jsonb),
 app.team_people(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.team_balance(uuid),billing.team_limits(uuid),app.activity_list(uuid,jsonb),app.team_people(uuid) TO cf_app;
