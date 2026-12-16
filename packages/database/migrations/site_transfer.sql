-- Only site data explicitly inventoried here may change organizations. Jobs,
-- balances and reusable credentials always belong to their original tenant.
CREATE FUNCTION app.transfer_blocks(s app.workspace,destination uuid,subject text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT array_remove(ARRAY[
   CASE WHEN EXISTS(SELECT FROM app.workspace WHERE organization_id=destination AND domain=s.domain)
     THEN 'domain' END,
   CASE WHEN (SELECT count(*) FROM app.workspace WHERE organization_id=destination)>=100
     THEN 'capacity' END,
   CASE WHEN EXISTS(SELECT FROM jobs.operation WHERE workspace_id=s.id AND status IN
                          ('queued','running','acceptance_unknown','unresolved'))
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id AND (settled_at IS NULL OR state='unresolved'))
     OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)
     THEN 'jobs' END,
   CASE WHEN EXISTS(SELECT FROM billing.hold WHERE workspace_id=s.id AND NOT settled)
     OR EXISTS(SELECT FROM jobs.keyword_order j JOIN billing.keyword_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM billing.budget b WHERE b.kind='workspace' AND b.subject=s.id::text AND
       ((b.unit,b.period,b.maximum)<>('jobs','parallel',1) OR EXISTS(
         SELECT FROM billing.counter c WHERE c.budget=b.id AND (c.reserved>0 OR c.consumed>0))))
     OR EXISTS(SELECT FROM billing.wallet WHERE organization_id=destination AND price<>0)
     THEN 'funds' END,
   CASE WHEN s.origin IS NOT NULL OR s.sample_title IS NOT NULL OR s.sample_description IS NOT NULL
     OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM app.google_request WHERE workspace_id=s.id AND expires_at>extract(epoch FROM statement_timestamp())*1000)
     OR EXISTS(SELECT FROM app.https_approval WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM app.public_https_approval WHERE workspace_id=s.id)
     THEN 'connections' END,
   CASE WHEN EXISTS(SELECT FROM jobs.rank_campaign WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.visibility_plan WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id)
     THEN 'schedules' END,
   CASE WHEN EXISTS(SELECT FROM app.invitation i WHERE i.organization_id=s.organization_id
       AND i.permission->>'scope'='site' AND i.permission->'targets' ? s.id::text
       AND jsonb_array_length(i.permission->'targets')>1
       AND i.epoch=app.config('epoch')::uuid AND i.expires_at>extract(epoch FROM statement_timestamp())*1000)
     THEN 'invitations' END,
   CASE WHEN EXISTS(SELECT FROM data.document WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)
     THEN 'documents' END,
   CASE WHEN EXISTS(SELECT FROM data.keyword_reading WHERE workspace_id=s.id AND source='provider')
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id)
     OR (EXISTS(SELECT FROM data.keyword WHERE workspace_id=s.id) AND EXISTS(
         SELECT FROM app.organization o CROSS JOIN app.installation i
         WHERE o.id IN (s.organization_id,destination) AND (NOT 'keywords'=ANY(app.features())
           OR 'keywords'=ANY(o.disabled_modules||i.disabled_modules))))
     THEN 'rankings' END,
   CASE WHEN app.transfer_audits_ready(s,subject) IS NOT TRUE THEN 'audits' END
 ],NULL)
$$;

