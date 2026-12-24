-- Only a newly bound Labs send whose transport lost the response can be
-- reviewed. NULL receipts from earlier versions also include contradictions.
-- Nothing here is copied into invoice archives when research is deleted.
ALTER TABLE data.discovery_send
 ADD COLUMN review_hash bytea,
 ADD COLUMN review_at bigint,
 ADD COLUMN review_id uuid,
 ADD COLUMN review_read boolean NOT NULL DEFAULT false;
CREATE INDEX discovery_reviews ON data.discovery_send(review_at) WHERE review_at>0;
CREATE INDEX discovery_receipt_hash ON data.discovery_send((receipt->>'hash')) WHERE receipt->>'hash' IS NOT NULL;
CREATE INDEX discovery_archive_receipt_hash ON billing.discovery_archive_line((receipt->>'hash')) WHERE receipt->>'hash' IS NOT NULL;

CREATE FUNCTION data.discovery_fingerprint(t data.discovery_task,s data.discovery_send) RETURNS bytea
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT sha256(convert_to(jsonb_build_array(t.id,t.organization_id,t.workspace_id,t.customer_id,t.actor,
   t.run_id,t.kind,t.accepted_at,t.maximum_cents,t.plan,s.step,s.part,s.sent_at,s.sender,s.maximum_eur,
   p.settings->>'login')::text,'UTF8')) FROM app.provider_setting p WHERE p.kind='dataforseo'
$$;
CREATE FUNCTION data.bind_discovery_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 SELECT data.discovery_fingerprint(t,NEW) INTO NEW.review_hash FROM data.discovery_task t
 WHERE t.id=NEW.task_id AND t.lease=NEW.sender AND t.state='running' AND t.kind IN ('metrics','related','competitor')
   AND t.plan->>'meter'='dataforseo' AND t.plan->>'channel'='selfhost';
 RETURN NEW;
END $$;
CREATE TRIGGER bind_discovery_review BEFORE INSERT ON data.discovery_send FOR EACH ROW
 WHEN (NEW.part=0) EXECUTE FUNCTION data.bind_discovery_review();
REVOKE ALL ON FUNCTION data.discovery_fingerprint(data.discovery_task,data.discovery_send),
 data.bind_discovery_review() FROM PUBLIC,cf_app,cf_worker;

