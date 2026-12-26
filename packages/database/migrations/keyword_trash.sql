-- Keywords, lists, saved views and research runs go to the trash first (trash.sql). Their rows stay
-- and carry a mark. Row level security hides marked rows from every query of the application, also
-- from the readings and rankings of a keyword. Parking and restoring happen in the functions below.

-- removal: the keyword itself, or the common number of keywords deleted together. They are one entry
-- in the trash and come back together. A keyword in the trash is not measured, removed_tracked
-- remembers whether it was.
ALTER TABLE data.keyword ADD COLUMN removal uuid, ADD COLUMN removed_tracked boolean,
 ADD CONSTRAINT keyword_removal_bound CHECK ((removal IS NULL)=(removed_tracked IS NULL) AND (removal IS NULL OR NOT tracked));
CREATE INDEX keyword_removal ON data.keyword(workspace_id,removal) WHERE removal IS NOT NULL;
-- removed_name: the name of a list or view in the trash, its own name is free again meanwhile.
ALTER TABLE data.keyword_list ADD COLUMN removed_name text, ADD COLUMN removed_keywords uuid[];
ALTER TABLE data.keyword_saved_view ADD COLUMN removed_name text;

CREATE POLICY not_removed ON data.keyword AS RESTRICTIVE TO cf_app
 USING (removal IS NULL) WITH CHECK (removal IS NULL);
CREATE POLICY not_removed ON data.keyword_list AS RESTRICTIVE TO cf_app
 USING (removed_name IS NULL) WITH CHECK (removed_name IS NULL);
CREATE POLICY not_removed ON data.keyword_saved_view AS RESTRICTIVE TO cf_app
 USING (removed_name IS NULL) WITH CHECK (removed_name IS NULL);
CREATE POLICY not_removed ON data.discovery_run AS RESTRICTIVE TO cf_app
 USING (NOT removed) WITH CHECK (NOT removed);
-- The policies below ask once per query.
CREATE FUNCTION data.removed_keywords() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER ROWS 20 SET search_path=pg_catalog,pg_temp AS $$
 SELECT k.id FROM data.keyword k
 WHERE k.workspace_id=(SELECT app.module_site('keywords',false)) AND k.removal IS NOT NULL