-- Hash each bounded reading first, then its keyword group. The approved
-- snapshot binds content as well as row counts without keeping any copy of
-- the terms, URLs or results in the handover table.
CREATE FUNCTION app.transfer_inventory(s app.workspace,include_audits boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH terms AS (
   SELECT count(*) n,sha256(string_agg(sha256(convert_to(to_jsonb(k)::text,'UTF8')), ''::bytea ORDER BY k.id)) digest
   FROM data.keyword k WHERE k.workspace_id=s.id
 ), readings AS (
   SELECT r.keyword_id,count(*) FILTER(WHERE r.kind='serp') rankings,
      count(*) FILTER(WHERE r.kind='metrics') metrics,
      sha256(string_agg(sha256(convert_to(to_jsonb(r)::text,'UTF8')), ''::bytea ORDER BY r.kind,r.observed_at)) digest
   FROM data.keyword_reading r WHERE r.workspace_id=s.id AND r.source IN ('file','manual') GROUP BY r.keyword_id
 ), measurements AS (
   SELECT coalesce(sum(rankings),0) rankings,coalesce(sum(metrics),0) metrics,
     sha256(string_agg(digest,''::bytea ORDER BY keyword_id)) digest FROM readings
 )
 SELECT jsonb_build_object('keywords',k.n,'rankings',m.rankings,'metrics',m.metrics,
   'audits',h.outcome->'audits','pages',h.outcome->'pages','market',s.market,
   'language',s.language,'pageLimit',s.page_limit,'fingerprint',
   encode(sha256(convert_to(jsonb_build_array(s.id,s.organization_id,s.customer_id,s.domain,
     s.market,s.language,s.page_limit,s.preferences_revision,encode(k.digest,'hex'),encode(m.digest,'hex'),h.outcome)::text,'UTF8')),'hex'))
 FROM terms k CROSS JOIN measurements m CROSS JOIN
   (SELECT CASE WHEN include_audits THEN app.transfer_audit_inventory(s) ELSE '{"audits":0,"pages":0}'::jsonb END outcome) h
$$;

CREATE FUNCTION app.transfer_approved(inventory jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_jsonb(array_remove(ARRAY[
   CASE WHEN (inventory->>'keywords')::bigint>0 THEN 'keywords' END,
   CASE WHEN (inventory->>'metrics')::bigint>0 THEN 'metrics' END,
   CASE WHEN (inventory->>'rankings')::bigint>0 THEN 'rankings' END,
   CASE WHEN (inventory->>'audits')::bigint>0 THEN 'audits' END
 ],NULL))
$$;

CREATE FUNCTION app.transfer_detail(t app.site_transfer,s app.workspace) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',t.id,'expiresAt',t.expires_at,'workspaceId',s.id,'revision',t.site_revision,
   'inventory',t.inventory,'domain',s.domain,'source',t.source,'sourceName',t.source_name,'target',t.target,'targetName',t.target_name)
$$;

CREATE FUNCTION app.transfer_current(t app.site_transfer,s app.workspace) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.workspace_id=s.id AND s.revision=t.site_revision AND s.organization_id=t.source
   AND EXISTS(SELECT FROM app.organization o JOIN app.membership m ON m.organization_id=o.id
      WHERE o.id=t.source AND o.name=t.source_name AND m.user_id=t.sender
        AND m.active AND m.role='owner' AND app.org_stamp(m)=t.source_stamp)
   AND EXISTS(SELECT FROM app.organization o JOIN app.membership m ON m.organization_id=o.id
      WHERE o.id=t.target AND o.name=t.target_name AND m.user_id=t.recipient
        AND m.active AND m.role='owner' AND app.org_stamp(m)=t.target_stamp)
$$;

CREATE FUNCTION app.site_transfers(team uuid,expected text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE info jsonb:=app.org_info(team);
BEGIN
 IF info->>'role' IS DISTINCT FROM 'owner' OR expected IS NULL OR info->>'accessRevision' IS DISTINCT FROM expected
 THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH active AS MATERIALIZED (
   SELECT * FROM app.site_transfer WHERE (source=team OR target=team)
   AND epoch=app.config('epoch')::uuid AND expires_at>extract(epoch FROM statement_timestamp())*1000
 )
 SELECT jsonb_build_object(
   'ticket',(SELECT jsonb_build_object('id',id,'expiresAt',expires_at) FROM active WHERE token_hash IS NOT NULL),
   'transfers',coalesce((SELECT jsonb_agg(app.transfer_detail(t,s)||jsonb_build_object('blockers',
     CASE WHEN app.transfer_current(t,s) THEN app.transfer_blocks(s,t.target,t.sender) ELSE ARRAY['changed'] END)
     ORDER BY t.offered_at DESC,t.id)
     FROM active t JOIN app.workspace s ON s.id=t.workspace_id),'[]'::jsonb)));
END $$;

-- Each owner validates their own organization's generation. Never look up
-- another organization by name, and consume the ticket only on a valid offer.
CREATE FUNCTION app.site_transfer_change(team uuid,expected text,version integer,cmd jsonb,token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 op text:=cmd->>'action'; current_epoch uuid:=app.config('epoch')::uuid;
 t app.site_transfer; m app.membership; s app.workspace; w uuid; client uuid;
 now_ms bigint; blocked text[]; previous uuid; candidate uuid;
 missing CONSTANT jsonb:='{"error":"not_found"}'; stale CONSTANT jsonb:='{"error":"conflict"}';
BEGIN
 IF session_user<>'cf_app' OR app.org_info(team)->>'role' IS DISTINCT FROM 'owner'
   OR (app.config('credential')::jsonb->>'kind') IS DISTINCT FROM 'session'
   OR op IS NULL OR op NOT IN ('issue','preview','offer','accept','cancel')
 THEN RAISE insufficient_privilege; END IF;
 IF op='issue' THEN
   m:=app.lock_org(team,expected,version);
   IF m.user_id IS NULL THEN RETURN stale; END IF;
   IF m.role<>'owner' OR token IS NULL THEN RAISE insufficient_privilege; END IF;
   now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
   SELECT id INTO previous FROM app.site_transfer WHERE target=team AND token_hash IS NOT NULL
     AND epoch=current_epoch AND expires_at>now_ms FOR UPDATE;
   IF previous IS DISTINCT FROM (cmd->>'replace')::uuid THEN RETURN stale; END IF;
   DELETE FROM app.site_transfer WHERE target=team AND token_hash IS NOT NULL;
   INSERT INTO app.site_transfer(epoch,target,recipient,target_stamp,token_hash,created_at,expires_at)
     VALUES(current_epoch,team,m.user_id,expected,token,now_ms,now_ms+86400000) RETURNING * INTO t;
   RETURN jsonb_build_object('action','issue','id',t.id,'expiresAt',t.expires_at);
 END IF;

 IF op IN ('preview','offer') THEN
   w:=(cmd->>'workspaceId')::uuid;
   IF NOT EXISTS(SELECT FROM app.workspace WHERE id=w AND organization_id=team) THEN RETURN missing; END IF;
   SELECT * INTO t FROM app.site_transfer WHERE token_hash=token AND target<>team;
 ELSIF op='accept' THEN
   SELECT * INTO t FROM app.site_transfer WHERE id=(cmd->>'id')::uuid
     AND target=team AND token_hash IS NULL;
   w:=t.workspace_id;
 ELSE
   SELECT * INTO t FROM app.site_transfer WHERE id=(cmd->>'id')::uuid AND (source=team OR target=team);
   w:=t.workspace_id;
 END IF;
 IF t.id IS NULL OR t.epoch<>current_epoch OR t.expires_at<=extract(epoch FROM clock_timestamp())*1000
 THEN RETURN missing; END IF;
 candidate:=t.id;
 IF w IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('site-transfer:'||w,0));
   PERFORM FROM billing.wallet WHERE organization_id IN (team,t.source,t.target) ORDER BY organization_id FOR UPDATE;
 END IF;
 PERFORM FROM app.organization WHERE id IN (team,t.source,t.target) ORDER BY id FOR UPDATE;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN stale; END IF;
 IF m.role<>'owner' THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO t FROM app.site_transfer a WHERE a.id=candidate AND a.epoch=current_epoch
   AND (CASE WHEN op IN ('preview','offer') THEN a.token_hash=token
     ELSE a.workspace_id IS NOT DISTINCT FROM w END) FOR UPDATE;
 IF NOT FOUND OR t.expires_at<=extract(epoch FROM clock_timestamp())*1000 THEN RETURN missing; END IF;

 IF op='cancel' THEN
   DELETE FROM app.site_transfer WHERE id=t.id;
   IF w IS NOT NULL THEN
     UPDATE app.workspace SET revision=revision+1 WHERE id=w AND organization_id=t.source RETURNING * INTO s;
     PERFORM app.org_event(team,'withdrawSite',m.user_id,w::text,s.domain,t.source_name,t.target_name);
     UPDATE app.organization SET revision=revision+1 WHERE id IN (t.source,t.target) AND id<>team;
   END IF;
   RETURN jsonb_build_object('action',op);
 END IF;

 IF op IN ('preview','offer') THEN
   t.source:=team; t.sender:=m.user_id; t.source_stamp:=expected; t.workspace_id:=w;
   SELECT name INTO t.source_name FROM app.organization WHERE id=team;
   SELECT name INTO t.target_name FROM app.organization WHERE id=t.target;
   IF app.transfer_pending(w) THEN RETURN stale; END IF;
 END IF;
 PERFORM FROM app.membership WHERE (organization_id=t.source AND user_id=t.sender)
   OR (organization_id=t.target AND user_id=t.recipient) ORDER BY organization_id FOR SHARE;
 SELECT * INTO s FROM app.workspace WHERE id=w AND organization_id=t.source FOR UPDATE;
 IF NOT FOUND THEN RETURN missing; END IF;
 IF op IN ('preview','offer') THEN t.site_revision:=s.revision; END IF;
 IF app.transfer_current(t,s) IS NOT TRUE THEN RETURN stale; END IF;
 blocked:=app.transfer_blocks(s,t.target,t.sender);
 IF op IN ('preview','offer') THEN
   t.inventory:=app.transfer_inventory(s,NOT 'audits'=ANY(blocked));
 ELSIF t.inventory IS DISTINCT FROM app.transfer_inventory(s,NOT 'audits'=ANY(blocked)) THEN RETURN stale;
 END IF;
 IF op='preview' THEN
   RETURN jsonb_build_object('action',op,'transfer',app.transfer_detail(t,s)||jsonb_build_object('blockers',blocked));
 END IF;
 IF cmd->'confirmed' IS DISTINCT FROM 'true'::jsonb OR cmd-'action'-'confirmed'-'approved'<>app.transfer_detail(t,s)
   OR cmd->'approved' IS DISTINCT FROM app.transfer_approved(t.inventory)
 THEN RETURN stale; END IF;
 IF cardinality(blocked)>0 THEN RETURN jsonb_build_object('action','blocked','blockers',blocked); END IF;
 now_ms:=floor(extract(epoch FROM clock_timestamp())*1000);
 IF t.expires_at<=now_ms THEN RETURN missing; END IF;
 IF op='offer' THEN
   DELETE FROM app.site_transfer WHERE workspace_id=w AND (epoch<>current_epoch OR expires_at<=now_ms);
   UPDATE app.workspace SET revision=revision+1 WHERE id=w RETURNING revision INTO t.site_revision;
   UPDATE app.site_transfer SET source=team,sender=m.user_id,source_stamp=expected,workspace_id=w,
     site_revision=t.site_revision,inventory=t.inventory,offered_at=now_ms,target_name=t.target_name,source_name=t.source_name,
     token_hash=NULL WHERE id=t.id;
   PERFORM app.org_event(team,'offerSite',m.user_id,w::text,s.domain,t.source_name,t.target_name);
   UPDATE app.organization SET revision=revision+1 WHERE id=t.target;
 ELSE
   IF t.recipient<>m.user_id OR team<>t.target THEN RAISE insufficient_privilege; END IF;
   client:=gen_random_uuid();
   INSERT INTO app.customer(id,organization_id) VALUES(client,team);
   PERFORM set_config('cf.site_transfer',t.id::text,true);
   UPDATE app.workspace SET organization_id=team,customer_id=client,offline=true,display_name=NULL,
     preferences_revision=preferences_revision+1,revision=revision+1 WHERE id=w AND organization_id=t.source;
   IF NOT FOUND THEN RAISE serialization_failure; END IF;
   PERFORM app.release_transferred_audits(s,t,client,now_ms);
   DELETE FROM app.assignment a USING app.membership old_member
     WHERE a.organization_id=t.source AND a.target=w AND old_member.organization_id=a.organization_id
       AND old_member.user_id=a.user_id AND old_member.scope='site';
   PERFORM set_config('cf.site_transfer','',true);
   DELETE FROM app.invitation i WHERE i.organization_id=t.source AND i.permission->>'scope'='site'
      AND i.permission->'targets' ? w::text;
   DELETE FROM app.google_request WHERE workspace_id=w;
   DELETE FROM app.report_release WHERE workspace_id=w;
   INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     SELECT gen_random_uuid(),'workspace',w::text,'jobs','parallel',1
     WHERE NOT EXISTS(SELECT FROM billing.budget WHERE kind='workspace' AND subject=w::text);
   DELETE FROM app.site_transfer WHERE id=t.id;
   PERFORM app.org_event(t.source,'transferSite',t.sender,w::text,s.domain,t.source_name,t.target_name);
   PERFORM app.org_event(t.target,'receiveSite',t.recipient,w::text,s.domain,t.source_name,t.target_name);
 END IF;
 RETURN jsonb_build_object('action',op);
END $$;

REVOKE ALL ON FUNCTION app.transfer_inventory(app.workspace,boolean),app.transfer_approved(jsonb),
 app.transfer_blocks(app.workspace,uuid,text),app.transfer_detail(app.site_transfer,app.workspace),
 app.transfer_current(app.site_transfer,app.workspace),app.site_transfers(uuid,text),
 app.site_transfer_change(uuid,text,integer,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.site_transfers(uuid,text),app.site_transfer_change(uuid,text,integer,jsonb,text) TO cf_app;
