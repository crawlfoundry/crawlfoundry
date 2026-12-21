-- Crawls priced by our own computing (CRAWL-FOUNDRY-RELAUNCH.md, "Preis für eigene
-- Rechenleistung"), and stopping market and keyword purchases only before the send.
--
-- 1. Price list. One immutable row per version. Version 1 holds the start prices:
-- 1 cent per 1,000 pages, 5 cents per 1,000 rendered pages, 2 cents per 100
-- Lighthouse URLs. It stays inactive: an installation without local billing (self
-- hosting) crawls for free. The operator of a billed installation activates one
-- version: UPDATE billing.compute_price SET active=(version=1). A new price is a
-- new version. Started runs keep the version they reserved.
INSERT INTO billing.compute_price(version,pages_per_1000,rendered_per_1000,lighthouse_per_100,active,created_at)
VALUES (1,1,5,2,false,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
ON CONFLICT (version) DO NOTHING;
REVOKE ALL ON billing.compute_price FROM PUBLIC,cf_app,cf_worker;

CREATE FUNCTION billing.fixed_compute_price() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW.version<>OLD.version OR NEW.pages_per_1000<>OLD.pages_per_1000
   OR NEW.rendered_per_1000<>OLD.rendered_per_1000 OR NEW.lighthouse_per_100<>OLD.lighthouse_per_100
   OR NEW.created_at<>OLD.created_at
 THEN RAISE EXCEPTION 'Add a new price version instead' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fixed_compute_price BEFORE UPDATE OR DELETE ON billing.compute_price
 FOR EACH ROW EXECUTE FUNCTION billing.fixed_compute_price();

-- The active rates, null when crawls are free here.
CREATE FUNCTION billing.compute_rates() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('version',p.version,'pagesPer1000',p.pages_per_1000,
   'renderedPer1000',p.rendered_per_1000,'lighthousePer100',p.lighthouse_per_100)
 FROM billing.compute_price p WHERE p.active
$$;
REVOKE ALL ON FUNCTION billing.compute_rates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.compute_rates() TO cf_app,cf_worker;

-- The charge of checked and rendered pages of one version. The costs are summed
-- before rounding, rounded up once to whole cents and never above cap. A
-- billable run therefore costs at least 1 cent, a run without a page nothing.
-- A rendered page costs the rendering price instead of the page price.
CREATE FUNCTION billing.compute_cents(v integer,pages integer,rendered integer,cap integer) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN coalesce(pages,0)<=0 THEN 0 ELSE least(coalesce(cap,2147483647),
   ceil((pages::numeric*p.pages_per_1000
     +least(greatest(coalesce(rendered,0),0),pages)::numeric*(p.rendered_per_1000-p.pages_per_1000))/1000)::integer) END
 FROM billing.compute_price p WHERE p.version=v
$$;
REVOKE ALL ON FUNCTION billing.compute_cents(integer,integer,integer,integer) FROM PUBLIC;

-- What a run delivered. A published report counts its checked pages and the
-- pages the crawl rendered. A run that ended without a report counts the pages
-- that answered in its journal or its last checkpoint. Rendered pages are not
-- known then and stay free. Requests without an answer cost nothing.
CREATE FUNCTION billing.compute_usage(j jobs.operation,pages integer,OUT checked integer,OUT rendered integer)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE bound integer:=(j.input->>'pageLimit')::integer; a data.audit;
BEGIN
 IF pages IS NOT NULL THEN
   checked:=least(greatest(pages,0),bound);
   SELECT * INTO a FROM data.audit WHERE id=j.result_id AND operation_id=j.id AND workspace_id=j.workspace_id;
   rendered:=CASE WHEN j.input ? 'render' THEN checked
     WHEN jsonb_typeof(a.render->'rendered')='number' THEN least(checked,greatest((a.render->>'rendered')::integer,0))
     ELSE 0 END;
   RETURN;
 END IF;
 checked:=least(bound,greatest(
   (SELECT count(DISTINCT c.entry->>'path')::integer FROM jobs.audit_crawl c
     WHERE c.operation_id=j.id AND c.workspace_id=j.workspace_id AND c.entry->'observation'->>'ok'='true'),
   coalesce((SELECT jsonb_array_length(p.details->'pages') FROM jobs.audit_progress p
     WHERE p.operation_id=j.id AND p.workspace_id=j.workspace_id AND jsonb_typeof(p.details->'pages')='array'),0)));
 rendered:=0;
END $$;
REVOKE ALL ON FUNCTION billing.compute_usage(jobs.operation,integer) FROM PUBLIC;

-- Admission sees the active rates. The share lock keeps the version until commit.
CREATE OR REPLACE FUNCTION billing.admission_state(w uuid,payer uuid,client uuid,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE state jsonb:=billing.budget_state(w,payer,client,at_ms);
BEGIN
 IF (state->>'available')::integer>0 THEN
   state:=jsonb_set(state,'{available}',billing.reconciliation(payer,at_ms)->'availableCents');
 END IF;
 PERFORM FROM billing.compute_price WHERE active FOR SHARE;
 RETURN state||jsonb_build_object('compute',billing.compute_rates());
END $$;

-- The reservation of a priced crawl: the binding maximum of its page limit and
-- its rendering, between all pages plain and all pages rendered.
CREATE OR REPLACE FUNCTION billing.reserve(op uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.operation; bound integer;
BEGIN
 SELECT * INTO STRICT j FROM jobs.operation WHERE id=op;
 IF app.permits(j.workspace_id,true) IS NOT TRUE OR j.actor IS DISTINCT FROM app.config('actor') OR j.status<>'queued'
   OR j.organization_id::text IS DISTINCT FROM app.config('org')
   THEN RAISE insufficient_privilege; END IF;
 IF NOT EXISTS(SELECT FROM billing.wallet WHERE organization_id=j.organization_id
   AND price=j.price AND price_version=j.price_version FOR UPDATE) THEN RAISE serialization_failure; END IF;
 IF j.price>0 THEN
   IF NOT billing.wallet_reserve(j.organization_id,'audit',j.id,j.actor,j.price,j.price,j.price_version,j.created_at)
     THEN RAISE serialization_failure; END IF;
 ELSIF j.compute_version IS NOT NULL THEN
   bound:=(j.input->>'pageLimit')::integer;
   IF NOT EXISTS(SELECT FROM billing.compute_price WHERE version=j.compute_version AND active)
     THEN RAISE serialization_failure; END IF;
   IF j.compute_maximum<billing.compute_cents(j.compute_version,bound,0,NULL)
     OR j.compute_maximum>billing.compute_cents(j.compute_version,bound,
       CASE WHEN j.input->>'rendering'='off' THEN 0 ELSE bound END,NULL)
     THEN RAISE insufficient_privilege; END IF;
   IF NOT billing.wallet_reserve(j.organization_id,'audit',j.id,j.actor,j.compute_maximum,j.compute_maximum,
       j.compute_version,j.created_at)
     THEN RAISE serialization_failure; END IF;
 END IF;
 PERFORM billing.reserve_audit_units(j);
END $$;

-- Budgets in cents and the work journal hold the whole maximum of a run.
CREATE OR REPLACE FUNCTION billing.reserve_audit_units(j jobs.operation) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE b billing.budget; time_key text; amount integer; total integer:=j.price+coalesce(j.compute_maximum,0);
BEGIN
 FOR b IN SELECT * FROM billing.applies(j.workspace_id,j.organization_id,j.customer_id,j.actor) LOOP
   time_key:=CASE b.period WHEN 'daily' THEN (j.created_at/86400000)::text ELSE b.period END;
   amount:=CASE b.unit WHEN 'cents' THEN total WHEN 'pages' THEN (j.input->>'pageLimit')::integer ELSE 1 END;
   UPDATE billing.counter SET reserved=reserved+amount WHERE budget=b.id AND "window"=time_key
     AND b.maximum-consumed-reserved>=amount;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   INSERT INTO billing.hold(workspace_id,operation_id,budget,"window",amount)
     VALUES(j.workspace_id,j.id,b.id,time_key,amount);
 END LOOP;
 INSERT INTO billing.journal(workspace_id,operation_id,entry,amount,created_at)
   VALUES(j.workspace_id,j.id,'reserve',total,j.created_at);
END $$;

CREATE OR REPLACE FUNCTION jobs.check_admission() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM jobs.request r JOIN billing.journal b ON b.operation_id=r.operation_id
   WHERE r.operation_id=NEW.id AND r.actor='user:'||NEW.actor AND r.organization_id=NEW.organization_id
   AND r.command='audit.start' AND NOT r.rejected AND b.entry='reserve'
   AND b.amount=NEW.price+coalesce(NEW.compute_maximum,0) AND b.workspace_id=NEW.workspace_id)
 OR NOT EXISTS(SELECT FROM pgboss.job q WHERE q.name='audit-v1' AND q.id=NEW.id AND q.data->>'operationId'=NEW.id::text)
 THEN RAISE EXCEPTION 'Unreserved operation' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

-- Settlement of every ending: completed, failed, blocked, unresolved and
-- cancelled. A priced crawl charges what it delivered, never above its
-- reservation, and releases the rest. A run without a checked page is free.
CREATE OR REPLACE FUNCTION billing.settle(j jobs.operation,capture integer,pages integer,at_ms bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h record; sent boolean:=j.input->>'mode'='http' AND EXISTS(SELECT FROM jobs.intent i WHERE i.operation_id=j.id);
 used record; compute integer:=0; total integer:=j.price+coalesce(j.compute_maximum,0);
BEGIN
 IF capture<0 OR capture>j.price THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
 IF j.compute_version IS NOT NULL THEN
   IF EXISTS(SELECT FROM jobs.operation WHERE id=j.id AND compute_charged IS NOT NULL)
     THEN RAISE EXCEPTION 'Invalid settlement'; END IF;
   SELECT * INTO STRICT used FROM billing.compute_usage(j,pages);
   compute:=billing.compute_cents(j.compute_version,used.checked,used.rendered,j.compute_maximum);
 END IF;
 FOR h IN SELECT l.*,b.period,b.unit FROM billing.hold l JOIN billing.budget b ON b.id=l.budget
    WHERE l.operation_id=j.id AND NOT l.settled ORDER BY b.id FOR UPDATE OF l,b LOOP
   UPDATE billing.counter SET reserved=reserved-h.amount,
    consumed=consumed+CASE WHEN h.period='parallel' THEN 0
      WHEN h.unit='jobs' AND sent THEN 1 WHEN h.unit='cents' AND compute>0 THEN capture+compute
      WHEN pages IS NULL THEN 0
      WHEN h.unit='cents' THEN capture WHEN h.unit='pages' THEN pages ELSE 1 END
    WHERE budget=h.budget AND "window"=h."window";
 END LOOP;
 UPDATE billing.hold SET settled=true WHERE operation_id=j.id;
 IF j.price>0 THEN
   PERFORM billing.wallet_settle(j.organization_id,'audit',j.id,capture,at_ms);
 ELSIF j.compute_version IS NOT NULL THEN
   PERFORM billing.wallet_settle(j.organization_id,'audit',j.id,compute,at_ms);
   UPDATE jobs.operation SET compute_charged=compute,compute_pages=used.checked,compute_rendered=used.rendered
     WHERE id=j.id;
 END IF;
 IF pages IS NOT NULL OR compute>0 THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'capture',capture+compute,at_ms);
 END IF;
 IF capture+compute<total OR (pages IS NULL AND compute=0) THEN
  INSERT INTO billing.journal VALUES (j.workspace_id,j.id,'release',total-capture-compute,at_ms);
 END IF;
END $$;

-- 2. A market or keyword purchase can be stopped only before its request goes to
-- the supplier. Afterwards the answer arrives within seconds, and the operator
-- would pay the supplier for nothing. paid_cancel.sql otherwise unchanged.
CREATE OR REPLACE FUNCTION jobs.cancel_market(w uuid,oid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.market_order; team uuid:=app.config('org')::uuid; who text:=app.config('actor'); at_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.market_order WHERE id=oid AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF j.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- The lock order of jobs.lock_market_order: the worker and the cancellation never cross.
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('site-transfer:'||j.workspace_id,0));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(j.workspace_id,team,j.customer_id,j.actor);
 SELECT * INTO STRICT j FROM jobs.market_order WHERE id=oid FOR UPDATE;
 IF j.state='quoted' THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF j.settled_at IS NULL AND j.sent_at IS NOT NULL THEN
   RETURN jsonb_build_object('error','conflict','reason','already_sent');
 END IF;
 IF j.settled_at IS NULL THEN
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   j.state:='cancelled';
   PERFORM billing.market_settle(j,0,at_ms);
   UPDATE jobs.market_order SET state='cancelled',charged=0,settled_at=at_ms,lease_until=NULL,next_check_at=NULL,
     cancelled_at=at_ms,cancelled_by=who WHERE id=oid AND settled_at IS NULL
   RETURNING * INTO STRICT j;
   UPDATE app.workspace SET revision=revision+1 WHERE id=j.workspace_id AND organization_id=team;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN app.cancellation('market',j.id,j.state,j.cancelled_at IS NOT NULL,j.charged,
   CASE WHEN j.state='unresolved' THEN 0 ELSE j.price-j.charged END,0);
END $$;

CREATE OR REPLACE FUNCTION jobs.cancel_keyword_order(w uuid,oid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j jobs.keyword_order; team uuid:=app.config('org')::uuid; who text:=app.config('actor'); at_ms bigint;
BEGIN
 IF session_user<>'cf_app' OR app.permits(w,true) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO j FROM jobs.keyword_order WHERE id=oid AND workspace_id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 IF j.actor IS DISTINCT FROM who AND app.cancel_manager(team) IS NOT TRUE THEN
   RETURN jsonb_build_object('error','forbidden');
 END IF;
 -- The lock order of jobs.lock_keyword_order.
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'));
 PERFORM pg_advisory_xact_lock_shared(hashtext('cf.modules'),hashtext(team::text));
 PERFORM billing.lock_parents(w,team,j.customer_id,j.actor);
 SELECT * INTO STRICT j FROM jobs.keyword_order WHERE id=oid FOR UPDATE;
 IF j.accepted_at IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF j.settled_at IS NULL AND j.sent_at IS NOT NULL THEN
   RETURN jsonb_build_object('error','conflict','reason','already_sent');
 END IF;
 IF j.settled_at IS NULL THEN
   -- Nothing went out, so nothing was delivered or confirmed remotely.
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   PERFORM billing.settle_keyword(j,0,at_ms,false);
   UPDATE jobs.keyword_order SET state='cancelled',charged=0,result=NULL,settled_at=at_ms,lease_until=NULL,
     next_check_at=NULL,cancelled_at=at_ms,cancelled_by=who WHERE id=oid AND settled_at IS NULL
   RETURNING * INTO STRICT j;
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
 END IF;
 RETURN app.cancellation('keywords',j.id,j.state,j.cancelled_at IS NOT NULL,j.charged,
   CASE WHEN j.state='unresolved' THEN 0 ELSE j.price-j.charged END,0);
END $$;

-- Whether the reading person may still stop an accepted purchase: before the
-- send, as its starter or a manager in an interactive session. False elsewhere.
CREATE FUNCTION jobs.purchase_cancellable(team uuid,starter text,accepted bigint,sent bigint,settled bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(session_user='cf_app' AND accepted IS NOT NULL AND sent IS NULL AND settled IS NULL
   AND team::text=app.config('org')
   AND (starter=app.config('actor') OR app.cancel_manager(team)),false)
$$;
REVOKE ALL ON FUNCTION jobs.purchase_cancellable(uuid,text,bigint,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs.purchase_cancellable(uuid,text,bigint,bigint,bigint) TO cf_app,cf_worker;

-- market_reports.sql with canCancel.
CREATE OR REPLACE FUNCTION jobs.latest_market(w uuid,label text,key_hash text,selected uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'domain',j.plan#>>'{selection,domain}','kind',j.kind,
    'simulated',j.plan->'simulated',
    'acceptedAt',j.accepted_at,'state',j.state,'documentId',d.id,'documentDate',d.body->>'date',
    'canCancel',jobs.purchase_cancellable(j.organization_id,j.actor,j.accepted_at,j.sent_at,j.settled_at))
    || jobs.market_charges(j)
    || CASE WHEN j.plan ? 'report' THEN jsonb_build_object('report',j.plan->'report') ELSE '{}'::jsonb END
 FROM jobs.market_order j JOIN app.workspace a ON a.id=j.workspace_id AND a.customer_id=j.customer_id
 LEFT JOIN data.document d ON d.workspace_id=w AND d.id=j.document_id AND d.kind=jobs.market_label(j.plan,j.kind)
 WHERE j.workspace_id=w AND w=app.module_site(data.document_module(label),false)
   AND j.organization_id=app.config('org')::uuid AND j.kind=label AND j.purchase_key=key_hash
   AND (j.epoch=app.config('epoch')::uuid OR j.settled_at IS NOT NULL) AND j.accepted_at IS NOT NULL AND (selected IS NULL OR selected=j.id)
   AND app.preferences(w)->>'canManage'='true'
 ORDER BY j.accepted_at DESC,j.created_at DESC LIMIT 1
$$;

-- keyword_cost_history.sql with canCancel.
CREATE OR REPLACE FUNCTION jobs.keyword_summary(j jobs.keyword_order) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',j.id,'workspaceId',j.workspace_id,'organizationId',j.organization_id,
   'kind',q->>'kind','depth',q->'depth','channel',q->>'channel','simulated',q->'simulated',
   'priceVersion',j.price_version,'state',j.state,'requested',jsonb_array_length(q->'items'),
   'cached',(SELECT count(*) FROM jsonb_array_elements(q->'items') x WHERE x->>'unit' IS NULL),
   'delivered',j.delivered,'maximumCents',j.price,'chargedCents',j.charged,'createdAt',j.accepted_at,
   'finishedAt',j.settled_at,'nextCheckAt',j.next_check_at,'reducedUrls',j.reduced_urls,
   'canCancel',jobs.purchase_cancellable(j.organization_id,j.actor,j.accepted_at,j.sent_at,j.settled_at))
   || coalesce(jobs.keyword_external_charges(j),'{}'::jsonb)
 FROM (SELECT j.plan->'quote' AS q) details
$$;
