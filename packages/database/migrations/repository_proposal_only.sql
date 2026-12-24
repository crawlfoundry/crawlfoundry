-- A connection for proposals only also accepts files of an agent. Going live
-- stays with 'merge': data.repository_move keeps refusing it for every other access.
CREATE OR REPLACE FUNCTION data.proposer_source(w uuid,run uuid,gen integer,task uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g app.access_grant:=app.proposer_grant(w); r jobs.agent_run; binding jsonb:=app.repository_binding(w);
BEGIN
 r:=jobs.proposer_lease(w,g,run,gen,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
 IF r.id IS NULL OR r.package_id IS DISTINCT FROM task THEN RETURN jsonb_build_object('status','conflict'); END IF;
 IF binding IS NULL OR binding->>'access' NOT IN ('pull_request','merge')
   OR (binding->>'organizationId')::uuid IS DISTINCT FROM g.organization_id
 THEN RETURN jsonb_build_object('status','not_found'); END IF;
 RETURN jsonb_build_object('status','ready','connection',binding);
END $$;
