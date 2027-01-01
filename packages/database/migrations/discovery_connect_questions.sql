-- Only a committed cell may acknowledge delivery. Fetch remains repeatable.
CREATE FUNCTION billing.confirm_question(gid uuid,installation_id uuid,key text,op uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE s billing.connect_sale;
BEGIN
 s:=billing.connect_own_sale(gid,installation_id,key,op);
 UPDATE billing.connect_part SET served_at=coalesce(served_at,billing.now_ms())
 WHERE sale_id=s.id AND s.state='sent' AND s.product='text' AND n=1 AND path='text/questions'
   AND state='answered' AND answer IS NOT NULL;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION billing.confirm_question(uuid,uuid,text,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION billing.confirm_question(uuid,uuid,text,uuid) TO cf_app;

-- One independently priced text sale for each question. Only the relay owns the instructions.
CREATE FUNCTION data.reserve_questions(t data.discovery_task,at_ms bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE terms jsonb; binding jsonb:=t.plan->'binding'; amount integer; n integer; ref uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('cf.provider.dataforseo'));
 terms:=jobs.connect_text_offer(t.workspace_id,'review');
 amount:=(t.plan#>>'{models,0,maximumCents}')::integer;
 IF (terms IS NOT NULL AND binding->'grantId'=terms->'grantId' AND binding->'payer'=terms->'payer'
   AND binding->'priceVersion'=terms->'priceVersion' AND binding->'revision'=terms->'revision'
   AND binding->'rulesRevision'=terms#>'{rules,revision}' AND binding->>'priceHash'~'^[0-9a-f]{64}$'
   AND t.expires_at<=(terms->>'validUntil')::bigint AND amount BETWEEN 1 AND 100
   AND t.maximum_cents=amount*jsonb_array_length(t.plan->'prompts')
   AND t.maximum_cents<=(terms->>'availableCents')::integer
   AND amount=ceil((binding->>'usd')::numeric*100*(SELECT (l.status#>>'{tariff,eurPerUsd}')::numeric
     FROM billing.connect_local l WHERE l.grant_id=(terms->>'grantId')::uuid))) IS NOT TRUE THEN RETURN false; END IF;
 FOR n IN 0..jsonb_array_length(t.plan->'prompts')-1 LOOP
   ref:=data.discovery_meter(t.id,n);
   IF billing.connect_order_open(ref,t.organization_id,'discovery','text',amount,at_ms)<>'ok' THEN RETURN false; END IF;
   UPDATE billing.connect_order SET usd=(binding->>'usd')::numeric,price_version=(terms->>'priceVersion')::integer,
     text_intent=jsonb_build_object('task',t.id,'step',n,'buyer',app.session_digest(),'stamp',app.config('stamp'))
   WHERE id=ref AND grant_id=(terms->>'grantId')::uuid AND organization_id=t.organization_id AND state='open'
     AND source='discovery' AND product='text' AND text_intent IS NULL;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END LOOP;
 RETURN true;
END $$;

CREATE FUNCTION data.discovery_ai_current(task uuid,held_lease uuid,at_step integer) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.discovery_task t
   JOIN billing.connect_order o ON o.id=data.discovery_meter(t.id,at_step) AND o.organization_id=t.organization_id
   JOIN billing.connect_grant g ON g.id=o.grant_id JOIN billing.connect_local l ON l.grant_id=g.id
   JOIN billing.connect_share h ON h.grant_id=g.id AND h.organization_id=o.organization_id
   JOIN app.workspace w ON w.id=t.workspace_id AND w.organization_id=t.organization_id AND w.customer_id=t.customer_id
   JOIN LATERAL app.authority(t.actor,w.id) a ON a.site=w.id AND a.org=w.organization_id AND a.customer=w.customer_id
   JOIN app.membership m ON m.organization_id=w.organization_id AND m.user_id=t.actor
   WHERE data.discovery_ai_process() AND t.id=task AND t.lease=held_lease AND t.state='running'
     AND t.kind='fanout' AND t.plan->>'channel'='connect' AND t.lease_until>billing.now_ms()
     AND t.plan->>'epoch'=(SELECT epoch::text FROM app.installation)
     AND o.source='discovery' AND o.product='text' AND o.state='open' AND o.text_intent->>'task'=t.id::text
     AND o.maximum=(t.plan#>>'{models,0,maximumCents}')::int AND o.usd=(t.plan#>>'{binding,usd}')::numeric
     AND o.grant_id=(t.plan#>>'{binding,grantId}')::uuid AND o.price_version=(t.plan->>'priceVersion')::int
     AND a.writable AND a.stamp=o.text_intent->>'stamp' AND m.active
     AND (m.role IN ('owner','admin') OR m.level IN ('manage','edit'))
     AND NOT jobs.buyer_signed_off(t.actor,o.text_intent->>'buyer',t.accepted_at)
     AND jobs.buyer_may_spend(w.id,w.organization_id,w.customer_id,t.actor,t.maximum_cents)
     AND jobs.agent_may_send('discovery',t.id) AND NOT app.closed_to(w.id,t.actor)
     AND app.agents_enabled(w.organization_id,w.id)
     AND NOT EXISTS(SELECT FROM app.organization org CROSS JOIN app.installation i
       WHERE org.id=w.organization_id AND 'keywords'=ANY(org.disabled_modules||i.disabled_modules||app.setup_hidden(w.id)))
     AND app.agent_model_rules()->'revision'=t.plan#>'{binding,rulesRevision}'
     AND app.agent_model_choice(w.organization_id)->'revision'=t.plan#>'{binding,revision}'
     AND billing.text_link(g,l,billing.now_ms()) AND o.price_version=(l.status#>>'{tariff,priceVersion}')::integer
     AND g.label=t.plan#>>'{binding,payer}' AND l.status->>'stopped' IS NULL
   FOR SHARE OF t,g,l,h)
$$;

-- The local service receives a EUR receipt, never the relay's supplier invoice.
CREATE FUNCTION data.discovery_ai_settle(task uuid,held_lease uuid,at_step integer,sale uuid,cents integer,outcome text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; ref uuid:=data.discovery_meter(task,at_step);
BEGIN
 IF data.discovery_ai_process() IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND lease=held_lease AND state='running'
   AND lease_until>billing.now_ms() AND kind='fanout' AND plan->>'channel'='connect' FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM billing.connect_order o JOIN data.discovery_send s ON s.task_id=t.id
    WHERE o.id=ref AND o.organization_id=t.organization_id AND o.grant_id=(t.plan#>>'{binding,grantId}')::uuid
      AND o.state='open' AND o.source='discovery' AND o.product='text' AND o.text_intent->>'task'=t.id::text
      AND cents BETWEEN 0 AND o.maximum AND (sale IS NOT NULL OR (cents=0 AND outcome='failed'))
      AND s.step=at_step AND s.part=0 AND s.state='sent' AND s.maximum_eur*100=o.maximum)
 THEN RETURN false; END IF;
 RETURN billing.connect_order_close(ref,sale,cents,outcome,billing.now_ms());
END $$;
REVOKE ALL ON FUNCTION data.reserve_questions(data.discovery_task,bigint),
 data.discovery_ai_current(uuid,uuid,integer),data.discovery_ai_settle(uuid,uuid,integer,uuid,integer,text)
 FROM PUBLIC,cf_worker,cf_app;
GRANT EXECUTE ON FUNCTION data.discovery_ai_current(uuid,uuid,integer),
 data.discovery_ai_settle(uuid,uuid,integer,uuid,integer,text) TO cf_app;

-- The normal worker can also close a pending sale after cancellation or lease exhaustion.
CREATE FUNCTION data.discovery_question_closed(o billing.connect_order,sale uuid,cents integer,at_ms bigint)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE task uuid:=(o.text_intent->>'task')::uuid; n integer:=(o.text_intent->>'step')::integer;
 t data.discovery_task; proof jsonb; total numeric; separate boolean;
BEGIN
 IF n IS NULL OR o.id IS DISTINCT FROM data.discovery_meter(task,n) THEN RAISE check_violation; END IF;
 IF cents>0 AND (o.text_intent->>'saved') IS DISTINCT FROM 'true' THEN RAISE check_violation; END IF;
 UPDATE billing.connect_order SET text_intent=jsonb_build_object('task',task) WHERE id=o.id AND organization_id=o.organization_id;
 proof:=jsonb_build_object('provider','openrouter','usd',NULL,
    'hash',encode(sha256(convert_to(jsonb_build_array(o.id,sale,cents)::text,'UTF8')),'hex'));
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND organization_id=o.organization_id
   AND kind='fanout' AND plan->>'channel'='connect' FOR UPDATE;
 IF NOT FOUND THEN
   UPDATE billing.discovery_archive_line SET receipt=proof,cost_eur=cents/100.0,operator_only=true,
     sender_hash=NULL,maximum_eur=NULL,maximum_usd=NULL
   WHERE task_id=task AND step=n AND part=0 AND sender_hash IS NOT NULL AND maximum_eur*100>=cents
     AND EXISTS(SELECT FROM billing.discovery_archive a WHERE a.id=task AND a.organization_id=o.organization_id);
   RETURN;
 END IF;
 separate:=t.state='cancelled' OR (t.state='unresolved' AND (t.held_cents=0 OR t.held_until<=at_ms));
 UPDATE data.discovery_send SET receipt=proof,cost_eur=cents/100.0,answered_at=at_ms,
   state='answered',operator_only=separate
 WHERE task_id=task AND step=n AND part=0 AND state='sent' AND maximum_eur*100=o.maximum;
 IF NOT FOUND THEN
   IF cents<>0 THEN RAISE check_violation; END IF;
   RETURN;
 END IF;
 IF t.state<>'unresolved' OR separate THEN RETURN; END IF;
 SELECT sum(cost_eur) INTO total FROM data.discovery_send WHERE task_id=task AND NOT operator_only;
 IF total*100 NOT BETWEEN t.charged_cents AND t.charged_cents+t.held_cents THEN RAISE check_violation; END IF;
 UPDATE data.discovery_task SET charged_cents=total*100,held_cents=0,held_until=NULL,
   issue=CASE WHEN (progress->>'delivered')::int=jsonb_array_length(plan->'prompts') THEN NULL ELSE issue END,
   state=CASE WHEN (progress->>'delivered')::int=jsonb_array_length(plan->'prompts') THEN 'completed'
      WHEN (progress->>'delivered')::int>0 THEN 'partial' ELSE 'failed' END,
   progress=progress||jsonb_build_object('confirmedEur',total::text,'openSends',0)
 WHERE id=task AND organization_id=o.organization_id;
 PERFORM data.settle_discovery_hold(task,(total*100)::integer,true,false);
END $$;
REVOKE ALL ON FUNCTION data.discovery_question_closed(billing.connect_order,uuid,integer,bigint) FROM PUBLIC,cf_worker,cf_app;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  -- An unacknowledged answer must not let an installation evade the loss limit.
  -- connect_text_dispatch.sql moved the losses into the version per product.
  ('billing.connect_losses_ok(uuid,bigint,text)',
   $a$CASE WHEN p.state='answered' THEN least(s.settled_at,s.touched_at+604800000)$a$,
   $b$CASE WHEN p.path='text/questions' AND p.state='answered' AND s.settled_at IS NULL THEN at_ms
     WHEN p.state='answered' THEN least(s.settled_at,s.touched_at+604800000)$b$),
  ('billing.connect_part_read(uuid,uuid,text,uuid,integer)',
   $a$IF p.state='answered' AND s.state='sent'$a$,
   $b$IF p.path<>'text/questions' AND p.state='answered' AND s.state='sent'$b$),
  ('billing.connect_orders_due()',
   $a$ELSE '{}'::jsonb END AS extra$a$,
   $b$WHEN o.source='discovery' AND o.product='text' AND o.text_intent->>'saved'='true'
       THEN '{"savedQuestion":true}'::jsonb ELSE '{}'::jsonb END AS extra$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
   $a$p_path IN ('text/brief','text/review')$a$,
   $b$(p_path IN ('text/brief','text/review') OR (p_path='text/questions' AND cardinality(own_tags)=0
     AND EXISTS(SELECT FROM billing.purchase_channel c JOIN app.installation i ON i.epoch=c.epoch
       WHERE c.channel='connect' AND c.supplier='openrouter' AND c.open)
     AND billing.agreement_covers('connect','openrouter',s.account_hash,'text','connect')))$b$),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)',
   $a$ELSIF t.plan->>'channel' IS DISTINCT FROM 'selfhost' THEN RETURN 'channel';$a$,
   $b$ELSIF t.kind='fanout' AND t.plan->>'channel'='connect' THEN
   IF app.channel() IS DISTINCT FROM 'app' THEN RETURN 'channel'; END IF;
 ELSIF t.plan->>'channel' IS DISTINCT FROM 'selfhost' THEN RETURN 'channel';$b$),
  ('data.admit_discovery_budget(uuid,uuid,uuid,integer,integer)',
   $a$FOR b IN SELECT x.* FROM billing.budget x$a$,
   $b$IF t.kind='fanout' AND t.plan->>'channel'='connect' THEN
     IF data.reserve_questions(t,now_ms) IS NOT TRUE THEN RAISE SQLSTATE 'CF001'; END IF;
   END IF;
   FOR b IN SELECT x.* FROM billing.budget x$b$),
  ('data.discovery_cents(jsonb,numeric)',
   $a$coalesce(billing.channel_markup(plan->>'channel'),0)$a$,
   $b$CASE WHEN plan->>'meter'='ai' AND plan->>'channel'='connect' THEN 0
     ELSE coalesce(billing.channel_markup(plan->>'channel'),0) END$b$),
  ('data.discovery_intent(uuid,uuid,integer,integer,numeric)',
   $a$RETURN data.discovery_record_intent$a$,
   $b$IF t.plan->>'channel'='connect' AND (t.expires_at<=billing.now_ms() OR data.discovery_ai_current(task,held_lease,at_step) IS NOT TRUE)
   THEN RETURN 'revoked'; END IF;
 RETURN data.discovery_record_intent$b$),
  -- After connect_local_volume.sql, which also covers the parts of a target check.
  ('billing.connect_orders_due()',
   $a$AND (d.id=o.id OR (d.kind='target_check'$a$,
   $b$AND (d.id=coalesce((o.text_intent->>'task')::uuid,o.id) OR (d.kind='target_check'$b$),
  ('billing.connect_order_close(uuid,uuid,integer,text,bigint)',
   $a$sale_id=sale WHERE id=oid;$a$,
   $b$sale_id=sale WHERE id=oid;
 IF o.source='discovery' AND o.product='text' AND o.text_intent ? 'task' THEN
   PERFORM data.discovery_question_closed(o,sale,cents,at_ms);
 END IF;$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;

-- Reconcile a local EUR receipt against its settled Connect order. No invented USD cost.
CREATE FUNCTION billing.discovery_question_proof(s billing.discovery_proofs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM billing.connect_order o WHERE o.id=data.discovery_meter(s.task_id,s.step)
   AND o.source='discovery' AND o.product='text' AND o.state<>'open' AND o.charged=100*s.cost_eur
   AND (o.sale_id IS NOT NULL OR (o.state='failed' AND o.charged=0))
   AND s.provider='openrouter' AND s.part=0 AND s.receipt->>'hash'=
     encode(sha256(convert_to(jsonb_build_array(o.id,o.sale_id,o.charged)::text,'UTF8')),'hex'))
$$;
REVOKE ALL ON FUNCTION billing.discovery_question_proof(billing.discovery_proofs) FROM PUBLIC,cf_worker,cf_app;

CREATE OR REPLACE VIEW billing.discovery_invoices WITH (security_invoker=true) AS
 SELECT d.id,d.organization_id,d.workspace_id,d.kind,d.accepted_at,d.finished_at,d.maximum_cents,
   d.charged_cents,d.held_cents,d.held_until,parts.open,
   d.finished_at IS NULL OR parts.open>0 OR (d.state='unresolved' AND NOT parts.supplement) AS pending,
   CASE WHEN d.charged_cents IS NOT NULL AND parts.open=0 THEN ceil(parts.total*100)::integer END AS operator_cents,
   d.charged_cents IS NULL OR (d.charged_cents=least(d.maximum_cents,ceil(parts.confirmed*(100+CASE WHEN app.service_mode()='cloud'
       THEN billing.channel_markup('cloud') ELSE 0 END)))
     AND d.confirmed=parts.confirmed
     AND (d.kind='fanout' OR app.service_mode()='cloud' OR (u.id IS NOT NULL AND (u.cost_cents=ceil(100*parts.total) OR parts.open>0)))) IS TRUE AS valid,
   parts.lines
 FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
 LEFT JOIN app.provider_usage u ON u.id=d.id
 CROSS JOIN LATERAL (
   SELECT count(*) FILTER (WHERE s.sender_hash IS NOT NULL OR (s.cost_eur>0 AND
       (s.receipt->>'hash' IS NULL OR s.receipt->>'provider'<>s.provider OR CASE WHEN s.provider='seranking' THEN
          s.cost_eur IS DISTINCT FROM (s.receipt->>'credits')::numeric*(s.receipt->>'eurPer1000Units')::numeric/1000
          ELSE s.receipt->>'usd' IS NULL AND NOT billing.discovery_question_proof(s) END)))::int AS open,
     bool_or(s.operator_only) AS supplement,coalesce(sum(s.cost_eur),0) AS total,
     coalesce(sum(s.cost_eur) FILTER (WHERE NOT s.operator_only),0) AS confirmed,
     jsonb_agg(jsonb_build_object('provider',s.provider,'eur',s.cost_eur::text,'rate',s.rate,
       'hash',CASE WHEN s.receipt->>'provider'=s.provider THEN s.receipt->>'hash' END,
       'usd',CASE WHEN s.sender_hash IS NULL AND s.receipt->>'provider'=s.provider AND s.receipt->>'hash' IS NOT NULL
         THEN s.receipt->>'usd' END) || CASE WHEN s.receipt->>'provider'='seranking' THEN
           jsonb_build_object('credits',s.receipt->'credits') ELSE '{}'::jsonb END ORDER BY s.step,s.part) AS lines
   FROM billing.discovery_proofs s WHERE s.task_id=d.id HAVING count(*)>0
 ) parts;

-- No external sale can exist without a durable send intent.
CREATE FUNCTION data.release_unused_questions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ref uuid;
BEGIN
 FOR ref IN SELECT o.id FROM billing.connect_order o
   WHERE o.organization_id=NEW.organization_id AND o.source='discovery' AND o.product='text'
     AND o.state='open' AND o.text_intent->>'task'=NEW.id::text
     AND NOT EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=NEW.id
       AND s.step=(o.text_intent->>'step')::int)
 LOOP
   PERFORM billing.connect_order_close(ref,NULL,0,'failed',billing.now_ms());
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.release_unused_questions() FROM PUBLIC,cf_worker,cf_app;
CREATE TRIGGER release_unused_questions AFTER UPDATE OF finished_at ON data.discovery_task
 FOR EACH ROW WHEN (NEW.kind='fanout' AND NEW.plan->>'channel'='connect'
   AND OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL)
 EXECUTE FUNCTION data.release_unused_questions();

-- Keep the acknowledgement available even after cancellation or archival.
CREATE FUNCTION data.mark_question_saved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE billing.connect_order o SET text_intent=o.text_intent||'{"saved":true}'::jsonb
 FROM data.discovery_task t JOIN data.discovery_send s ON s.task_id=t.id AND s.state='sent' AND s.part=0
 WHERE t.id=NEW.order_id AND t.workspace_id=NEW.workspace_id AND t.run_id=NEW.run_id
   AND t.kind='fanout' AND t.plan->>'channel'='connect' AND t.state='running'
   AND t.plan->'prompts'->s.step->>'text'=NEW.prompt AND t.plan#>>'{models,0,model}'=NEW.model
   AND o.id=data.discovery_meter(t.id,s.step) AND o.organization_id=t.organization_id
   AND o.source='discovery' AND o.product='text' AND o.state='open' AND o.text_intent->>'task'=t.id::text;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.mark_question_saved() FROM PUBLIC,cf_app,cf_worker;
CREATE TRIGGER mark_question_saved AFTER INSERT ON data.discovery_fanout
 FOR EACH ROW WHEN (NEW.state IN ('stated','no_search')) EXECUTE FUNCTION data.mark_question_saved();

-- Attribute a question to its original research even after the run was archived.
CREATE FUNCTION billing.connect_ai_work(team uuid,from_ms bigint,as_of bigint)
RETURNS TABLE(id uuid,tool text,site uuid,customer uuid,who text,planned boolean,link text,client text,
 started bigint,ended bigint,result text,unit text,size bigint,direct boolean,usd numeric,lost numeric,open_usd numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH parts AS (
   SELECT c.source,c.accepted_at,c.settled_at,c.state,c.charged,
     coalesce(CASE WHEN c.source='discovery' AND c.product='text' THEN (c.text_intent->>'task')::uuid END,v.batch_id,x.id,c.id) AS job
   FROM billing.connect_order c LEFT JOIN billing.connect_visibility v ON v.order_id=c.id
   LEFT JOIN LATERAL (
     SELECT e.id FROM data.visibility_exploration e CROSS JOIN LATERAL jsonb_array_elements(e.providers) p
     WHERE c.source='visibility' AND v.batch_id IS NULL AND e.organization_id=team
       AND data.exploration_reference(e.id,p->>'provider')=c.id LIMIT 1
   ) x ON true
   WHERE c.organization_id=team AND c.accepted_at<=as_of AND (c.settled_at IS NULL OR c.settled_at>=from_ms)
     AND (c.source IN ('visibility','agent') OR (c.source='discovery' AND c.product='text'))
 ), paid AS (
   SELECT job,source,min(accepted_at) AS started,
     CASE WHEN bool_and(settled_at IS NOT NULL AND settled_at<=as_of) THEN max(settled_at) END AS ended,
     CASE WHEN bool_or(state='unresolved') THEN 'unclear' WHEN bool_and(state='complete') THEN 'delivered'
       WHEN bool_or(state='complete') THEN 'partial' ELSE 'none' END AS result
   FROM parts GROUP BY job,source
 )
 SELECT p.job,p.source,j.site,coalesce(j.customer,w.customer_id),r.actor,false,r.grant_kind,r.grant_client,p.started,p.ended,p.result,
   NULL::text,NULL::bigint,true,NULL::numeric,NULL::numeric,NULL::numeric
 FROM paid p CROSS JOIN LATERAL (SELECT * FROM billing.booking_job(team,p.source,p.job) LIMIT 1) j
 LEFT JOIN app.workspace w ON w.id=j.site AND w.organization_id=team
 LEFT JOIN jobs.agent_run r ON p.source='agent' AND r.id=p.job AND r.organization_id=team
$$;
REVOKE ALL ON FUNCTION billing.connect_ai_work(uuid,bigint,bigint) FROM PUBLIC,cf_worker,cf_app;

DO $$
DECLARE edit record; source text;
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$c.charged,v.price_version,l.price_version AS latest,coalesce(v.batch_id,x.id,$a$,
   $b$c.charged,coalesce(v.price_version,c.price_version) AS price_version,l.price_version AS latest,
     coalesce(CASE WHEN c.source='discovery' AND c.product='text' THEN (c.text_intent->>'task')::uuid END,v.batch_id,x.id,$b$),
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$billing.booking_job(team,p.source,p.job)$a$,
   $b$billing.booking_job(team,CASE WHEN p.source='text' THEN 'brief' ELSE p.source END,p.job)$b$),
  -- PostgreSQL checks every step, so group by the purpose before selecting it.
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$GROUP BY p.job,1,p.source,p.settled_at/86400000$a$,
   $b$GROUP BY p.job,1,p.source,j.purpose,CASE WHEN p.source<>'discovery' THEN p.settled_at/86400000 END$b$),
  ('billing.connect_usage(uuid,bigint,bigint)',
   $a$min(p.settled_at),p.source,$a$,
   $b$min(p.settled_at),CASE WHEN p.source='text' THEN j.purpose ELSE p.source END,$b$),
  -- connect_local_volume.sql already continues this list on the next line.
  ('billing.connect_charge(uuid)',
   $a$SELECT order_key AS id$a$,
   $b$SELECT order_key AS id UNION ALL
     SELECT o.id FROM (SELECT d.organization_id,jsonb_array_length(d.plan->'prompts') AS prompts
       FROM data.discovery_task d WHERE d.id=order_key AND d.kind='fanout' AND d.plan->>'channel'='connect'
       UNION ALL SELECT d.organization_id,60 FROM billing.discovery_archive d WHERE d.id=order_key AND d.kind='fanout') t
     CROSS JOIN LATERAL generate_series(0,t.prompts-1) i
     JOIN billing.connect_order o ON o.id=data.discovery_meter(order_key,i) AND o.organization_id=t.organization_id
     WHERE o.source='discovery' AND o.product='text' AND o.text_intent->>'task'=order_key::text$b$),
  ('billing.spending_between(uuid,text,bigint,date)',
   $a$FROM work w LEFT JOIN money m ON m.id=w.id$a$,
   $b$FROM (SELECT * FROM work UNION ALL
     SELECT a.* FROM span s,billing.connect_ai_work(team,s.from_ms,as_of) a
       WHERE NOT EXISTS(SELECT FROM work x WHERE x.id=a.id)) w LEFT JOIN money m ON m.id=w.id$b$),
  ('billing.spending_between(uuid,text,bigint,date)',
   $a$AS connect) q ON d.direct$a$,
   $b$AS connect) q ON d.direct OR (NOT d.wallet AND d.tool IN ('visibility','agent','discovery'))$b$),
  -- Restored grants cannot collect. Keep the existing text and agent recovery paths.
  ('jobs.close_company_briefs()',
   $a$FOR ref IN SELECT o.id FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id$a$,
   $b$FOR ref IN SELECT o.id FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id
     WHERE billing.connect_abandoned(o,g) AND g.epoch<>app.config('epoch')::uuid
       AND o.source<>'text' AND (o.source<>'agent' OR NOT EXISTS(
         SELECT FROM jobs.agent_run r WHERE r.id=o.id AND r.organization_id=o.organization_id AND r.settled_at IS NULL))
     ORDER BY o.accepted_at,o.id LIMIT 100 FOR UPDATE OF o SKIP LOCKED LOOP
     PERFORM billing.connect_order_close(ref,NULL,0,'unresolved',billing.now_ms());
   END LOOP;
   FOR ref IN SELECT o.id FROM billing.connect_order o JOIN billing.connect_grant g ON g.id=o.grant_id$b$)
 ) v(name,marker,replacement) LOOP
   source:=pg_get_functiondef(edit.name::regprocedure);
   IF cardinality(string_to_array(source,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.name; END IF;
   EXECUTE replace(source,edit.marker,edit.replacement);
 END LOOP;
END $$;
