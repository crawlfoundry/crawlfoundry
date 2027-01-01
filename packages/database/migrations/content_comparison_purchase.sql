-- The preview belongs to the session. Programs use jobs.agent_offer.
CREATE TABLE jobs.comparison_purchase (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 actor text NOT NULL,
 buyer text NOT NULL,
 stamp text NOT NULL,
 epoch uuid NOT NULL,
 expires_at bigint NOT NULL,
 offer jsonb,
 request uuid,
 run uuid,
 ref uuid,
 plan jsonb,
 calls jsonb NOT NULL DEFAULT '{}',
 pending jsonb,
 sent_at bigint,
 ended text
);
CREATE INDEX comparison_purchase_run ON jobs.comparison_purchase(workspace_id,run);
CREATE INDEX comparison_purchase_expiry ON jobs.comparison_purchase(expires_at);
ALTER TABLE jobs.comparison_purchase ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.comparison_purchase FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON jobs.comparison_purchase TO cf_migrate USING (true) WITH CHECK(true);
REVOKE ALL ON jobs.comparison_purchase FROM PUBLIC,cf_app,cf_worker,cf_auth;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'jobs.comparison_purchase','erase','workspace_id=$1','organization_id=$1',
 'actor=$1','{}','content comparison purchases' FROM app.erasure_rule;

CREATE FUNCTION jobs.comparison_keyword(r data.content_comparison,p jobs.content_comparison_part)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('at',a.observed_at,'value',a.value)
 FROM data.keyword k JOIN data.keyword_reading a ON a.workspace_id=k.workspace_id AND a.keyword_id=k.id
 JOIN jobs.keyword_order o ON o.id=a.order_id AND o.workspace_id=k.workspace_id
 WHERE k.workspace_id=r.workspace_id AND k.normalized=r.phrase_key AND k.engine='google'
   AND (k.market,k.language,k.device,k.location)=(r.market,r.language,r.device,coalesce(r.location,''))
   AND a.kind='serp' AND a.source='provider' AND a.order_id=p.source_id AND p.state='stored' AND p.order_ref IS NULL
   AND o.organization_id=r.organization_id AND o.customer_id=r.customer_id AND o.epoch=r.epoch
   AND a.observed_at BETWEEN r.created_at-86400000 AND r.created_at
   AND ((a.value->>'depth')::int>=10 OR (a.value->>'whole'='true' AND (a.value->>'depth')::int>0))
 ORDER BY a.observed_at DESC LIMIT 1
$$;

