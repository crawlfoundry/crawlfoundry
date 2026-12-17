-- Data depth of rankings (docs/rankings-read.md, "Data depth"). The same
-- search result purchase now keeps every element type of the page, the hosts
-- behind AI overview, featured snippet and local pack, the titles of the first
-- 20 results and page 1 of the newest measurement per keyword. Points stored
-- before carry no types and no feature hosts: reads show them as unknown.

-- Element types in the order of SerpType (packages/contracts). Append only.
CREATE FUNCTION data.rank_serp_names() RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ARRAY['ai_overview','featured_snippet','people_also_ask','local_pack','map','images','video','short_videos','carousel','shopping','popular_products','knowledge_graph','top_stories','twitter','jobs','faq','paid','sitelinks','related_searches','discussions_and_forums','perspectives','recipes','hotels_pack','events','top_sights','answer_box','scholarly_articles','app','math_solver','found_on_web','google_reviews','third_party_reviews','questions_and_answers','visual_stories','commercial_units','local_services','google_flights','multi_carousel','refine_products','courses','podcasts','stocks_box','currency_box','explore_brands','mention_carousel','google_posts','find_results_on']::text[]
$$;
-- Bit i-1 is set for the i-th known type. Null without a type list.
CREATE FUNCTION data.rank_serp_bits(types jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(types)='array' THEN (SELECT coalesce(bit_or(1::bigint<<(n-1)),0)
   FROM jsonb_array_elements_text(types) t CROSS JOIN LATERAL array_position(data.rank_serp_names(),t) n
   WHERE n BETWEEN 1 AND 63) END
$$;

ALTER TABLE data.rank_point ADD COLUMN serp bigint;

-- Hosts behind a feature of a point, at most 20 per feature. Deleted with the
-- result rows of the point after 400 days.
CREATE TABLE data.rank_feature_hit (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 day integer NOT NULL,
 profile text NOT NULL,
 feature text NOT NULL,
 host text NOT NULL,
 CONSTRAINT rank_feature_hit_pk PRIMARY KEY (workspace_id,keyword_id,day,profile,feature,host),
 CONSTRAINT rank_feature_hit_point FOREIGN KEY (workspace_id,keyword_id,day,profile)
   REFERENCES data.rank_point(workspace_id,keyword_id,day,profile) ON DELETE CASCADE,
 CONSTRAINT rank_feature_hit_bound CHECK (feature IN ('ai','snippet','local') AND length(host) BETWEEN 1 AND 253)
);
CREATE INDEX rank_feature_hit_day ON data.rank_feature_hit(workspace_id,day);

-- Page 1 of the newest measurement of a keyword in a data profile, for a
-- result page view. Provider text, read as plain text only.
CREATE TABLE data.rank_serp_page (
 workspace_id uuid NOT NULL,
 keyword_id uuid NOT NULL,
 profile text NOT NULL,
 observed_at bigint NOT NULL,
 items jsonb NOT NULL,
 CONSTRAINT rank_serp_page_pk PRIMARY KEY (workspace_id,keyword_id,profile),
 CONSTRAINT rank_serp_page_keyword FOREIGN KEY (workspace_id,keyword_id)
   REFERENCES data.keyword(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT rank_serp_page_bound CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 60
   AND octet_length(items::text)<=65536)
);

-- Page 1 leaves the reading before it is stored: only the newest one is kept.
-- Runs after reading_bound, which sets the profile.
CREATE FUNCTION data.rank_take_page() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.kind='serp' AND NEW.value ? 'page' THEN
   IF jsonb_typeof(NEW.value->'page')='array' AND jsonb_array_length(NEW.value->'page') BETWEEN 1 AND 60
      AND octet_length((NEW.value->'page')::text)<=65536 THEN
     INSERT INTO data.rank_serp_page AS s(workspace_id,keyword_id,profile,observed_at,items)
     VALUES (NEW.workspace_id,NEW.keyword_id,NEW.profile,NEW.observed_at,NEW.value->'page')
     ON CONFLICT ON CONSTRAINT rank_serp_page_pk DO UPDATE SET observed_at=excluded.observed_at,items=excluded.items
     WHERE s.observed_at<=excluded.observed_at;
   END IF;
   NEW.value:=NEW.value-'page';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reading_page BEFORE INSERT ON data.keyword_reading FOR EACH ROW EXECUTE FUNCTION data.rank_take_page();

-- Feature hosts older than 400 days leave with the folded result rows.
CREATE FUNCTION data.rank_feature_fold() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.rank_feature_hit f WHERE f.workspace_id IN (SELECT DISTINCT workspace_id FROM gone)
   AND f.day<data.rank_horizon();
 RETURN NULL;
END $$;
CREATE TRIGGER rank_feature_fold AFTER DELETE ON data.rank_hit REFERENCING OLD TABLE AS gone
 FOR EACH STATEMENT EXECUTE FUNCTION data.rank_feature_fold();

CREATE OR REPLACE FUNCTION data.rank_apply(fresh data.keyword_reading[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM data.rank_hit h USING data.rank_incoming(fresh) i, data.rank_point p
 WHERE p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day AND p.profile=i.profile
   AND p.observed_at<=i.observed_at
   AND h.workspace_id=p.workspace_id AND h.keyword_id=p.keyword_id AND h.day=p.day AND h.profile=p.profile;
 DELETE FROM data.rank_feature_hit h USING data.rank_incoming(fresh) i, data.rank_point p
 WHERE p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day AND p.profile=i.profile
   AND p.observed_at<=i.observed_at
   AND h.workspace_id=p.workspace_id AND h.keyword_id=p.keyword_id AND h.day=p.day AND h.profile=p.profile;
 INSERT INTO data.rank_point AS p(workspace_id,keyword_id,day,profile,observed_at,source,device,market,language,
   location,depth,"position",absolute,url,ai,snippet,local,results,topic,volume,own_urls,serp)
 SELECT i.workspace_id,i.keyword_id,i.day,i.profile,i.observed_at,i.source,k.device,k.market,k.language,k.location,
   i.depth,i."position",i.absolute,i.url,
   nullif(i.value#>>'{features,ai}','unknown'),nullif(i.value#>>'{features,snippet}','unknown'),
   nullif(i.value#>>'{features,local}','unknown'),
   CASE WHEN jsonb_typeof(i.value->'results')='array' THEN least(jsonb_array_length(i.value->'results'),250) ELSE 0 END,
   coalesce(k.topic,''),data.rank_known_volume(i.workspace_id,i.keyword_id,i.profile),
   (SELECT count(DISTINCT e->>'url') FROM app.workspace a
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.value->'results')='array'
       THEN i.value->'results' ELSE '[]' END) e
     WHERE a.id=i.workspace_id AND jsonb_typeof(e->'organic')='number' AND length(e->>'url') BETWEEN 1 AND 2048
       AND data.rank_is_own(data.rank_host(e->>'url'),data.rank_host('https://'||a.domain))),
   data.rank_serp_bits(i.value->'types')
 FROM data.rank_incoming(fresh) i JOIN data.keyword k ON k.workspace_id=i.workspace_id AND k.id=i.keyword_id
 ON CONFLICT ON CONSTRAINT rank_point_pk DO UPDATE SET observed_at=excluded.observed_at,source=excluded.source,
   depth=excluded.depth,"position"=excluded."position",absolute=excluded.absolute,url=excluded.url,
   ai=excluded.ai,snippet=excluded.snippet,local=excluded.local,results=excluded.results,topic=excluded.topic,
   volume=excluded.volume,own_urls=excluded.own_urls,serp=excluded.serp
 WHERE p.observed_at<=excluded.observed_at;
 INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
 SELECT i.workspace_id,i.keyword_id,i.day,i.profile,(e->>'absolute')::smallint,
   CASE WHEN jsonb_typeof(e->'organic')='number' THEN (e->>'organic')::smallint END,
   data.rank_host(e->>'url'),e->>'url'
 FROM data.rank_incoming(fresh) i
 JOIN data.rank_point p ON p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day
   AND p.profile=i.profile AND p.observed_at=i.observed_at
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.value->'results')='array'
   THEN i.value->'results' ELSE '[]' END) e
 WHERE jsonb_typeof(e->'absolute')='number' AND (e->>'absolute')::numeric BETWEEN 1 AND 250
   AND (jsonb_typeof(e->'organic') IS DISTINCT FROM 'number'
     OR (e->>'organic')::numeric BETWEEN 1 AND (e->>'absolute')::numeric)
   AND length(e->>'url') BETWEEN 1 AND 2048 AND data.rank_host(e->>'url') IS NOT NULL
 ON CONFLICT DO NOTHING;
 INSERT INTO data.rank_feature_hit(workspace_id,keyword_id,day,profile,feature,host)
 SELECT DISTINCT i.workspace_id,i.keyword_id,i.day,i.profile,f.key,h.host
 FROM data.rank_incoming(fresh) i
 JOIN data.rank_point p ON p.workspace_id=i.workspace_id AND p.keyword_id=i.keyword_id AND p.day=i.day
   AND p.profile=i.profile AND p.observed_at=i.observed_at
 CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(i.value->'hosts')='object' THEN i.value->'hosts' ELSE '{}' END) f
 CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(f.value)='array' THEN f.value ELSE '[]' END) h(host)
 WHERE f.key IN ('ai','snippet','local') AND length(h.host) BETWEEN 1 AND 253
 ON CONFLICT DO NOTHING;
