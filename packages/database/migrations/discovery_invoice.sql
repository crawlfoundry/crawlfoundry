-- A supplier can bill the operator after cancellation or hold expiry.
-- Such a receipt must never increase the customer's settled amount.
ALTER TABLE data.discovery_send
 ADD COLUMN operator_only boolean NOT NULL DEFAULT false CHECK (NOT operator_only OR state='answered'),
 ADD COLUMN eur_per_usd text CHECK (eur_per_usd~'^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$' AND eur_per_usd::numeric>0);

-- Same per-cell reference as requestId(order,step) in the Discovery worker.
CREATE FUNCTION data.discovery_meter(task uuid,step integer) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT overlay(overlay(left(encode(sha256(convert_to(task::text||':'||step::text,'UTF8')),'hex'),32)
   placing '4' from 13) placing '8' from 17)::uuid
$$;
REVOKE ALL ON FUNCTION data.discovery_meter(uuid,integer) FROM PUBLIC;

-- AI cells use separate grants. Remember the original rate at dispatch,
-- never a later rate or an estimate calculated from rounded EUR cents.
CREATE FUNCTION data.discovery_rate() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 SELECT p.settings->>'eurPerUsd' INTO NEW.eur_per_usd
 FROM app.provider_usage u JOIN app.provider_setting p ON p.kind=u.kind
 WHERE u.id=data.discovery_meter(NEW.task_id,NEW.step) AND u.maximum_cents=100*NEW.maximum_eur
   AND u.cost_cents IS NULL AND app.visibility_grant_valid(p,u.visibility_binding,NEW.sent_at);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION data.discovery_rate() FROM PUBLIC;
CREATE TRIGGER discovery_rate BEFORE INSERT ON data.discovery_send FOR EACH ROW EXECUTE FUNCTION data.discovery_rate();

-- Only invoice fields survive research cleanup. No actor, search terms,
-- model input, results, original supplier ID or usable lease. Only an open
-- send needs the sender fingerprint and maximum to verify a late answer.
CREATE VIEW billing.discovery_live WITH (security_invoker=true) AS
 SELECT id,organization_id,workspace_id,customer_id,kind,accepted_at,finished_at,state,
   maximum_cents,charged_cents,held_cents,held_until,(progress->>'confirmedEur')::numeric AS confirmed
 FROM data.discovery_task WHERE kind<>'collect' AND accepted_at IS NOT NULL;
CREATE VIEW billing.discovery_lines WITH (security_invoker=true) AS
 SELECT s.task_id,s.step,s.part,s.cost_eur,s.operator_only,s.receipt,
   CASE WHEN d.kind='fanout' THEN d.plan->'models'->(s.step%nullif(jsonb_array_length(d.plan->'models'),0))->>'provider'
     ELSE 'dataforseo' END AS provider,
   CASE WHEN d.kind='fanout' THEN s.eur_per_usd ELSE d.plan->>'eurPerUsd' END AS rate,
   CASE WHEN s.state='sent' THEN sha256(convert_to(s.sender::text,'UTF8')) END AS sender_hash,
   CASE WHEN s.state='sent' THEN s.maximum_eur END AS maximum_eur,
   CASE WHEN s.state='sent' THEN (d.plan->'maximumUsd'->>s.step)::numeric END AS maximum_usd
 FROM data.discovery_send s JOIN data.discovery_task d ON d.id=s.task_id;

CREATE TABLE billing.discovery_archive AS TABLE billing.discovery_live WITH NO DATA;
ALTER TABLE billing.discovery_archive ADD PRIMARY KEY(id),
 ADD FOREIGN KEY (workspace_id) REFERENCES app.workspace(id) ON DELETE CASCADE,
 ADD FOREIGN KEY (organization_id,customer_id) REFERENCES app.customer(organization_id,id) ON DELETE CASCADE;
