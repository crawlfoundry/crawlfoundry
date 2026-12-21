-- Only the server timer can retire abandoned requests. Use the same two-minute
-- lease as continue_visibility. A send intent is never proof of a free failure.
CREATE INDEX visibility_run_pending ON data.visibility_run(started_at,id) WHERE finished_at IS NULL;
CREATE INDEX visibility_exploration_pending ON data.visibility_exploration(created_at,id) WHERE finished_at IS NULL;

CREATE FUNCTION data.recover_visibility() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
  item record; n integer:=0; pending boolean;
BEGIN
 IF session_user<>'cf_app' OR NOT app.ready() OR app.config('credential') IS NOT NULL
 THEN RAISE insufficient_privilege; END IF;
 FOR item IN
   SELECT r.id,r.workspace_id,w.organization_id,r.maximum_cents,r.sent_at,r.provider
   FROM data.visibility_run r JOIN app.workspace w ON w.id=r.workspace_id
   WHERE r.finished_at IS NULL AND r.started_at<=at_ms-120000
   ORDER BY r.started_at,r.id LIMIT 25 FOR UPDATE OF w,r SKIP LOCKED
 LOOP
   pending:=item.sent_at IS NOT NULL AND item.provider<>'local';
   IF NOT pending THEN
     PERFORM billing.visibility_settle_budget(item.id,false,item.organization_id,item.maximum_cents,0,false,at_ms);
   END IF;
   UPDATE data.visibility_run SET finished_at=at_ms,
     failure=CASE WHEN pending THEN 'unresolved' ELSE 'interrupted' END,
     charged_cents=CASE WHEN NOT pending THEN 0 END,actual_usd=CASE WHEN NOT pending THEN '0' END
   WHERE id=item.id;
   UPDATE app.workspace SET revision=revision+1 WHERE id=item.workspace_id;
   n:=n+1;
 END LOOP;

 FOR item IN
   SELECT e.id,e.workspace_id,e.organization_id,e.maximum_cents,e.sent_at,e.results
   FROM data.visibility_exploration e JOIN app.workspace w ON w.id=e.workspace_id
   WHERE e.finished_at IS NULL AND e.created_at<=at_ms-120000
   ORDER BY e.created_at,e.id LIMIT 25 FOR UPDATE OF w,e SKIP LOCKED
 LOOP
   pending:=item.sent_at IS NOT NULL AND EXISTS(
     SELECT FROM jsonb_array_elements(item.results) line WHERE line->>'provider'<>'local');
   IF NOT pending THEN
     PERFORM billing.visibility_settle_budget(item.id,true,item.organization_id,item.maximum_cents,0,false,at_ms);
   END IF;
   UPDATE data.visibility_exploration SET finished_at=at_ms,
     state=CASE WHEN pending THEN 'unresolved' ELSE 'failed' END,
     charged_cents=CASE WHEN NOT pending THEN 0 END,actual_usd=CASE WHEN NOT pending THEN '0' END,
     results=(SELECT jsonb_agg(line || CASE WHEN pending AND line->>'provider'<>'local'
       THEN '{"state":"unresolved"}'::jsonb
       ELSE '{"state":"failed","chargedCents":0,"actualUsd":"0"}'::jsonb END ORDER BY pos)
       FROM jsonb_array_elements(item.results) WITH ORDINALITY AS lines(line,pos))
   WHERE id=item.id;
   UPDATE app.workspace SET revision=revision+1 WHERE id=item.workspace_id;
   n:=n+1;
 END LOOP;
 IF n>0 THEN PERFORM pg_notify('cf_changes',''); END IF;
 RETURN n;
END $$;

