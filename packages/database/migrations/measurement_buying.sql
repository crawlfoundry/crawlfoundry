-- Measurements that programs buy: rankings, local grids and questions to AI assistants
-- (docs/adr/0020-agent-access.md). Every order still needs a confirmed preview.
INSERT INTO app.grant_opening(area,need,feature) VALUES ('rankings','buy',''),('rankings','buy','keywords'),
 ('local','buy',''),('local','buy','keywords'),('ai_visibility','buy',''),('ai_visibility','buy','visibility') ON CONFLICT DO NOTHING;

-- Local grids are bought by people who manage the website. A program needs one of them
-- behind it, the same rule that jobs.area_denial checks again before every run.
CREATE FUNCTION jobs.area_buyer(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.measure_manager(w) AND coalesce((SELECT jobs.area_schedule_authorized(app.config('actor'),w,app.config('stamp'),
   app.module_stamp(a.organization_id),a.customer_id,a.organization_id,app.config('epoch')::uuid) FROM app.workspace a WHERE a.id=w),false) $$;
-- Locks whoever confirms a grid. A program only gets here inside a confirmed purchase.
CREATE FUNCTION jobs.lock_area_buyer(w uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF app.channel()='app' THEN PERFORM app.lock_management(w,false); RETURN; END IF;
 IF (jobs.agent_purchase()).id IS NULL THEN RAISE insufficient_privilege; END IF;
 PERFORM app.lock_purchase(w);
 IF jobs.area_buyer(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
END $$;
-- For a preview: what the own supplier account may still spend today.
CREATE FUNCTION jobs.area_room(w uuid,cap bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a app.workspace;
BEGIN
 IF jobs.area_buyer(w) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO STRICT a FROM app.workspace WHERE id=w;
 RETURN billing.direct_remaining(w,a.organization_id,a.customer_id,cap,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
END $$;
-- Two grids over the same points that share a keyword on the same device.
CREATE FUNCTION jobs.same_area(a jsonb,b jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(a->>'grid'<>'point' AND (a->'center',a->'grid',a->'radiusM',a->'depth',a->'market',a->'language')
     =(b->'center',b->'grid',b->'radiusM',b->'depth',b->'market',b->'language')
   AND coalesce(a->>'surface','organic')=coalesce(b->>'surface','organic') AND a#>>'{business,id}' IS NOT DISTINCT FROM b#>>'{business,id}'
   AND EXISTS(SELECT FROM jsonb_array_elements_text(a->'devices') x JOIN jsonb_array_elements_text(b->'devices') y ON x=y)
   AND EXISTS(SELECT FROM jsonb_array_elements_text(a->'keywords') x JOIN jsonb_array_elements_text(b->'keywords') y ON lower(x)=lower(y)),false) $$;
-- For a preview: runs of this grid or its single measurements, and of any other grid that
-- measures the same place. waiting: bought, starts soon.
CREATE FUNCTION jobs.area_busy(w uuid,grid uuid,place jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'runs',(SELECT coalesce(jsonb_agg(r.id ORDER BY r.accepted_at),'[]') FROM jobs.area_run r JOIN jobs.area_schedule s ON s.id=r.schedule_id
    WHERE s.workspace_id=w AND (grid IN (s.id,s.source) OR jobs.same_area(s.config,place)) AND r.state='running'),
  'waiting',EXISTS(SELECT FROM jobs.area_schedule s WHERE s.workspace_id=w AND s.state='active'
    AND (s.source=grid OR (s.id=grid AND s.config->>'grid'='point') OR (s.source IS NOT NULL AND jobs.same_area(s.config,place)))))
 WHERE w=app.module_site('keywords',false) $$;

-- Single measurements that were bought and wait for their run. Until it reserves the money,
-- they already count towards the 30 days of the budget, as they do towards its total.
CREATE FUNCTION jobs.agent_grids_rest(key_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(sum(greatest(0,o.maximum_cents-u.charged-u.held)),0)::bigint
 FROM jobs.agent_offer o JOIN jobs.agent_order l ON l.offer_id=o.id AND l.source='schedule'
 JOIN jobs.area_schedule c ON c.id=l.order_id AND c.state='active'
 CROSS JOIN LATERAL billing.budget_use('purchase',o.id::text) u
 WHERE o.grant_id=key_id AND o.mandate_id IS NOT NULL AND o.plan IS NULL $$;

-- A grid that is measured once is a run from the moment somebody bought it, with the ID its run
-- gets later. Until the worker starts it, it can be seen and stopped like any other run.
CREATE FUNCTION jobs.waiting_areas(w uuid) RETURNS SETOF jobs.area_schedule
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT c.* FROM jobs.area_schedule c WHERE c.workspace_id=w AND c.maximum_runs=1 AND c.admitted=0
   AND c.state IN ('active','paused','blocked','ended') AND c.first_at<=c.confirmed_at+60000 $$;

-- The account whose data a run brings, stored when it is ordered. Programs read it only
-- under the agreement for this account. Runs without one stay with the app.
ALTER TABLE jobs.area_run ADD COLUMN account_hash text CHECK(account_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE data.visibility_run ADD COLUMN account_hash text;
ALTER TABLE data.visibility_run ADD CONSTRAINT visibility_run_account CHECK(account_hash ~ '^[0-9a-f]{64}$');
UPDATE jobs.area_run r SET account_hash=billing.cloud_metrics_profile((s.approved_rates->>'accountId')::uuid)
FROM jobs.area_schedule s WHERE s.id=r.schedule_id AND r.approval_hash=s.approval_hash;

-- For a preview: which of these questions were answered since then, and which are being
-- asked right now. An answer counts only as long as the question reads the same.
CREATE FUNCTION data.visibility_asked(w uuid,prompts uuid[],since bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('prompt',d.id,'version',d.version,
   'answers',(SELECT coalesce(jsonb_agg(jsonb_build_object('provider',x.provider,'at',x.at)),'[]') FROM (
     SELECT r.provider,max(r.finished_at) AS at FROM data.visibility_run r WHERE r.workspace_id=w AND r.prompt=d.id
       AND r.query_hash=data.visibility_query(w,d.body->>'text',d.body->>'market',d.body->>'language')
       AND r.finished_at>=since AND r.failure IS NULL AND billing.visibility_permitted(w,r.id,app.channel()) GROUP BY r.provider) x),
   'open',(SELECT coalesce(jsonb_agg(jsonb_build_object('provider',a.provider,'run',a.run_id)),'[]')
     FROM jobs.visibility_ask a JOIN jobs.visibility_batch b ON b.id=a.run_id
     WHERE b.workspace_id=w AND b.state='running' AND a.prompt=d.id AND a.state IN ('waiting','sending','ordered','unresolved')))),'[]')
 FROM data.document d WHERE w=app.module_site('visibility',false) AND d.workspace_id=w AND d.kind='prompt' AND d.id=ANY(prompts) $$;
-- For a preview: orders that ask the same question for this website right now.
CREATE FUNCTION data.running_questions(team uuid,asked jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_agg(c.purchase_id ORDER BY c.created_at),'[]') FROM data.domain_check c
 WHERE c.organization_id=team AND c.workspace_id=(asked->>'site')::uuid AND c.kind='prompt' AND c.state='running' AND c.purchase_id IS NOT NULL
   AND c.domain=asked->>'domain' AND c.market_key=asked->>'market' AND c.scope-'modules'=(asked->'scope')-'modules' AND data.check_visible(c) $$;
-- What the limits of this website still leave for a check, NULL without a limit.
CREATE FUNCTION jobs.check_room(team uuid,w uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT billing.market_remaining(a.id,team,a.customer_id,p.actor,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
 FROM app.workspace a CROSS JOIN app.identity() p WHERE a.id=w AND data.check_site(team,w,true) IS NOT NULL $$;

-- What the receipts of the supplier add up to, for the runs and for the spending report alike.
CREATE FUNCTION jobs.area_receipts(r jobs.area_run) RETURNS TABLE(usd numeric,open_usd numeric,given_up boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.state NOT IN ('running','unresolved') AND bool_or(p.usd IS NULL) IS NOT TRUE THEN coalesce(sum(p.usd),0) END,
  nullif(sum(p.open_usd),0),coalesce(sum(p.open_usd),0)>0 FROM (
   SELECT b.cost_usd*(b.skipped_at IS NOT NULL)::int AS open_usd,CASE WHEN b.skipped_at IS NOT NULL THEN 0
     ELSE (SELECT sum(coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text,t.item->>'costUsd')::numeric)
       FROM jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,n)
       LEFT JOIN jobs.area_adjustment a ON a.run_id=b.run_id AND a.first_unit=b.first_unit AND a.task_id=(t.item->>'taskId')::uuid) END AS usd
   FROM jobs.area_batch b WHERE b.run_id=r.id) p $$;
-- The report counts the supplier of data only, a run whatever its own accounts are billed.
CREATE FUNCTION jobs.visibility_receipts(b jobs.visibility_batch,every boolean) RETURNS TABLE(usd numeric,lost numeric,missing bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT sum(q.actual_usd::numeric),sum(q.actual_usd::numeric) FILTER(WHERE q.failure IS NOT NULL),
  count(*) FILTER(WHERE q.finished_at IS NULL OR q.failure='unresolved' OR (q.failure IS NULL AND q.actual_usd IS NULL))
 FROM jobs.visibility_ask a JOIN data.visibility_run q ON q.workspace_id=b.workspace_id AND q.prompt=a.prompt
  AND q.provider=a.provider AND q.plan=b.id
 WHERE a.run_id=b.id AND b.payer='operator' AND (every OR billing.visibility_supplied(a.provider))
  AND q.sent_at IS NOT NULL AND q.receipt->>'simulated' IS DISTINCT FROM 'true' $$;
-- What the supplier bills an account of its own for one run of a grid, of questions to AI
-- assistants, of a research or of a check. Like every purchase only for people who may buy, and
-- unknown until the receipt is there. Through Connect the amount in euros counts instead.
CREATE FUNCTION jobs.run_supplier_usd(team uuid,w uuid,run_kind text,run uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('maximum',trim_scale(x.most)::text,'actual',trim_scale(x.usd)::text) FROM (
  SELECT c.quoted_external_usd::numeric AS most,p.usd FROM jobs.area_run r JOIN jobs.area_schedule c ON c.id=r.schedule_id
   CROSS JOIN LATERAL jobs.area_receipts(r) p
  WHERE run_kind='area' AND r.id=run AND r.workspace_id=w AND r.organization_id=team AND c.channel='selfhost' AND c.simulated IS FALSE
  UNION ALL
  SELECT NULL,p.usd FROM jobs.visibility_batch b CROSS JOIN LATERAL jobs.visibility_receipts(b,true) p
  WHERE run_kind='visibility' AND b.id=run AND b.workspace_id=w AND b.organization_id=team AND b.finished_at IS NOT NULL AND p.missing=0
  UNION ALL
  SELECT q.external_usd::numeric,CASE WHEN q.finished_at IS NOT NULL AND q.failure IS DISTINCT FROM 'unresolved' THEN q.actual_usd::numeric END
  FROM data.visibility_run q WHERE run_kind='visibility' AND q.id=run AND q.workspace_id=w AND q.maximum_cents=0 AND q.sent_at IS NOT NULL
   AND q.receipt->>'simulated' IS DISTINCT FROM 'true' AND NOT EXISTS(SELECT FROM jobs.visibility_batch b WHERE b.id=q.plan)
  UNION ALL
  SELECT NULL,sum((l.receipt->>'usd')::numeric) FROM data.discovery_task t JOIN billing.discovery_lines l ON l.task_id=t.id
   AND l.provider='dataforseo' AND (NOT l.operator_only OR billing.supplier_balance_visible(team))
  WHERE run_kind='discovery' AND t.id=run AND t.workspace_id=w AND t.organization_id=team AND t.finished_at IS NOT NULL AND t.state<>'unresolved'
  HAVING count(*) FILTER(WHERE l.receipt->>'usd' IS NULL AND l.cost_eur IS DISTINCT FROM 0)=0
  UNION ALL
  SELECT o.external_usd,CASE WHEN o.settled_at IS NOT NULL AND jobs.check_result(o)<>'unclear' THEN
   (SELECT coalesce(sum(k.actual_usd),0) FROM jobs.check_call k WHERE k.order_id=o.id) END
  FROM jobs.check_order o WHERE run_kind='domainCheck' AND o.id=run AND o.organization_id=team AND o.workspace_id IS NOT DISTINCT FROM w
   AND o.payer='operator' AND NOT o.simulated) x
 WHERE session_user='cf_app' AND app.service_mode()='selfhost' AND (x.most IS NOT NULL OR x.usd IS NOT NULL)
  AND CASE WHEN w IS NULL THEN EXISTS(SELECT FROM billing.spending_caller(team)) ELSE jobs.run_costs(w) OR app.preferences(w)->>'canBuy'='true' END
  AND NOT EXISTS(SELECT FROM billing.connect_order c WHERE c.id=run) $$;

DO $$ DECLARE r record; source text; BEGIN
 FOR r IN SELECT * FROM (VALUES
  -- A program confirms a grid only inside its purchase, checked by jobs.lock_area_buyer.
  ('jobs.quote_area_schedule(uuid,text,bigint)','app.config(''credential'')::jsonb->>''kind'' IS DISTINCT FROM ''session''',
   'app.person_or_grant(w) IS NOT TRUE'),
  ('jobs.quote_area_schedule(uuid,text,bigint)','PERFORM app.lock_management(w,false);','PERFORM jobs.lock_area_buyer(w);'),
  ('jobs.copy_area_grid(uuid,uuid,integer,jsonb,jsonb)','PERFORM app.lock_management(w,false);','PERFORM jobs.lock_area_buyer(w);'),
  ('jobs.change_area_schedule(uuid,jsonb,jsonb)','PERFORM app.lock_management(w,false);','PERFORM jobs.lock_area_buyer(w);'),
  -- What else a program may do stays as it is, whichever migration opened it.
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)','(app.channel()<>''app'' AND ','(app.channel()<>''app'' AND action_name IS DISTINCT FROM ''activate'' AND '),
  ('jobs.edit_area_schedule(uuid,jsonb,jsonb)','IF app.channel()=''app'' THEN PERFORM app.lock_management(w,false); END IF;',
   'IF app.channel()=''app'' OR action_name=''activate'' THEN PERFORM jobs.lock_area_buyer(w); END IF;'),
  -- The account of a run.
  ('jobs.area_admit(jobs.area_schedule,bigint)','holds,next_check,surface)','holds,next_check,surface,account_hash)'),
  ('jobs.area_admit(jobs.area_schedule,bigint)','coalesce(c.config->>''surface'',''organic''))',
   'coalesce(c.config->>''surface'',''organic''),billing.cloud_metrics_profile((c.approved_rates->>''accountId'')::uuid))'),
  ('jobs.area_admit(jobs.area_schedule,bigint)','INSERT INTO jobs.area_run(schedule_id,','INSERT INTO jobs.area_run(id,schedule_id,'),
  ('jobs.area_admit(jobs.area_schedule,bigint)',' VALUES(c.id,c.workspace_id,',' VALUES(CASE WHEN c.maximum_runs=1 THEN c.id ELSE gen_random_uuid() END,c.id,c.workspace_id,'),
  -- A single grid was started by a person or a program.
  ('jobs.work_entries(uuid)','c.actor=s.actor,''schedule'',NULL','c.actor=s.actor,CASE WHEN c.source IS NULL AND c.config->>''grid''<>''point'' THEN ''schedule'' ELSE ''manual'' END,NULL'),
  -- What waits for its run is listed, and every run names the program that bought it.
  ('jobs.work_entries(uuid)',' LEFT JOIN billing.connect_order o ON o.id=r.id
',' LEFT JOIN billing.connect_order o ON o.id=r.id LEFT JOIN LATERAL app.order_buyer(r.id) b ON b.once
 UNION ALL
 SELECT c.id,''area'',CASE c.state WHEN ''active'' THEN ''queued'' WHEN ''blocked'' THEN ''failed'' ELSE ''cancelled'' END,c.confirmed_at,c.actor=s.actor,
  CASE WHEN c.source IS NULL AND c.config->>''grid''<>''point'' THEN ''schedule'' ELSE ''manual'' END,NULL,
  jsonb_build_object(''subject'',coalesce(c.config#>>''{business,name}'',c.config->>''location'',c.config#>>''{place,name}''),
   ''scheduleId'',c.id,''finishedAt'',CASE WHEN c.state<>''active'' THEN c.updated_at END,''done'',0,''total'',c.units_per_run,
   ''maximumCents'',CASE WHEN c.channel=''cloud'' THEN c.quoted_per_run_cents ELSE ceil(c.quoted_external_usd::numeric*(c.approved_rates->>''eurPerUsd'')::numeric*100) END,
   ''chargedCents'',CASE WHEN c.state<>''active'' THEN 0 END,''heldCents'',0,''reason'',c.reason,''nextCheckAt'',c.next_at,''cancellable'',c.state=''active''),
  b.buyer,b.client,b.kind
 FROM scope s CROSS JOIN LATERAL jobs.waiting_areas(s.id) c LEFT JOIN LATERAL app.order_buyer(c.id) b ON true
 WHERE s.keywords AND s.manages AND c.organization_id=s.team AND c.customer_id=s.customer
'),
  ('jobs.work_entries(uuid)','  NULL::uuid,NULL::text,NULL::text
','  b.buyer,b.client,b.kind
'),
  ('jobs.work_entries(uuid)','d.workspace_id=s.id AND d.id=t.run_id WHERE','d.workspace_id=s.id AND d.id=t.run_id LEFT JOIN LATERAL app.order_buyer(t.id) b ON true WHERE'),
  ('jobs.work_entries(uuid)','  NULL,NULL,NULL
','  b.buyer,b.client,b.kind
'),
  ('jobs.cancel_area_run(uuid,uuid)','SELECT * INTO c FROM jobs.area_schedule WHERE id=r.schedule_id;',
   'IF r.id IS NULL THEN SELECT * INTO c FROM jobs.waiting_areas(w) x WHERE x.id=run AND x.organization_id=team;
 ELSE SELECT * INTO c FROM jobs.area_schedule WHERE id=r.schedule_id; END IF;'),
  ('jobs.cancel_area_run(uuid,uuid)','RETURN CASE WHEN r.id IS NULL THEN','RETURN CASE WHEN c.id IS NULL THEN'),
  ('jobs.cancel_area_run(uuid,uuid)',' PERFORM jobs.lock_run(',' IF c.id IS NULL THEN RETURN ''not_found''; END IF;
 PERFORM jobs.lock_run('),
  -- Its run may have started in the meantime.
  ('jobs.cancel_area_run(uuid,uuid)',' SELECT * INTO STRICT r FROM jobs.area_run WHERE id=run FOR UPDATE;',' SELECT * INTO r FROM jobs.area_run WHERE id=run FOR UPDATE;
 IF r.id IS NULL THEN
   IF c.state<>''active'' THEN RETURN ''ended''; END IF;
   UPDATE jobs.area_schedule SET state=''ended'',next_at=NULL,version=version+1,updated_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE id=c.id;
   PERFORM app.changed(w);
   RETURN ''ok'';
 END IF;'),
  ('billing.area_needs(uuid,uuid)','billing.cloud_metrics_profile((s.approved_rates->>''accountId'')::uuid)',
   'coalesce(r.account_hash,billing.cloud_metrics_profile((s.approved_rates->>''accountId'')::uuid))'),
  ('data.area_run_shared(jobs.area_run)','billing.cloud_metrics_profile((s.approved_rates->>''accountId'')::uuid)','r.account_hash'),
  -- The account of an answer from Google. Other models have no supplier of data.
  ('jobs.open_visibility_batch(text,uuid,uuid,text,uuid,uuid[],integer,jsonb,integer,bigint,text)','CASE WHEN apps THEN account END',
   'CASE WHEN apps OR EXISTS(SELECT FROM jsonb_array_elements(agreed->''lines'') l WHERE billing.visibility_market(l->>''provider'')) THEN account END'),
  ('jobs.take_visibility_ask(text,uuid,jsonb)','price_version,eur_per_usd,external_usd,started_at)','price_version,eur_per_usd,external_usd,started_at,account_hash)'),
  ('jobs.take_visibility_ask(text,uuid,jsonb)','b.price_version,q.offer->>''eurPerUsd'',q.offer->>''maximumUsd'',now_ms)',
   'b.price_version,q.offer->>''eurPerUsd'',q.offer->>''maximumUsd'',now_ms,CASE WHEN billing.visibility_market(q.provider) THEN q.offer->>''account'' END)'),
  ('data.take_visibility(jsonb,uuid,uuid,integer,text,text,text,integer,integer,text,text,uuid)','maximum_cents,price_version,eur_per_usd,external_usd,started_at',
   'maximum_cents,price_version,eur_per_usd,external_usd,started_at,account_hash'),
  ('data.take_visibility(jsonb,uuid,uuid,integer,text,text,text,integer,integer,text,text,uuid)','max_cents,ver,eur_usd,ext_usd,at_ms
 );','max_cents,ver,eur_usd,ext_usd,at_ms,CASE WHEN billing.visibility_market(provider_name) THEN
   (SELECT max(x->>''account'') FROM jsonb_array_elements(offers_json) x WHERE x->>''provider''=provider_name) END
 );'),
  ('billing.visibility_permitted(uuid,uuid,text,uuid)','     -- The apps answer through an order that names its account.',
   '     OR (channel IN (''api'',''mcp'') AND r.account_hash IS NOT NULL AND billing.supplier_permitted(app.config(''org'')::uuid,w,app.config(''epoch'')::uuid,
       r.account_hash,''visibility'',channel,coalesce(recipient,app.market_recipient(w,channel))) IS TRUE)
     -- The apps answer through an order that names its account.'),
  -- The set of all answers asks the same for each account at once.
  ('data.visibility_open()','x.hash,''visibility_app'',way,app.market_recipient(w,way)))','x.hash,''visibility_app'',way,app.market_recipient(w,way))),
 google AS MATERIALIZED (SELECT x.hash FROM (SELECT DISTINCT v.account_hash AS hash FROM data.visibility_run v
     WHERE v.workspace_id=w AND v.account_hash IS NOT NULL) x
   WHERE billing.supplier_permitted(app.config(''org'')::uuid,w,app.config(''epoch'')::uuid,x.hash,''visibility'',way,app.market_recipient(w,way)) IS TRUE)'),
  ('data.visibility_open()','    OR EXISTS(SELECT FROM jobs.visibility_task t','    OR r.account_hash IN (SELECT hash FROM google)
    OR EXISTS(SELECT FROM jobs.visibility_task t'),
  -- A run with questions to Google needs the agreement for its account. Its needs without a
  -- supplier only say that some sale has to be open, which the purchase itself checks.
  ('jobs.agent_shares(app.access_grant,uuid,jsonb,jsonb)','WHERE NOT jobs.order_simulated(q->>''source'',(q->>''id'')::uuid)',
   'WHERE NOT jobs.order_simulated(q->>''source'',(q->>''id'')::uuid)
       AND NOT (n.supplier IS NULL AND EXISTS(SELECT FROM jobs.visibility_batch b WHERE (q->>''id'')::uuid IN (b.id,b.rest_id)))
   UNION ALL SELECT ''dataforseo'',''visibility'',b.account_hash FROM jsonb_array_elements(quotes) q
     JOIN jobs.visibility_batch b ON q->>''source''=''visibility'' AND (q->>''id'')::uuid IN (b.id,b.rest_id) AND b.organization_id=g.organization_id
     WHERE EXISTS(SELECT FROM jobs.visibility_ask a WHERE a.run_id=b.id AND billing.visibility_market(a.provider)
       AND a.state=CASE WHEN (q->>''id'')::uuid=b.id THEN ''waiting'' ELSE ''unresolved'' END)'),
  ('app.mandate_left(app.grant_mandate,bigint)','m.per_period_cents-p.charged-p.held','m.per_period_cents-p.charged-p.held-jobs.agent_grids_rest(m.grant_id)'),
  ('app.connection_budget(uuid,uuid)','''reservedCents'',p.held','''reservedCents'',p.held+jobs.agent_grids_rest(key_id)'),
  ('app.connection_spending(uuid)','''usedCents'',u.charged+u.held','''usedCents'',u.charged+u.held+jobs.agent_grids_rest(g.id)'),
  -- A single measurement of a grid is no schedule, and nothing is charged before its run starts.
  ('jobs.agent_purchase_view(jobs.agent_offer,bigint)','(SELECT CASE WHEN u.held=0 THEN u.charged END',
   '(SELECT CASE WHEN u.held=0 AND NOT (o.plan IS NULL AND EXISTS(SELECT FROM jobs.agent_order l JOIN jobs.area_schedule c ON c.id=l.order_id
     WHERE l.offer_id=o.id AND l.source=''schedule'' AND c.state=''active'')) THEN u.charged END'),
  ('jobs.agent_purchase_view(jobs.agent_offer,bigint)','WHERE x.offer_id=o.id AND x.source=''schedule'')','WHERE x.offer_id=o.id AND x.source=''schedule'' AND o.plan IS NOT NULL)'),
  ('jobs.agent_purchase_view(jobs.agent_offer,bigint)','x.source<>''schedule'' ORDER BY',
   '(x.source<>''schedule'' OR o.plan IS NULL AND NOT EXISTS(SELECT FROM jobs.agent_order y WHERE y.offer_id=o.id AND y.source=''area'')) ORDER BY'),
  -- The same for the spending report: a person or a program started it.
  ('billing.spending_usage(uuid,bigint,bigint)','s.config->>''grid''<>''point'' AS planned','s.config->>''grid''<>''point'' AND s.source IS NULL AS planned'),
  ('billing.spending_research(uuid,bigint,bigint)','s.config->>''grid'' IS DISTINCT FROM ''point''','s.config->>''grid'' IS DISTINCT FROM ''point'' AND s.source IS NULL'),
  ('billing.spending_usage(uuid,bigint,bigint)','(SELECT CASE WHEN r.state NOT IN (''running'',''unresolved'')
       AND bool_or(p.usd IS NULL) IS NOT TRUE THEN coalesce(sum(p.usd),0) END AS usd,
       nullif(sum(p.open_usd),0) AS open_usd,coalesce(sum(p.open_usd),0)>0 AS given_up FROM (
       SELECT b.cost_usd*(b.skipped_at IS NOT NULL)::int AS open_usd,CASE WHEN b.skipped_at IS NOT NULL THEN 0 ELSE (SELECT sum(coalesce(b.confirmed_usd->>(t.n::int-1),a.cost_usd::text,t.item->>''costUsd'')::numeric)
         FROM jsonb_array_elements(b.tickets) WITH ORDINALITY t(item,n)
         LEFT JOIN jobs.area_adjustment a ON a.run_id=b.run_id AND a.first_unit=b.first_unit
           AND a.task_id=(t.item->>''taskId'')::uuid) END AS usd
       FROM jobs.area_batch b WHERE b.run_id=r.id) p) i','jobs.area_receipts(r) i'),
  ('billing.spending_visibility(uuid,bigint,bigint)','(SELECT sum(q.actual_usd::numeric) AS usd,sum(q.actual_usd::numeric) FILTER(WHERE q.failure IS NOT NULL) AS lost,
     count(*) FILTER(WHERE q.finished_at IS NULL OR q.failure=''unresolved'' OR (q.failure IS NULL AND q.actual_usd IS NULL)) AS missing
   FROM jobs.visibility_ask a JOIN data.visibility_run q ON q.workspace_id=b.workspace_id AND q.prompt=a.prompt
     AND q.provider=a.provider AND q.plan=b.id
   WHERE a.run_id=b.id AND b.payer=''operator'' AND billing.visibility_supplied(a.provider)
     AND q.sent_at IS NOT NULL AND q.receipt->>''simulated'' IS DISTINCT FROM ''true'') g','jobs.visibility_receipts(b,false) g')
  ) v(routine,old,new) LOOP
   source:=pg_get_functiondef(r.routine::regprocedure);
   IF cardinality(string_to_array(source,r.old))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %: %',r.routine,r.old; END IF;
   EXECUTE replace(source,r.old,r.new);
 END LOOP;
END $$;

DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['jobs.waiting_areas(uuid)','jobs.area_buyer(uuid)','jobs.lock_area_buyer(uuid)','jobs.area_room(uuid,bigint)','jobs.same_area(jsonb,jsonb)','jobs.area_busy(uuid,uuid,jsonb)','jobs.agent_grids_rest(uuid)',
   'data.visibility_asked(uuid,uuid[],bigint)','data.running_questions(uuid,jsonb)','jobs.check_room(uuid,uuid)',
   'jobs.area_receipts(jobs.area_run)','jobs.visibility_receipts(jobs.visibility_batch,boolean)','jobs.run_supplier_usd(uuid,uuid,text,uuid)'] LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker',name);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION jobs.area_buyer(uuid),jobs.area_room(uuid,bigint),jobs.area_busy(uuid,uuid,jsonb),
 data.visibility_asked(uuid,uuid[],bigint),data.running_questions(uuid,jsonb),jobs.check_room(uuid,uuid),
 jobs.run_supplier_usd(uuid,uuid,text,uuid) TO cf_app;
