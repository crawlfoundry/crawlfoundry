-- Independent, immutable observations of the customer's domain (ADR 0011).
CREATE TABLE data.supplier_domain (
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 domain text NOT NULL CHECK (length(domain) BETWEEN 3 AND 253 AND domain=lower(domain)),
 market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
 supplier text NOT NULL CHECK (supplier='seranking'),
 part text NOT NULL CHECK (part IN ('overview','keywords','competitors','history')),
 observed_at bigint NOT NULL CHECK (observed_at>0),
 task_id uuid NOT NULL,
 value jsonb NOT NULL,
 -- Rows of the answer that were left out, unreadable or repeated.
 skipped integer NOT NULL CHECK (skipped>=0),
 PRIMARY KEY (task_id,part),
 FOREIGN KEY (organization_id,customer_id) REFERENCES app.customer(organization_id,id) ON DELETE CASCADE
);
CREATE INDEX supplier_domain_latest ON data.supplier_domain
 (organization_id,customer_id,domain,market,part,observed_at DESC);
ALTER TABLE data.supplier_domain ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.supplier_domain FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.supplier_domain TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.supplier_domain FROM PUBLIC,cf_app,cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
 SELECT max(position)+1,'data.supplier_domain','erase','workspace_id=$1','organization_id=$1',NULL,'{}'::jsonb,''
 FROM app.erasure_rule;

-- A null region reads just the most recent overview for the profile.
CREATE FUNCTION data.supplied_domain(w uuid,team uuid,target text,region text)
RETURNS TABLE(part text,market text,supplier text,observed_at bigint,skipped integer,value jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH visible AS (
   SELECT d.* FROM data.domain_visible(w) v JOIN data.supplier_domain d
     ON d.organization_id=v.organization_id AND d.customer_id=v.customer_id
   JOIN app.workspace a ON a.id=d.workspace_id AND a.organization_id=v.organization_id
     AND a.customer_id=v.customer_id
   WHERE v.words AND v.organization_id=team AND d.domain=target AND d.supplier='seranking'
     AND (d.market=region OR (region IS NULL AND d.part='overview'))
 ), latest AS (
   SELECT DISTINCT ON (d.part) d.* FROM visible d ORDER BY d.part,d.observed_at DESC,d.task_id
 ), months AS (
   SELECT DISTINCT ON (m->>'month') m FROM visible d
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN d.part='history' THEN d.value ELSE '[]' END) m
   ORDER BY m->>'month' DESC,d.observed_at DESC,d.task_id LIMIT 120
 )
 SELECT d.part,d.market,d.supplier,d.observed_at,d.skipped,
   CASE WHEN d.part='history' THEN coalesce((SELECT jsonb_agg(m) FROM months),'[]') ELSE d.value END
 FROM latest d
$$;

-- Recheck concurrent orders under the customer lock taken by admission.
CREATE FUNCTION data.supplier_domain_pending(w uuid,team uuid,target text,region text,except_task uuid)
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT r.part FROM data.domain_visible(w) v JOIN data.discovery_task t
   ON t.organization_id=v.organization_id AND t.customer_id=v.customer_id
 JOIN app.workspace a ON a.id=t.workspace_id AND a.organization_id=v.organization_id AND a.customer_id=v.customer_id
 CROSS JOIN LATERAL jsonb_array_elements_text(t.plan->'requests') r(part)
 WHERE v.words AND v.organization_id=team AND w=app.module_site('keywords',true)
   AND t.kind='supplier_domain' AND t.id IS DISTINCT FROM except_task
   AND t.plan->>'domain'=target AND t.plan->>'market'=region
   AND (t.state IN ('queued','running') OR (t.state='unresolved' AND t.held_until IS NOT NULL))
$$;
REVOKE ALL ON FUNCTION data.supplied_domain(uuid,uuid,text,text),
 data.supplier_domain_pending(uuid,uuid,text,text,uuid) FROM PUBLIC,cf_worker;
GRANT EXECUTE ON FUNCTION data.supplied_domain(uuid,uuid,text,text),
 data.supplier_domain_pending(uuid,uuid,text,text,uuid) TO cf_app;

CREATE FUNCTION data.save_supplier_domain(task uuid,held_lease uuid,w uuid,team uuid,client_id uuid,
 at_step integer,requested text,answer jsonb,left_out integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease); saved integer;
BEGIN
 IF (t.kind='supplier_domain' AND t.workspace_id=w AND t.organization_id=team AND t.customer_id=client_id
   AND at_step>=0 AND t.plan->'requests'->>at_step=requested
   AND EXISTS(SELECT FROM data.discovery_send s WHERE s.task_id=t.id AND s.step=at_step
     AND s.part=0 AND s.state='answered')) IS NOT TRUE THEN RAISE insufficient_privilege; END IF;
 IF answer IS NOT NULL AND EXISTS(SELECT FROM app.authority(t.actor,w) a
   WHERE a.org=team AND a.customer=client_id AND a.writable) THEN
   INSERT INTO data.supplier_domain(organization_id,customer_id,workspace_id,domain,market,supplier,
     part,observed_at,task_id,value,skipped)
   VALUES(t.organization_id,t.customer_id,t.workspace_id,t.plan->>'domain',t.plan->>'market',
     'seranking',requested,billing.now_ms(),t.id,answer,left_out) ON CONFLICT DO NOTHING;
   UPDATE app.workspace SET revision=revision+1 WHERE organization_id=team AND customer_id=client_id;
   PERFORM pg_notify('cf_changes','');
 END IF;
 SELECT count(*) INTO saved FROM data.supplier_domain d WHERE d.task_id=t.id AND d.workspace_id=w
   AND d.organization_id=team AND d.customer_id=client_id;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION data.save_supplier_domain(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,integer) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.save_supplier_domain(uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,integer) TO cf_worker;
