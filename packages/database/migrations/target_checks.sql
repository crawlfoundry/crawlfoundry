-- A few figures for up to a thousand domains and pages, kept as an evaluation with a number. The
-- evaluation names what was asked. The figures stay on their own, so a second one uses what is current.
CREATE TABLE data.target_check(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 number integer NOT NULL CHECK(number>0),
 -- The purchase in data.discovery_task. Null: every figure was there already.
 order_id uuid,
 name text CHECK(length(name) BETWEEN 1 AND 64 AND name !~ '[[:cntrl:]]'),
 market text NOT NULL CHECK(market ~ '^[A-Z]{2}$'),
 language text NOT NULL CHECK(language ~ '^[a-z]{2}$'),
 figures text[] NOT NULL CHECK(cardinality(figures) BETWEEN 1 AND 5
   AND figures <@ ARRAY['search','authority','domains','links','spam']),
 targets text[] NOT NULL CHECK(cardinality(targets) BETWEEN 1 AND 1000 AND octet_length(targets::text)<=262144),
 -- Figures that were neither there nor bought.
 missing integer NOT NULL DEFAULT 0 CHECK(missing BETWEEN 0 AND 5000),
 created_at bigint NOT NULL,
 CONSTRAINT target_check_number UNIQUE(workspace_id,number)
);
CREATE TABLE data.target_value(
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 -- Its receipt outlives the purchase, so there is no foreign key.
 order_id uuid NOT NULL,
 figure text NOT NULL CHECK(figure IN ('search','authority','domains','links','spam')),
 target text NOT NULL CHECK(length(target) BETWEEN 3 AND 520),
 -- '' for figures of links, which belong to no country.
 market text NOT NULL CHECK(CASE figure WHEN 'search' THEN market ~ '^[A-Z]{2}$' ELSE market='' END),
 language text NOT NULL CHECK(CASE figure WHEN 'search' THEN language ~ '^[a-z]{2}$' ELSE language='' END),
 measured_at bigint NOT NULL CHECK(measured_at>0),
 -- Null: nothing is known about this target. It was asked all the same.
 value numeric CHECK(value>=0),
 -- Keywords behind the estimated visitors.
 extra bigint CHECK(extra>=0),
 CONSTRAINT target_value_pk PRIMARY KEY(order_id,figure,target)
);
CREATE INDEX target_value_latest ON data.target_value(workspace_id,target,figure,market,language,measured_at DESC);
CREATE INDEX target_value_age ON data.target_value(measured_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['target_check','target_value'] LOOP
  EXECUTE format('ALTER TABLE data.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE data.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY maintenance ON data.%I TO cf_migrate USING (true) WITH CHECK (true)',t);
 END LOOP;
END $$;
CREATE POLICY check_read ON data.target_check FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY not_deleted ON data.target_check AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT number::text=ANY((SELECT app.trashed(app.module_site('keywords',false),'domains.check'))::text[]));
CREATE POLICY check_add ON data.target_check FOR INSERT TO cf_app
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
CREATE POLICY value_read ON data.target_value FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false))
   AND (figure='search' OR workspace_id=(SELECT app.module_site('backlinks',false))));
CREATE POLICY shared_value ON data.target_value AS RESTRICTIVE FOR SELECT TO cf_app
 USING (NOT order_id::text||CASE figure WHEN 'search' THEN ':domainSnapshot' ELSE ':marketLinks' END
   =ANY((SELECT data.withheld_market())::text[]));
CREATE POLICY worker_value ON data.target_value TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site())) WITH CHECK (workspace_id=(SELECT data.discovery_lease_site()));
GRANT SELECT,INSERT ON data.target_check TO cf_app;
GRANT SELECT ON data.target_value TO cf_app;
GRANT SELECT,INSERT ON data.target_value TO cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT (SELECT max(position) FROM app.erasure_rule)+v.n,v.relation,'erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM (VALUES
 (1,'data.target_value'),(2,'data.target_check')) v(n,relation);

-- Numbers of deleted evaluations stay taken while they can be restored.
CREATE FUNCTION data.next_target_check(w uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(max(c.number),0)+1 FROM data.target_check c WHERE c.workspace_id=w AND w=app.module_site('keywords',true)
$$;
CREATE FUNCTION data.trash_find_check(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(c.name,c.targets[1]) FROM data.target_check c
 WHERE c.workspace_id=w AND c.number::text=item AND data.trash_manages(w,app.in_trash(w,'domains.check',item))
$$;
-- Takes along what was bought for it alone.
CREATE FUNCTION data.trash_erase_check(w uuid,item text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE c data.target_check;
BEGIN
 DELETE FROM data.target_check x WHERE x.workspace_id=w AND x.number::text=item RETURNING * INTO c;
 DELETE FROM data.target_value v WHERE v.workspace_id=w AND v.order_id=c.order_id
   AND v.target NOT IN (SELECT unnest(x.targets) FROM data.target_check x WHERE x.workspace_id=w);
END $$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
VALUES('domains.check','site','keywords','data.trash_find_check','data.trash_erase_check',NULL,NULL);
REVOKE ALL ON FUNCTION data.next_target_check(uuid),data.trash_find_check(uuid,text),data.trash_erase_check(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.next_target_check(uuid) TO cf_app;