CREATE INDEX discovery_archive_scope ON billing.discovery_archive(organization_id,workspace_id,accepted_at);
CREATE TABLE billing.discovery_archive_line AS TABLE billing.discovery_lines WITH NO DATA;
ALTER TABLE billing.discovery_archive_line ADD PRIMARY KEY(task_id,step,part),
 ADD FOREIGN KEY (task_id) REFERENCES billing.discovery_archive(id) ON DELETE CASCADE,
 ADD CHECK (receipt IS NULL OR billing.valid_provider_receipt(receipt)),
 ADD CHECK (provider IN ('dataforseo','openrouter','anthropic','openai','gemini','perplexity')),
 ADD CHECK (rate~'^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$');
ALTER TABLE billing.discovery_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.discovery_archive FORCE ROW LEVEL SECURITY;
ALTER TABLE billing.discovery_archive_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing.discovery_archive_line FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON billing.discovery_archive TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON billing.discovery_archive_line TO cf_migrate USING (true) WITH CHECK (true);
CREATE TRIGGER fixed_discovery_archive BEFORE UPDATE ON billing.discovery_archive FOR EACH ROW
 EXECUTE FUNCTION billing.immutable_posting();
CREATE TRIGGER fixed_discovery_line BEFORE UPDATE ON billing.discovery_archive_line FOR EACH ROW
 WHEN (OLD.sender_hash IS NULL OR NEW.sender_hash IS NOT NULL OR NEW.operator_only IS NOT TRUE)
 EXECUTE FUNCTION billing.immutable_posting();

-- Take the snapshot before the run FK cascades into its send records.
-- Workspace and customer deletion still remove the associated evidence.
CREATE FUNCTION billing.keep_discovery_invoice() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS (SELECT FROM data.discovery_send WHERE task_id=OLD.id)
   AND EXISTS (SELECT FROM app.workspace WHERE id=OLD.workspace_id AND organization_id=OLD.organization_id)
   AND EXISTS (SELECT FROM app.customer WHERE organization_id=OLD.organization_id AND id=OLD.customer_id) THEN
   INSERT INTO billing.discovery_archive SELECT * FROM billing.discovery_live WHERE id=OLD.id;
   INSERT INTO billing.discovery_archive_line SELECT * FROM billing.discovery_lines WHERE task_id=OLD.id;
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION billing.keep_discovery_invoice() FROM PUBLIC;
CREATE TRIGGER keep_discovery_invoice BEFORE DELETE ON data.discovery_task FOR EACH ROW
 WHEN (OLD.accepted_at IS NOT NULL AND OLD.kind<>'collect') EXECUTE FUNCTION billing.keep_discovery_invoice();

CREATE VIEW billing.discovery_proofs WITH (security_invoker=true) AS
 SELECT * FROM billing.discovery_lines UNION ALL SELECT * FROM billing.discovery_archive_line;
