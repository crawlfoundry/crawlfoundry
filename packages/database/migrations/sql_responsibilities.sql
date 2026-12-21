-- Keep locks and authority in claim_automation_slot. The admissions below
-- act on its newly claimed run, on the same connection and in its transaction.
-- None is an additional entry point for application or worker roles.
CREATE FUNCTION jobs.automation_decision(s jobs.automation_schedule, rid uuid, outcome text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('decision',outcome,'runId',rid,'workspaceId',s.workspace_id,
   'organizationId',s.organization_id,'scheduleName',s.name)
$$;

CREATE FUNCTION jobs.reject_automation_run(s jobs.automation_schedule, rid uuid, at_ms bigint, outcome text, why text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE jobs.automation_run SET status=outcome,reason=why,finished_at=at_ms
 WHERE id=rid AND schedule_id=s.id AND workspace_id=s.workspace_id
   AND organization_id=s.organization_id AND status='claimed';
 IF NOT FOUND THEN RAISE check_violation; END IF;
 IF why='creator_permission' THEN
   UPDATE jobs.automation_schedule SET state='paused',updated_at=at_ms WHERE id=s.id;
 END IF;
 -- A skipped date is recorded but does not notify recipients.
 IF outcome='skipped' THEN
   RETURN jsonb_build_object('decision',outcome,'runId',rid,'reason',why);
 END IF;
 RETURN jobs.automation_decision(s,rid,outcome)||jsonb_build_object('reason',why);
END $$;

CREATE FUNCTION jobs.admit_automation_crawl(s jobs.automation_schedule, rid uuid, slot_ms bigint, at_ms bigint, actor_stamp text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE approved jsonb; approval app.public_https_approval; op_row jobs.operation; op_input jsonb;
BEGIN
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=s.workspace_id
     AND j.status IN ('queued','running','acceptance_unknown')) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','site_busy');
 END IF;
 approved:=app.site_crawl_approval(s.workspace_id,s.created_by);
 -- A crawler that does not report yet is retried on the next ticks for two hours.
 IF approved='"offline"'::jsonb AND session_user='cf_worker' AND slot_ms>at_ms-7200000 THEN
   DELETE FROM jobs.automation_run WHERE id=rid;
   RETURN jsonb_build_object('decision','deferred');
 END IF;
 IF approved='"busy"'::jsonb THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','site_busy');
 END IF;
 IF jsonb_typeof(approved)='string' THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed',
     CASE approved WHEN '"limit"'::jsonb THEN 'crawl_limit'
       WHEN '"offline"'::jsonb THEN 'crawler_offline' ELSE 'site_unavailable' END);
 END IF;
 SELECT * INTO approval FROM app.public_https_approval WHERE id=(approved->>'approval')::uuid;
 op_input:=jobs.automation_crawl_input(s);
 -- The budgets of the creator, website and organization, as for a public slot.
 IF NOT jobs.slot_budget(approval,(op_input->>'pageLimit')::integer,at_ms) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','budget_counter_exceeded');
 END IF;
 PERFORM set_config('cf.automation_run',rid::text,true);
 INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
   result_id,price,price_version,access_revision)
 VALUES (gen_random_uuid(),s.organization_id,s.workspace_id,s.customer_id,s.created_by,op_input,at_ms,'queued',
   gen_random_uuid(),0,1,actor_stamp)
 RETURNING * INTO op_row;
 PERFORM set_config('cf.automation_run','',true);
 INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id)
 VALUES (s.organization_id,'user:'||s.created_by,'audit.start',op_row.id,
   encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,op_row.id,op_input)::text,'UTF8')),'hex'),op_row.id);
 PERFORM billing.reserve_audit_units(op_row);
 UPDATE jobs.automation_run SET status='started',operation_id=op_row.id,cost_cents=0 WHERE id=rid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id AND organization_id=s.organization_id;
 PERFORM pg_notify('cf_changes','');
 RETURN jobs.automation_decision(s,rid,'admit_site_crawl')||jsonb_build_object('operationId',op_row.id);
END $$;

CREATE FUNCTION jobs.admit_automation_audit(s jobs.automation_schedule, rid uuid, slot_ms bigint,
 at_ms bigint, actor_stamp text, use_http boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.wallet; op_id uuid:=gen_random_uuid(); op_input jsonb; op_row jobs.operation;
BEGIN
 SELECT * INTO b FROM billing.wallet WHERE organization_id=s.organization_id FOR UPDATE;
 IF use_http AND b.price<>0 THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','price_changed');
 END IF;
 IF b.balance-b.reserved<b.price THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','insufficient_balance');
 END IF;
 op_input:=jsonb_build_object('mode',CASE WHEN use_http THEN 'http' ELSE 'sample' END,
   'pageLimit',least(100,greatest(1,coalesce((s.scope->>'maxPages')::integer,25))));
 PERFORM set_config('cf.actor',s.created_by,true),set_config('cf.org',s.organization_id::text,true),
   set_config('cf.site',s.workspace_id::text,true);
 BEGIN
   INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
     result_id,price,price_version,access_revision,automation_schedule_id,scheduled_at)
   VALUES (op_id,s.organization_id,s.workspace_id,s.customer_id,s.created_by,op_input,at_ms,'queued',
     gen_random_uuid(),b.price,b.price_version,actor_stamp,s.id,slot_ms) RETURNING * INTO op_row;
   INSERT INTO jobs.request(organization_id,actor,command,key,hash,operation_id,rejected)
   VALUES (s.organization_id,'user:'||s.created_by,'audit.start',op_id,
     encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,op_id)::text,'UTF8')),'hex'),op_id,false);
   -- The same budget counters, holds and journal as manual and public audits.
   PERFORM billing.reserve_audit_units(op_row);
   IF b.price>0 AND NOT billing.wallet_reserve(s.organization_id,'audit',op_id,s.created_by,b.price,b.price,
     b.price_version,at_ms) THEN RAISE check_violation; END IF;
 EXCEPTION
   WHEN serialization_failure THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_quota','budget_counter_exceeded');
   WHEN check_violation OR SQLSTATE 'CF409' THEN
     RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','insufficient_balance');
 END;
 UPDATE jobs.automation_run SET status='started',operation_id=op_id,cost_cents=b.price WHERE id=rid;
 RETURN jobs.automation_decision(s,rid,'admit_audit')||jsonb_build_object('operationId',op_id,
   'accepted',jsonb_build_object('operationId',op_id,
     'statusPath','/api/v1/workspaces/'||s.workspace_id||'/operations/'||op_id));