$$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['keyword_reading','rank_point','rank_latest','rank_shift','rank_doubt','rank_hit',
   'rank_feature_hit','rank_serp_page'] LOOP
  EXECUTE format('CREATE POLICY not_removed ON data.%I AS RESTRICTIVE FOR SELECT TO cf_app
   USING (keyword_id NOT IN (SELECT r FROM data.removed_keywords() r))',t);
 END LOOP;
END $$;

-- Work and messages for a keyword end with its deletion, as they did when the row was gone.
DO $$ DECLARE target text; marker text; source text; BEGIN
 FOR target,marker IN SELECT * FROM (VALUES
  ('jobs.ranking_gaps(uuid,bigint)','AND k.id=n.keyword_id'),
  ('jobs.automation_alert_facts(uuid)','AND k.id=p.keyword_id'),
  ('app.report_edition_parts(uuid)','AND k.device=''desktop'' AND k.location='''''),
  ('data.rank_order_keywords(uuid,uuid)','AND k.id=q.id'),
  ('data.rank_order_missing(uuid,uuid)','AND k.id=(i->>''id'')::uuid'),
  ('data.rank_recheck_candidates(uuid,uuid[],text,text,integer)','AND k.id=ANY(ids)')) v(target,marker) LOOP
  source:=pg_get_functiondef(target::regprocedure);
  IF cardinality(string_to_array(source,marker))<>2 THEN RAISE EXCEPTION 'Unexpected definition of %',target; END IF;
  EXECUTE replace(source,marker,marker||' AND k.removal IS NULL');
 END LOOP;
END $$;

CREATE FUNCTION data.trash_uuid(item text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN item ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN item::uuid END
$$;
-- As before the trash, only who manages the website deletes keywords, lists and runs.
CREATE FUNCTION data.trash_manages(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(app.preferences(w)->>'canManage'='true',false)
$$;

CREATE FUNCTION data.trash_find_keyword(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE count(*) WHEN 1 THEN min(k.phrase) ELSE count(*)||' Keywords' END FROM data.keyword k
 WHERE k.workspace_id=w AND (k.removal=data.trash_uuid(item) OR (k.removal IS NULL AND k.id=data.trash_uuid(item)))
   AND data.trash_manages(w)
 HAVING count(*)>0
$$;
CREATE FUNCTION data.trash_park_keyword(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.keyword SET removal=id,removed_tracked=tracked,tracked=false,version=version+1
 WHERE workspace_id=w AND id=data.trash_uuid(item) AND removal IS NULL;
 SELECT NULL::text;
$$;
CREATE FUNCTION data.trash_restore_keyword(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.keyword SET removal=NULL,tracked=removed_tracked,removed_tracked=NULL,version=version+1
 WHERE workspace_id=w AND removal=data.trash_uuid(item);
 SELECT NULL::text;
$$;
CREATE FUNCTION data.trash_erase_keyword(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH deleted AS (DELETE FROM data.keyword WHERE workspace_id=w AND removal=data.trash_uuid(item) RETURNING id)
 INSERT INTO app.erasure(digest,erased_at)
 SELECT encode(sha256(convert_to('keyword:'||w::text||':'||id::text,'UTF8')),'hex'),
  floor(extract(epoch FROM clock_timestamp())*1000) FROM deleted
$$;
-- Several keywords as one entry of the trash.
CREATE FUNCTION data.remove_keywords(w uuid,ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE batch uuid:=gen_random_uuid(); n integer;
BEGIN
 PERFORM app.lock_module(w,'keywords');
 IF NOT data.trash_manages(w) OR coalesce(cardinality(ids),0) NOT BETWEEN 1 AND 10000 THEN RAISE insufficient_privilege; END IF;
 UPDATE data.keyword SET removal=batch,removed_tracked=tracked,tracked=false,version=version+1
  WHERE workspace_id=w AND id=ANY(ids) AND removal IS NULL;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>cardinality(ids) THEN RAISE insufficient_privilege; END IF;
 RETURN app.trash_put(w,NULL,'keywords.keyword',batch::text);
END $$;
-- A keyword that is added again while it lies in the trash comes back with its history, but is
-- not measured on its own. Answers the ids of these keywords.
CREATE FUNCTION data.recall_keywords(w uuid,p_market text,p_language text,p_device text,p_location text,p_engine text,phrases text[])
RETURNS uuid[] LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ids uuid[]; batches uuid[];
BEGIN
 IF app.module_site('keywords',true) IS DISTINCT FROM w THEN RAISE insufficient_privilege; END IF;
 SELECT array_agg(k.id),array_agg(DISTINCT k.removal) INTO ids,batches FROM data.keyword k
  WHERE k.workspace_id=w AND k.removal IS NOT NULL AND k.normalized=ANY(phrases)
   AND (k.market,k.language,k.device,k.location,k.engine)=(p_market,p_language,p_device,p_location,p_engine);
 IF ids IS NULL THEN RETURN '{}'; END IF;
 UPDATE data.keyword SET removal=NULL,removed_tracked=NULL,version=version+1 WHERE workspace_id=w AND id=ANY(ids);
 UPDATE app.trash_entry e SET label=left(rest.name,200) FROM (
   SELECT k.removal,CASE count(*) WHEN 1 THEN min(k.phrase) ELSE count(*)||' Keywords' END AS name
   FROM data.keyword k WHERE k.workspace_id=w AND k.removal=ANY(batches) GROUP BY 1) rest
  WHERE e.owner=w AND e.kind='keywords.keyword' AND e.item=rest.removal::text;
 DELETE FROM app.trash_entry e WHERE e.owner=w AND e.kind='keywords.keyword' AND e.item=ANY(batches::text[])
  AND NOT EXISTS(SELECT FROM data.keyword k WHERE k.workspace_id=w AND k.removal::text=e.item);
 RETURN ids;
END $$;

CREATE FUNCTION data.trash_find_list(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(l.removed_name,l.name) FROM data.keyword_list l
 WHERE l.workspace_id=w AND l.id=data.trash_uuid(item) AND data.trash_manages(w)
$$;
-- The keywords lose the name of the list now and get it back when the list is restored.
CREATE FUNCTION data.trash_park_list(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE l data.keyword_list; members uuid[]; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('kw-org:'||w::text,0));
 SELECT * INTO STRICT l FROM data.keyword_list x WHERE x.workspace_id=w AND x.id=data.trash_uuid(item) FOR UPDATE;
 IF l.mode='manual' THEN
  WITH changed AS (UPDATE data.keyword SET lists=array_remove(lists,l.name),updated_at=greatest(updated_at,at_ms),version=version+1
    WHERE workspace_id=w AND l.name=ANY(lists) RETURNING id)
  SELECT array_agg(id) INTO members FROM changed;
 END IF;
 UPDATE data.keyword_list SET removed_name=l.name,removed_keywords=members,name='trash:'||l.id WHERE id=l.id;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_restore_list(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE l data.keyword_list; at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('kw-org:'||w::text,0));
 SELECT * INTO STRICT l FROM data.keyword_list x WHERE x.workspace_id=w AND x.id=data.trash_uuid(item) FOR UPDATE;
 IF EXISTS(SELECT FROM data.keyword_list x WHERE x.workspace_id=w AND x.name=l.removed_name) THEN RETURN 'duplicate'; END IF;
 -- listLimit in the contracts.
 IF (SELECT count(*) FROM data.keyword_list x WHERE x.workspace_id=w AND x.removed_name IS NULL)>=1000 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.keyword_list SET name=l.removed_name,removed_name=NULL,removed_keywords=NULL WHERE id=l.id;
 UPDATE data.keyword SET lists=lists||l.removed_name,updated_at=greatest(updated_at,at_ms),version=version+1
  WHERE workspace_id=w AND id=ANY(l.removed_keywords) AND cardinality(lists)<20;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_erase_list(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.keyword_list WHERE workspace_id=w AND id=data.trash_uuid(item) AND removed_name IS NOT NULL
$$;

-- Whoever may edit the website deletes a saved view, as before.
CREATE FUNCTION data.trash_find_view(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(v.removed_name,v.name) FROM data.keyword_saved_view v WHERE v.workspace_id=w AND v.id=data.trash_uuid(item)
$$;
CREATE FUNCTION data.trash_park_view(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE data.keyword_saved_view SET removed_name=name,name='trash:'||id WHERE workspace_id=w AND id=data.trash_uuid(item);
 SELECT NULL::text;
$$;
CREATE FUNCTION data.trash_restore_view(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v data.keyword_saved_view;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('kw-org:'||w::text,0));
 SELECT * INTO STRICT v FROM data.keyword_saved_view x WHERE x.workspace_id=w AND x.id=data.trash_uuid(item) FOR UPDATE;
 IF EXISTS(SELECT FROM data.keyword_saved_view x WHERE x.workspace_id=w AND x.name=v.removed_name) THEN RETURN 'duplicate'; END IF;
 -- savedViewLimit in the contracts.
 IF (SELECT count(*) FROM data.keyword_saved_view x WHERE x.workspace_id=w AND x.removed_name IS NULL)>=100 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.keyword_saved_view SET name=v.removed_name,removed_name=NULL WHERE id=v.id;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_erase_view(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.keyword_saved_view WHERE workspace_id=w AND id=data.trash_uuid(item) AND removed_name IS NOT NULL
$$;

CREATE FUNCTION data.trash_find_run(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT left(coalesce(r.name,(SELECT string_agg(seed,', ' ORDER BY n) FROM jsonb_array_elements_text(r.seeds) WITH ORDINALITY x(seed,n))),200)
 FROM data.discovery_run r WHERE r.workspace_id=w AND r.id=data.trash_uuid(item) AND data.trash_manages(w)
$$;
CREATE FUNCTION data.trash_park_run(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE run uuid:=data.trash_uuid(item);
BEGIN
 -- A run with open work or an open hold stays. New work takes the same lock.
 PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 IF data.discovery_run_open(w,run) THEN RETURN 'conflict'; END IF;
 UPDATE data.discovery_run SET removed=true WHERE id=run;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_restore_run(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM FROM app.workspace WHERE id=w FOR UPDATE;
 IF (SELECT count(*) FROM data.discovery_run WHERE workspace_id=w AND NOT removed)>=100 THEN RETURN 'limit_reached'; END IF;
 UPDATE data.discovery_run SET removed=false WHERE workspace_id=w AND id=data.trash_uuid(item);
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_erase_run(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.discovery_run WHERE workspace_id=w AND id=data.trash_uuid(item) AND removed
$$;
-- Runs in the trash keep their number and do not count towards the 100.
CREATE FUNCTION data.next_discovery_run(w uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(max(r.number),0)+1 FROM data.discovery_run r WHERE r.workspace_id=w AND w=app.module_site('keywords',true)
$$;
-- A research only leaves through the trash now.
DROP FUNCTION data.delete_discovery_run(uuid,integer);
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore)
SELECT v.kind,'site','keywords','data.trash_find_'||v.thing,'data.trash_erase_'||v.thing,'data.trash_park_'||v.thing,'data.trash_restore_'||v.thing
FROM (VALUES ('keywords.keyword','keyword'),('keywords.list','list'),('keywords.view','view'),('research.run','run')) v(kind,thing);

GRANT EXECUTE ON FUNCTION data.removed_keywords(),data.remove_keywords(uuid,uuid[]),data.next_discovery_run(uuid),
 data.recall_keywords(uuid,text,text,text,text,text,text[]) TO cf_app;
