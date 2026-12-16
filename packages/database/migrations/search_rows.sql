-- Compact row store for Search Console long-tail metrics (queries, landing
-- pages, and query-by-page pairs). A refresh stages rows under a lease and
-- replaces older snapshots atomically per website and span on commit.
CREATE TABLE data.search_row_set (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
 source_id uuid NOT NULL REFERENCES data.measurement_source(id) ON DELETE CASCADE,
 span integer NOT NULL,
 period_from date NOT NULL,
 period_to date NOT NULL,
 previous_from date,
 previous_to date,
 fetched_at bigint NOT NULL,
 lease uuid,
 state text NOT NULL DEFAULT 'staging',
 query_count integer NOT NULL DEFAULT 0,
 page_count integer NOT NULL DEFAULT 0,
 pair_count integer NOT NULL DEFAULT 0,
 overlap_count integer NOT NULL DEFAULT 0,
 limited text[] NOT NULL DEFAULT '{}',
 unavailable text[] NOT NULL DEFAULT '{}',
 CONSTRAINT search_row_set_bound CHECK (
   span IN (7,28,30,60,90,180,365,480)
   AND period_from >= DATE '1990-01-01' AND period_from <= period_to
   AND period_to - period_from <= 540
   AND (previous_from IS NULL) = (previous_to IS NULL)
   AND (previous_from IS NULL OR (previous_from >= DATE '1990-01-01' AND previous_from <= previous_to AND previous_to < period_from))
   AND fetched_at > 0
   AND state IN ('staging','active')
   AND (state = 'staging') = (lease IS NOT NULL)
   AND query_count BETWEEN 0 AND 50000
   AND page_count BETWEEN 0 AND 50000
   AND pair_count BETWEEN 0 AND 50000
   AND overlap_count BETWEEN 0 AND 50000
   AND limited <@ ARRAY['query','page','queryPage']::text[]
   AND unavailable <@ ARRAY['query','page','queryPage','previous']::text[]
 )
);
CREATE UNIQUE INDEX search_row_set_active ON data.search_row_set(workspace_id, span) WHERE state = 'active';
CREATE INDEX search_row_set_source ON data.search_row_set(source_id);