END $$;

CREATE FUNCTION jobs.admit_automation_tracking(s jobs.automation_schedule, rid uuid, slot_ms bigint,
 at_ms bigint, m_start bigint, m_end bigint, tracking_plans jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE month_spent integer; eff_cents integer; plan jsonb; k_quote jsonb; kj jobs.keyword_order;
 oid uuid; first_order uuid; k_decision text; deliveries jsonb:='[]';
BEGIN
 -- One run measures every chosen keyword. Orders hold at most 100 keywords, so the run
 -- is split into several orders that are capped, reserved and settled together.
 IF jsonb_typeof(tracking_plans) IS DISTINCT FROM 'array' OR jsonb_array_length(tracking_plans)=0
    OR EXISTS(SELECT FROM jsonb_array_elements(tracking_plans) p(v)
      WHERE p.v#>>'{quote,kind}' IS DISTINCT FROM 'tracking'
        OR p.v#>>'{quote,workspaceId}' IS DISTINCT FROM s.workspace_id::text
        OR p.v#>>'{quote,organizationId}' IS DISTINCT FROM s.organization_id::text
        OR coalesce(jsonb_array_length(p.v#>'{quote,items}'),0)=0)
    OR (SELECT count(DISTINCT p.v#>>'{quote,id}') FROM jsonb_array_elements(tracking_plans) p(v))
      <>jsonb_array_length(tracking_plans) THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','no_quote');
 END IF;
 SELECT sum((p.v#>>'{quote,maximumCents}')::bigint) INTO eff_cents FROM jsonb_array_elements(tracking_plans) p(v);
 SELECT coalesce(sum(coalesce(r.cost_cents,0))::integer,0) INTO month_spent
 FROM jobs.automation_run r
 WHERE r.schedule_id=s.id AND r.id<>rid AND r.slot_at>=m_start AND r.slot_at<m_end
   AND r.status IN ('started','completed');
 IF s.cap_per_run_cents IS NULL OR eff_cents>s.cap_per_run_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','run_cap_exceeded');
 END IF;
 IF s.cap_per_month_cents IS NULL OR month_spent+eff_cents>s.cap_per_month_cents THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'blocked_budget','month_cap_exceeded');
 END IF;

 PERFORM set_config('cf.actor',s.created_by,true),set_config('cf.org',s.organization_id::text,true),
   set_config('cf.site',s.workspace_id::text,true);
 -- All orders of the run are reserved or none: a refused order rolls the others back.
 BEGIN
   FOR plan IN SELECT p.v FROM jsonb_array_elements(tracking_plans) WITH ORDINALITY p(v,n) ORDER BY p.n LOOP
     k_quote:=plan->'quote';
     oid:=(k_quote->>'id')::uuid;
     INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,access_stamp,modules_stamp,
       scope_key,plan,state,price,price_version,exposure,created_at,expires_at,automation_schedule_id,scheduled_at)
     VALUES (oid,s.workspace_id,s.organization_id,s.customer_id,s.epoch,s.created_by,s.access_stamp,s.modules_stamp,
       plan->>'scope',plan,'quoted',(k_quote->>'maximumCents')::integer,(k_quote->>'priceVersion')::integer,
       (plan->>'exposureCents')::integer,at_ms,(k_quote->>'expiresAt')::bigint,s.id,slot_ms)
     RETURNING * INTO kj;
     INSERT INTO jobs.request(organization_id,actor,command,key,hash)
     VALUES (s.organization_id,'user:'||s.created_by,'keyword.order',oid,
       encode(sha256(convert_to(jsonb_build_array(s.id,slot_ms,oid)::text,'UTF8')),'hex'));
     k_decision:=jobs.reserve_keywords(kj,oid,true,at_ms);
     IF k_decision<>'queued' THEN RAISE SQLSTATE 'CF0RS'; END IF;
     first_order:=coalesce(first_order,oid);
     deliveries:=deliveries||jsonb_build_array(jsonb_build_object('v',1,'id',oid,
       'workspaceId',s.workspace_id,'organizationId',s.organization_id));
   END LOOP;
 EXCEPTION WHEN SQLSTATE 'CF0RS' THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,
     CASE WHEN k_decision='denied' THEN 'blocked_budget' ELSE 'failed' END,k_decision);
 END;
 UPDATE jobs.automation_run SET status='started',keyword_order_id=first_order,cost_cents=eff_cents WHERE id=rid;
 RETURN jobs.automation_decision(s,rid,'admit_tracking')||
   jsonb_build_object('delivery',deliveries->0,'deliveries',deliveries);
END $$;

CREATE OR REPLACE FUNCTION jobs.admit_automation_report(s jobs.automation_schedule, rid uuid, slot_ms bigint, at_ms bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE c record; doc uuid; series app.report_schedule; stamp text; span daterange; issued uuid; why text;
BEGIN
 SELECT * INTO c FROM jobs.automation_report_cadence(s.rhythm);
 doc:=CASE WHEN s.scope->>'reportId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   THEN (s.scope->>'reportId')::uuid END;
 stamp:=app.report_schedule_authority(s.created_by,s.workspace_id);
 IF stamp IS NULL THEN
   -- The creator may no longer write reports here (role, module or membership).
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','creator_permission');
 END IF;
 IF c.cadence IS NULL THEN why:='report_rhythm';
 ELSIF doc IS NULL OR NOT EXISTS(SELECT FROM data.document d WHERE d.workspace_id=s.workspace_id
   AND d.id=doc AND d.kind='report') THEN why:='report_missing';
 END IF;
 IF why IS NULL THEN
   SELECT * INTO series FROM app.report_schedule WHERE workspace_id=s.workspace_id AND document_id=doc FOR UPDATE;
   -- The old dispatcher or another active schedule still issues this report.
   IF FOUND AND series.automation_schedule_id IS DISTINCT FROM s.id AND (series.state='active'
       OR EXISTS(SELECT FROM jobs.automation_schedule o WHERE o.id=series.automation_schedule_id AND o.state='active'))
   THEN why:='report_busy'; END IF;
 END IF;
 IF why IS NOT NULL THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'failed',why);
 END IF;
 IF series.id IS NULL THEN
   INSERT INTO app.report_schedule(workspace_id,document_id,organization_id,customer_id,cadence,day,state,
     actor,authority,next_at,created_at,epoch,automation_schedule_id)
   VALUES(s.workspace_id,doc,s.organization_id,s.customer_id,c.cadence,c.day,'ended',
     s.created_by,stamp,NULL,at_ms,s.epoch,s.id)
   RETURNING * INTO series;
 ELSE
   UPDATE app.report_schedule SET automation_schedule_id=s.id,state='ended',next_at=NULL,cadence=c.cadence,
     day=c.day,actor=s.created_by,authority=stamp,organization_id=s.organization_id,customer_id=s.customer_id,
     epoch=s.epoch
   WHERE id=series.id RETURNING * INTO series;
 END IF;
 span:=app.report_period(c.cadence,slot_ms);
 INSERT INTO app.report_edition(schedule_id,due_at,workspace_id,delivery,period_from,period_to,created_at)
 VALUES(series.id,slot_ms,s.workspace_id,gen_random_uuid(),lower(span),upper(span)-1,at_ms)
 ON CONFLICT DO NOTHING RETURNING delivery INTO issued;
 IF issued IS NULL THEN
   RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','edition_exists');
 END IF;
 UPDATE jobs.automation_run SET status='started',report_delivery=issued,cost_cents=0 WHERE id=rid;
 UPDATE app.workspace SET revision=revision+1 WHERE id=s.workspace_id;
 PERFORM pg_notify('cf_changes','');
 RETURN jobs.automation_decision(s,rid,'admit_report')||jsonb_build_object('delivery',issued);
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
    IF app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' OR app.config('action')<>'start' THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT * INTO s FROM jobs.automation_schedule WHERE id=sid AND organization_id=app.config('org')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF app.permits(s.workspace_id,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
    IF jobs.automation_paid(s.tool_kind) AND jobs.automation_buyer(app.config('actor'),s.workspace_id) IS NOT TRUE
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
  IF NOT FOUND OR NOT auth_rec.writable OR auth_rec.org<>s.organization_id OR auth_rec.customer<>s.customer_id
     OR (jobs.automation_paid(s.tool_kind) AND (auth_rec.stamp<>s.access_stamp
       OR app.module_stamp(s.organization_id)<>s.modules_stamp OR jobs.automation_buyer(s.created_by,s.workspace_id) IS NOT TRUE))
  THEN
    RETURN jobs.reject_automation_run(s,rid,at_ms,'failed','creator_permission');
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
  ELSIF s.tool_kind='tracking' THEN
    RETURN jobs.admit_automation_tracking(s,rid,slot_ms,at_ms,m_start,m_end,tracking_plans);
  END IF;
  RETURN jobs.reject_automation_run(s,rid,at_ms,'skipped','not_supported');
END $function$;

-- Only project selected pages. Keep the explicit fact and notice allowlists
-- independent of URL filters, folder totals and ordering.
CREATE FUNCTION data.inventory_facts(facts jsonb)
RETURNS jsonb LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
       'titles',facts->'titles','title',facts->'title','headings',facts->'headings',
       'descriptions',facts->'descriptions','description',facts->'description',
       'language',facts->'language','missingAlt',facts->'missingAlt',
       'noindex',facts->'noindex','canonicals',facts->'canonicals'
     ) || CASE WHEN facts->>'renderFailure' IN ('unavailable','timeout','unsupported','oversize','script')
          THEN jsonb_build_object('renderFailure',facts->>'renderFailure') ELSE '{}'::jsonb END
       || CASE WHEN facts->>'sitemap' IN ('added','unchanged','limited','unavailable')
          THEN jsonb_build_object('sitemap',facts->>'sitemap') ELSE '{}'::jsonb END
       || CASE WHEN facts->'fromSitemap'='true'::jsonb
          THEN jsonb_build_object('fromSitemap',true) ELSE '{}'::jsonb END
       || CASE WHEN facts ? 'relations' THEN jsonb_build_object('relations',jsonb_strip_nulls(jsonb_build_object(
         'title',(facts#>>'{relations,title}')::int, 'description',(facts#>>'{relations,description}')::int,
         'h1',(facts#>>'{relations,h1}')::int,'canonical',facts#>>'{relations,canonical}',
         'hreflang',CASE WHEN facts#>'{relations,hreflang}' IS NOT NULL THEN jsonb_build_object(
           'checked',(facts#>>'{relations,hreflang,checked}')::int,'missing',(facts#>>'{relations,hreflang,missing}')::int
         ) END
       ))) ELSE '{}'::jsonb END
       || CASE WHEN facts->'structured' IS NOT NULL THEN jsonb_build_object('structured',jsonb_build_object(
       'blocks',facts#>'{structured,blocks}','malformed',facts#>'{structured,malformed}',
       'untyped',facts#>'{structured,untyped}','skipped',facts#>'{structured,skipped}',
       'entities',facts#>'{structured,entities}','unknown',facts#>'{structured,unknown}','types',facts#>'{structured,types}'
     ) || CASE WHEN facts#>>'{structured,profiles,version}'='1' THEN jsonb_build_object('profiles',jsonb_build_object(
       'version',1,'checked',(facts#>>'{structured,profiles,checked}')::int,
       'limited',(facts#>>'{structured,profiles,limited}')::int,
       'affected',(facts#>>'{structured,profiles,affected}')::int,
       'hints',coalesce((SELECT jsonb_object_agg(k,v::int)
        FROM jsonb_each_text(facts#>'{structured,profiles,hints}') AS notices(k,v)
        WHERE k IN (
         'Product.name','Product.offers','Product.offers.price',
         'Product.offers.priceCurrency','BreadcrumbList.itemListElement','BreadcrumbList.position',
         'BreadcrumbList.name','BreadcrumbList.item','Event.name',
         'Event.location','Event.startDate','Event.previousStartDate',
         'Recipe.name','Recipe.image','VideoObject.name',
         'VideoObject.thumbnailUrl','VideoObject.uploadDate','LocalBusiness.name',
         'LocalBusiness.address'
        )),'{}'::jsonb)
     )) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END || CASE WHEN facts->'content' IS NOT NULL THEN jsonb_build_object('content',jsonb_build_object(
       'words',facts#>'{content,words}','sentences',facts#>'{content,sentences}',
       'paragraphs',facts#>'{content,paragraphs}','longestParagraph',facts#>'{content,longestParagraph}',
       'subheadings',facts#>'{content,subheadings}','lists',facts#>'{content,lists}'
     ) || CASE WHEN facts#>'{content,paragraphWords}' IS NOT NULL THEN jsonb_build_object(
       'paragraphWords',facts#>'{content,paragraphWords}'
     ) ELSE '{}'::jsonb END) ELSE '{}'::jsonb END || CASE WHEN facts->'technical' IS NOT NULL THEN jsonb_build_object('technical',jsonb_build_object(
       'canonical',facts#>'{technical,canonical}','canonicalPath',facts#>'{technical,canonicalPath}',
       'lang',facts#>'{technical,lang}','alternates',facts#>'{technical,alternates}',
       'invalidAlternates',facts#>'{technical,invalidAlternates}','defaultAlternate',facts#>'{technical,defaultAlternate}',
       'nofollow',facts#>'{technical,nofollow}','viewport',facts#>'{technical,viewport}',
       'images',facts#>'{technical,images}','emptyAlt',facts#>'{technical,emptyAlt}',
       'unsizedImages',facts#>'{technical,unsizedImages}','lazyImages',facts#>'{technical,lazyImages}',
       'scripts',facts#>'{technical,scripts}','stylesheets',facts#>'{technical,stylesheets}',
       'titleChars',facts#>'{technical,titleChars}','descriptionChars',facts#>'{technical,descriptionChars}'
     )) ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION data.inventory_window(w uuid, a uuid, focus uuid, kind text, ordering text, reverse_order boolean, page_number integer, structure_filter text, needle text, criterion text, directory text, by_folder boolean, markup_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE is_static boolean;
BEGIN
 IF data.insight_visible(w,a) IS NOT TRUE THEN RETURN NULL; END IF;
 IF page_number IS NULL OR page_number NOT BETWEEN 1 AND 10000 OR length(needle)>64
   OR kind IS NULL OR kind NOT IN ('all','issues','errors','clean')
   OR ordering IS NULL OR ordering NOT IN ('path','status','incoming','outgoing','findings') OR reverse_order IS NULL
   OR structure_filter IS NULL OR structure_filter NOT IN ('all','with','attention','fields','without','unmeasured')
   OR criterion NOT IN ('canonical_problem','missing_return','same_title','same_description','same_h1','noindex','no_canonical','different_canonical','no_title','no_description','no_h1',
     'missing_alt','no_lang','no_viewport','no_sources','no_targets','no_markup','bad_markup','http_4xx','http_5xx')
   OR length(directory)>600 OR directory !~ '^/([^/]+/)?$' OR by_folder IS NULL
   OR (by_folder AND (focus IS NOT NULL OR directory IS NOT NULL))
   OR markup_type !~ '^[A-Z][A-Za-z]{0,39}$'
 THEN RAISE insufficient_privilege; END IF;
 SELECT source='export' INTO is_static FROM data.audit WHERE workspace_id=w AND id=a;
 RETURN (WITH connected AS MATERIALIZED (
   SELECT DISTINCT CASE WHEN criterion='no_sources' THEN e.dst ELSE e.src END AS ordinal
   FROM data.graph e WHERE criterion IN ('no_sources','no_targets')
     AND e.workspace_id=w AND e.audit_id=a AND e.src<>e.dst
 ), measured AS (
   SELECT p.ordinal,u.path,coalesce(substring(u.path FROM '^/[^/]+/'),'/') AS folder,
     CASE ordering WHEN 'status' THEN p.status WHEN 'incoming' THEN p.incoming
       WHEN 'outgoing' THEN p.outgoing WHEN 'findings' THEN cardinality(p.issues) END AS metric,
     p.status,p.facts IS NOT NULL AS analyzed,cardinality(p.issues)>0 AS affected,
     (p.facts->>'noindex')::boolean AS noindex,(p.facts->>'canonicals')::int=0 AS canonical_missing,
     (p.facts->>'titles')::int=0 AS title_missing,(p.facts->>'descriptions')::int=0 AS description_missing,
     (p.facts->>'headings')::int=0 AS h1_missing,NOT (p.facts->>'language')::boolean AS lang_missing,
     (p.facts->>'missingAlt')::int AS missing_alt,
     p.facts#>>'{relations,canonical}' IN ('noindex','redirect','broken') AS canonical_problem,
     (p.facts#>>'{relations,hreflang,missing}')::int>0 AS missing_return,
     (p.facts#>>'{relations,title}')::int>0 AS same_title,
     (p.facts#>>'{relations,description}')::int>0 AS same_description,
     (p.facts#>>'{relations,h1}')::int>0 AS same_h1,
     p.facts->'technical' IS NOT NULL AS technical,
     (p.facts#>>'{technical,canonical}') IN ('internal','external') AS different_canonical,
     NOT (p.facts#>>'{technical,viewport}')::boolean AS viewport_missing,
     (p.facts#>>'{technical,images}')::int AS images,(p.facts#>>'{technical,unsizedImages}')::int AS unsized_images,
     (p.facts#>>'{technical,lazyImages}')::int AS lazy_images,
     (p.facts#>>'{content,words}')::int AS words,(p.facts#>>'{content,paragraphs}')::int AS paragraphs,
     (p.facts#>>'{structured,blocks}')::int AS blocks,
     coalesce(p.facts#>'{structured,types}' ? markup_type,false) AS typed,
     (p.facts#>>'{structured,malformed}')::int+(p.facts#>>'{structured,untyped}')::int+
       (p.facts#>>'{structured,skipped}')::int>0 OR (p.facts#>>'{structured,profiles,version}'='1' AND (
        (p.facts#>>'{structured,profiles,affected}')::int>0 OR (p.facts#>>'{structured,profiles,limited}')::int>0)) AS markup_attention,
     p.facts#>>'{structured,profiles,version}'='1' AND (p.facts#>>'{structured,profiles,affected}')::int>0 AS field_notices
   FROM data.audit_page p JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a AND (focus IS NULL OR focus=p.url_id)
     AND (needle IS NULL OR strpos(lower(u.path),lower(needle))>0)
     AND CASE kind WHEN 'errors' THEN NOT is_static AND p.status>=400 WHEN 'issues' THEN cardinality(p.issues)>0
       WHEN 'clean' THEN cardinality(p.issues)=0 ELSE true END
 ), filtered AS MATERIALIZED (
   SELECT m.* FROM measured m WHERE (directory IS NULL OR m.folder=directory)
     AND CASE structure_filter WHEN 'with' THEN m.blocks>0 WHEN 'without' THEN m.blocks=0
       WHEN 'unmeasured' THEN m.blocks IS NULL WHEN 'attention' THEN m.markup_attention
       WHEN 'fields' THEN m.field_notices ELSE true END
     AND (markup_type IS NULL OR m.typed)
     AND CASE criterion
       WHEN 'canonical_problem' THEN m.canonical_problem WHEN 'missing_return' THEN m.missing_return
       WHEN 'same_title' THEN m.same_title WHEN 'same_description' THEN m.same_description WHEN 'same_h1' THEN m.same_h1
       WHEN 'noindex' THEN m.noindex WHEN 'no_canonical' THEN m.canonical_missing
       WHEN 'different_canonical' THEN m.different_canonical WHEN 'no_title' THEN m.title_missing
       WHEN 'no_description' THEN m.description_missing WHEN 'no_h1' THEN m.h1_missing
       WHEN 'missing_alt' THEN m.missing_alt>0 WHEN 'no_lang' THEN m.lang_missing WHEN 'no_viewport' THEN m.viewport_missing
       WHEN 'no_sources' THEN m.ordinal NOT IN (SELECT ordinal FROM connected)
       WHEN 'no_targets' THEN m.analyzed AND m.ordinal NOT IN (SELECT ordinal FROM connected)
       WHEN 'no_markup' THEN m.blocks=0 WHEN 'bad_markup' THEN m.markup_attention
       WHEN 'http_4xx' THEN NOT is_static AND m.status BETWEEN 400 AND 499
       WHEN 'http_5xx' THEN NOT is_static AND m.status BETWEEN 500 AND 599
       ELSE true END
 ), groups AS MATERIALIZED (
   SELECT CASE WHEN by_folder THEN f.folder END AS folder,count(*) AS amount,
     jsonb_build_object(
       'checked',count(*),'affected',count(*) FILTER(WHERE affected),
       'httpErrors',CASE WHEN NOT is_static THEN count(*) FILTER(WHERE status>=400) END,
       'analyzed',count(*) FILTER(WHERE analyzed),'noindex',count(*) FILTER(WHERE noindex),
       'noCanonical',count(*) FILTER(WHERE canonical_missing),'differentCanonical',count(*) FILTER(WHERE different_canonical),
       'noTitle',count(*) FILTER(WHERE title_missing),'noDescription',count(*) FILTER(WHERE description_missing),
       'noHeading',count(*) FILTER(WHERE h1_missing),'noLanguage',count(*) FILTER(WHERE lang_missing),
       'noViewport',count(*) FILTER(WHERE viewport_missing),'technical',count(*) FILTER(WHERE technical),
       'images',coalesce(sum(images),0),'missingAlt',coalesce(sum(missing_alt),0),
       'lazyImages',coalesce(sum(lazy_images),0),'unsizedImages',coalesce(sum(unsized_images),0),
       'content',count(words),'words',coalesce(sum(words),0),'paragraphs',coalesce(sum(paragraphs),0),
       'markup',count(blocks),'withMarkup',count(*) FILTER(WHERE blocks>0),'badMarkup',count(*) FILTER(WHERE markup_attention)
     ) AS stats
   FROM filtered f GROUP BY ROLLUP(CASE WHEN by_folder THEN f.folder END)
   HAVING by_folder OR GROUPING(CASE WHEN by_folder THEN f.folder END)=1
 ), candidates AS (
   SELECT f.ordinal,f.path,f.metric,NULL::jsonb AS segment FROM filtered f WHERE NOT by_folder
   UNION ALL
   SELECT NULL,g.folder,g.amount,jsonb_build_object('folder',g.folder,'stats',g.stats)
   FROM groups g WHERE by_folder AND g.folder IS NOT NULL
 ), selected AS (
   SELECT c.*,count(*) OVER() AS total,row_number() OVER sorting AS pos
   FROM candidates c WINDOW sorting AS (ORDER BY
     CASE WHEN NOT reverse_order THEN c.metric END ASC,
     CASE WHEN reverse_order THEN c.metric END DESC,
     CASE WHEN reverse_order AND ordering='path' AND NOT by_folder THEN c.path END COLLATE "C" DESC,
     c.path COLLATE "C",c.ordinal)
   ORDER BY pos LIMIT 20 OFFSET (page_number-1)*20
 )
 SELECT jsonb_build_object('total',coalesce(max(s.total),0),'stats',(SELECT stats FROM groups WHERE folder IS NULL),
   'rows',coalesce(jsonb_agg(CASE WHEN by_folder THEN s.segment ELSE jsonb_build_object(
     'ordinal',s.ordinal,'urlId',p.url_id,'path',s.path,'status',CASE WHEN NOT is_static THEN p.status END,
     'issues',p.issues,'incoming',p.incoming,'outgoing',p.outgoing,
      'facts',data.inventory_facts(p.facts)
   ) END ORDER BY s.pos),'[]'::jsonb))
 FROM selected s LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a AND p.ordinal=s.ordinal);
END $function$;

REVOKE ALL ON FUNCTION
 jobs.automation_decision(jobs.automation_schedule,uuid,text),
 jobs.reject_automation_run(jobs.automation_schedule,uuid,bigint,text,text),
 jobs.admit_automation_crawl(jobs.automation_schedule,uuid,bigint,bigint,text),
 jobs.admit_automation_audit(jobs.automation_schedule,uuid,bigint,bigint,text,boolean),
 jobs.admit_automation_tracking(jobs.automation_schedule,uuid,bigint,bigint,bigint,bigint,jsonb),
 data.inventory_facts(jsonb)
FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Bound graph traversal separately from the page aggregates. NULL means
-- that link evidence exceeded the measurement boundary, not zero depth.
CREATE FUNCTION data.audit_link_depths(w uuid,a uuid,n integer)
RETURNS integer[] LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 seen integer[];
 frontier integer[];
 reached integer[];
 d integer := 0;
 x integer;
BEGIN
 IF n NOT BETWEEN 1 AND 10000 OR (SELECT count(*) FROM (SELECT FROM data.graph g
   WHERE g.workspace_id=w AND g.audit_id=a LIMIT 500001) l)>500000 THEN RETURN NULL; END IF;
 seen := array_fill(NULL::integer,ARRAY[n]);
 seen[1] := 0;
 frontier := ARRAY[0];
 WHILE cardinality(frontier)>0 LOOP
  d := d+1;
  SELECT coalesce(array_agg(DISTINCT g.dst),'{}') INTO reached FROM data.graph g
   WHERE g.workspace_id=w AND g.audit_id=a AND g.src=ANY(frontier) AND g.dst<>g.src;
  frontier := '{}';
  FOREACH x IN ARRAY reached LOOP
   IF x BETWEEN 0 AND n-1 AND seen[x+1] IS NULL THEN
    seen[x+1] := d;
    frontier := array_append(frontier,x);
   END IF;
  END LOOP;
 END LOOP;
 RETURN seen;
END $$;
REVOKE ALL ON FUNCTION data.audit_link_depths(uuid,uuid,integer) FROM PUBLIC,cf_app,cf_worker,cf_auth;

-- Use the current rule sets once in the existing scan. This replaces both
-- the stale embedded lists and the second pass over data.audit_page.
CREATE OR REPLACE FUNCTION data.run_stats_base(w uuid, a uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET enable_nestloop TO 'off'
AS $function$
DECLARE
 n integer;
 known boolean;
 static boolean;
 seen integer[];
 error_rules text[] := data.error_rules();
 notice_rules text[] := data.notice_rules();
 result jsonb;
BEGIN
 SELECT count(*) INTO n FROM data.audit_page p WHERE p.workspace_id=w AND p.audit_id=a;
 IF n=0 THEN RETURN NULL; END IF;
 SELECT r.source='export' INTO static FROM data.audit r WHERE r.workspace_id=w AND r.id=a;
 seen:=data.audit_link_depths(w,a,n);
 known:=seen IS NOT NULL;
 WITH pages AS MATERIALIZED (
   SELECT p.ordinal,p.issues,p.facts,u.path,p.outgoing,
     CASE WHEN NOT static THEN p.status END AS status,
     CASE WHEN known THEN seen[p.ordinal+1] END AS depth,
     p.facts#>>'{technical,canonical}' AS canonical,
     coalesce((p.facts#>>'{technical,alternates}')::int,0) AS alternates,
     p.facts->'structured' AS markup,
     CASE WHEN p.facts#>>'{technical,elapsed}' ~ '^[0-9]{1,8}$' THEN (p.facts#>>'{technical,elapsed}')::int
       ELSE p.fetch_ms END AS elapsed
   FROM data.audit_page p
   JOIN data.url_ref u ON u.workspace_id=w AND u.id=p.url_id
   WHERE p.workspace_id=w AND p.audit_id=a
 ), pairs AS (
   SELECT g.src,g.dst,bool_or(g.placement='content') AS content FROM data.graph g
   WHERE known AND g.workspace_id=w AND g.audit_id=a AND g.src<>g.dst GROUP BY g.src,g.dst
 ), sources AS (
   SELECT q.dst,count(*) AS total,count(*) FILTER(WHERE q.content) AS content FROM pairs q GROUP BY q.dst
 ), measured AS (
   SELECT pg.*,coalesce(s.total,0) AS sources,coalesce(s.content,0) AS content_sources
   FROM pages pg LEFT JOIN sources s ON s.dst=pg.ordinal
 ), groups AS (
   SELECT k.rule,count(*) AS affected FROM measured m CROSS JOIN LATERAL unnest(m.issues) AS k(rule) GROUP BY k.rule
 ), edges AS (
   SELECT e.placement,e.amount,
     CASE WHEN e.extra IS NULL THEN CASE WHEN (coalesce(e.flags,0)&1)=1 THEN e.amount ELSE 0 END
     ELSE (coalesce(e.flags,0)&1)+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) o
       WHERE (coalesce((o->>'flags')::int,0)&1)=1) END AS nofollow,
     CASE WHEN e.extra IS NULL THEN CASE WHEN e.requested IS NOT NULL THEN e.amount ELSE 0 END
     ELSE (e.requested IS NOT NULL)::int+(SELECT count(*)::int FROM jsonb_array_elements(e.extra) o
       WHERE o->>'requested' IS NOT NULL) END AS redirect,
     coalesce(t.status>=400,false) AS broken
   FROM data.graph e LEFT JOIN pages t ON t.ordinal=e.dst
   WHERE e.workspace_id=w AND e.audit_id=a
 ), types AS (
   SELECT k.name,count(*) AS pages,
     CASE WHEN bool_and(coalesce(pg.markup->'counts' ? k.name,false))
       THEN sum((pg.markup#>>ARRAY['counts',k.name])::int) END AS occurrences
   FROM pages pg CROSS JOIN LATERAL jsonb_array_elements_text(
     CASE WHEN jsonb_typeof(pg.markup->'types')='array' THEN pg.markup->'types' ELSE '[]'::jsonb END) AS k(name)
   WHERE k.name ~ '^[A-Z][A-Za-z]{0,39}$' GROUP BY k.name
 )
 SELECT jsonb_build_object(
   'version',1,
   'checked',count(*),
   'http',jsonb_build_object(
     'ok',count(*) FILTER(WHERE status BETWEEN 200 AND 299),
     'redirect',count(*) FILTER(WHERE status BETWEEN 300 AND 399),
     'clientError',count(*) FILTER(WHERE status BETWEEN 400 AND 499),
     'serverError',count(*) FILTER(WHERE status BETWEEN 500 AND 599),
     'unknown',count(*) FILTER(WHERE status IS NULL OR status NOT BETWEEN 200 AND 599)),
   'errors',count(*) FILTER(WHERE issues && error_rules),
   'affected',count(*) FILTER(WHERE cardinality(issues)>0),
   'levels',jsonb_build_object(
     'error',count(*) FILTER(WHERE issues && error_rules),
     'warning',count(*) FILTER(WHERE cardinality(issues)>0 AND NOT issues && error_rules AND NOT issues <@ notice_rules),
     'notice',count(*) FILTER(WHERE cardinality(issues)>0 AND issues <@ notice_rules)),
   'rules',coalesce((SELECT jsonb_object_agg(g.rule,g.affected) FROM groups g),'{}'::jsonb),
   'indexable',count(*) FILTER(WHERE facts->'noindex'='false'::jsonb),
   'noindex',count(*) FILTER(WHERE facts->'noindex'='true'::jsonb),
   'canonical',jsonb_build_object(
     'self',count(*) FILTER(WHERE canonical='self'),
     'other',count(*) FILTER(WHERE canonical IN ('internal','external')),
     'none',count(*) FILTER(WHERE canonical='none'),
     'problem',count(*) FILTER(WHERE canonical IN ('multiple','unresolved')),
     'unmeasured',count(*) FILTER(WHERE facts IS NOT NULL AND canonical IS NULL)),
   'hreflang',jsonb_build_object(
     'with',count(*) FILTER(WHERE alternates>0),
     'problems',count(*) FILTER(WHERE alternates>0 AND (coalesce((facts#>>'{technical,invalidAlternates}')::int,0)>0
       OR issues && ARRAY['hreflang_target','hreflang_return'])),
     'without',count(*) FILTER(WHERE facts ? 'technical' AND alternates=0)),
   'markup',jsonb_build_object(
     'measured',count(markup),
     'with',count(*) FILTER(WHERE (markup->>'blocks')::int>0),
     'attention',count(*) FILTER(WHERE (markup->>'malformed')::int+(markup->>'untyped')::int+(markup->>'skipped')::int>0
       OR (markup#>>'{profiles,version}'='1' AND ((markup#>>'{profiles,affected}')::int>0 OR (markup#>>'{profiles,limited}')::int>0)))),
   'size',CASE WHEN count(facts#>'{technical,bytes}')>0 THEN jsonb_build_object(
     'measured',count(facts#>'{technical,bytes}'),
     'under50',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int<51200),
     'under100',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int BETWEEN 51200 AND 102399),
     'under250',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int BETWEEN 102400 AND 255999),
     'under500',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int BETWEEN 256000 AND 499999),
     'large',count(*) FILTER(WHERE (facts#>>'{technical,bytes}')::int>=500000),
     'median',percentile_disc(0.5) WITHIN GROUP (ORDER BY (facts#>>'{technical,bytes}')::int)) END,
   'sitemap',CASE WHEN bool_or(facts->>'sitemap' IN ('added','unchanged')) THEN jsonb_build_object(
     'listed',count(*) FILTER(WHERE facts->'fromSitemap'='true'::jsonb),
     'outside',count(*) FILTER(WHERE facts IS NOT NULL AND NOT coalesce(facts->'fromSitemap'='true'::jsonb,false))) END,
   'links',CASE WHEN known THEN jsonb_build_object(
     'noSources',count(*) FILTER(WHERE ordinal>0 AND sources=0),
     -- Listed in an evaluated sitemap without a referring page. Assessable
     -- only for a complete links run (CrawlExtent.linkMetrics).
     'orphans',CASE WHEN bool_or(facts->>'sitemap' IN ('added','unchanged')) THEN count(*) FILTER(
       WHERE ordinal>0 AND sources=0 AND facts->'fromSitemap'='true'::jsonb) END,
     'oneSource',count(*) FILTER(WHERE ordinal>0 AND sources=1),
     'noContent',count(*) FILTER(WHERE ordinal>0 AND content_sources=0),
     'weak',count(*) FILTER(WHERE ordinal>0 AND path<>'/' AND depth IS DISTINCT FROM 0 AND facts IS NOT NULL
       AND status BETWEEN 200 AND 299 AND (sources<=1 OR content_sources=0))) END,
   'depth',CASE WHEN known THEN jsonb_build_object(
     'zero',count(*) FILTER(WHERE depth=0),
     'one',count(*) FILTER(WHERE depth=1),
     'two',count(*) FILTER(WHERE depth=2),
     'three',count(*) FILTER(WHERE depth=3),
     'fourFive',count(*) FILTER(WHERE depth IN (4,5)),
     'sixPlus',count(*) FILTER(WHERE depth>=6),
     'unreachable',count(*) FILTER(WHERE depth IS NULL),
     'median',coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY depth),0),
     'p90',coalesce(percentile_disc(0.9) WITHIN GROUP (ORDER BY depth),0),
     'max',coalesce(max(depth),0)) END,
   'structure',CASE WHEN known AND count(*)>1 THEN jsonb_build_object(
     'hierarchy',round(100.0*count(*) FILTER(WHERE depth<=3)/count(*))::int,
     'distribution',round(100.0*count(*) FILTER(WHERE ordinal>0 AND sources>=2)/(count(*)-1))::int,
     'density',round(100.0*count(*) FILTER(WHERE ordinal>0 AND content_sources>0)/(count(*)-1))::int) END,
   'charts',jsonb_build_object(
     'title',data.buckets(array_agg((facts#>>'{technical,titleChars}')::int)
       FILTER(WHERE facts#>>'{technical,titleChars}' ~ '^[0-9]{1,9}$'),ARRAY[0,9,29,44,60,75]),
     'description',data.buckets(array_agg((facts#>>'{technical,descriptionChars}')::int)
       FILTER(WHERE facts#>>'{technical,descriptionChars}' ~ '^[0-9]{1,9}$'),ARRAY[0,49,99,129,160,200]),
     'words',data.buckets(array_agg((facts#>>'{content,words}')::int)
       FILTER(WHERE facts#>>'{content,words}' ~ '^[0-9]{1,9}$'),ARRAY[0,99,149,299,599,999,1999]),
     'outgoing',data.buckets(array_agg(outgoing) FILTER(WHERE facts IS NOT NULL),ARRAY[0,9,24,49,99,199]),
     'elapsed',data.buckets(array_agg(elapsed) FILTER(WHERE elapsed IS NOT NULL),ARRAY[200,500,1000,2000,5000]),
     'bytes',data.buckets(array_agg((facts#>>'{technical,bytes}')::int)
       FILTER(WHERE facts#>>'{technical,bytes}' ~ '^[0-9]{1,9}$'),ARRAY[25000,50000,100000,250000,500000])),
   'linkTotals',(SELECT jsonb_build_object(
     'all',coalesce(sum(e.amount),0),
     'content',coalesce(sum(e.amount) FILTER(WHERE e.placement='content'),0),
     'navigation',coalesce(sum(e.amount) FILTER(WHERE e.placement='navigation'),0),
     'footer',coalesce(sum(e.amount) FILTER(WHERE e.placement='footer'),0),
     'nofollow',coalesce(sum(e.nofollow),0),
     'redirect',coalesce(sum(e.redirect),0),
     'broken',coalesce(sum(e.amount) FILTER(WHERE e.broken),0)) FROM edges e),
   'structuredTypes',(SELECT coalesce(jsonb_object_agg(t.name,
     jsonb_build_object('pages',t.pages,'occurrences',t.occurrences)),'{}'::jsonb) FROM types t)
 ) INTO result FROM measured;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION data.run_stats(w uuid,a uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.run_stats_base(w,a)
$$;