-- A delayed answer may race recovery or an explicit receipt lookup. The
-- original id, profile and authority still bind publication. Row locks in
-- reconcile_visibility fence both contenders before the wallet is touched.
ALTER FUNCTION data.finish_visibility(uuid,text,jsonb,text) RENAME TO finish_active_visibility;
REVOKE ALL ON FUNCTION data.finish_active_visibility(uuid,text,jsonb,text) FROM PUBLIC,cf_app;
CREATE FUNCTION data.finish_visibility(run_id uuid,configured text,result jsonb,issue text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run;
BEGIN
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND profile=configured FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF r.finished_at IS NULL THEN RETURN data.finish_active_visibility(run_id,configured,result,issue); END IF;
 IF r.failure IS DISTINCT FROM 'unresolved' OR r.sent_at IS NULL
   OR (issue IS NOT NULL AND (result->>'confirmedUnbilled')::boolean IS NOT TRUE)
   OR (r.plan IS NULL AND r.actor IS DISTINCT FROM app.config('actor'))
   OR NOT data.lock_visibility(r.workspace_id,r.actor,r.plan IS NOT NULL)
   THEN RETURN false; END IF;
 RETURN data.reconcile_visibility(r.workspace_id,r.id,result || jsonb_build_object(
   'status', CASE WHEN issue IS NULL THEN 'completed' ELSE 'failed' END));
END $$;

-- Never attach an old response to a changed prompt or a withdrawn plan.
-- A billed answer still settles against the original reservation.
ALTER FUNCTION data.reconcile_visibility(uuid,uuid,jsonb) RENAME TO settle_visibility_receipt;
REVOKE ALL ON FUNCTION data.settle_visibility_receipt(uuid,uuid,jsonb) FROM PUBLIC,cf_app;
CREATE FUNCTION data.reconcile_visibility(w uuid,run_id uuid,resolution jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r data.visibility_run; at_ms bigint; team uuid; charge integer; scheduled boolean:=app.config('credential') IS NULL;
BEGIN
 SELECT * INTO r FROM data.visibility_run WHERE id=run_id AND workspace_id=w
   AND failure='unresolved' AND sent_at IS NOT NULL FOR UPDATE;
 IF NOT FOUND OR NOT data.lock_visibility(w,CASE WHEN scheduled THEN r.actor ELSE app.config('actor') END,scheduled)
   THEN RETURN false; END IF;
 IF resolution->>'status'='completed' AND (
   r.authority IS DISTINCT FROM data.visibility_authority(w,r.prompt,r.actor)
   OR (r.plan IS NOT NULL AND NOT EXISTS(SELECT FROM data.visibility_plan p WHERE p.workspace_id=w
      AND p.prompt=r.prompt AND p.provider=r.provider AND p.version=r.plan))) THEN
   at_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   SELECT organization_id INTO STRICT team FROM app.workspace WHERE id=w;
   charge:=(resolution->>'chargedCents')::integer;
   PERFORM billing.visibility_settle_budget(r.id,false,team,r.maximum_cents,charge,true,at_ms);
   UPDATE data.visibility_run SET failure='revoked',charged_cents=charge,actual_usd=resolution->>'actualUsd',
     receipt=resolution->'receipt' WHERE id=r.id;
   UPDATE app.workspace SET revision=revision+1 WHERE id=w;
   PERFORM pg_notify('cf_changes','');
   RETURN true;
 END IF;
 RETURN data.settle_visibility_receipt(w,run_id,resolution);
END $$;

-- Only a manager in this workspace can request a provider lookup. Bind the
-- lookup to the original offer (including payer and simulated/live mode).
CREATE OR REPLACE FUNCTION data.visibility_run_receipt(w uuid,run_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
   'id',r.id,'workspaceId',r.workspace_id,'organizationId',aw.organization_id,'customerId',aw.customer_id,
   'profile',r.profile,'prompt',r.prompt,'request',r.request,'provider',r.provider,'model',r.model,'maximumCents',r.maximum_cents,
   'eurPerUsd',r.eur_per_usd,'startedAt',r.started_at,'sentAt',r.sent_at,
   'failure',r.failure,'receipt',r.receipt,'input',d.body
 )
 FROM data.visibility_run r
 JOIN app.workspace aw ON aw.id=r.workspace_id
 LEFT JOIN data.document d ON d.workspace_id=r.workspace_id AND d.id=r.prompt AND d.kind='prompt'
 WHERE r.workspace_id=w AND r.id=run_id AND session_user='cf_app' AND app.ready()
   AND w=app.module_site('visibility',true) AND app.preferences(w)->>'canManage'='true'
$$;

CREATE OR REPLACE FUNCTION data.mark_exploration_sent(w uuid,eid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 UPDATE data.visibility_exploration e SET sent_at=at_ms FROM app.workspace s
 WHERE e.workspace_id=w AND e.id=eid AND e.actor=app.config('actor')
   AND s.id=w AND e.organization_id=s.organization_id AND e.customer_id=s.customer_id
   AND e.created_at>at_ms-120000 AND e.finished_at IS NULL AND e.sent_at IS NULL;
 RETURN FOUND;
END $$;

-- The Explorer keeps one reservation for the entire selection. A late
-- callback must retain completed items even when other items are ambiguous.
ALTER FUNCTION data.finish_exploration(uuid,uuid,text,jsonb,integer,text,jsonb) RENAME TO finish_active_exploration;
REVOKE ALL ON FUNCTION data.finish_active_exploration(uuid,uuid,text,jsonb,integer,text,jsonb) FROM PUBLIC,cf_app;
CREATE FUNCTION data.finish_exploration(
  w uuid,eid uuid,final_state text,results_json jsonb,charged integer,act_usd text,receipt_json jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE e data.visibility_exploration;
BEGIN
 PERFORM data.lock_visibility(w,app.config('actor'),false);
 SELECT * INTO e FROM data.visibility_exploration WHERE workspace_id=w AND id=eid AND actor=app.config('actor') FOR UPDATE;
 IF NOT FOUND OR e.sent_at IS NULL THEN RETURN false; END IF;
 IF e.finished_at IS NULL THEN
   RETURN data.finish_active_exploration(w,eid,final_state,results_json,charged,act_usd,receipt_json);
 END IF;
 IF e.state<>'unresolved' OR e.receipt IS NOT NULL THEN RETURN false; END IF;
 IF final_state='unresolved' THEN
   UPDATE data.visibility_exploration SET results=results_json,receipt=receipt_json,actual_usd=act_usd WHERE id=eid;
   PERFORM app.changed(w);
   RETURN true;
 END IF;
 RETURN data.reconcile_exploration(w,eid,final_state,results_json,charged,act_usd,receipt_json);
END $$;

CREATE FUNCTION data.exploration_receipt(w uuid,eid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('exploration',data.explorer_row(e),'sentAt',e.sent_at,
   'selection',e.providers,'receipt',e.receipt)
 FROM data.visibility_exploration e JOIN app.workspace s ON s.id=e.workspace_id
   AND s.organization_id=e.organization_id AND s.customer_id=e.customer_id
 WHERE e.workspace_id=w AND e.id=eid AND e.state='unresolved' AND e.sent_at IS NOT NULL
   AND session_user='cf_app' AND app.ready() AND w=app.module_site('visibility',true)
   AND app.preferences(w)->>'canManage'='true'
$$;

REVOKE ALL ON FUNCTION data.recover_visibility(),data.finish_visibility(uuid,text,jsonb,text),
 data.reconcile_visibility(uuid,uuid,jsonb),data.finish_exploration(uuid,uuid,text,jsonb,integer,text,jsonb),
 data.exploration_receipt(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.recover_visibility(),data.finish_visibility(uuid,text,jsonb,text),
 data.reconcile_visibility(uuid,uuid,jsonb),data.finish_exploration(uuid,uuid,text,jsonb,integer,text,jsonb),
 data.exploration_receipt(uuid,uuid) TO cf_app;