-- Set only by the original sender after transport failure and a lookup
-- without a matching row. A malformed or conflicting answer never opts in.
CREATE FUNCTION data.discovery_loss(task uuid,held_lease uuid,at_step integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() THEN RAISE insufficient_privilege; END IF;
 UPDATE data.discovery_send SET review_at=0
 WHERE task_id=task AND step=at_step AND part=0 AND sender=held_lease AND state='sent'
   AND receipt IS NULL AND review_hash IS NOT NULL AND review_at IS NULL;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION data.discovery_loss(uuid,uuid,integer) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.discovery_loss(uuid,uuid,integer) TO cf_worker;

-- A review is separate from the purchase lease. Repeat the checks before
-- the free HTTP read and again when committing the evidence. Never keep
-- database locks across an external call or disclose the original sender.
CREATE FUNCTION data.review_discovery(task uuid,site uuid,org_id uuid,token uuid,phase text,
 cost numeric DEFAULT NULL,proof jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; s data.discovery_send; now_ms bigint;
BEGIN
 IF session_user<>'cf_worker' OR NOT app.ready() OR app.service_mode()<>'selfhost' OR token IS NULL
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task AND workspace_id=site AND organization_id=org_id
   AND kind IN ('metrics','related','competitor') AND state='unresolved' AND lease IS NULL
   AND accepted_at IS NOT NULL AND finished_at IS NOT NULL AND plan->>'epoch'=app.config('epoch')
   AND plan->>'meter'='dataforseo' AND plan->>'channel'='selfhost' FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO s FROM data.discovery_send WHERE task_id=task AND state='sent' AND part=0 AND receipt IS NULL
   AND review_at IS NOT NULL AND review_hash IS NOT NULL FOR UPDATE;
 IF NOT FOUND OR s.review_hash IS DISTINCT FROM data.discovery_fingerprint(t,s)
   OR s.sent_at<=floor(extract(epoch FROM statement_timestamp())*1000)-30::bigint*86400000
   OR (SELECT count(*) FROM data.discovery_send WHERE task_id=task AND state='sent')<>1
   OR NOT EXISTS(SELECT FROM data.discovery_run r WHERE r.workspace_id=site AND r.id=t.run_id
       AND r.market=t.plan->>'market' AND r.language=t.plan->>'language')
   OR NOT EXISTS(SELECT FROM app.authority(t.actor,site) a
       WHERE a.org=org_id AND a.customer=t.customer_id AND a.writable)
   THEN RETURN NULL; END IF;
 PERFORM FROM app.organization o JOIN app.membership m ON m.organization_id=o.id
   JOIN app.installation i ON i.operator_id=m.user_id
   WHERE o.id=org_id AND i.enabled AND NOT i.paused AND m.active AND m.role='owner' AND m.scope='all'
     AND NOT ('keywords'=ANY(i.disabled_modules||o.disabled_modules)) FOR SHARE OF i,o,m;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM FROM app.provider_setting p JOIN app.provider_usage u ON u.kind=p.kind
   WHERE p.kind='dataforseo' AND u.id=task AND u.visibility_binding IS NULL
     AND u.maximum_cents=t.maximum_cents AND u.cost_cents BETWEEN t.charged_cents AND t.maximum_cents
   FOR SHARE OF p,u;
 IF NOT FOUND OR data.discovery_profile(t.plan->'binding',CASE WHEN t.kind='competitor'
     THEN (t.plan#>>'{requests,0,limit}')::integer ELSE 0 END) IS NOT TRUE THEN RETURN NULL; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF phase='start' THEN
   IF s.review_at>now_ms-300000 THEN RETURN NULL; END IF;
   -- Independent one-shot CLI processes share the manual Labs read limit.
   PERFORM pg_advisory_xact_lock(hashtextextended('discovery:review',0));
   IF (SELECT count(*) FROM data.discovery_send WHERE review_at>0 AND review_at>now_ms-60000)>=10
     THEN RETURN NULL; END IF;
   UPDATE data.discovery_send SET review_id=token,review_at=now_ms,review_read=false
     WHERE task_id=task AND step=s.step AND part=0;
   RETURN jsonb_build_object('customerId',t.customer_id,'sentAt',s.sent_at,'tag',data.discovery_meter(task,s.step),
     'market',t.plan->>'market','language',t.plan->>'language','binding',t.plan->'binding',
     'request',t.plan->'requests'->s.step,'maximumUsd',t.plan->'maximumUsd'->s.step);
 END IF;
 IF s.review_id IS DISTINCT FROM token OR s.review_at<=now_ms-300000 THEN RETURN NULL; END IF;
 IF phase='read' THEN
   IF s.review_read THEN RETURN NULL; END IF;
   UPDATE data.discovery_send SET review_read=true WHERE task_id=task AND step=s.step AND part=0;
   RETURN 'true'::jsonb;
 END IF;
 IF NOT s.review_read THEN RETURN NULL; END IF;
 IF phase='confirm' THEN
   IF cost IS NULL OR proof IS NULL OR proof->>'provider' IS DISTINCT FROM 'dataforseo'
      OR billing.valid_provider_receipt(proof) IS NOT TRUE THEN RETURN NULL; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(proof->>'hash',0));
   IF NOT EXISTS(SELECT FROM billing.discovery_proofs p WHERE p.provider='dataforseo'
       AND p.receipt->>'hash'=proof->>'hash') THEN
     RETURN to_jsonb(data.record_discovery_send(task,s.sender,s.step,0,cost,proof));
   END IF;
   phase:='conflict';
 END IF;
 -- A conflicting lookup cannot be replaced by a later, more convenient one.
 IF phase='conflict' THEN
   UPDATE data.discovery_send SET review_id=NULL,review_hash=NULL WHERE task_id=task AND step=s.step AND part=0;
 ELSIF phase='missing' THEN
   UPDATE data.discovery_send SET review_id=NULL WHERE task_id=task AND step=s.step AND part=0;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION data.review_discovery(uuid,uuid,uuid,uuid,text,numeric,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.review_discovery(uuid,uuid,uuid,uuid,text,numeric,jsonb) TO cf_worker;
