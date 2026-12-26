-- What people and programs change in a research: a note, hidden keywords and topics of their own.

ALTER TABLE data.discovery_run ADD COLUMN note text
 CHECK (note IS NULL OR (length(note) BETWEEN 1 AND 2000 AND note=btrim(note)));
-- Finding or buying a keyword again leaves it hidden. The computed topic stays beside the own one.
ALTER TABLE data.discovery_candidate
 ADD COLUMN hidden boolean NOT NULL DEFAULT false,
 ADD COLUMN own_topic text CHECK (own_topic ~ '^[0-9a-f]{16}$');
CREATE INDEX discovery_candidate_own_topic ON data.discovery_candidate(workspace_id,own_topic) WHERE own_topic IS NOT NULL;
CREATE INDEX discovery_candidate_hidden ON data.discovery_candidate(workspace_id,run_id) WHERE hidden;

-- store_discovery_enrichment replaces the computed topics, so own ones have a table of their own.
-- removed: in the trash. Its keywords keep pointing to it and show their computed topic meanwhile.
CREATE TABLE data.discovery_own_topic (
 run_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 id text NOT NULL CHECK (id ~ '^[0-9a-f]{16}$'),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 64 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
 created_at bigint NOT NULL CHECK (created_at>0),
 removed boolean NOT NULL DEFAULT false,
 PRIMARY KEY (run_id,id),
 FOREIGN KEY (workspace_id,run_id) REFERENCES data.discovery_run(workspace_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX discovery_own_topic_name ON data.discovery_own_topic(run_id,lower(name)) WHERE NOT removed;
CREATE UNIQUE INDEX discovery_own_topic_site ON data.discovery_own_topic(workspace_id,id);
ALTER TABLE data.discovery_own_topic ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.discovery_own_topic FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.discovery_own_topic TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY own_topic_read ON data.discovery_own_topic FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)));
CREATE POLICY own_topic_write ON data.discovery_own_topic FOR ALL TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',true)))
 WITH CHECK (workspace_id=(SELECT app.module_site('keywords',true)));
CREATE POLICY not_removed ON data.discovery_own_topic AS RESTRICTIVE TO cf_app
 USING (NOT removed) WITH CHECK (NOT removed);
CREATE POLICY worker_own_topic ON data.discovery_own_topic FOR SELECT TO cf_worker
 USING (workspace_id=(SELECT data.discovery_lease_site()));
REVOKE ALL ON data.discovery_own_topic FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON data.discovery_own_topic TO cf_app;
GRANT SELECT ON data.discovery_own_topic TO cf_worker;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.discovery_own_topic','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- The own topic counts for every reader (research_opening.sql).
CREATE OR REPLACE VIEW data.discovery_item WITH (security_invoker=true) AS
 SELECT c.run_id,c.workspace_id,c.key,c.phrase,c.words,c.question,
  CASE WHEN (SELECT data.discovery_withheld())='{}' THEN c.sources
    ELSE ARRAY(SELECT s FROM unnest(c.sources) WITH ORDINALITY x(s,n) WHERE s<>ALL((SELECT data.discovery_withheld())::text[]) ORDER BY n) END AS sources,
  CASE WHEN (SELECT data.discovery_withheld())='{}' THEN c.provenance
    ELSE (SELECT coalesce(jsonb_agg(e ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(c.provenance) WITH ORDINALITY x(e,n)
      WHERE e->>'source'<>ALL((SELECT data.discovery_withheld())::text[])) END AS provenance,
  c.created_at,c.saved,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c."position" END AS "position",
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_url END AS position_url,
  CASE WHEN c.position_source=ANY((SELECT data.discovery_withheld())::text[]) THEN NULL ELSE c.position_source END AS position_source,
  CASE WHEN c.own_topic IS NULL THEN c.topic ELSE coalesce((SELECT t.id FROM data.discovery_own_topic t
    WHERE t.run_id=c.run_id AND t.id=c.own_topic AND NOT t.removed),c.topic) END AS topic,c.terms,c.hidden
 FROM data.discovery_candidate c;

-- Whether a topic in the trash belongs to this research.
CREATE FUNCTION data.deleted_run_topic(run uuid,topic text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM data.discovery_own_topic t WHERE t.workspace_id=app.module_site('keywords',true)
  AND t.run_id=run AND t.id=topic AND t.removed)
$$;
REVOKE ALL ON FUNCTION data.deleted_run_topic(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.deleted_run_topic(uuid,text) TO cf_app;

CREATE FUNCTION data.trash_find_run_topic(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.name FROM data.discovery_own_topic t JOIN data.discovery_run r ON r.id=t.run_id AND NOT r.removed
 WHERE t.workspace_id=w AND t.id=item AND data.trash_manages(w,t.removed)
$$;
CREATE FUNCTION data.trash_park_run_topic(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.discovery_own_topic SET removed=true WHERE workspace_id=w AND id=item;
 SELECT NULL::text;
$$;
CREATE FUNCTION data.trash_restore_run_topic(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE t data.discovery_own_topic;
BEGIN
 PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 SELECT * INTO STRICT t FROM data.discovery_own_topic x WHERE x.workspace_id=w AND x.id=item;
 IF EXISTS(SELECT FROM data.discovery_own_topic x WHERE x.run_id=t.run_id AND NOT x.removed AND lower(x.name)=lower(t.name)) THEN RETURN 'duplicate'; END IF;
 -- runLimits.topics in the contracts.
 IF (SELECT count(*) FROM data.discovery_own_topic x WHERE x.run_id=t.run_id AND NOT x.removed)>=200 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.discovery_own_topic SET removed=false WHERE run_id=t.run_id AND id=t.id;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_erase_run_topic(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.discovery_candidate SET own_topic=NULL WHERE workspace_id=w AND own_topic=item;
 DELETE FROM data.discovery_own_topic WHERE workspace_id=w AND id=item AND removed
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('research.topic','site','keywords','data.trash_find_run_topic','data.trash_erase_run_topic','data.trash_park_run_topic','data.trash_restore_run_topic');
