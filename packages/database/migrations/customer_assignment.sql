-- Historical operations keep their original customer, authorization and
-- ledger keys. Only this verified same-organization move can rebind a site.
CREATE OR REPLACE FUNCTION app.protect_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.organization_id<>OLD.organization_id OR ((NEW.domain<>OLD.domain OR (
   NEW.customer_id<>OLD.customer_id AND NOT (
    session_user='cf_app' AND app.config('moving_site') IS NOT DISTINCT FROM OLD.id::text
    AND coalesce(app.org_info(OLD.organization_id)->>'role','') IN ('owner','admin')
   ))) AND (
    EXISTS(SELECT FROM data.audit WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.keyword WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.document WHERE workspace_id=OLD.id)
    OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=OLD.id)
 )) THEN RAISE EXCEPTION 'Workspace history cannot be reassigned' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION app.customer_context(team uuid,expected text,version integer,w uuid,client uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m app.membership; original uuid; host text; existing_name text;
BEGIN
 IF coalesce(app.org_info(team)->>'role','') NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 PERFORM FROM billing.wallet WHERE organization_id=team FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 m:=app.lock_org(team,expected,version);
 IF m.user_id IS NULL THEN RETURN jsonb_build_object('error','conflict'); END IF;
 IF m.role NOT IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 SELECT customer_id,domain INTO original,host FROM app.workspace WHERE id=w AND organization_id=team;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 PERFORM FROM app.customer WHERE organization_id=team AND id IN (original,client) ORDER BY id FOR UPDATE;
 IF client IS NOT NULL AND NOT EXISTS(SELECT FROM app.customer WHERE organization_id=team AND id=client AND name IS NOT NULL)
   THEN RETURN jsonb_build_object('error','not_found'); END IF;
 PERFORM FROM app.workspace WHERE id=w AND organization_id=team AND customer_id=original FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
 SELECT name INTO existing_name FROM app.customer WHERE id=original;
 IF original=client OR (client IS NULL AND existing_name IS NULL) THEN RETURN jsonb_build_object('unchanged',true); END IF;
 IF EXISTS(SELECT FROM jobs.operation j WHERE j.workspace_id=w AND j.status IN ('queued','running','acceptance_unknown','unresolved'))
    OR EXISTS(SELECT FROM billing.hold h WHERE h.workspace_id=w AND NOT settled)
    OR EXISTS(SELECT FROM data.measurement_source s WHERE s.workspace_id=w AND
      (s.organization_id<>team OR s.customer_id<>original OR s.epoch<>app.config('epoch')::uuid))
   THEN RETURN jsonb_build_object('error','conflict'); END IF;
 PERFORM FROM data.measurement_source WHERE workspace_id=w ORDER BY id FOR UPDATE;
 RETURN jsonb_build_object('customer',original,'domain',host,
  'sources',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'provider',s.provider,'target',s.target,'sealed',s.sealed) ORDER BY s.id)
     FROM data.measurement_source s WHERE s.workspace_id=w AND s.sealed IS NOT NULL),'[]'::jsonb));
END $$;

CREATE FUNCTION app.move_customer(team uuid,expected text,version integer,w uuid,client uuid,destination uuid,bindings jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE details jsonb; old_label text; new_label text; previous uuid; who text;
 result jsonb:=jsonb_build_object('organizationId',team,'workspaceId',w);
BEGIN
 details:=app.customer_context(team,expected,version,w,client);
 IF details ? 'error' THEN RETURN details; END IF;
 IF details ? 'unchanged' THEN RETURN result; END IF;
 previous:=(details->>'customer')::uuid;
 IF destination IS NULL OR (client IS NULL AND EXISTS(SELECT FROM app.customer WHERE id=destination))
   OR (client IS NOT NULL AND client<>destination) OR bindings IS NULL OR jsonb_typeof(bindings)<>'object'
   OR EXISTS(SELECT FROM data.measurement_source s WHERE s.workspace_id=w AND s.sealed IS NOT NULL AND
    (bindings->>s.id::text IS NULL OR s.sealed=bindings->>s.id::text))
 THEN RAISE insufficient_privilege; END IF;
 SELECT actor INTO who FROM app.identity() WHERE granted_site IS NULL;
 IF client IS NULL THEN INSERT INTO app.customer(id,organization_id) VALUES(destination,team); END IF;
 SELECT name INTO old_label FROM app.customer WHERE id=previous;
 SELECT name INTO new_label FROM app.customer WHERE id=destination;
 PERFORM set_config('cf.moving_site',w::text,true);
 UPDATE app.workspace SET customer_id=destination,revision=revision+1 WHERE id=w AND organization_id=team;
 PERFORM set_config('cf.moving_site','',true);
 UPDATE data.measurement_source SET customer_id=destination,lease=NULL,
   sealed=CASE WHEN sealed IS NULL THEN NULL ELSE bindings->>id::text END
   WHERE workspace_id=w AND organization_id=team;
 DELETE FROM app.google_request WHERE workspace_id=w;
 DELETE FROM data.google_binding b USING app.google_account a,data.measurement_source s
  WHERE b.source=s.id AND s.workspace_id=w AND b.account=a.id AND NOT a.shared
   AND NOT EXISTS(SELECT FROM app.authority(a.user_id,w) rights WHERE rights.site=w AND rights.writable);
 DELETE FROM app.report_release WHERE workspace_id=w;
 -- A manager's outstanding invitation must not silently add an unrelated site.
 DELETE FROM app.invitation i WHERE i.organization_id=team AND i.permission->>'scope'='site'
  AND EXISTS(SELECT FROM jsonb_array_elements_text(i.permission->'targets') v WHERE v::uuid=w) AND NOT EXISTS(
   SELECT FROM app.membership m WHERE m.user_id=i.issuer AND m.organization_id=team AND app.delegable(m,i.permission));
 PERFORM app.org_event(team,'assign',who,w::text,details->>'domain',old_label,new_label);
 RETURN result;
END $$;
GRANT EXECUTE ON FUNCTION app.customer_context(uuid,text,integer,uuid,uuid),app.move_customer(uuid,text,integer,uuid,uuid,uuid,jsonb) TO cf_app;
