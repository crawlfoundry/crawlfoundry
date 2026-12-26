-- An imported measurement can be removed on its own. Many reads and running sums depend on the
-- stored readings, so a removed one leaves the table and waits here until the trash is emptied.
CREATE TABLE data.removed_reading(
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 observed_at bigint NOT NULL,
 reading jsonb NOT NULL,
 PRIMARY KEY(workspace_id,keyword_id,observed_at),
 CONSTRAINT removed_reading_keyword FOREIGN KEY(workspace_id,keyword_id)
  REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE data.removed_reading ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.removed_reading FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.removed_reading TO cf_migrate USING (true) WITH CHECK (true);
REVOKE ALL ON data.removed_reading FROM PUBLIC;
INSERT INTO app.erasure_rule(position,relation,mode,site,organization,person,redact,note)
SELECT max(position)+1,'data.removed_reading','erase','workspace_id=$1',NULL,NULL,'{}'::jsonb,'' FROM app.erasure_rule;

-- The item is <keyword>:<time>. Bought measurements are proof of a purchase and stay.
CREATE FUNCTION data.reading_place(item text,OUT keyword uuid,OUT at bigint)
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF item ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9]{12,16}$' THEN
  keyword:=split_part(item,':',1);
  at:=split_part(item,':',2);
 END IF;
