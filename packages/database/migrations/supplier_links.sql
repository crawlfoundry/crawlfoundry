-- One answered part, in pages of up to 250 rows. An empty answer has one empty page.
CREATE TABLE data.supplier_links(
 workspace_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 supplier text NOT NULL CHECK (supplier='seranking'),
 domain text NOT NULL,
 part text NOT NULL CHECK (part IN ('summary','links','domains','anchors','history')),
 observed_at bigint NOT NULL CHECK (observed_at>0),
 purchase uuid NOT NULL,
 first_row integer NOT NULL,
 total integer NOT NULL CHECK (total BETWEEN 0 AND 10000),
 -- Rows of the answer that were left out, unreadable or repeated.
 skipped integer NOT NULL CHECK (skipped>=0 AND total+skipped<=10000),
 items jsonb NOT NULL,
 PRIMARY KEY(workspace_id,domain,part,observed_at,purchase,first_row),
 FOREIGN KEY(workspace_id,organization_id,customer_id)
   REFERENCES app.workspace(id,organization_id,customer_id) ON DELETE CASCADE,
 CHECK (first_row>=0 AND first_row%250=0 AND first_row<greatest(total,1)
   AND jsonb_typeof(items)='array' AND jsonb_array_length(items)=least(250,total-first_row))
);
ALTER TABLE data.supplier_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.supplier_links FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.supplier_links TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY supplier_links_read ON data.supplier_links FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('backlinks',false))
   AND organization_id=(SELECT app.config('org')::uuid) AND (SELECT app.channel())='app');
GRANT SELECT ON data.supplier_links TO cf_app;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.supplier_links','erase','workspace_id=$1','organization_id=$1',NULL,'{}'::jsonb,''
FROM app.erasure_rule;

CREATE FUNCTION data.save_supplier_links(task uuid,held_lease uuid,org uuid,site uuid,at_step integer,
  start_row integer,row_count integer,left_out integer,rows_json jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_task:=data.supplier_task(task,held_lease);
 section text:=t.plan->'requests'->at_step->>'part';
BEGIN
 IF t.id IS NULL OR t.kind<>'supplier_links' OR t.organization_id IS DISTINCT FROM org
   OR t.workspace_id IS DISTINCT FROM site OR at_step<0 OR section IS NULL
   OR row_count+left_out>(CASE WHEN section='summary' THEN 1 ELSE (t.plan->>'limit')::integer END)
 THEN RAISE insufficient_privilege; END IF;
 INSERT INTO data.supplier_links(workspace_id,organization_id,customer_id,supplier,domain,part,
     observed_at,purchase,first_row,total,skipped,items)
 SELECT t.workspace_id,t.organization_id,t.customer_id,'seranking',t.plan->>'domain',section,
     s.answered_at,t.id,start_row,row_count,left_out,rows_json
 FROM data.discovery_send s
 WHERE s.task_id=t.id AND s.step=at_step AND s.part=0 AND s.state='answered'
   AND t.organization_id=org AND t.workspace_id=site;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
END $$;
REVOKE ALL ON FUNCTION data.save_supplier_links(uuid,uuid,uuid,uuid,integer,integer,integer,integer,jsonb) FROM PUBLIC,cf_app;
GRANT EXECUTE ON FUNCTION data.save_supplier_links(uuid,uuid,uuid,uuid,integer,integer,integer,integer,jsonb) TO cf_worker;