CREATE TABLE data.search_row (
 run_id uuid NOT NULL REFERENCES data.search_row_set(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES app.workspace(id) ON DELETE CASCADE,
 dimension text NOT NULL,
 key text NOT NULL,
 page text NOT NULL DEFAULT '',
 clicks bigint NOT NULL,
 impressions bigint NOT NULL,
 position double precision,
 prev_clicks bigint,
 prev_impressions bigint,
 prev_position double precision,
 overlap boolean NOT NULL DEFAULT false,
 PRIMARY KEY (run_id, dimension, key, page),
 CONSTRAINT search_row_bound CHECK (
   dimension IN ('query','page','queryPage')
   AND length(key) BETWEEN 1 AND 1100 AND key = btrim(key) AND key !~ '[[:cntrl:]]'
   AND ((dimension = 'queryPage' AND length(page) BETWEEN 1 AND 1100 AND page = btrim(page) AND page !~ '[[:cntrl:]]')
        OR (dimension <> 'queryPage' AND page = ''))
   AND clicks BETWEEN 0 AND 1000000000000
   AND impressions BETWEEN 0 AND 1000000000000
   AND (position IS NULL OR (position >= 1 AND position <= 100000))
   AND (impressions > 0 OR (position IS NULL AND clicks = 0))
   AND (prev_clicks IS NULL) = (prev_impressions IS NULL)
   AND (prev_clicks IS NOT NULL OR prev_position IS NULL)
   AND (prev_clicks IS NULL OR (
     prev_clicks BETWEEN 0 AND 1000000000000
     AND prev_impressions BETWEEN 0 AND 1000000000000
     AND (prev_position IS NULL OR (prev_position >= 1 AND prev_position <= 100000))
     AND (prev_impressions > 0 OR (prev_position IS NULL AND prev_clicks = 0))
   ))
   AND (NOT overlap OR (dimension IN ('query','queryPage') AND impressions > 0))
 )
);
CREATE INDEX search_row_clicks ON data.search_row(run_id, dimension, clicks DESC, impressions DESC, key ASC, page ASC);
CREATE INDEX search_row_impressions ON data.search_row(run_id, dimension, impressions DESC, clicks DESC, key ASC, page ASC);
CREATE INDEX search_row_page ON data.search_row(run_id, page, clicks DESC) WHERE dimension = 'queryPage';

ALTER TABLE data.search_row_set ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.search_row_set FORCE ROW LEVEL SECURITY;
ALTER TABLE data.search_row ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.search_row FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.search_row_set TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.search_row TO cf_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION data.clear_search_rows() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (OLD.id,OLD.epoch,OLD.workspace_id,OLD.organization_id,OLD.customer_id,OLD.target,OLD.fingerprint)
    IS DISTINCT FROM (NEW.id,NEW.epoch,NEW.workspace_id,NEW.organization_id,NEW.customer_id,NEW.target,NEW.fingerprint)
 THEN DELETE FROM data.search_row_set WHERE source_id=OLD.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_search_rows BEFORE UPDATE OF id,epoch,workspace_id,organization_id,customer_id,target,fingerprint ON data.measurement_source
 FOR EACH ROW EXECUTE FUNCTION data.clear_search_rows();

CREATE FUNCTION data.clear_workspace_search_rows() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.search_row_set WHERE workspace_id=OLD.id;
 RETURN NULL;
END $$;
CREATE TRIGGER clear_workspace_search_rows AFTER UPDATE OF organization_id,customer_id,domain ON app.workspace
 FOR EACH ROW WHEN ((OLD.organization_id,OLD.customer_id,OLD.domain)
   IS DISTINCT FROM (NEW.organization_id,NEW.customer_id,NEW.domain))
 EXECUTE FUNCTION data.clear_workspace_search_rows();

CREATE FUNCTION data.begin_search_row_sync(
 w uuid,
 source_id_arg uuid,
 span_days integer,
 p_from date,
 p_to date,
 prev_from date,
 prev_to date
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s data.measurement_source;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 token uuid:=gen_random_uuid();
 created_id uuid;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM data.lock_source(w,'googleSearch');
 IF span_days IS NULL OR span_days NOT IN (7,28,30,60,90,180,365,480)
    OR p_from IS NULL OR p_to IS NULL OR p_from < DATE '1990-01-01' OR p_from > p_to OR p_to - p_from > 540
    OR (prev_from IS NULL) IS DISTINCT FROM (prev_to IS NULL)
    OR (prev_from IS NOT NULL AND (prev_from < DATE '1990-01-01' OR prev_from > prev_to OR prev_to >= p_from))
 THEN RAISE insufficient_privilege; END IF;
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.workspace_id=w AND m.feature='googleSearch' AND m.provider='gsc'
   AND m.id=source_id_arg AND m.epoch=app.config('epoch')::uuid
   AND m.organization_id=app.config('org')::uuid AND m.customer_id=a.customer_id
 FOR UPDATE OF m;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT data.period_management(s) THEN RAISE insufficient_privilege; END IF;
 DELETE FROM data.search_row_set WHERE workspace_id=w AND state='staging' AND fetched_at<=at_ms-300000;
 IF EXISTS(SELECT FROM data.search_row_set WHERE workspace_id=w AND state='staging' AND fetched_at>at_ms-300000) THEN
   RETURN '"quota"'::jsonb;
 END IF;
 INSERT INTO data.search_row_set(workspace_id,organization_id,source_id,span,period_from,period_to,previous_from,previous_to,fetched_at,lease,state)
 VALUES(w,s.organization_id,s.id,span_days,p_from,p_to,prev_from,prev_to,at_ms,token,'staging')
 RETURNING id INTO STRICT created_id;
 RETURN jsonb_build_object('runId',created_id,'lease',token,'stamp',data.period_authority(s));
END $$;

CREATE FUNCTION data.continue_search_row_sync(w uuid,run_id_arg uuid,token uuid,stamp text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='cf_app' AND app.config('credential')::jsonb->>'kind'='session'
   AND app.module_site('googleSearch',true)=w AND app.preferences(w)->>'canManage'='true'
   AND EXISTS(
     SELECT FROM data.search_row_set r
     JOIN data.measurement_source s ON s.id=r.source_id AND s.workspace_id=r.workspace_id
     JOIN app.workspace a ON a.id=s.workspace_id AND s.customer_id=a.customer_id AND s.organization_id=a.organization_id
     WHERE r.id=run_id_arg AND r.workspace_id=w AND r.organization_id=app.config('org')::uuid
       AND r.state='staging' AND r.lease=token AND r.fetched_at>extract(epoch FROM statement_timestamp())*1000-300000
       AND s.feature='googleSearch' AND s.provider='gsc' AND s.epoch=app.config('epoch')::uuid
       AND data.period_management(s) AND stamp=data.period_authority(s)
   )
$$;

CREATE FUNCTION data.write_search_row_batch(w uuid,run_id_arg uuid,token uuid,stamp text,dim text,rows_json jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 r data.search_row_set;
 s data.measurement_source;
 added integer;
 total_count integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM data.lock_source(w,'googleSearch');
 IF dim IS NULL OR dim NOT IN ('query','page','queryPage') OR rows_json IS NULL
    OR jsonb_typeof(rows_json)<>'array' OR jsonb_array_length(rows_json) NOT BETWEEN 1 AND 5000 THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT x.* INTO r FROM data.search_row_set x
 WHERE x.id=run_id_arg AND x.workspace_id=w AND x.organization_id=app.config('org')::uuid
   AND x.state='staging' AND x.lease=token AND x.fetched_at>at_ms-300000
 FOR UPDATE;
 IF NOT FOUND THEN RETURN -1; END IF;
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.id=r.source_id AND m.workspace_id=w AND m.feature='googleSearch' AND m.provider='gsc'
   AND m.epoch=app.config('epoch')::uuid AND m.organization_id=app.config('org')::uuid
   AND m.customer_id=a.customer_id
 FOR SHARE OF m;
 IF NOT FOUND OR stamp IS DISTINCT FROM data.period_authority(s) OR NOT data.period_management(s) THEN
   RETURN -1;
 END IF;
 WITH inserted AS (
   INSERT INTO data.search_row(run_id,workspace_id,dimension,key,page,clicks,impressions,position)
   SELECT run_id_arg,w,dim,b.key,coalesce(b.page,''),b.clicks,b.impressions,b.position
   FROM jsonb_to_recordset(rows_json) AS b(key text,page text,clicks bigint,impressions bigint,position double precision)
   ON CONFLICT (run_id,dimension,key,page) DO NOTHING
   RETURNING 1
 ) SELECT count(*)::integer INTO added FROM inserted;
 SELECT count(*)::integer INTO total_count FROM data.search_row
 WHERE run_id=run_id_arg AND workspace_id=w AND dimension=dim;
 IF total_count>50000 THEN RAISE insufficient_privilege; END IF;
 RETURN added;
END $$;

CREATE FUNCTION data.merge_search_row_previous(w uuid,run_id_arg uuid,token uuid,stamp text,dim text,rows_json jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 r data.search_row_set;
 s data.measurement_source;
 updated_cnt integer;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM data.lock_source(w,'googleSearch');
 IF dim IS NULL OR dim NOT IN ('query','page','queryPage') OR rows_json IS NULL
    OR jsonb_typeof(rows_json)<>'array' OR jsonb_array_length(rows_json) NOT BETWEEN 1 AND 5000 THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT x.* INTO r FROM data.search_row_set x
 WHERE x.id=run_id_arg AND x.workspace_id=w AND x.organization_id=app.config('org')::uuid
   AND x.state='staging' AND x.lease=token AND x.fetched_at>at_ms-300000 AND x.previous_from IS NOT NULL
 FOR UPDATE;
 IF NOT FOUND THEN RETURN -1; END IF;
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.id=r.source_id AND m.workspace_id=w AND m.feature='googleSearch' AND m.provider='gsc'
   AND m.epoch=app.config('epoch')::uuid AND m.organization_id=app.config('org')::uuid
   AND m.customer_id=a.customer_id
 FOR SHARE OF m;
 IF NOT FOUND OR stamp IS DISTINCT FROM data.period_authority(s) OR NOT data.period_management(s) THEN
   RETURN -1;
 END IF;
 WITH updated AS (
   UPDATE data.search_row row_target
   SET prev_clicks=b.clicks,prev_impressions=b.impressions,prev_position=b.position
   FROM jsonb_to_recordset(rows_json) AS b(key text,page text,clicks bigint,impressions bigint,position double precision)
   WHERE row_target.run_id=run_id_arg AND row_target.workspace_id=w AND row_target.dimension=dim
     AND row_target.key=b.key AND row_target.page=coalesce(b.page,'')
   RETURNING 1
 ) SELECT count(*)::integer INTO updated_cnt FROM updated;
 RETURN updated_cnt;
END $$;

CREATE FUNCTION data.commit_search_row_sync(
 w uuid,
 run_id_arg uuid,
 token uuid,
 stamp text,
 limited_dims jsonb,
 unavailable_dims jsonb,
 has_previous boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 r data.search_row_set;
 s data.measurement_source;
 at_ms bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
 q_cnt integer:=0;
 p_cnt integer:=0;
 qp_cnt integer:=0;
 ov_cnt integer:=0;
 lim text[];
 unav text[];
 keep_prev boolean;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM data.lock_source(w,'googleSearch');
 IF jsonb_typeof(coalesce(limited_dims,'[]'::jsonb))<>'array'
    OR jsonb_typeof(coalesce(unavailable_dims,'[]'::jsonb))<>'array' THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT ARRAY(SELECT jsonb_array_elements_text(coalesce(limited_dims,'[]'::jsonb))) INTO lim;
 SELECT ARRAY(SELECT jsonb_array_elements_text(coalesce(unavailable_dims,'[]'::jsonb))) INTO unav;
 IF NOT (lim <@ ARRAY['query','page','queryPage']::text[])
    OR NOT (unav <@ ARRAY['query','page','queryPage','previous']::text[]) THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT x.* INTO r FROM data.search_row_set x
 WHERE x.id=run_id_arg AND x.workspace_id=w AND x.organization_id=app.config('org')::uuid
   AND x.state='staging' AND x.lease=token AND x.fetched_at>at_ms-300000
 FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT m.* INTO s FROM data.measurement_source m JOIN app.workspace a ON a.id=m.workspace_id
 WHERE m.id=r.source_id AND m.workspace_id=w AND m.feature='googleSearch' AND m.provider='gsc'
   AND m.epoch=app.config('epoch')::uuid AND m.organization_id=app.config('org')::uuid
   AND m.customer_id=a.customer_id
 FOR UPDATE OF m;
 IF NOT FOUND OR stamp IS DISTINCT FROM data.period_authority(s) OR NOT data.period_management(s) THEN
   RETURN NULL;
 END IF;
 keep_prev:=coalesce(has_previous,false) AND r.previous_from IS NOT NULL;
 IF NOT keep_prev THEN
   UPDATE data.search_row SET prev_clicks=NULL,prev_impressions=NULL,prev_position=NULL
   WHERE run_id=run_id_arg AND workspace_id=w AND prev_clicks IS NOT NULL;
 END IF;
 WITH multi AS (
   SELECT key FROM data.search_row
   WHERE run_id=run_id_arg AND workspace_id=w AND dimension='queryPage' AND impressions>0
   GROUP BY key HAVING count(*)>1
 )
 UPDATE data.search_row row_target SET overlap=true
 FROM multi m
 WHERE row_target.run_id=run_id_arg AND row_target.workspace_id=w
   AND row_target.dimension IN ('query','queryPage') AND row_target.impressions>0 AND row_target.key=m.key;
 SELECT
   count(*) FILTER (WHERE dimension='query')::integer,
   count(*) FILTER (WHERE dimension='page')::integer,
   count(*) FILTER (WHERE dimension='queryPage')::integer,
   count(DISTINCT key) FILTER (WHERE dimension='queryPage' AND overlap)::integer
 INTO q_cnt,p_cnt,qp_cnt,ov_cnt
 FROM data.search_row WHERE run_id=run_id_arg AND workspace_id=w;
 -- Replace older snapshots for the same span, source, or outdated period_to instead of accumulating.
 DELETE FROM data.search_row_set
 WHERE workspace_id=w AND id<>run_id_arg
   AND (span=r.span OR period_to<>r.period_to OR source_id<>r.source_id OR state='staging');
 UPDATE data.search_row_set SET
   state='active',
   lease=NULL,
   fetched_at=at_ms,
   previous_from=CASE WHEN keep_prev THEN r.previous_from ELSE NULL END,
   previous_to=CASE WHEN keep_prev THEN r.previous_to ELSE NULL END,
   query_count=q_cnt,
   page_count=p_cnt,
   pair_count=qp_cnt,
   overlap_count=ov_cnt,
   limited=lim,
   unavailable=unav
 WHERE id=run_id_arg;
 PERFORM app.changed(w);
 RETURN jsonb_build_object(
   'ok',true,
   'workspaceId',w,
   'source',r.source_id,
   'fetchedAt',at_ms,
   'span',r.span,
   'period',jsonb_build_object('from',r.period_from::text,'to',r.period_to::text),
   'previousPeriod',CASE WHEN keep_prev THEN jsonb_build_object('from',r.previous_from::text,'to',r.previous_to::text) ELSE NULL END,
   'counts',jsonb_build_object('query',q_cnt,'page',p_cnt,'queryPage',qp_cnt),
   'limited',to_jsonb(lim),
   'unavailable',to_jsonb(unav)
 );
END $$;

CREATE FUNCTION data.abort_search_row_sync(w uuid,run_id_arg uuid,token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session' THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM data.lock_source(w,'googleSearch');
 DELETE FROM data.search_row_set
 WHERE id=run_id_arg AND workspace_id=w AND organization_id=app.config('org')::uuid
   AND state='staging' AND lease=token;
 RETURN FOUND;
END $$;

CREATE FUNCTION data.list_search_rows(
 w uuid,
 p_from date,
 p_to date,
 span_days integer,
 dim text,
 search_text text,
 focus_name text,
 band_name text,
 pivot_field text,
 pivot_value text,
 sort_col text,
 sort_dir text,
 page_num integer,
 page_size integer
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 active_run data.search_row_set;
 needle text:=nullif(btrim(lower(coalesce(search_text,''))),'');
 has_comp boolean;
 total_unfiltered integer;
 avail text[];
 payload jsonb;
BEGIN
 IF session_user<>'cf_app' OR app.config('credential')::jsonb->>'kind' IS DISTINCT FROM 'session'
    OR app.module_site('googleSearch',false) IS DISTINCT FROM w THEN
   RAISE insufficient_privilege;
 END IF;
 IF dim IS NULL OR dim NOT IN ('query','page','queryPage')
    OR focus_name IS NULL OR focus_name NOT IN ('all','near','lowCtr','growth','decline','overlap')
    OR band_name IS NULL OR band_name NOT IN ('all','top','first','second','beyond','unranked')
    OR sort_col IS NULL OR sort_col NOT IN ('name','clicks','clicksChange','impressions','impressionsChange','ctr','position','positionChange')
    OR sort_dir IS NULL OR sort_dir NOT IN ('asc','desc')
    OR page_num IS NULL OR page_num NOT BETWEEN 1 AND 5000
    OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 1000
    OR (pivot_field IS NOT NULL AND (dim<>'queryPage' OR pivot_field NOT IN ('query','page') OR pivot_value IS NULL OR length(btrim(pivot_value))=0))
    OR (p_from IS NULL) IS DISTINCT FROM (p_to IS NULL)
    OR (span_days IS NOT NULL AND span_days NOT IN (7,28,30,60,90,180,365,480)) THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT r.* INTO active_run
 FROM data.search_row_set r
 JOIN data.measurement_source s ON s.id=r.source_id AND s.workspace_id=r.workspace_id
 JOIN app.workspace a ON a.id=r.workspace_id
 WHERE r.workspace_id=w
   AND r.organization_id=app.config('org')::uuid
   AND s.organization_id=app.config('org')::uuid
   AND s.customer_id=a.customer_id
   AND s.feature='googleSearch'
   AND s.provider='gsc'
   AND r.state='active'
   AND (p_from IS NULL OR (r.period_from=p_from AND r.period_to=p_to))
   AND (span_days IS NULL OR r.span=span_days)
 ORDER BY r.fetched_at DESC, r.id DESC
 LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 has_comp:=active_run.previous_from IS NOT NULL AND active_run.previous_to IS NOT NULL
   AND active_run.previous_to < active_run.period_from
   AND (active_run.previous_to - active_run.previous_from) = (active_run.period_to - active_run.period_from);
 total_unfiltered:=CASE dim WHEN 'query' THEN active_run.query_count WHEN 'page' THEN active_run.page_count ELSE active_run.pair_count END;
 avail:=ARRAY(SELECT d FROM unnest(ARRAY['query','page','queryPage']::text[]) d WHERE NOT (d=ANY(active_run.unavailable)));
 WITH base AS MATERIALIZED (
   SELECT
     r.key,
     r.page,
     CASE WHEN dim='queryPage' AND pivot_field='query' THEN r.page ELSE r.key END AS name,
     r.clicks,
     r.impressions,
     CASE WHEN r.impressions>0 THEN (100.0*r.clicks)/r.impressions ELSE NULL END AS ctr,
     r.position,
     r.prev_clicks,
     r.prev_impressions,
     r.prev_position,
     r.overlap,
     CASE WHEN NOT has_comp OR r.prev_clicks IS NULL THEN NULL
          WHEN r.clicks=r.prev_clicks THEN 0.0
          WHEN r.prev_clicks=0 THEN NULL
          ELSE ((r.clicks-r.prev_clicks)::double precision/r.prev_clicks)*100.0 END AS clicks_change,
     CASE WHEN NOT has_comp OR r.prev_impressions IS NULL THEN NULL
          WHEN r.impressions=r.prev_impressions THEN 0.0
          WHEN r.prev_impressions=0 THEN NULL
          ELSE ((r.impressions-r.prev_impressions)::double precision/r.prev_impressions)*100.0 END AS impressions_change,
     CASE WHEN NOT has_comp OR r.position IS NULL OR r.prev_position IS NULL THEN NULL
          ELSE r.prev_position-r.position END AS position_change
   FROM data.search_row r
   WHERE r.run_id=active_run.id
     AND r.workspace_id=w
     AND r.dimension=dim
     AND (pivot_field IS NULL OR (pivot_field='query' AND r.key=pivot_value) OR (pivot_field='page' AND r.page=pivot_value))
     AND (needle IS NULL OR (
       CASE WHEN dim='queryPage' AND pivot_field IS NULL
         THEN strpos(lower(r.key),needle)>0 OR strpos(lower(r.page),needle)>0
         ELSE strpos(lower(CASE WHEN dim='queryPage' AND pivot_field='query' THEN r.page ELSE r.key END),needle)>0
       END
     ))
     AND (
       focus_name='all'
       OR (focus_name='near' AND r.position IS NOT NULL AND r.position>=8 AND r.position<=20)
       OR (focus_name='lowCtr' AND r.position IS NOT NULL AND r.position<=10 AND r.impressions>=20 AND r.clicks*100<r.impressions)
       OR (focus_name='growth' AND has_comp AND r.prev_clicks IS NOT NULL AND r.clicks>r.prev_clicks)
       OR (focus_name='decline' AND has_comp AND r.prev_clicks IS NOT NULL AND r.clicks<r.prev_clicks)
       OR (focus_name='overlap' AND r.overlap)
     )
 ),
 counts AS (
   SELECT
     count(*)::bigint AS all_cnt,
     count(*) FILTER (WHERE position IS NOT NULL AND position<=3)::bigint AS top_cnt,
     count(*) FILTER (WHERE position>3 AND position<=10)::bigint AS first_cnt,
     count(*) FILTER (WHERE position>10 AND position<=20)::bigint AS second_cnt,
     count(*) FILTER (WHERE position>20)::bigint AS beyond_cnt,
     count(*) FILTER (WHERE position IS NULL)::bigint AS unranked_cnt
   FROM base
 ),
 banded AS (
   SELECT * FROM base
   WHERE band_name='all'
     OR (band_name='top' AND position IS NOT NULL AND position<=3)
     OR (band_name='first' AND position>3 AND position<=10)
     OR (band_name='second' AND position>10 AND position<=20)
     OR (band_name='beyond' AND position>20)
     OR (band_name='unranked' AND position IS NULL)
 ),
 page_rows AS (
   SELECT * FROM banded
   ORDER BY
     CASE sort_col
       WHEN 'ctr' THEN (ctr IS NULL)::int
       WHEN 'position' THEN (position IS NULL)::int
       WHEN 'clicksChange' THEN (clicks_change IS NULL)::int
       WHEN 'impressionsChange' THEN (impressions_change IS NULL)::int
       WHEN 'positionChange' THEN (position_change IS NULL)::int
       ELSE 0
     END ASC,
     CASE WHEN sort_col='name' AND sort_dir='asc' THEN name END ASC,
     CASE WHEN sort_col='name' AND sort_dir='desc' THEN name END DESC,
     CASE WHEN sort_col<>'name' AND sort_dir='asc' THEN
       CASE sort_col
         WHEN 'clicks' THEN clicks::double precision
         WHEN 'impressions' THEN impressions::double precision
         WHEN 'ctr' THEN ctr
         WHEN 'position' THEN position
         WHEN 'clicksChange' THEN clicks_change
         WHEN 'impressionsChange' THEN impressions_change
         WHEN 'positionChange' THEN position_change
       END
     END ASC,
     CASE WHEN sort_col<>'name' AND sort_dir='desc' THEN
       CASE sort_col
         WHEN 'clicks' THEN clicks::double precision
         WHEN 'impressions' THEN impressions::double precision
         WHEN 'ctr' THEN ctr
         WHEN 'position' THEN position
         WHEN 'clicksChange' THEN clicks_change
         WHEN 'impressionsChange' THEN impressions_change
         WHEN 'positionChange' THEN position_change
       END
     END DESC,
     clicks DESC, impressions DESC, key ASC, page ASC
   LIMIT page_size OFFSET (page_num - 1) * page_size
 ),
 ordered_page AS (
   SELECT *,row_number() OVER () AS rn FROM page_rows
 )
 SELECT jsonb_build_object(
   'workspaceId',w,
   'source','rows',
   'fetchedAt',active_run.fetched_at,
   'period',jsonb_build_object('from',active_run.period_from::text,'to',active_run.period_to::text),
   'previousPeriod',CASE WHEN has_comp THEN jsonb_build_object('from',active_run.previous_from::text,'to',active_run.previous_to::text) ELSE NULL END,
   'dimension',dim,
   'page',page_num,
   'pageSize',page_size,
   'total',CASE band_name
     WHEN 'all' THEN c.all_cnt
     WHEN 'top' THEN c.top_cnt
     WHEN 'first' THEN c.first_cnt
     WHEN 'second' THEN c.second_cnt
     WHEN 'beyond' THEN c.beyond_cnt
     ELSE c.unranked_cnt
   END,
   'unfilteredTotal',total_unfiltered,
   'counts',jsonb_build_object(
     'all',c.all_cnt,'top',c.top_cnt,'first',c.first_cnt,
     'second',c.second_cnt,'beyond',c.beyond_cnt,'unranked',c.unranked_cnt
   ),
   'hasComparison',has_comp,
   'hasOverlap',dim IN ('query','queryPage') AND active_run.overlap_count>0,
   'limited',dim=ANY(active_run.limited),
   'unavailable',dim=ANY(active_run.unavailable),
   'availableDimensions',to_jsonb(avail),
   'items',coalesce((
     SELECT jsonb_agg(
       jsonb_build_object(
         'id',CASE WHEN dim='queryPage' THEN jsonb_build_array(p.key,p.page)::text ELSE p.key END,
         'name',p.name,
         'clicks',p.clicks,
         'impressions',p.impressions,
         'ctr',p.ctr,
         'position',p.position,
         'previous',CASE WHEN has_comp AND p.prev_clicks IS NOT NULL THEN jsonb_build_object(
           'clicks',p.prev_clicks,'impressions',p.prev_impressions,'position',p.prev_position
         ) ELSE NULL END,
         'clicksChange',p.clicks_change,
         'impressionsChange',p.impressions_change,
         'positionChange',p.position_change
       )
       || CASE WHEN dim IN ('query','queryPage') THEN jsonb_build_object('query',p.key) ELSE '{}'::jsonb END
       || CASE WHEN dim='page' THEN jsonb_build_object('page',p.key)
               WHEN dim='queryPage' THEN jsonb_build_object('page',p.page)
               ELSE '{}'::jsonb END
       || CASE WHEN p.overlap THEN jsonb_build_object('overlap',true) ELSE '{}'::jsonb END
       ORDER BY p.rn
     )
     FROM ordered_page p
   ),'[]'::jsonb)
 ) INTO payload
 FROM counts c;
 RETURN payload;
END $$;

REVOKE ALL ON FUNCTION data.clear_search_rows(),data.clear_workspace_search_rows(),
 data.begin_search_row_sync(uuid,uuid,integer,date,date,date,date),
 data.continue_search_row_sync(uuid,uuid,uuid,text),
 data.write_search_row_batch(uuid,uuid,uuid,text,text,jsonb),
 data.merge_search_row_previous(uuid,uuid,uuid,text,text,jsonb),
 data.commit_search_row_sync(uuid,uuid,uuid,text,jsonb,jsonb,boolean),
 data.abort_search_row_sync(uuid,uuid,uuid),
 data.list_search_rows(uuid,date,date,integer,text,text,text,text,text,text,text,text,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.begin_search_row_sync(uuid,uuid,integer,date,date,date,date),
 data.continue_search_row_sync(uuid,uuid,uuid,text),
 data.write_search_row_batch(uuid,uuid,uuid,text,text,jsonb),
 data.merge_search_row_previous(uuid,uuid,uuid,text,text,jsonb),
 data.commit_search_row_sync(uuid,uuid,uuid,text,jsonb,jsonb,boolean),
 data.abort_search_row_sync(uuid,uuid,uuid),
 data.list_search_rows(uuid,date,date,integer,text,text,text,text,text,text,text,text,integer,integer) TO cf_app;