CREATE VIEW billing.discovery_invoices WITH (security_invoker=true) AS
 SELECT d.id,d.organization_id,d.workspace_id,d.kind,d.accepted_at,d.finished_at,d.maximum_cents,
   d.charged_cents,d.held_cents,d.held_until,parts.open,
   d.finished_at IS NULL OR parts.open>0 OR (d.state='unresolved' AND NOT parts.supplement) AS pending,
   CASE WHEN d.charged_cents IS NOT NULL AND parts.open=0 THEN ceil(parts.total*100)::integer END AS operator_cents,
   d.charged_cents IS NULL OR (d.charged_cents=least(d.maximum_cents,ceil(100*parts.confirmed))
     AND d.confirmed=parts.confirmed
     AND (d.kind='fanout' OR (u.id IS NOT NULL AND (u.cost_cents=ceil(100*parts.total) OR parts.open>0)))) IS TRUE AS valid,
   parts.lines
 FROM (SELECT * FROM billing.discovery_live UNION ALL SELECT * FROM billing.discovery_archive) d
 LEFT JOIN app.provider_usage u ON u.id=d.id
 CROSS JOIN LATERAL (
   SELECT count(*) FILTER (WHERE s.sender_hash IS NOT NULL OR (s.cost_eur>0 AND
       (s.receipt->>'hash' IS NULL OR s.receipt->>'usd' IS NULL OR s.receipt->>'provider'<>s.provider)))::int AS open,
     bool_or(s.operator_only) AS supplement,coalesce(sum(s.cost_eur),0) AS total,
     coalesce(sum(s.cost_eur) FILTER (WHERE NOT s.operator_only),0) AS confirmed,
     jsonb_agg(jsonb_build_object('provider',s.provider,'eur',s.cost_eur::text,'rate',s.rate,
       'hash',CASE WHEN s.receipt->>'provider'=s.provider THEN s.receipt->>'hash' END,
       'usd',CASE WHEN s.sender_hash IS NULL AND s.receipt->>'provider'=s.provider AND s.receipt->>'hash' IS NOT NULL
         THEN s.receipt->>'usd' END) ORDER BY s.step,s.part) AS lines
   FROM billing.discovery_proofs s WHERE s.task_id=d.id HAVING count(*)>0
 ) parts;
REVOKE ALL ON billing.discovery_archive,billing.discovery_archive_line,billing.discovery_live,
 billing.discovery_lines,billing.discovery_proofs,billing.discovery_invoices FROM PUBLIC,cf_app,cf_worker;

-- Verify the original price, per-call ceiling and the operator AI meter.
CREATE FUNCTION data.discovery_amount(s billing.discovery_proofs,proof jsonb,cost numeric)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.part=0 AND proof->>'hash' IS NOT NULL AND proof->>'provider'=s.provider
   AND cost BETWEEN 0 AND s.maximum_eur
   AND cost=ceil((proof->>'usd')::numeric*s.rate::numeric*10000000000)/10000000000
   AND CASE WHEN s.provider='dataforseo' THEN (proof->>'usd')::numeric<=s.maximum_usd
     ELSE EXISTS (SELECT FROM app.provider_usage u WHERE u.kind=s.provider AND u.visibility_binding IS NOT NULL
       AND u.id=data.discovery_meter(s.task_id,s.step) AND u.maximum_cents=100*s.maximum_eur
       AND u.cost_cents=ceil(cost*100)) END
$$;
REVOKE ALL ON FUNCTION data.discovery_amount(billing.discovery_proofs,jsonb,numeric) FROM PUBLIC;