CREATE FUNCTION jobs.comparison_visibility(w uuid,team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT team=app.config('org')::uuid AND data.comparison_scope(w,'buy') AND data.comparison_visibility(w)
$$;
CREATE FUNCTION jobs.comparison_models(w uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT app.agent_model_desk(s.organization_id) FROM app.workspace s
 WHERE s.id=w AND data.comparison_scope(w,'buy') AND s.organization_id=app.config('org')::uuid
   AND app.agents_enabled(s.organization_id,w)
$$;

CREATE FUNCTION jobs.comparison_pending(r data.content_comparison) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM jobs.content_comparison_part p
   LEFT JOIN jobs.comparison_purchase c ON c.workspace_id=p.workspace_id AND c.organization_id=p.organization_id
     AND c.run=p.comparison_id AND c.ref=p.order_ref AND c.request=p.request
   LEFT JOIN jobs.company_brief b ON b.workspace_id=p.workspace_id AND b.organization_id=p.organization_id
     AND b.id=p.order_ref AND b.source='comparison' AND b.customer_id=r.customer_id
   WHERE p.workspace_id=r.workspace_id AND p.organization_id=r.organization_id AND p.comparison_id=r.id
     AND (p.state='waiting' OR (p.state='unknown' AND p.kind<>'text')
       OR (p.kind='text' AND p.order_ref IS NOT NULL AND
         (c.ended IS NULL OR (NOT c.plan ? 'planId' AND b.settled_at IS NULL)))))
$$;

CREATE FUNCTION jobs.comparison_consent(w uuid,team uuid,k uuid,op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text:=app.config('actor'); session_key text:=app.session_digest(); t bigint:=billing.now_ms();
 a jobs.comparison_purchase; r data.content_comparison; o jobs.agent_offer; req uuid:=(q->>'request')::uuid;
 p jobs.content_comparison_part; valid bigint:=(q->>'expiresAt')::bigint;
BEGIN
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT data.comparison_scope(w,'buy')
    OR NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND organization_id=team) THEN RAISE insufficient_privilege; END IF;
 IF op='pending' THEN
   RETURN (SELECT to_jsonb(jobs.comparison_pending(v)) FROM data.content_comparison v
     WHERE v.workspace_id=w AND v.organization_id=team AND v.id=k AND data.comparison_visible(v));
 END IF;
 IF op='recovery' THEN
   RETURN jsonb_build_object('personal',EXISTS(SELECT FROM jobs.comparison_purchase c
     JOIN data.content_comparison v ON v.workspace_id=c.workspace_id AND v.organization_id=c.organization_id AND v.id=c.run
      WHERE c.workspace_id=w AND c.organization_id=team AND c.run=k AND c.actor=who AND c.buyer=session_key
       AND c.epoch=app.config('epoch')::uuid AND c.ended IS NULL AND c.plan ? 'planId' AND v.finished_at IS NULL
       AND v.actor=who AND v.buyer_hash=c.buyer AND v.stamp=c.stamp AND data.comparison_visible(v)),
     'answers',(SELECT e.id FROM jobs.content_comparison_part x JOIN data.visibility_exploration e
       ON e.workspace_id=x.workspace_id AND e.organization_id=x.organization_id AND e.id=x.order_ref
       JOIN data.content_comparison v ON v.workspace_id=x.workspace_id AND v.id=x.comparison_id AND v.organization_id=team
       WHERE x.workspace_id=w AND x.organization_id=team AND x.comparison_id=k AND x.current AND x.kind='answer'
         AND x.provider<>'google_ai_overview' AND e.actor=who AND e.state='unresolved' AND data.comparison_visible(v)
         AND data.comparison_visibility(w) AND (app.channel()='app' OR app.grant_allows(w,'ai_visibility','buy')) LIMIT 1));
 END IF;
 IF op IN ('program','run') THEN
   SELECT x.* INTO o FROM jobs.agent_offer x JOIN app.connected_customer() g ON g.grant_id=x.grant_id
     WHERE x.workspace_id=w AND x.organization_id=team AND x.kind='content.comparison' AND x.id=k
     AND x.epoch=app.config('epoch')::uuid;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF op='program' THEN RETURN o.terms->'order'; END IF;
   RETURN (SELECT to_jsonb(run) FROM jobs.comparison_purchase WHERE workspace_id=w AND organization_id=team AND id=k);
 END IF;
 IF op='bind' THEN
   SELECT * INTO r FROM data.content_comparison WHERE workspace_id=w AND organization_id=team
     AND id=(q->>'run')::uuid AND actor=who AND finished_at IS NULL AND epoch=app.config('epoch')::uuid FOR UPDATE;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO p FROM jobs.content_comparison_part WHERE workspace_id=w AND organization_id=team AND comparison_id=r.id
     AND kind='text' AND current AND request=req AND actor=who;
   IF NOT FOUND OR (p.order_ref IS NOT NULL)<>(q->'plan'<>'null'::jsonb)
     OR q#>'{plan,connect,opened}' IS NOT NULL THEN RAISE insufficient_privilege; END IF;
   o:=jobs.agent_purchase();
   IF o.id IS NOT NULL THEN
     IF o.id<>k OR o.workspace_id<>w OR o.organization_id<>team OR o.kind<>'content.comparison'
        OR o.terms#>'{order,text}' IS DISTINCT FROM q->'plan' THEN RAISE insufficient_privilege; END IF;
     INSERT INTO jobs.comparison_purchase(id,workspace_id,organization_id,actor,buyer,stamp,epoch,expires_at,request,run,ref,plan)
       VALUES(k,w,team,who,r.buyer_hash,r.stamp,r.epoch,r.expires_at,req,r.id,p.order_ref,nullif(q->'plan','null'));
   ELSE
     UPDATE jobs.comparison_purchase SET request=req,run=r.id,ref=p.order_ref,plan=nullif(q->'plan','null'),expires_at=r.expires_at
       WHERE id=k AND workspace_id=w AND organization_id=team AND actor=who AND run IS NULL AND buyer=session_key
       AND stamp=r.stamp AND epoch=r.epoch AND expires_at>billing.now_ms() AND offer->'text'=q->'plan';
     IF NOT FOUND THEN RAISE SQLSTATE 'CF410'; END IF;
   END IF;
   RETURN 'true';
 END IF;
 IF app.channel()<>'app' OR session_key IS NULL THEN RAISE insufficient_privilege; END IF;
 IF op='preview' THEN
   IF valid<=t OR valid>t+300000 OR octet_length(q::text)>262144 THEN RAISE SQLSTATE 'CF410'; END IF;
   DELETE FROM jobs.comparison_purchase WHERE workspace_id=w AND organization_id=team AND actor=who AND run IS NULL
    AND id IN (SELECT id FROM jobs.comparison_purchase WHERE workspace_id=w AND organization_id=team AND actor=who
      AND run IS NULL ORDER BY expires_at DESC OFFSET 99);
   INSERT INTO jobs.comparison_purchase(id,workspace_id,organization_id,actor,buyer,stamp,epoch,expires_at,offer)
    VALUES(k,w,team,who,session_key,app.config('stamp'),app.config('epoch')::uuid,valid,q->'order');
   RETURN 'true';
 ELSIF op='take' THEN
   PERFORM FROM data.content_comparison v JOIN jobs.comparison_purchase c ON c.run=v.id
     AND c.workspace_id=v.workspace_id AND c.organization_id=v.organization_id
     WHERE c.id=k AND c.workspace_id=w AND c.organization_id=team AND c.actor=who AND c.buyer=session_key
       AND c.stamp=app.config('stamp') AND c.epoch=app.config('epoch')::uuid FOR UPDATE OF v;
   SELECT * INTO a FROM jobs.comparison_purchase WHERE workspace_id=w AND organization_id=team AND id=k
    AND actor=who AND buyer=session_key AND stamp=app.config('stamp') AND epoch=app.config('epoch')::uuid FOR UPDATE;
   IF NOT FOUND OR a.offer IS NULL THEN RETURN NULL; END IF;
   IF a.run IS NULL AND a.expires_at<=t THEN RAISE SQLSTATE 'CF410'; END IF;
   IF a.request IS NOT NULL AND a.request IS DISTINCT FROM req THEN RAISE SQLSTATE 'CF410'; END IF;
   RETURN jsonb_build_object('order',a.offer,'id',a.run);
 END IF;
 RAISE SQLSTATE 'CF400';
END $$;

-- Fence every linked order, including ones admitted by an owner for a program.
CREATE FUNCTION jobs.comparison_permit(origin text,k uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.content_comparison; p jobs.content_comparison_part;
BEGIN
 SELECT * INTO p FROM jobs.content_comparison_part WHERE order_ref=k AND kind=origin LIMIT 1;
 IF NOT FOUND THEN RETURN true; END IF;
 SELECT * INTO r FROM data.content_comparison WHERE id=p.comparison_id AND workspace_id=p.workspace_id
   AND organization_id=p.organization_id FOR SHARE;
 RETURN FOUND AND p.current AND p.state='waiting' AND r.actor=p.actor AND jobs.comparison_allowed(r)
   AND billing.now_ms()<r.started_at+CASE WHEN origin='text' THEN 1800000 ELSE 600000 END;
END $$;
CREATE FUNCTION jobs.comparison_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jobs.comparison_permit('serp',NEW.task_id) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER comparison_dispatch BEFORE INSERT ON data.discovery_send FOR EACH ROW EXECUTE FUNCTION jobs.comparison_dispatch();

CREATE FUNCTION jobs.comparison_cancel(w uuid,team uuid,run_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.comparison_purchase; p jobs.content_comparison_part; e data.visibility_exploration; t bigint:=billing.now_ms();
BEGIN
 IF team IS DISTINCT FROM app.config('org')::uuid OR NOT (data.comparison_scope(w,'write') OR data.comparison_scope(w,'delete'))
  OR NOT EXISTS(SELECT FROM data.content_comparison WHERE workspace_id=w AND organization_id=team AND id=run_id
     AND (finished_at IS NOT NULL OR removed_at IS NOT NULL)) THEN RAISE insufficient_privilege; END IF;
 FOR p IN SELECT * FROM jobs.content_comparison_part WHERE workspace_id=w AND organization_id=team
  AND comparison_id=run_id AND current AND state='waiting' AND order_ref IS NOT NULL LOOP
  IF p.kind='serp' THEN
    PERFORM FROM data.discovery_task WHERE id=p.order_ref AND workspace_id=w AND organization_id=team
      AND finished_at IS NULL FOR UPDATE;
    IF FOUND AND NOT EXISTS(SELECT FROM data.discovery_send WHERE task_id=p.order_ref) THEN
      PERFORM data.cancel_discovery(w,p.order_ref);
    END IF;
  ELSIF p.kind='text' THEN
    UPDATE jobs.comparison_purchase SET pending=NULL WHERE workspace_id=w AND organization_id=team
      AND run=run_id AND ref=p.order_ref AND ended IS NULL AND sent_at IS NULL AND calls='{}'
      RETURNING * INTO a;
    IF FOUND THEN
      PERFORM jobs.comparison_settle(jsonb_build_object('ref',a.ref,'summary',jobs.comparison_summary(a),
        'cost',jsonb_build_object('supplierCents',0,'chargedCents',0,'usd','0')));
    END IF;
  ELSIF p.kind='answer' AND p.provider<>'google_ai_overview' THEN
    SELECT * INTO e FROM data.visibility_exploration WHERE workspace_id=w AND organization_id=team
     AND id=p.order_ref AND sent_at IS NULL AND finished_at IS NULL FOR UPDATE;
    IF FOUND THEN
      PERFORM billing.visibility_settle_budget(e.id,true,team,e.maximum_cents,0,false,t);
      UPDATE data.visibility_exploration SET finished_at=t,state='failed',charged_cents=0,actual_usd='0',
       results=(SELECT jsonb_agg(x||'{"state":"failed","chargedCents":0,"actualUsd":"0"}'::jsonb ORDER BY n)
          FROM jsonb_array_elements(e.results) WITH ORDINALITY a(x,n))
       WHERE workspace_id=w AND organization_id=team AND id=e.id AND sent_at IS NULL AND finished_at IS NULL;
    END IF;
  END IF;
 END LOOP;
END $$;

CREATE FUNCTION jobs.comparison_summary(a jobs.comparison_purchase) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('ref',a.ref,'plan',a.plan,'ended',a.ended,'count',count(*),
   'delivered',count(*) FILTER(WHERE v->>'answer' IS NOT NULL),
   'billableUsd',coalesce(sum((v->>'usd')::numeric) FILTER(WHERE v->>'answer' IS NOT NULL),0)::text,
   'knownUsd',coalesce(sum((v->>'usd')::numeric),0)::text,
   'usd',CASE WHEN a.sent_at IS NULL AND count(*)=count(v->>'usd') THEN coalesce(sum((v->>'usd')::numeric),0)::text END)
 FROM jsonb_each(a.calls) x(n,v)
$$;
CREATE FUNCTION jobs.comparison_settle(q jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.comparison_purchase; ref_id uuid:=(q->>'ref')::uuid; summary jsonb;
 cost jsonb:=q->'cost'; ending text; result_code text;
BEGIN
 PERFORM FROM data.content_comparison r JOIN jobs.comparison_purchase c
   ON c.run=r.id AND c.workspace_id=r.workspace_id AND c.organization_id=r.organization_id
   WHERE c.ref=ref_id AND c.epoch=app.config('epoch')::uuid FOR UPDATE OF r;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM billing.lock_text_order(ref_id);
 SELECT * INTO a FROM jobs.comparison_purchase WHERE ref=ref_id AND epoch=app.config('epoch')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF a.ended IS NOT NULL THEN RETURN to_jsonb(a.ended); END IF;
 summary:=jobs.comparison_summary(a);
 IF summary IS DISTINCT FROM q->'summary' OR a.pending IS NOT NULL THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT FROM data.content_comparison r WHERE r.workspace_id=a.workspace_id AND r.organization_id=a.organization_id
   AND r.id=a.run AND (r.finished_at IS NOT NULL OR (r.state='matching' AND r.lease_until>billing.now_ms()
     AND jobs.comparison_job(r)=q->'job'))) THEN RETURN NULL; END IF;
 ending:=CASE WHEN (summary->>'delivered')::int>0 THEN 'ready' ELSE 'failed' END;
 result_code:=ending;
 IF a.plan ? 'connect' THEN
   -- The existing relay upkeep closes this sale by its original operation ID.
   UPDATE jobs.company_brief SET result=ending WHERE workspace_id=a.workspace_id AND organization_id=a.organization_id
     AND id=a.ref AND source='comparison' AND result IS NULL AND settled_at IS NULL;
 ELSIF NOT a.plan ? 'planId' THEN
   IF cost->>'usd' IS DISTINCT FROM summary->>'knownUsd' AND cost->>'usd' IS NOT NULL THEN RAISE check_violation; END IF;
   IF summary->>'usd' IS NULL OR cost->>'usd' IS NULL THEN result_code:='unknown'; END IF;
   PERFORM jobs.settle_company_brief(a.ref,ending,
      CASE WHEN result_code<>'unknown' THEN (cost->>'supplierCents')::integer END,
      CASE WHEN result_code<>'unknown' OR a.plan->>'way'='wallet' THEN (cost->>'chargedCents')::integer END,
      CASE WHEN result_code<>'unknown' THEN (cost->>'usd')::numeric END);
 END IF;
 UPDATE jobs.comparison_purchase SET ended=result_code WHERE id=a.id AND workspace_id=a.workspace_id
    AND organization_id=a.organization_id AND ref=a.ref AND ended IS NULL;
 RETURN to_jsonb(result_code);
END $$;

CREATE FUNCTION jobs.comparison_cleanup() RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t bigint:=billing.now_ms(); p jobs.content_comparison_part; r data.content_comparison; receipt jsonb;
BEGIN
 DELETE FROM jobs.comparison_purchase WHERE epoch<>app.config('epoch')::uuid
   OR (expires_at<=t AND (ref IS NULL OR ended IS NOT NULL));
 UPDATE jobs.comparison_purchase a SET calls=a.calls||jsonb_build_object(a.pending->>'call',
     jsonb_build_object('answer',NULL,'hash',a.pending->>'hash','usd',CASE WHEN a.sent_at IS NULL THEN '0' END)),
     sent_at=NULL,pending=NULL
 WHERE a.epoch=app.config('epoch')::uuid AND a.ended IS NULL AND a.pending IS NOT NULL AND (
   a.sent_at<=t-240000 OR
   (a.sent_at IS NULL AND EXISTS(SELECT FROM data.content_comparison x WHERE x.id=a.run AND x.workspace_id=a.workspace_id
     AND x.organization_id=a.organization_id AND (x.finished_at IS NOT NULL OR x.started_at<=t-1800000))));
 UPDATE jobs.comparison_purchase a SET calls='{}'
  WHERE ended IS NOT NULL AND calls<>'{}' AND EXISTS(SELECT FROM data.content_comparison x
    WHERE x.id=a.run AND x.workspace_id=a.workspace_id AND x.organization_id=a.organization_id AND x.finished_at IS NOT NULL);
 FOR p IN SELECT x.* FROM jobs.content_comparison_part x JOIN data.content_comparison y
    ON y.id=x.comparison_id AND y.workspace_id=x.workspace_id AND y.organization_id=x.organization_id
    WHERE y.epoch=app.config('epoch')::uuid AND y.finished_at IS NOT NULL AND x.state IN ('waiting','unknown') AND x.current
    ORDER BY x.state='waiting' DESC,y.finished_at DESC LIMIT 100 FOR UPDATE OF x SKIP LOCKED LOOP
   SELECT * INTO r FROM data.content_comparison WHERE workspace_id=p.workspace_id AND organization_id=p.organization_id
     AND id=p.comparison_id;
   IF p.kind='text' THEN
     SELECT jsonb_build_object('state',a.ended) INTO receipt FROM jobs.comparison_purchase a WHERE a.run=r.id
       AND a.workspace_id=r.workspace_id AND a.organization_id=r.organization_id AND a.ref=p.order_ref AND a.ended IS NOT NULL;
   ELSE receipt:=jobs.comparison_receipt(r,p); END IF;
   IF receipt->>'state' IN ('ready','failed','unknown') THEN
     UPDATE jobs.content_comparison_part SET state=receipt->>'state',source_id=(receipt->>'sourceId')::uuid,
       reason=CASE WHEN receipt->>'state'<>'ready' THEN 'supplier' END
      WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id AND operation_id=p.operation_id
        AND state IS DISTINCT FROM receipt->>'state';
   END IF;
 END LOOP;
 RETURN (SELECT coalesce(jsonb_agg(jobs.comparison_summary(a.purchase)),'[]') FROM
   (SELECT x AS purchase FROM jobs.comparison_purchase x JOIN data.content_comparison y ON y.id=x.run
     AND y.workspace_id=x.workspace_id AND y.organization_id=x.organization_id
    WHERE x.ended IS NULL AND x.pending IS NULL AND x.ref IS NOT NULL AND y.finished_at IS NOT NULL
      AND x.epoch=app.config('epoch')::uuid LIMIT 50) a);
END $$;

CREATE FUNCTION jobs.comparison_receipt(r data.content_comparison,p jobs.content_comparison_part) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE d data.discovery_task; e data.visibility_exploration; src uuid; item jsonb; pending boolean;
BEGIN
 IF p.kind='serp' OR p.provider='google_ai_overview' THEN
   SELECT * INTO d FROM data.discovery_task WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id
     AND customer_id=r.customer_id AND actor=p.actor AND id=p.order_ref AND kind='serps';
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF d.finished_at IS NULL THEN RETURN '{"state":"waiting"}'; END IF;
   SELECT id INTO src FROM data.serp_lookup WHERE workspace_id=r.workspace_id AND order_id=d.id AND kind='page'
     AND value IS NOT NULL AND (normalized,market,language,device,location)=(r.phrase_key,r.market,r.language,r.device,coalesce(r.location,''))
     AND NOT app.in_trash(workspace_id,'research.serp',id::text) LIMIT 1;
   pending:=d.state='unresolved' OR d.charged_cents IS NULL
     OR EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=d.id AND s.state='sent');
 ELSIF p.kind='answer' THEN
   SELECT * INTO e FROM data.visibility_exploration WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id
    AND customer_id=r.customer_id AND actor=p.actor AND id=p.order_ref AND (prompt_text,market,language)=(r.phrase,r.market,r.language);
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF e.finished_at IS NULL THEN RETURN '{"state":"waiting"}'; END IF;
   SELECT x INTO item FROM jsonb_array_elements(e.results) x WHERE x->>'provider'=p.provider;
   IF item->>'state'='completed' AND item->>'response' IS NOT NULL THEN src:=e.id; END IF;
   pending:=item->>'state'='unresolved' OR (item IS NULL AND e.state='unresolved');
 ELSE RETURN NULL; END IF;
 IF src IS NOT NULL THEN RETURN jsonb_build_object('state','ready','sourceId',src,'sourceVersion',NULL); END IF;
 RETURN jsonb_build_object('state',CASE WHEN pending THEN 'unknown' ELSE 'failed' END,'reason','supplier');
END $$;

CREATE FUNCTION jobs.comparison_live(a jobs.comparison_purchase) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE w uuid:=a.workspace_id; team uuid:=a.organization_id; mode text:=a.plan->>'way';
BEGIN
 IF a.ref IS NULL OR a.ended IS NOT NULL OR a.epoch IS DISTINCT FROM app.config('epoch')::uuid
   OR EXISTS(SELECT FROM jsonb_each(a.calls) c WHERE c.value->>'usd' IS NULL)
   OR app.agents_enabled(team,w) IS NOT TRUE OR jobs.comparison_permit('text',a.ref) IS NOT TRUE
   OR NOT EXISTS(SELECT FROM data.content_comparison r WHERE r.workspace_id=w AND r.organization_id=team
      AND r.id=a.run AND r.state='matching' AND r.method='model' AND r.actor=a.actor AND r.stamp=a.stamp
      AND r.buyer_hash=a.buyer AND r.epoch=a.epoch AND jobs.comparison_allowed(r)) THEN RETURN false; END IF;
 IF a.plan ? 'planId' THEN
  RETURN app.ai_choice(a.actor)=mode AND EXISTS(SELECT FROM app.ai_links(a.actor) l
    WHERE l.way=mode AND l.link_id::text=a.plan->>'planId' AND l.model_name=a.plan->>'model'
    AND app.ai_allowed(a.actor,team,w,l.model_name) AND (l.problem IS NULL OR (mode='claude_computer' AND l.problem IN ('working','offline'))));
 END IF;
 RETURN EXISTS(SELECT FROM jobs.company_brief b WHERE b.id=a.ref AND b.source='comparison' AND b.actor=a.actor
    AND b.organization_id=team AND b.workspace_id=w AND b.settled_at IS NULL AND b.ai_way=mode
    AND b.maximum_cents=(a.plan->>'maximumCents')::integer AND jobs.buyer_may_spend(w,team,b.customer_id,b.actor,b.maximum_cents)
    AND (EXISTS(SELECT FROM jobs.agent_order WHERE source='brief' AND order_id=b.id) OR app.ai_choice(b.actor) IS NULL)
    AND jobs.agent_may_send('brief',b.id) AND CASE WHEN mode='connect' THEN jobs.connect_text_live(b.id)
     ELSE app.agent_kept_price(team,a.plan->'price') AND jobs.company_brief_current(b.id) END);
END $$;

CREATE FUNCTION jobs.comparison_slot(team uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)<4 AND count(*) FILTER(WHERE organization_id=team)=0
 FROM jobs.comparison_purchase WHERE epoch=app.config('epoch')::uuid AND sent_at IS NOT NULL
$$;

-- app and worker only exchange the bounded request and its receipt. A sent marker
-- survives a crash. Only a fetch of the same relay part may follow it.
CREATE FUNCTION jobs.comparison_exchange(op text,q jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a jobs.comparison_purchase; r data.content_comparison; p jobs.content_comparison_part; j jsonb:=q->'job';
 t bigint:=billing.now_ms(); k uuid:=(q->>'ref')::uuid; n text:=q->>'call'; existing jsonb;
BEGIN
 IF app.ready() IS NOT TRUE OR session_user NOT IN ('cf_app','cf_worker') THEN RAISE insufficient_privilege; END IF;
 IF op IN ('next','personal','send','save','current','opened') THEN
   IF session_user<>'cf_app' OR (op IN ('next','personal') AND
      (op='personal')<>(app.config('credential') IS NOT NULL)) THEN RAISE insufficient_privilege; END IF;
   IF op IN ('next','personal') THEN
     SELECT x.* INTO a FROM jobs.comparison_purchase x JOIN data.content_comparison y
       ON y.id=x.run AND y.workspace_id=x.workspace_id AND y.organization_id=x.organization_id
      WHERE x.pending IS NOT NULL AND x.ended IS NULL
      AND x.epoch=app.config('epoch')::uuid AND (x.plan ? 'planId')=(op='personal')
      AND ((x.sent_at IS NULL AND jobs.comparison_slot(x.organization_id))
        OR (x.plan ? 'connect' AND x.sent_at<t-5000))
      AND (op='next' OR (x.actor=app.config('actor') AND x.buyer=app.session_digest()
        AND x.stamp=app.config('stamp') AND x.run=(q->>'run')::uuid AND x.workspace_id=app.config('site')::uuid
        AND x.organization_id=app.config('org')::uuid AND data.comparison_scope(x.workspace_id,'buy')))
      AND jobs.comparison_live(x)
      ORDER BY x.sent_at NULLS FIRST,(x.pending->>'at')::bigint,x.id LIMIT 1 FOR SHARE OF y SKIP LOCKED;
     IF NOT FOUND THEN RETURN NULL; END IF;
     SELECT * INTO a FROM jobs.comparison_purchase WHERE id=a.id AND workspace_id=a.workspace_id
       AND organization_id=a.organization_id AND epoch=a.epoch AND pending=a.pending AND ended IS NULL
       AND sent_at IS NOT DISTINCT FROM a.sent_at FOR UPDATE;
     IF NOT FOUND OR jobs.comparison_live(a) IS NOT TRUE THEN RETURN NULL; END IF;
     RETURN (a.pending-'personalRef')||jsonb_build_object('plan',a.plan,'ref',a.ref,'sent',a.sent_at IS NOT NULL);
   END IF;
   SELECT y.* INTO r FROM data.content_comparison y JOIN jobs.comparison_purchase x
     ON y.id=x.run AND y.workspace_id=x.workspace_id AND y.organization_id=x.organization_id
     WHERE x.ref=k AND x.epoch=app.config('epoch')::uuid AND x.ended IS NULL
       AND x.pending->>'call'=n AND x.pending->>'hash'=q->>'hash' FOR UPDATE OF y;
   IF NOT FOUND THEN RETURN 'false'; END IF;
   SELECT * INTO a FROM jobs.comparison_purchase WHERE ref=k AND epoch=app.config('epoch')::uuid
    AND run=r.id AND organization_id=r.organization_id AND workspace_id=r.workspace_id
    AND pending->>'call'=n AND pending->>'hash'=q->>'hash' AND ended IS NULL FOR UPDATE;
   IF NOT FOUND THEN RETURN 'false'; END IF;
   IF a.plan ? 'planId' THEN
     IF app.channel()<>'app' OR a.actor IS DISTINCT FROM app.config('actor')
       OR a.buyer IS DISTINCT FROM app.session_digest() OR a.stamp IS DISTINCT FROM app.config('stamp')
       OR a.organization_id IS DISTINCT FROM app.config('org')::uuid
       OR data.comparison_scope(a.workspace_id,'buy') IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
   ELSIF app.config('credential') IS NOT NULL THEN RAISE insufficient_privilege;
   END IF;
   IF op='current' THEN RETURN to_jsonb(jobs.comparison_live(a)); END IF;
   IF op='opened' THEN
     IF a.sent_at IS NOT NULL OR a.plan->>'way' IS DISTINCT FROM 'connect' OR NOT a.plan ? 'connect'
       OR jobs.comparison_live(a) IS NOT TRUE THEN RETURN 'false'; END IF;
     UPDATE jobs.comparison_purchase SET plan=jsonb_set(plan,'{connect,opened}','true')
       WHERE id=a.id AND ref=k AND workspace_id=a.workspace_id AND organization_id=a.organization_id AND sent_at IS NULL;
     RETURN to_jsonb(FOUND);
   END IF;
   IF op='send' THEN
     IF a.sent_at IS NOT NULL OR (a.plan->>'way'='connect' AND a.plan#>>'{connect,opened}' IS DISTINCT FROM 'true')
        OR jobs.comparison_live(a) IS NOT TRUE THEN RETURN 'false'; END IF;
     -- Serialize just the slot check and reservation across all server processes.
     IF NOT pg_try_advisory_xact_lock(hashtext('cf.comparison.send')) THEN RETURN 'false'; END IF;
     IF NOT jobs.comparison_slot(a.organization_id) THEN RETURN 'false'; END IF;
     UPDATE jobs.comparison_purchase SET sent_at=billing.now_ms(),
       pending=pending||jsonb_build_object('personalRef',(q->>'personalRef')::uuid)
       WHERE id=a.id AND ref=k AND workspace_id=a.workspace_id AND organization_id=a.organization_id AND sent_at IS NULL;
   ELSE
     IF (a.sent_at IS NULL) IS DISTINCT FROM (q->>'unsent')::boolean OR octet_length(q::text)>262144 THEN RETURN 'false'; END IF;
     UPDATE jobs.comparison_purchase SET calls=calls||jsonb_build_object(n,q-'unsent'-'ref'-'call'),
       pending=NULL,sent_at=NULL WHERE id=a.id AND ref=k AND workspace_id=a.workspace_id AND organization_id=a.organization_id;
   END IF;
   RETURN to_jsonb(FOUND);
 END IF;
 IF session_user<>'cf_worker' THEN RAISE insufficient_privilege; END IF;
 IF op='cleanup' THEN RETURN jobs.comparison_cleanup(); END IF;
 IF op='finish' THEN RETURN jobs.comparison_settle(q); END IF;
 SELECT * INTO r FROM data.content_comparison WHERE workspace_id=(j->>'workspaceId')::uuid
    AND organization_id=(j->>'organizationId')::uuid AND id=(j->>'id')::uuid
    AND generation=(j->>'generation')::uuid AND epoch=(j->>'epoch')::uuid AND epoch=app.config('epoch')::uuid
    AND lease_until>t AND finished_at IS NULL FOR UPDATE;
 IF NOT FOUND OR jobs.comparison_allowed(r) IS NOT TRUE THEN RETURN NULL; END IF;
 SELECT * INTO p FROM jobs.content_comparison_part WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id
    AND comparison_id=r.id AND current AND operation_id=(q->>'operationId')::uuid AND order_ref=k;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF op='receipt' THEN RETURN jobs.comparison_receipt(r,p); END IF;
 IF p.kind<>'text' OR r.state<>'matching' THEN RETURN NULL; END IF;
 SELECT * INTO a FROM jobs.comparison_purchase WHERE workspace_id=r.workspace_id AND organization_id=r.organization_id
   AND run=r.id AND request=p.request AND ref=k AND actor=r.actor AND epoch=r.epoch FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF op='read' THEN
   IF n IS NULL THEN RETURN jobs.comparison_summary(a); END IF;
   existing:=a.calls->n;
   IF existing IS NOT NULL THEN RETURN CASE WHEN existing->>'hash'=q->>'hash' THEN existing->'answer' END; END IF;
   IF a.pending IS NOT NULL THEN RETURN '{"pending":true}'; END IF;
   IF a.ended IS NOT NULL OR jobs.comparison_live(a) IS NOT TRUE THEN RETURN NULL; END IF;
   RETURN 'false';
 ELSIF op='queue' AND n~'^[1-6]$' AND a.pending IS NULL AND NOT a.calls ? n
   AND q->>'hash' IS NOT NULL AND octet_length(q::text)<=200000 AND jobs.comparison_live(a) THEN
   UPDATE jobs.comparison_purchase SET pending=q-'job'-'operationId'-'ref'
    WHERE id=a.id AND ref=k AND run=r.id AND organization_id=r.organization_id AND workspace_id=r.workspace_id;
   RETURN 'true';
 END IF;
 RETURN NULL;
END $$;

-- A mandate covers every group and each billed account, also at dispatch.
CREATE FUNCTION jobs.comparison_budget(o jobs.agent_offer,m app.grant_mandate) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.id IS NOT NULL AND 'content'=ANY(m.groups)
   AND 'research'=ANY(m.groups)
   AND 'ai_visibility'=ANY(m.groups)
   AND NOT EXISTS(SELECT FROM jsonb_array_elements_text(o.terms#>'{order,payers}') x WHERE x<>m.payer)
$$;

DO $$
DECLARE edit record; body text;
 order_text text:='jobs.order_company_brief(uuid,uuid,boolean,text,integer,integer,jsonb,uuid)';
BEGIN
 FOR edit IN SELECT * FROM (VALUES
  ('app.empty_domain_data(app.workspace)',
    $a$AND NOT EXISTS(SELECT FROM jobs.content_comparison_part WHERE workspace_id=s.id)$a$,
    $b$AND NOT EXISTS(SELECT FROM jobs.content_comparison_part WHERE workspace_id=s.id)
       AND NOT EXISTS(SELECT FROM jobs.comparison_purchase WHERE workspace_id=s.id)$b$),
  ('data.comparison_source(data.content_comparison,jobs.content_comparison_part,text,uuid)',
    $a$WHEN p.kind='serp' OR p.provider='google_ai_overview' THEN EXISTS($a$,
    $b$WHEN p.kind='serp' OR p.provider='google_ai_overview' THEN
      (jobs.comparison_keyword(r,p) IS NOT NULL AND billing.keyword_permitted(r.workspace_id,p.source_id,
        CASE WHEN way='app' AND app.config('credential') IS NULL THEN 'reuse' ELSE way END,recipient))
      OR EXISTS($b$),
  ('jobs.comparison_measurement(data.content_comparison,jobs.content_comparison_part)',
    $a$(SELECT jsonb_build_object('at',l.measured_at,'value',l.value) FROM data.serp_lookup l WHERE l.workspace_id=r.workspace_id AND l.id=p.source_id)$a$,
    $b$coalesce((SELECT jsonb_build_object('at',l.measured_at,'value',l.value) FROM data.serp_lookup l
          WHERE l.workspace_id=r.workspace_id AND l.id=p.source_id),jobs.comparison_keyword(r,p))$b$),
  ('data.comparison_read(uuid,uuid,text,jsonb)',
    $a$AND p.state IN ('stored','ready') AND data.comparison_visible(c))$a$,
    $b$AND p.state IN ('stored','ready') AND data.comparison_visible(c)
    UNION ALL
    SELECT a.provider,a.answer,a.version,a.measured_at FROM data.visibility_answer a
     JOIN data.document d ON d.workspace_id=w AND d.id=a.prompt AND d.kind='prompt'
     WHERE a.workspace_id=w AND a.question=q->>'phrase' AND a.counted_at IS NOT NULL AND a.mentioned IS NOT NULL
       AND a.measured_at>billing.now_ms()-86400000 AND a.provider<>'google_ai_overview' AND (q->'assistants') ? a.provider
       AND (d.body->>'text',d.body->>'market',d.body->>'language')=(q->>'phrase',q->>'market',q->>'language')
       AND (app.channel()='app' OR billing.visibility_permitted(w,a.answer,app.channel(),app.market_recipient(w,app.channel())))
    UNION ALL
    SELECT x->>'provider',e.id,NULL,e.finished_at FROM data.visibility_exploration e
     JOIN app.workspace s ON s.id=e.workspace_id AND s.organization_id=e.organization_id AND s.customer_id=e.customer_id
     CROSS JOIN LATERAL jsonb_array_elements(e.results) x
     WHERE e.workspace_id=w AND e.organization_id=team AND e.finished_at>billing.now_ms()-86400000
       AND (e.prompt_text,e.market,e.language)=(q->>'phrase',q->>'market',q->>'language')
       AND x->>'state'='completed' AND x->>'response' IS NOT NULL AND x->>'provider'<>'google_ai_overview'
       AND (q->'assistants') ? (x->>'provider') AND (app.channel()='app' OR NOT billing.visibility_supplied(x->>'provider')))$b$),
  ('app.grant_opens(uuid,text)', $a$WHEN app.config('credential')::jsonb->>'area'='any'$a$,
    $b$WHEN app.config('credential')::jsonb->>'area'='content' AND app.config('credential')::jsonb->>'right'='buy'
      AND module IN ('keywords','visibility') THEN
       app.config('credential')::jsonb->>'kind' IN ('api','mcp') AND app.grant_allows(w,'content','buy')
       AND app.grant_allows(w,CASE module WHEN 'keywords' THEN 'research' ELSE 'ai_visibility' END,'read')
       AND app.grant_allows(w,CASE module WHEN 'keywords' THEN 'research' ELSE 'ai_visibility' END,'buy')
     WHEN app.config('credential')::jsonb->>'area'='any'$b$),
  ('jobs.budget_refusal(jobs.agent_offer,app.grant_mandate,bigint)', $a$WHEN o.fresh THEN$a$,
    $b$WHEN o.kind='content.comparison' AND jobs.comparison_budget(o,m) IS NOT TRUE THEN 'not_included'
      WHEN o.fresh THEN$b$),
  ('jobs.agent_order_stop(text,uuid)', $a$IF m.id IS NULL OR m.ended_at$a$,
    $b$IF o.kind='content.comparison' AND (m.id IS DISTINCT FROM o.mandate_id OR jobs.comparison_budget(o,m) IS NOT TRUE
       OR o.maximum_cents>m.per_purchase_cents) THEN RETURN 'budget'; END IF;
      IF m.id IS NULL OR m.ended_at$b$),
  ('jobs.note_agent_order()', $a$IF origin='brief' AND o.kind NOT IN ('knowledge.analysis','ai_visibility.lab') AND ($a$,
    $b$IF o.kind='content.comparison' THEN
      IF to_jsonb(NEW)->>'organization_id' IS DISTINCT FROM o.organization_id::text OR
        to_jsonb(NEW)->>'customer_id' IS DISTINCT FROM o.customer_id::text OR
        (CASE WHEN origin='brief' THEN to_jsonb(NEW)->>'source' IS DISTINCT FROM 'comparison'
           OR to_jsonb(NEW)->'maximum_cents' IS DISTINCT FROM o.terms#>'{order,text,maximumCents}'
         WHEN origin='discovery' THEN NEW.id::text IS DISTINCT FROM o.terms#>>'{order,page,id}'
           OR to_jsonb(NEW)->'maximum_cents' IS DISTINCT FROM o.terms#>'{order,page,maximumCents}'
         WHEN origin='visibility' THEN TG_TABLE_NAME<>'visibility_exploration'
         ELSE true END) THEN RAISE insufficient_privilege; END IF;
     END IF;
     IF origin='brief' AND o.kind NOT IN ('knowledge.analysis','ai_visibility.lab','content.comparison') AND ($b$),
  -- Apply all existing exploration checks to the exact nested answer quote.
  ('jobs.note_agent_order()', $a$IF TG_TABLE_NAME='visibility_exploration' THEN$a$,
    $b$IF TG_TABLE_NAME='visibility_exploration' THEN
     IF o.kind='content.comparison' THEN
       o.input:=o.terms#>'{order,answers}';
       IF o.input->>'request' IS NULL OR NOT app.grant_allows(o.workspace_id,'ai_visibility','buy')
        AND app.channel()<>'app' THEN RAISE insufficient_privilege; END IF;
       o.maximum_cents:=(o.input->>'maximumCents')::integer+(o.input#>>'{approval,externalMaximumCents}')::integer;
       o.terms:=jsonb_build_object('order',o.input);
       o.kind:='ai_visibility.exploration';
     END IF;$b$),
  ('jobs.agent_purchase_done(uuid)', $a$IF NOT EXISTS(SELECT FROM jobs.agent_order l WHERE l.offer_id=o.id) OR$a$,
    $b$IF (NOT EXISTS(SELECT FROM jobs.agent_order l WHERE l.offer_id=o.id) AND NOT
      (o.kind='content.comparison' AND o.maximum_cents=0 AND EXISTS(SELECT FROM jobs.comparison_purchase a
         WHERE a.id=o.id AND a.workspace_id=w AND a.organization_id=o.organization_id AND a.run IS NOT NULL))) OR$b$),
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$SELECT grant_id INTO token FROM app.connected_customer();$a$,
    $b$SELECT grant_id INTO token FROM app.connected_customer();
    IF (jobs.agent_purchase()).id IS NOT NULL THEN
      IF (jobs.agent_purchase()).kind IS DISTINCT FROM 'content.comparison'
       OR (jobs.agent_purchase()).id IS DISTINCT FROM (q->>'previewId')::uuid
       OR (jobs.agent_purchase()).input IS DISTINCT FROM a
       OR (jobs.agent_purchase()).maximum_cents IS DISTINCT FROM (q->>'maximumCents')::integer
       THEN RAISE insufficient_privilege; END IF;
      token:=(jobs.agent_purchase()).grant_id;
      IF (jobs.connection_buys(jobs.agent_purchase())).id IS DISTINCT FROM token OR token IS NULL
        OR EXISTS(SELECT FROM (VALUES ('content'),('research'),('ai_visibility')) n(area)
          WHERE (n.area<>'ai_visibility' OR coalesce(a->'assistants','[]')<>'[]'
            OR EXISTS(SELECT FROM data.content_comparison v WHERE v.workspace_id=w AND v.organization_id=team
              AND v.id=(a->>'id')::uuid AND v.assistants<>'[]'))
          AND (SELECT count(DISTINCT h.need) FROM app.grant_right h WHERE h.grant_id=token
            AND h.area=n.area AND h.need IN ('read','buy'))<2)
        THEN RAISE insufficient_privilege; END IF;
    ELSIF app.channel()<>'app' THEN RAISE insufficient_privilege;
    END IF;$b$),
  ('jobs.comparison_admit(uuid,uuid,jsonb)', $a$IF token IS NOT NULL AND EXISTS$a$,
    $b$IF token IS NOT NULL AND app.channel()<>'app' AND EXISTS$b$),
  ('jobs.comparison_allowed(data.content_comparison)', $a$g.user_id=r.actor AND g.organization_id$a$,
    $b$(g.user_id=r.actor OR EXISTS(SELECT FROM jobs.agent_offer o JOIN jobs.comparison_purchase a ON a.id=o.id
      WHERE o.grant_id=g.id AND o.decided_by=r.actor AND o.state='accepted' AND o.kind='content.comparison'
       AND a.run=r.id AND a.actor=r.actor AND a.buyer=r.buyer_hash AND a.organization_id=r.organization_id
       AND a.workspace_id=w AND (jobs.connection_buys(o)).id=g.id))
     AND g.organization_id$b$),
  ('jobs.comparison_allowed(data.content_comparison)', $a$IF r.grant_id IS NOT NULL THEN$a$,
    $b$IF r.grant_id IS NOT NULL THEN
     IF NOT EXISTS(SELECT FROM jobs.comparison_purchase c JOIN jobs.agent_offer o ON o.id=c.id
       WHERE c.organization_id=r.organization_id AND c.workspace_id=w AND c.run=r.id AND c.actor=r.actor
         AND c.buyer=r.buyer_hash AND c.epoch=r.epoch AND c.stamp=r.stamp AND o.grant_id=r.grant_id
         AND o.kind='content.comparison' AND o.state='accepted' AND (jobs.connection_buys(o)).id=r.grant_id
         AND EXISTS(SELECT FROM jobs.content_comparison_part x WHERE x.workspace_id=w AND x.organization_id=r.organization_id
           AND x.comparison_id=r.id AND x.current AND x.kind='text' AND x.request=c.request)
         AND NOT EXISTS(SELECT FROM jobs.agent_order j WHERE j.offer_id=o.id AND jobs.agent_order_stop(j.source,j.order_id) IS NOT NULL))
       THEN RETURN false; END IF;$b$),
  ('jobs.comparison_parts(data.content_comparison,jsonb,text)', $a$ELSE EXISTS(SELECT FROM jobs.company_brief x$a$,
    $b$ELSE EXISTS(SELECT FROM jobs.comparison_purchase a WHERE a.id=(q->>'previewId')::uuid AND a.run IS NULL
       AND a.workspace_id=w AND a.organization_id=r.organization_id AND a.actor=r.actor AND a.buyer=r.buyer_hash
       AND a.offer->'text' ? 'planId' AND a.expires_at>billing.now_ms() AND a.epoch=r.epoch
       AND app.ai_choice(r.actor)=a.offer#>>'{text,way}' AND app.ai_allowed(r.actor,r.organization_id,w,a.offer#>>'{text,model}'))
      OR EXISTS(SELECT FROM jobs.company_brief x$b$),
  ('jobs.comparison_work(jsonb,text,jsonb)', $a$RETURN to_jsonb(EXISTS(SELECT FROM jobs.content_comparison_part x JOIN jobs.company_brief b ON b.id=x.order_ref
    AND b.organization_id=r.organization_id AND b.workspace_id=w AND b.customer_id=r.customer_id AND b.actor=r.actor
   WHERE x.workspace_id=w AND x.organization_id=r.organization_id AND x.comparison_id=r.id AND x.current AND x.kind='text'
    AND x.operation_id=(q->>'operationId')::uuid AND x.state='waiting' AND b.source='comparison' AND b.settled_at IS NULL
    AND jobs.company_brief_current(b.id) AND jobs.agent_may_send('brief',b.id)));$a$,
    $b$RETURN to_jsonb(EXISTS(SELECT FROM jobs.content_comparison_part x JOIN jobs.comparison_purchase a
     ON a.workspace_id=x.workspace_id AND a.organization_id=x.organization_id AND a.ref=x.order_ref AND a.run=x.comparison_id
     WHERE x.workspace_id=w AND x.organization_id=r.organization_id AND x.comparison_id=r.id AND x.current
      AND x.kind='text' AND x.state='waiting' AND x.operation_id=(q->>'operationId')::uuid AND jobs.comparison_live(a)));$b$),
  ('jobs.close_company_briefs()', $a$WHERE b.source<>'answer_lab' AND$a$,
    $b$WHERE NOT EXISTS(SELECT FROM jobs.comparison_purchase c WHERE c.ref=b.id AND c.workspace_id=b.workspace_id
      AND c.organization_id=b.organization_id AND c.epoch=app.config('epoch')::uuid AND c.ended IS NULL)
     AND b.source<>'answer_lab' AND$b$),
  ('data.mark_exploration_sent(uuid,uuid)', $a$IF jobs.agent_may_send('visibility',eid) IS NOT TRUE$a$,
    $b$IF jobs.comparison_permit('answer',eid) IS NOT TRUE OR jobs.agent_may_send('visibility',eid) IS NOT TRUE$b$),
  ('data.continue_exploration(uuid,uuid)', $a$AND jobs.agent_order_stop('visibility',e.id) IS NULL$a$,
    $b$AND jobs.comparison_permit('answer',e.id) AND jobs.agent_order_stop('visibility',e.id) IS NULL$b$),
  ('jobs.personal_text_valid(jobs.plan_text)', $a$AND app.ai_choice(t.actor)=t.way$a$,
    $b$AND app.ai_choice(t.actor)=t.way AND (t.source<>'comparison' OR EXISTS(
     SELECT FROM jobs.comparison_purchase a WHERE a.workspace_id=t.workspace_id AND a.organization_id=t.organization_id
       AND a.actor=t.actor AND a.buyer=t.session_hash AND a.stamp=t.access_stamp AND a.sent_at IS NOT NULL
       AND a.pending->>'personalRef'=t.id::text AND a.plan->>'planId'=t.plan_id::text AND jobs.comparison_live(a)))$b$),
  ('jobs.order_plan_text(uuid,uuid,boolean,text,integer,integer,jsonb,uuid,bigint)',
    $a$origin IN ('stored','address','document','review')$a$,
    $b$origin IN ('stored','address','document','review','comparison')$b$),
  (order_text, $a$origin IN ('stored','address','document','review') AND app.channel()='app'$a$,
    $b$origin IN ('stored','address','document','review','comparison') AND app.channel()='app'$b$),
  (order_text, $a$IF origin='analysis' AND binding->>'channel'='connect' THEN$a$,
    $b$IF origin IN ('analysis','comparison') AND binding->>'channel'='connect' THEN$b$),
  (order_text, $a$IF origin NOT IN ('review','analysis') AND EXISTS(SELECT FROM jobs.company_brief x JOIN billing.connect_order$a$,
    $b$IF origin NOT IN ('review','analysis','comparison') AND EXISTS(SELECT FROM jobs.company_brief x JOIN billing.connect_order$b$),
  ('jobs.reserve_connect_text(uuid,uuid,text,integer,jsonb,bigint)',
    $a$origin IN ('stored','document','address','review','analysis')$a$,
    $b$origin IN ('stored','document','address','review','analysis','comparison')$b$),
  ('jobs.reserve_connect_text(uuid,uuid,text,integer,jsonb,bigint)', $a$origin IN ('review','analysis') OR$a$,
    $b$origin IN ('review','analysis','comparison') OR$b$),
  ('jobs.connect_text_live(uuid)', $a$session_user='cf_worker' AND b.source='analysis'$a$, $b$session_user='cf_worker' AND b.source IN ('analysis','comparison')$b$),
  ('jobs.connect_text_live(uuid)', $a$b.source='analysis' AND jobs.agent_order_stop$a$, $b$b.source IN ('analysis','comparison') AND jobs.agent_order_stop$b$),
  ('jobs.connect_text_live(uuid)', $a$b.source='analysis' OR billing.now_ms()$a$, $b$b.source IN ('analysis','comparison') OR billing.now_ms()$b$),
  ('billing.spending_between(uuid,text,bigint,date)',
    $a$d.tool IN ('companyBrief','reviewAnswer','websiteAnalysis') AND NOT d.direct$a$,
    $b$d.tool IN ('companyBrief','reviewAnswer','websiteAnalysis','contentComparison') AND NOT d.direct$b$),
  ('billing.connect_part_open(uuid,uuid,text,uuid,integer,text,text,text[],numeric)',
    $a$p_path='text/knowledge' AND part BETWEEN 1 AND 50 AND NOT EXISTS$a$,
    $b$((p_path='text/knowledge' AND part BETWEEN 1 AND 50) OR (p_path='text/comparison' AND part BETWEEN 1 AND 6))
       AND NOT EXISTS$b$)
 ) changes(routine,marker,replacement) LOOP
   body:=replace(pg_get_functiondef(edit.routine::regprocedure),chr(13),'');
   IF cardinality(string_to_array(body,edit.marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',edit.routine; END IF;
   EXECUTE replace(body,edit.marker,edit.replacement);
 END LOOP;
END $$;

DO $$
DECLARE fn regprocedure;
BEGIN
 FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='jobs' AND p.proname IN ('comparison_keyword','comparison_models','comparison_visibility','comparison_consent',
   'comparison_permit','comparison_dispatch','comparison_cancel','comparison_receipt','comparison_live',
   'comparison_summary','comparison_settle','comparison_cleanup','comparison_exchange','comparison_budget',
   'comparison_slot','comparison_pending') LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,cf_app,cf_worker,cf_auth',fn);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION jobs.comparison_visibility(uuid,uuid),jobs.comparison_models(uuid),
 jobs.comparison_consent(uuid,uuid,uuid,text,jsonb),jobs.comparison_cancel(uuid,uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION jobs.comparison_exchange(text,jsonb) TO cf_app,cf_worker;