END $$;

-- The keywords of one ranking order for its readers: delivered (a reading of
-- the order or a newer one), pending while the order runs, otherwise missing.
CREATE FUNCTION data.rank_order_keywords(w uuid,o uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('depth',(j.plan#>>'{quote,depth}')::integer,'items',coalesce((
   SELECT jsonb_agg(jsonb_build_object('id',k.id,'phrase',k.phrase,
     'state',CASE WHEN r.observed_at IS NOT NULL THEN 'delivered'
       WHEN j.state IN ('completed','partial','failed','blocked','unresolved') THEN 'missing' ELSE 'pending' END,
     'position',r."position",'depth',r.depth,'measuredAt',r.observed_at) ORDER BY k.normalized,k.id)
   FROM (SELECT DISTINCT (i->>'id')::uuid AS id FROM jsonb_array_elements(j.plan#>'{quote,items}') i
     WHERE jsonb_typeof(i->'id')='string') q
   JOIN data.keyword k ON k.workspace_id=w AND k.id=q.id
   LEFT JOIN LATERAL (SELECT x.observed_at,x."position",x.depth FROM data.keyword_reading x
     WHERE x.workspace_id=w AND x.keyword_id=k.id AND x.kind='serp'
       AND (x.profile='' OR x.profile=data.rank_profile())
       AND (x.order_id=o OR x.observed_at>=coalesce(j.sent_at,j.accepted_at))
     ORDER BY x.order_id=o DESC,x.observed_at LIMIT 1) r ON true
 ),'[]'))
 FROM jobs.keyword_order j JOIN app.workspace a ON a.id=j.workspace_id
 WHERE j.id=o AND j.workspace_id=w AND w=app.module_site('keywords',false)
   AND j.organization_id=app.config('org')::uuid AND j.customer_id=a.customer_id
   AND j.epoch=app.config('epoch')::uuid AND j.accepted_at IS NOT NULL
   AND j.plan#>>'{quote,kind}' IN ('serp','tracking')
$$;

ALTER TABLE data.rank_feature_hit ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_feature_hit FORCE ROW LEVEL SECURITY;
ALTER TABLE data.rank_serp_page ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.rank_serp_page FORCE ROW LEVEL SECURITY;
CREATE POLICY maintenance ON data.rank_feature_hit TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY maintenance ON data.rank_serp_page TO cf_migrate USING (true) WITH CHECK (true);
CREATE POLICY rank_read ON data.rank_feature_hit FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
CREATE POLICY rank_read ON data.rank_serp_page FOR SELECT TO cf_app
 USING (workspace_id=(SELECT app.module_site('keywords',false)) AND (profile='' OR profile=(SELECT data.rank_profile())));
GRANT SELECT ON data.rank_feature_hit,data.rank_serp_page TO cf_app;
REVOKE ALL ON FUNCTION data.rank_take_page(),data.rank_feature_fold(),data.rank_order_keywords(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION data.rank_order_keywords(uuid,uuid) TO cf_app;
GRANT EXECUTE ON FUNCTION data.rank_serp_names(),data.rank_serp_bits(jsonb) TO cf_app,cf_worker;