END $$;
CREATE FUNCTION data.trash_find_reading(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT k.phrase||', '||to_char(to_timestamp(x.at/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD')
 FROM data.reading_place(item) x JOIN data.keyword k ON k.workspace_id=w AND k.id=x.keyword
 WHERE EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=w AND r.keyword_id=x.keyword AND r.kind='serp'
   AND r.observed_at=x.at AND r.profile='' AND r.source IN ('file','manual'))
  OR EXISTS(SELECT FROM data.removed_reading r WHERE r.workspace_id=w AND r.keyword_id=x.keyword AND r.observed_at=x.at)
$$;
CREATE FUNCTION data.trash_park_reading(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE x record; same data.keyword_reading[];
BEGIN
 SELECT * INTO x FROM data.reading_place(item);
 WITH gone AS (DELETE FROM data.keyword_reading r WHERE r.workspace_id=w AND r.keyword_id=x.keyword AND r.kind='serp'
   AND r.observed_at=x.at AND r.profile='' AND r.source IN ('file','manual') RETURNING r.*)
 INSERT INTO data.removed_reading SELECT workspace_id,keyword_id,observed_at,to_jsonb(gone) FROM gone;
 DELETE FROM data.rank_serp_page p WHERE p.workspace_id=w AND p.keyword_id=x.keyword AND p.profile='' AND p.observed_at=x.at;
 DELETE FROM data.rank_point p WHERE p.workspace_id=w AND p.keyword_id=x.keyword AND p.profile='' AND p.observed_at=x.at;
 -- An earlier measurement of the same day counts again.
 IF FOUND THEN
  SELECT array_agg(r) INTO same FROM data.keyword_reading r WHERE r.workspace_id=w AND r.keyword_id=x.keyword
   AND r.kind='serp' AND r.profile='' AND r.observed_at/86400000=x.at/86400000;
  IF same IS NOT NULL THEN PERFORM data.rank_apply(same); END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION data.trash_restore_reading(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE x record; kept data.removed_reading;
BEGIN
 SELECT * INTO x FROM data.reading_place(item);
 DELETE FROM data.removed_reading r WHERE r.workspace_id=w AND r.keyword_id=x.keyword AND r.observed_at=x.at RETURNING * INTO kept;
 -- Imported again meanwhile.
 IF EXISTS(SELECT FROM data.keyword_reading r WHERE r.workspace_id=w AND r.keyword_id=x.keyword AND r.kind='serp'
   AND r.observed_at=x.at AND r.profile='') THEN RETURN 'duplicate'; END IF;
 INSERT INTO data.keyword_reading SELECT * FROM jsonb_populate_record(NULL::data.keyword_reading,kept.reading);
 RETURN NULL;
-- data.prune_readings: a keyword keeps its newest 365 measurements.
EXCEPTION WHEN insufficient_privilege THEN RETURN 'limit_reached';
END $$;
CREATE FUNCTION data.trash_erase_reading(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM data.removed_reading r USING data.reading_place(item) x
 WHERE r.workspace_id=w AND r.keyword_id=x.keyword AND r.observed_at=x.at
$$;

-- Saved views belong to one person. The name is free again while a view is in the trash.
ALTER TABLE app.saved_view ADD COLUMN removed_name text;
CREATE POLICY not_removed ON app.saved_view AS RESTRICTIVE TO cf_app
 USING (removed_name IS NULL) WITH CHECK (removed_name IS NULL);
CREATE OR REPLACE FUNCTION app.saved_view_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT count(*) FROM app.saved_view WHERE workspace_id=NEW.workspace_id AND user_id=NEW.user_id
     AND area=NEW.area AND removed_name IS NULL)>=50 THEN RAISE EXCEPTION 'Saved view limit' USING ERRCODE='CF409'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION app.trash_find_view(w uuid,item text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(v.removed_name,v.name) FROM app.saved_view v
 WHERE v.workspace_id=w AND v.id::text=item AND v.user_id=app.config('actor')
$$;
CREATE FUNCTION app.trash_park_view(w uuid,item text) RETURNS text
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE app.saved_view SET removed_name=name,name='trash:'||id WHERE workspace_id=w AND id::text=item;
 SELECT NULL::text;
$$;
CREATE FUNCTION app.trash_restore_view(w uuid,item text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v app.saved_view;
BEGIN
 SELECT * INTO STRICT v FROM app.saved_view x WHERE x.workspace_id=w AND x.id::text=item FOR UPDATE;
 IF EXISTS(SELECT FROM app.saved_view x WHERE x.workspace_id=w AND x.user_id=v.user_id AND x.area=v.area AND x.name=v.removed_name)
  THEN RETURN 'duplicate'; END IF;
 IF (SELECT count(*) FROM app.saved_view x WHERE x.workspace_id=w AND x.user_id=v.user_id AND x.area=v.area AND x.removed_name IS NULL)>=50
  THEN RETURN 'limit_reached'; END IF;
 UPDATE app.saved_view SET name=removed_name,removed_name=NULL WHERE id=v.id;
 RETURN NULL;
END $$;
CREATE FUNCTION app.trash_erase_view(w uuid,item text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 DELETE FROM app.saved_view WHERE workspace_id=w AND id::text=item AND removed_name IS NOT NULL
$$;
INSERT INTO app.trash_kind(kind,level,feature,find,erase,park,restore) VALUES
 ('rankings.reading','site','keywords','data.trash_find_reading','data.trash_erase_reading','data.trash_park_reading','data.trash_restore_reading'),
 ('rankings.view','site','keywords','app.trash_find_view','app.trash_erase_view','app.trash_park_view','app.trash_restore_view');

-- Search Console figures of a query or a page on both sides of a day: the stored period that
-- starts closest to it, next to the equally long one before.
CREATE FUNCTION data.search_around(w uuid,p_dimension text,p_key text,p_day date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH run AS (
  SELECT r.* FROM data.search_row_set r JOIN data.measurement_source s ON s.id=r.source_id AND s.workspace_id=r.workspace_id
  JOIN app.workspace a ON a.id=r.workspace_id
  WHERE r.workspace_id=w AND w=app.module_site('googleSearch',false) AND w=app.module_site('keywords',false)
   AND r.organization_id=app.config('org')::uuid AND s.organization_id=app.config('org')::uuid
   AND s.customer_id=a.customer_id AND s.feature='googleSearch' AND s.provider='gsc' AND r.state='active'
   AND p_day>r.previous_from AND p_day<=r.period_to
  ORDER BY abs(r.period_from-p_day),r.fetched_at DESC,r.id LIMIT 1)
 SELECT jsonb_build_object('from',r.period_from,'to',r.period_to,'previousFrom',r.previous_from,'previousTo',r.previous_to,
  'clicks',jsonb_build_object('before',q.prev_clicks,'after',q.clicks),
  'impressions',jsonb_build_object('before',q.prev_impressions,'after',q.impressions),
  'position',jsonb_build_object('before',q.prev_position,'after',q."position"))
 FROM run r JOIN data.search_row q ON q.run_id=r.id AND q.dimension=p_dimension AND q.page=''
  AND CASE p_dimension WHEN 'page' THEN data.rank_page(q.key)=data.rank_page(p_key) ELSE q.key=p_key END
 WHERE p_dimension IN ('query','page') AND q.prev_clicks IS NOT NULL ORDER BY q.impressions DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION data.search_around(uuid,text,text,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.search_around(uuid,text,text,date) TO cf_app;

-- What the website checks around a day saw of a page: the last one before it that has the page and
-- the first one since that has it or is complete. status is NULL when a complete check did not reach it.
CREATE FUNCTION data.checks_around(w uuid,p_url text,p_day integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH address AS MATERIALIZED (SELECT array_agg(u.id) AS ids FROM data.url_ref u JOIN app.workspace x ON x.id=u.workspace_id
   WHERE u.workspace_id=w AND u.host=0 AND data.rank_page('https://'||x.domain||u.path)=data.rank_page(p_url)),
 seen AS MATERIALIZED (
  SELECT a.checked_at,a.checked_at>=p_day*86400000::bigint AS since,jsonb_build_object('checked_at',a.checked_at,
   'complete',a.coverage='complete','rule_version',a.rule_version,'status',p.status,'issues',p.issues,'incoming',p.incoming,
   'title',p.facts->>'title','noindex',p.facts->'noindex','words',p.facts#>'{content,words}') AS value
  FROM data.audit a CROSS JOIN address LEFT JOIN data.audit_page p ON p.workspace_id=w AND p.audit_id=a.id AND p.url_id=ANY(address.ids)
  WHERE a.workspace_id=w AND w=app.module_site('keywords',false) AND a.source<>'sample' AND data.accessible_audit(w,a.id)
   AND data.expiry(a.checked_at)>extract(epoch FROM statement_timestamp())*1000
   AND (p.status IS NOT NULL OR (a.coverage='complete' AND a.checked_at>=p_day*86400000::bigint)))
 SELECT jsonb_build_object('before',(SELECT value FROM seen WHERE NOT since ORDER BY checked_at DESC LIMIT 1),
  'after',(SELECT value FROM seen WHERE since ORDER BY checked_at LIMIT 1))
$$;
REVOKE ALL ON FUNCTION data.checks_around(uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.checks_around(uuid,text,integer) TO cf_app;

-- Positions entered by hand or from a file belong to no data account, so they never took over a
-- search volume that was bought: it stayed unknown while the purchase counted as done.
-- They count what was bought for the customer the website belongs to now.
DO $$
DECLARE step record; source text;
BEGIN
 FOR step IN SELECT * FROM (VALUES
   (1,'data.rank_known_volume(uuid,uuid,text)','(m.profile='''' OR m.profile=prof)',
    '(m.profile='''' OR m.profile=prof OR (prof='''' AND EXISTS(SELECT FROM jobs.keyword_order o JOIN app.workspace a
       ON a.id=o.workspace_id AND a.customer_id=o.customer_id WHERE o.id=m.order_id AND o.workspace_id=w)))'),
   (2,'data.rank_capture()','(v.profile='''' OR v.profile=p.profile)',
    '(v.profile='''' OR v.profile=p.profile OR p.profile='''')')
 ) change(id,target,old,new) ORDER BY id LOOP
   source:=replace(pg_get_functiondef(step.target::regprocedure),E'\r\n',E'\n');
   IF array_length(string_to_array(source,step.old),1) IS DISTINCT FROM 2
   THEN RAISE EXCEPTION 'unexpected % (step %)',step.target,step.id; END IF;
   EXECUTE replace(source,step.old,replace(step.new,E'\r\n',E'\n'));
 END LOOP;
END $$;
UPDATE data.rank_point p SET volume=data.rank_known_volume(p.workspace_id,p.keyword_id,p.profile)
WHERE p.profile='' AND p.volume IS NULL AND EXISTS(SELECT FROM data.keyword_reading m WHERE m.workspace_id=p.workspace_id
  AND m.keyword_id=p.keyword_id AND m.kind='metrics' AND m.source='provider');