-- Take the same parent lock as claim, cancellation, hold expiry and deletion
-- before touching the send. A successor can close before or after this write.
CREATE FUNCTION data.record_discovery_send(task uuid,held_lease uuid,at_step integer,at_part integer,cost numeric,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task; s billing.discovery_proofs; now_ms bigint; archived boolean; late boolean; separate boolean;
 confirmed numeric; total numeric; charged integer; actual integer; cap integer; pending integer;
BEGIN
 IF session_user<>'cf_worker' OR (cost IS NULL AND proof IS NULL) OR cost<0 OR NOT app.ready()
   THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM data.discovery_task WHERE id=task FOR UPDATE;
 archived:=NOT FOUND;
 IF archived THEN
   SELECT maximum_cents INTO cap FROM billing.discovery_archive
     WHERE id=task AND state IN ('unresolved','cancelled') FOR UPDATE;
   IF NOT FOUND OR cost IS NULL THEN RETURN false; END IF;
 ELSE
   IF t.state NOT IN ('running','unresolved','cancelled') THEN RETURN false; END IF;
   cap:=t.maximum_cents;
 END IF;
 SELECT * INTO s FROM billing.discovery_proofs WHERE task_id=task AND step=at_step AND part=at_part
   AND sender_hash=sha256(convert_to(held_lease::text,'UTF8'));
 IF NOT FOUND OR (s.receipt IS NOT NULL AND s.receipt IS DISTINCT FROM proof)
   OR cost>s.maximum_eur OR cost<>round(cost,10) THEN RETURN false; END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 late:=archived OR t.state<>'running';
 IF cost IS NOT NULL AND (late OR s.provider='dataforseo' OR t.lease IS DISTINCT FROM held_lease OR t.lease_until<=now_ms)
   AND data.discovery_amount(s,proof,cost) IS NOT TRUE THEN RETURN false; END IF;
 IF archived THEN
   UPDATE billing.discovery_archive_line SET receipt=proof,cost_eur=cost,operator_only=true,
     sender_hash=NULL,maximum_eur=NULL,maximum_usd=NULL
   WHERE task_id=task AND step=at_step AND part=at_part AND sender_hash=s.sender_hash;
 ELSE
   separate:=late AND (t.state='cancelled' OR t.held_cents=0 OR t.held_until<=now_ms);
   UPDATE data.discovery_send SET receipt=proof,cost_eur=cost,
     answered_at=CASE WHEN cost IS NOT NULL THEN now_ms END,
     state=CASE WHEN cost IS NULL THEN 'sent' ELSE 'answered' END,
     operator_only=separate AND cost IS NOT NULL
   WHERE task_id=task AND step=at_step AND part=at_part AND sender=held_lease AND state='sent';
 END IF;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT late OR cost IS NULL THEN RETURN true; END IF;

 -- Only a fully evidenced settlement can release the last reservation.
 SELECT coalesce(sum(cost_eur) FILTER (WHERE NOT operator_only),0),sum(cost_eur),
   count(*) FILTER (WHERE sender_hash IS NOT NULL)
 INTO confirmed,total,pending FROM billing.discovery_proofs WHERE task_id=task;
 IF pending>0 THEN RETURN true; END IF;
 charged:=ceil(confirmed*100)::integer;
 actual:=ceil(total*100)::integer;
 IF actual>cap THEN RAISE check_violation; END IF;
 IF s.provider='dataforseo' THEN
   -- The provisional operator exposure is not a wallet charge.
   UPDATE app.provider_usage SET cost_cents=actual,settled_at=now_ms
   WHERE id=task AND kind='dataforseo' AND visibility_binding IS NULL
     AND maximum_cents=cap AND cost_cents BETWEEN actual AND cap;
   IF NOT FOUND THEN RAISE check_violation; END IF;
 END IF;
 IF archived THEN RETURN true; END IF;
 IF charged<t.charged_cents OR charged>t.charged_cents+t.held_cents
   OR (separate AND charged<>t.charged_cents) THEN RAISE check_violation; END IF;
 UPDATE data.discovery_task SET charged_cents=charged,held_cents=0,held_until=NULL,
   state=CASE WHEN state='cancelled' THEN state WHEN (progress->>'delivered')::int>0 THEN 'partial' ELSE 'failed' END,
   progress=progress||jsonb_build_object('confirmedEur',confirmed::text,'openSends',0)
 WHERE id=task;
 PERFORM data.settle_discovery_hold(task,charged,true,false);
 UPDATE data.discovery_run SET updated_at=greatest(updated_at,now_ms)
   WHERE workspace_id=t.workspace_id AND id=t.run_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION data.record_discovery_send(uuid,uuid,integer,integer,numeric,jsonb) FROM PUBLIC,cf_app,cf_worker;

CREATE OR REPLACE FUNCTION data.discovery_answer(task uuid,held_lease uuid,at_step integer,at_part integer,cost numeric)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT data.record_discovery_send(task,held_lease,at_step,at_part,cost,NULL)
$$;
CREATE OR REPLACE FUNCTION data.discovery_receipt(task uuid,held_lease uuid,at_step integer,at_part integer,cost numeric,proof jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF proof IS NULL THEN RAISE insufficient_privilege; END IF;
 RETURN data.record_discovery_send(task,held_lease,at_step,at_part,cost,proof);
END $$;
