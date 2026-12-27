ALTER TABLE app.organization ADD COLUMN slug_changed_at bigint,
 ADD COLUMN slug_corrected boolean NOT NULL DEFAULT false;
ALTER TABLE app.workspace ADD COLUMN slug_changed_at bigint,
 ADD COLUMN slug_corrected boolean NOT NULL DEFAULT false;

-- Only the name and its namespace survive. NULL denotes the global namespace.
CREATE TABLE app.reserved_address (
 organization_id uuid,
 slug text NOT NULL,
 UNIQUE NULLS NOT DISTINCT (organization_id,slug)
);
ALTER TABLE app.reserved_address ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.reserved_address FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON app.reserved_address TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON app.reserved_address FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,note)
 SELECT max(position)+1,'app.reserved_address','keep','Permanent address reservations (ADR 0010)'
 FROM app.erasure_rule;
-- Move aliases together with the last name in erase_finish, never free them between batches.
UPDATE app.erasure_rule SET mode='keep',note='Converted to reservations by erase_finish'
 WHERE relation='app.slug_history';

CREATE OR REPLACE FUNCTION app.organization_slug_free(candidate text, self uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT app.reserved_slug(candidate)
   AND NOT EXISTS(SELECT FROM app.organization o WHERE o.slug=candidate AND o.id IS DISTINCT FROM self)
   AND NOT EXISTS(SELECT FROM app.reserved_address r WHERE r.organization_id IS NULL AND r.slug=candidate)
   AND NOT EXISTS(SELECT FROM app.slug_history h WHERE h.kind='organization' AND h.slug=candidate
     AND h.organization_id IS DISTINCT FROM self)
$$;

CREATE OR REPLACE FUNCTION app.workspace_slug_free(team uuid, candidate text, self uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM app.workspace w WHERE w.organization_id=team AND w.slug=candidate
     AND w.id IS DISTINCT FROM self)
   AND NOT EXISTS(SELECT FROM app.reserved_address r WHERE r.organization_id =team AND r.slug=candidate)
   AND NOT EXISTS(SELECT FROM app.slug_history h WHERE h.kind='workspace' AND h.organization_id=team
     AND h.slug=candidate AND h.workspace_id IS DISTINCT FROM self)
$$;

CREATE OR REPLACE FUNCTION app.erase_finish(c app.closure) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF c.kind='site' THEN
   UPDATE app.workspace SET domain='deleted-'||id||'.invalid',origin=NULL,sample_title=NULL,sample_description=NULL,
     slug_changed_at=NULL,slug_corrected=false,display_name=NULL,crawl=DEFAULT,offline=true,slug='deleted-'||id,overview_hidden='{}',revision=revision+1 WHERE id=c.target::uuid;
   INSERT INTO app.reserved_address(organization_id,slug)
     SELECT CASE WHEN kind='workspace' THEN organization_id END,slug FROM app.slug_history
     WHERE kind='workspace' AND workspace_id=c.target::uuid ON CONFLICT DO NOTHING;
   DELETE FROM app.slug_history WHERE kind='workspace' AND workspace_id=c.target::uuid;
   -- An unnamed customer row belongs to this website only.
   DELETE FROM data.domain_profile p USING app.workspace w WHERE w.id=c.target::uuid AND p.customer_id=w.customer_id
     AND NOT EXISTS(SELECT FROM app.workspace o WHERE o.customer_id=w.customer_id AND o.id<>w.id AND o.domain NOT LIKE 'deleted-%');
 ELSIF c.kind='customer' THEN
   DELETE FROM app.assignment WHERE target=c.target::uuid;
   UPDATE app.customer SET name=NULL WHERE id=c.target::uuid;
 ELSIF c.kind='organization' THEN
   UPDATE app.customer SET name=NULL WHERE organization_id=c.target::uuid;
   UPDATE app.organization SET name='Gelöschte Organisation',slug_changed_at=NULL,slug_corrected=false,
     slug='deleted-'||replace(left(id::text,23),'-',''),revision=revision+1 WHERE id=c.target::uuid;
   INSERT INTO app.reserved_address(organization_id,slug)
     SELECT CASE WHEN kind='workspace' THEN organization_id END,slug FROM app.slug_history
     WHERE organization_id=c.target::uuid ON CONFLICT DO NOTHING;
   DELETE FROM app.slug_history WHERE organization_id=c.target::uuid;
   UPDATE app.closure SET state='erased',due_at=NULL,erased_at=at_ms,paused='{}' WHERE kind='customer' AND organization_id=c.target::uuid;
 END IF;
 INSERT INTO app.erasure(digest,erased_at)
   VALUES(encode(sha256(convert_to(c.kind||':'||c.target,'UTF8')),'hex'),at_ms) ON CONFLICT DO NOTHING;
 INSERT INTO app.system_event(at,event,actor,target)
   VALUES(at_ms,c.kind||'_erased',c.actor,CASE WHEN c.kind<>'person' THEN c.target::uuid END);
 UPDATE app.closure x SET state='erased',due_at=NULL,erased_at=at_ms,paused='{}',blocked=NULL WHERE x.id=c.id;
 PERFORM pg_notify('cf_changes','');
END $$;

CREATE OR REPLACE FUNCTION app.slug_window(changed bigint,corrected boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('nextChangeAt',changed+2592000000,
   'correctionUntil',CASE WHEN NOT corrected THEN changed+3600000 END)
$$;
REVOKE ALL ON FUNCTION app.slug_window(bigint,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.address_slugs() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH teams AS (
   SELECT o.id,o.slug,app.slug_window(o.slug_changed_at,o.slug_corrected) AS timing
   FROM app.identity() id JOIN app.membership m ON m.user_id=id.actor AND m.active
     AND (id.granted_site IS NULL OR m.organization_id=id.granted_org)
   JOIN app.organization o ON o.id=m.organization_id
 ), sites AS (
   SELECT w.id,w.slug,app.slug_window(w.slug_changed_at,w.slug_corrected) AS timing
   FROM app.sites(NULL) s JOIN app.workspace w ON w.id=s.site
 )
 SELECT jsonb_build_object(
   'organizations',coalesce((SELECT jsonb_object_agg(id,slug) FROM teams),'{}'::jsonb),
   'sites',coalesce((SELECT jsonb_object_agg(id,slug) FROM sites),'{}'::jsonb),
   'organizationWindows',coalesce((SELECT jsonb_object_agg(id,timing) FROM teams WHERE timing IS NOT NULL),'{}'::jsonb),
   'siteWindows',coalesce((SELECT jsonb_object_agg(id,timing) FROM sites WHERE timing IS NOT NULL),'{}'::jsonb))
$$;

CREATE OR REPLACE FUNCTION app.rename_organization_slug(team uuid,value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE who text; current_slug text; changed bigint; corrected boolean; at_ms bigint; correction boolean;
BEGIN
 SELECT id.actor INTO who FROM app.identity() id WHERE id.granted_site IS NULL;
 IF who IS NULL OR team IS NULL OR NOT EXISTS(SELECT FROM app.membership m WHERE m.organization_id=team
     AND m.user_id=who AND m.active AND m.role IN ('owner','admin')) THEN
   RAISE insufficient_privilege;
 END IF;
 IF value IS NULL OR length(value) NOT BETWEEN 3 AND 40 OR value !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
   OR app.reserved_slug(value) THEN RETURN 'invalid_request'; END IF;
 SELECT slug,slug_changed_at,slug_corrected INTO current_slug,changed,corrected FROM app.organization WHERE id=team FOR UPDATE;
 IF current_slug=value THEN RETURN 'ok'; END IF;
 at_ms:=app.slug_now();
 correction:=changed IS NOT NULL AND at_ms<changed+2592000000;
 IF correction AND (corrected OR at_ms>=changed+3600000) THEN RETURN 'limit_reached'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.slug.organization'));
 IF NOT app.organization_slug_free(value,team) THEN RETURN 'conflict'; END IF;
 UPDATE app.organization SET slug_changed_at=CASE WHEN correction THEN changed ELSE at_ms END,
   slug_corrected=correction,slug=value,revision=revision+1 WHERE id=team;
 RETURN 'ok';
END $$;

CREATE OR REPLACE FUNCTION app.rename_workspace_slug(w uuid,value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE team uuid; current_slug text; changed bigint; corrected boolean; at_ms bigint; correction boolean;
BEGIN
 IF w IS NULL OR app.permits(w,true) IS NOT TRUE OR app.acts_in(w,'sites','write') IS NOT TRUE
   OR NOT EXISTS(SELECT FROM app.membership m JOIN app.workspace s ON s.organization_id=m.organization_id
     WHERE s.id=w AND m.user_id=app.config('actor') AND m.active AND m.role IN ('owner','admin')) THEN
   RAISE insufficient_privilege;
 END IF;
 IF value IS NULL OR length(value) NOT BETWEEN 1 AND 100 OR value !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$' THEN
   RETURN 'invalid_request';
 END IF;
 SELECT organization_id,slug,slug_changed_at,slug_corrected INTO team,current_slug,changed,corrected FROM app.workspace WHERE id=w FOR UPDATE;
 IF current_slug=value THEN RETURN 'ok'; END IF;
 at_ms:=app.slug_now();
 correction:=changed IS NOT NULL AND at_ms<changed+2592000000;
 IF correction AND (corrected OR at_ms>=changed+3600000) THEN RETURN 'limit_reached'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('cf.slug.workspace'),hashtext(team::text));
 IF NOT app.workspace_slug_free(team,value,w) THEN RETURN 'conflict'; END IF;
 UPDATE app.workspace SET slug_changed_at=CASE WHEN correction THEN changed ELSE at_ms END,
   slug_corrected=correction,slug=value WHERE id=w;
 PERFORM app.changed(w);
 RETURN 'ok';
END $$;

CREATE OR REPLACE FUNCTION app.transfer_blocks(s app.workspace,destination uuid,subject text) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT array_remove(ARRAY[
   CASE WHEN EXISTS(SELECT FROM app.workspace WHERE organization_id=destination AND domain=s.domain)
     THEN 'domain' END,
   CASE WHEN (SELECT count(*) FROM app.workspace WHERE organization_id=destination AND app.closure_state(id) IS NULL)>=100
     THEN 'capacity' END,
   CASE WHEN EXISTS(SELECT FROM jobs.operation WHERE workspace_id=s.id AND status IN
                          ('queued','running','acceptance_unknown','unresolved'))
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id AND (settled_at IS NULL OR state='unresolved'))
     OR EXISTS(SELECT FROM jobs.market_order WHERE workspace_id=s.id AND state IN ('queued','checking','unresolved'))
     OR EXISTS(SELECT FROM jobs.suggestion WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM jobs.area_run r WHERE r.workspace_id=s.id AND r.state='running' AND r.epoch=app.config('epoch')::uuid)
     OR EXISTS(SELECT FROM jobs.local_volume_order WHERE workspace_id=s.id AND next_check_at IS NOT NULL)
     OR EXISTS(SELECT FROM data.discovery_task WHERE workspace_id=s.id AND state IN ('queued','running','unresolved'))
     THEN 'jobs' END,
   CASE WHEN EXISTS(SELECT FROM billing.hold WHERE workspace_id=s.id AND NOT settled)
     OR EXISTS(SELECT FROM jobs.keyword_order j JOIN billing.keyword_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM jobs.market_order j JOIN billing.market_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM jobs.local_volume_order j JOIN billing.local_volume_hold h ON h.order_id=j.id
                  WHERE j.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM data.discovery_task t JOIN billing.discovery_hold h ON h.task_id=t.id
                  WHERE t.workspace_id=s.id AND NOT h.settled)
     OR EXISTS(SELECT FROM billing.budget b WHERE b.kind='workspace' AND b.subject=s.id::text AND
       ((b.unit,b.period,b.maximum)<>('jobs','parallel',1) OR EXISTS(
         SELECT FROM billing.counter c WHERE c.budget=b.id AND (c.reserved>0 OR c.consumed>0))))
     OR EXISTS(SELECT FROM billing.wallet WHERE organization_id=destination AND price<>0)
     THEN 'funds' END,
   CASE WHEN s.origin IS NOT NULL OR s.sample_title IS NOT NULL OR s.sample_description IS NOT NULL
     OR EXISTS(SELECT FROM data.measurement_source WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM app.google_request WHERE workspace_id=s.id AND expires_at>extract(epoch FROM statement_timestamp())*1000)
     OR EXISTS(SELECT FROM app.https_approval WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM app.repository_connection WHERE workspace_id=s.id AND enabled)
     OR EXISTS(SELECT FROM app.public_https_approval WHERE workspace_id=s.id)
     THEN 'connections' END,
   CASE WHEN EXISTS(SELECT FROM jobs.rank_campaign WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.visibility_plan WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.visibility_run WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM jobs.visibility_batch WHERE workspace_id=s.id)
     THEN 'schedules' END,
   CASE WHEN EXISTS(SELECT FROM app.invitation i WHERE i.organization_id=s.organization_id
       AND i.permission->>'scope'='site' AND i.permission->'targets' ? s.id::text
       AND jsonb_array_length(i.permission->'targets')>1
       AND i.epoch=app.config('epoch')::uuid AND i.expires_at>extract(epoch FROM statement_timestamp())*1000)
     THEN 'invitations' END,
   CASE WHEN EXISTS(SELECT FROM data.document WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.work_package WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.local_business WHERE workspace_id=s.id AND removed_at IS NULL)
     OR EXISTS(SELECT FROM data.company_proposal WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.content_brief WHERE workspace_id=s.id)
     THEN 'documents' END,
   CASE WHEN EXISTS(SELECT FROM data.keyword_reading WHERE workspace_id=s.id AND source='provider')
     OR EXISTS(SELECT FROM jobs.keyword_order WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.local_volume WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.supplier_metric WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.supplier_idea WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.supplier_domain WHERE workspace_id=s.id)
     OR EXISTS(SELECT FROM data.supplier_links WHERE workspace_id=s.id)
     OR (EXISTS(SELECT FROM data.keyword WHERE workspace_id=s.id) AND EXISTS(
         SELECT FROM app.organization o CROSS JOIN app.installation i
         WHERE o.id IN (s.organization_id,destination) AND (NOT 'keywords'=ANY(app.features())
           OR 'keywords'=ANY(o.disabled_modules||i.disabled_modules))))
     THEN 'rankings' END,
   CASE WHEN app.transfer_audits_ready(s,subject) IS NOT TRUE THEN 'audits' END
 ],NULL)
$$;
